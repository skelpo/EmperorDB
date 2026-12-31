import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import express from "express"
import Fastify from "fastify"
import { DataTypes, Sequelize } from "sequelize"
import { DataSource, EntitySchema } from "typeorm"
import { open } from "emperordb"
import { expressEmperor, fastifyEmperor, sequelizeTable, typeormCache, typeormTable } from "emperordb-plugins"
import { Post, definePost } from "./posts.mjs"

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), "emperor-"))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return join(root, "store")
}

function sequelize(t) {
  const sql = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false })
  t.after(() => sql.close())
  return sql
}

for (const orm of ["TypeORM", "Sequelize"]) {
  test(orm + " schema, indexed CRUD, rollback and persistence", t => {
    const path = folder(t), model = definePost(sequelize(t))
    const tables = { TypeORM: db => typeormTable(db, Post), Sequelize: db => sequelizeTable(db, model) }
    const row = { slug: "hello", title: "Hi", author: 2 }
    {
      using db = open(path)
      const posts = tables[orm](db)
      assert.equal(posts.insert(row), 1n)
      assert.deepEqual(posts.get(1), { ...row, id: 1n, views: 0, note: null })
      assert.throws(() => posts.insert(row), { status: 7 })
      assert.throws(() => posts.insert({ slug: "bad" }), { status: 2 })
      posts.insert({ ...row, slug: "abc" })
      assert.deepEqual([...posts.where("author, slug", [2])].map(r => r.id), [2n, 1n])
      assert.throws(() => db.transaction(() => {
        posts.delete(1)
        throw new Error("undo")
      }), /undo/)
      assert.equal(posts.update(1, { views: 8, slug: "changed" }), true)
      assert.equal(posts.first("slug", ["hello"]), null)
      assert.equal(posts.delete(2), true)
      db.commit()
    }
    using db = open(path, { create: false })
    const posts = tables[orm === "TypeORM" ? "Sequelize" : "TypeORM"](db)
    assert.equal(posts.rows, 1)
    assert.equal(posts.first("slug", ["changed"]).views, 8)
  })
}

test("literal defaults, bytes, i64 and composite uniqueness", t => {
  using db = open(folder(t))
  const table = typeormTable(db, new EntitySchema({
    name: "Things",
    columns: {
      text: { type: String, default: "it's, here; drop text" },
      id: { type: "bigint", primary: true },
      total: { type: "bigint", default: 123456789012345n },
      ok: { type: Boolean, default: false },
      bytes: { type: "blob", nullable: true }
    },
    uniques: [{ columns: ["text", "ok"] }]
  }))
  const bytes = Uint8Array.of(1, 0, 3)
  table.insert({ bytes })
  assert.deepEqual(table.get(1), { id: 1n, text: "it's, here; drop text", total: 123456789012345n, ok: false, bytes })
  assert.throws(() => table.insert({}), { status: 7 })
})

test("Sequelize compound unique and descending index", t => {
  using db = open(folder(t))
  const model = sequelize(t).define("Item", {
    qty: { type: DataTypes.INTEGER, unique: "pair" },
    tag: { type: DataTypes.STRING, unique: "pair" }
  }, { timestamps: false, indexes: [{ fields: [{ name: "qty", order: "DESC" }] }] })
  const items = sequelizeTable(db, model)
  items.insert({ qty: 1, tag: "x" })
  items.insert({ qty: 2, tag: "x" })
  assert.equal(items.first("qty desc").qty, 2)
  assert.throws(() => items.insert({ qty: 2, tag: "x" }), { status: 7 })
})

test("reject unsupported definitions before opening the table", t => {
  const db = { table: () => assert.fail("must not change the schema") }
  const id = { type: Number, primary: true }
  for (const columns of [
    {}, { id: { ...id, type: String } }, { id, other: id }, { id, x: { type: Date } },
    { id, x: { type: String, default: () => "now()" } }, { id, x: { type: String, nullable: true, default: "a" } },
    { id, "bad text; drop x": { type: String } }, { id, x: { type: String, select: false } }
  ]) assert.throws(() => typeormTable(db, new EntitySchema({ name: "Bad", columns })), /unsupported/)
  const sql = sequelize(t)
  assert.throws(() => sequelizeTable(db, sql.define("Dated", {})), /timestamps/)
  assert.throws(() => sequelizeTable(db, sql.define("Bad", { val: DataTypes.FLOAT }, { timestamps: false })), /type for val/)
  assert.throws(() => typeormTable(db, new EntitySchema({ ...Post.options, indices: [{ columns: ["slug"], where: "id > 1" }] })), /index/)
})

test("Express shares one set of handles and releases its database", async t => {
  const path = folder(t), app = express()
  let setups = 0
  const store = expressEmperor({ folder: path, tables(db) {
    setups++
    return { posts: typeormTable(db, Post) }
  } })
  app.use(store)
  app.get("/", (req, res) => {
    const { tables, db } = req.emperor
    const id = tables.posts.insert({ slug: String(tables.posts.rows), author: 1, title: "test" })
    db.commit()
    res.send(String(id))
  })
  const server = app.listen(0, "127.0.0.1")
  try {
    await once(server, "listening")
    const url = "http://127.0.0.1:" + server.address().port
    assert.equal(await (await fetch(url)).text(), "1")
    assert.equal(await (await fetch(url)).text(), "2")
    assert.equal(setups, 1)
  } finally {
    await server[Symbol.asyncDispose]()
    store.close()
  }
  using db = open(path)
  assert.equal(typeormTable(db, Post).rows, 2)
})

test("Fastify closes its own database and leaves a supplied one open", async t => {
  for (const own of [true, false]) {
    const path = folder(t), db = own ? null : open(path)
    const app = Fastify()
    try {
      app.register(fastifyEmperor, { ...(own ? { folder: path } : { db }),
        tables: db => ({ posts: typeormTable(db, Post) }) })
      app.get("/", async req => String(req.emperor.tables.posts.rows))
      const response = await app.inject("/")
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, "0")
    } finally { await app.close() }
    using check = db ?? open(path, { create: false })
    check.commit()
  }
})

test("setup error releases the lock, conflicting ownership fails", t => {
  const path = folder(t)
  assert.throws(() => expressEmperor({ folder: path, tables() { throw new Error("setup") } }), /setup/)
  using db = open(path)
  assert.throws(() => expressEmperor({ db, folder: path }), /either/)
  const store = expressEmperor({ db })
  store.close()
  db.commit()
})

test("TypeORM's cache provider handles named and automatic keys, transactions and invalidation", async t => {
  using db = open(folder(t))
  const bucket = db.bucket("queries")
  db.bucket("other").put("test", "kept")
  const source = await new DataSource({ type: "sqlite", database: ":memory:", entities: [Post],
    synchronize: true, cache: { provider: typeormCache(bucket) } }).initialize()
  try {
    const repo = source.getRepository(Post)
    await repo.insert({ slug: "a", title: "before", author: 1 })
    const named = { where: { slug: "a" }, cache: { id: "post-a", milliseconds: 60000 } }
    const automatic = { where: { slug: "a" }, cache: 60000 }
    assert.equal((await repo.findOne(named)).title, "before")
    assert.equal((await repo.findOne(automatic)).title, "before")
    await repo.update({ slug: "a" }, { title: "after" })
    assert.equal((await repo.findOne(named)).title, "before")
    await source.transaction(async manager => {
      assert.equal((await manager.findOne(Post, named)).title, "after")
    })
    await source.queryResultCache.remove(["post-a"])
    assert.equal((await repo.findOne(named)).title, "after")
    assert.equal((await repo.findOne(automatic)).title, "before")
    assert.equal([...bucket.entries()].length, 2)
    await source.queryResultCache.clear()
    assert.equal([...bucket.entries()].length, 0)
    assert.equal(db.bucket("other").getText("test"), "kept")
    assert.equal((await repo.findOne(automatic)).title, "after")
  } finally { await source.destroy() }
})

test("cache expires old entries and skips oversized results", async t => {
  using db = open(folder(t))
  const bucket = db.bucket("queries"), cache = typeormCache(bucket)()
  const entry = { query: "x".repeat(1500), time: Date.now(), duration: 60000, result: "[]" }
  await cache.storeInCache(entry)
  assert.deepEqual(await cache.getFromCache(entry), entry)
  await cache.storeInCache({ ...entry, time: 0 })
  assert.equal(await cache.getFromCache(entry), undefined)
  await cache.storeInCache({ ...entry, result: "é".repeat(140000) })
  assert.equal([...bucket.entries()].length, 0)
})

test("TCP queries use the live table, preserve ids, limit rows and handle concurrent readers", async t => {
  const { listen } = await import("./servers/tcp.mjs")
  const { emperorClient } = await import("./servers/clients.mjs")
  using db = open(folder(t))
  const posts = typeormTable(db, Post)
  for (let i = 0; i < 12; i++) posts.insert({ slug: "p" + i, title: "title", author: 1 })
  const id = 9007199254740993n
  posts.insert({ id, slug: "other", title: "other", author: 2 })
  const { server, stop } = listen(posts)
  await once(server, "listening")
  const client = emperorClient(server.address().port)
  try {
    assert.equal(await client.one("missing"), undefined)
    assert.equal((await client.one("other")).id, String(id))
    posts.update(id, { title: "changed" })
    assert.equal((await client.one("other")).title, "changed")
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => client.list(i % 2 + 1)))
    for (const [i, list] of results.entries()) {
      assert.equal(list.length, i % 2 ? 1 : 10)
      assert.ok(list.every(row => row.author === i % 2 + 1))
      const names = list.map(row => row.slug)
      assert.deepEqual(names, names.toSorted())
    }
  } finally { await client.close(); stop() }
})

test("TCP server accepts fragmented requests and rejects invalid operations", async () => {
  const { listen } = await import("./servers/tcp.mjs")
  const { createConnection } = await import("node:net")
  const { server, stop } = listen({ *where() { yield { id: 1n } } })
  await once(server, "listening")
  try {
    const connect = () => createConnection(server.address().port, "127.0.0.1").setEncoding("utf8")
    const socket = connect()
    socket.write('{"index":"slug","equal":"abc",')
    socket.write('"limit":1}\n')
    assert.deepEqual(JSON.parse((await once(socket, "data"))[0]), [{ id: "1" }])
    socket.end()
    for (const request of ["invalid", '{"index":"slug","equal":"abc","limit":101}', '{"op":"delete"}']) {
      const bad = connect()
      bad.write(request + "\n")
      await once(bad, "close")
    }
  } finally { stop() }
})
