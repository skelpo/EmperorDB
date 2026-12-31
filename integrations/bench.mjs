// npm run bench [-- rounds operations]. Warm reads, one request at a time.
// Every round visits the same inputs and checks every answer outside the timer.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir, cpus, release } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Sequelize } from "sequelize"
import { DataSource } from "typeorm"
import { open } from "emperordb"
import { sequelizeTable, typeormCache, typeormTable } from "emperordb-plugins"
import { authors, limit, rows, post, native, serve } from "./workload.mjs"
import { Post, definePost } from "./posts.mjs"

const rounds = Number(process.argv[2] ?? 9), count = Number(process.argv[3] ?? 1000)
for (const n of [rounds, count]) assert(Number.isSafeInteger(n) && n > 0, "use positive integer rounds and operations")
// Both databases have one unique slug index and one (author, slug) index.
// SQLite's file is shared by the two ORMs and the prepared statements.
function seed(sqlite, posts, db) {
  sqlite.exec(`CREATE TABLE posts (
    id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, author INTEGER NOT NULL,
    title TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, note TEXT
  );
  CREATE INDEX by_author ON posts(author, slug);
  BEGIN`)
  const insert = sqlite.prepare("INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?)")
  for (const row of rows) {
    insert.run(...Object.values(row))
    posts.insert(row)
    if (row.id % 1000 === 0) db.commit()
  }
  sqlite.exec("COMMIT")
}

function median(times) {
  const sorted = times.toSorted((a, b) => a - b)
  return (sorted[Math.floor((rounds - 1) / 2)] + sorted[Math.floor(rounds / 2)]) / 2
}

async function measure(label, reads, keys, expected) {
  const times = reads.map(() => [])
  for (let round = -1; round < rounds; round++) {
    for (let step = 0; step < reads.length; step++) {
      const index = (round + 1 + step) % reads.length, read = reads[index]
      const n = round < 0 ? Math.min(count, 200) : count
      const answers = new Array(n)
      const start = performance.now()
      for (let i = 0; i < n; i++) answers[i] = await read(keys[i])
      const ms = performance.now() - start
      assert.deepEqual(answers, expected.slice(0, n), label + " path " + index)
      if (round >= 0) times[index].push(ms)
    }
  }
  const [orm, direct, emperor] = times.map(median)
  console.log(`| ${label} | ${orm.toFixed(2)} | ${direct.toFixed(2)} | ${emperor.toFixed(2)} | ${(orm - emperor).toFixed(2)} | ${(100 * (1 - emperor / orm)).toFixed(1)}% |`)
}

async function compare(label, framework, orm, direct, db, posts) {
  const paths = [orm, direct, native(posts)]
  const sample = Array.from({ length: count }, (_, i) => rows[(i * 7919) % rows.length])
  const slugs = sample.map(r => r.slug)
  await measure(label + " by slug", paths.map(p => async key => post(await p.one(key))), slugs, sample)
  const lists = Array.from({ length: authors }, (_, a) => rows.filter(r => r.author === a).slice(0, limit))
  await measure(label + " list 10", paths.map(p => async key => (await p.list(key)).map(post)),
    sample.map(r => r.author), sample.map(r => lists[r.author]))
  const servers = []
  try {
    servers.push(await serve(framework, null, orm.one))
    servers.push(await serve(framework, null, direct.one))
    servers.push(await serve(framework, { db, tables: () => ({ posts }) }))
    await measure(framework + " HTTP + " + label, servers.map(s => s.read), slugs, sample.map(r => JSON.stringify(r)))
  } finally { for (const server of servers) await server.close() }
}

// Same TypeORM find() on all paths. Measure hits separately from native table reads.
async function cacheHits(file, db) {
  const sources = []
  try {
    for (const cache of [false, true, { provider: typeormCache(db.bucket("queries")) }]) {
      const source = new DataSource({ type: "sqlite", database: file, entities: [Post], cache })
      sources.push(await source.initialize())
    }
    await sources[1].queryResultCache.synchronize()
    const reads = sources.map((source, i) => {
      const repo = source.getRepository(Post)
      return async author => (await repo.find({ where: { author }, order: { slug: "ASC" }, take: limit,
        cache: i === 0 ? false : { id: "author-" + author, milliseconds: 600000 } })).map(post)
    })
    const hot = 20
    const keys = Array.from({ length: count }, (_, i) => i % hot)
    const lists = Array.from({ length: hot }, (_, a) => rows.filter(r => r.author === a).slice(0, limit))
    for (const read of reads) {
      for (let i = 0; i < hot; i++) assert.deepEqual(await read(i), lists[i])
    }
    db.commit()
    console.log("\n| TypeORM | Uncached | SQLite cache | EmperorDB cache | ms saved vs uncached | Time saved vs uncached |")
    console.log("|---|---:|---:|---:|---:|---:|")
    await measure("List 10, warm cache", reads, keys, keys.map(k => lists[k]))
  } finally { for (const source of sources) await source.destroy() }
}

const root = mkdtempSync(join(tmpdir(), "emperor-bench-"))
try {
  const file = join(root, "posts.sqlite")
  using db = open(join(root, "db"), { memory: 64 })
  using sqlite = new DatabaseSync(file)
  const table = typeormTable(db, Post)
  seed(sqlite, table, db)
  const one = sqlite.prepare("SELECT * FROM posts WHERE slug = ?")
  const list = sqlite.prepare("SELECT * FROM posts WHERE author = ? ORDER BY slug LIMIT ?")
  const direct = { one: slug => one.get(slug), list: author => list.all(author, limit) }
  console.log(`${process.version}, ${process.platform} ${release()}, ${cpus()[0].model}, ${rows.length} rows, median ms for ${count} operations over ${rounds} rounds`)
  console.log("| Workload | ORM + SQLite | Prepared SQLite | EmperorDB | ms saved vs ORM | Time saved vs ORM |")
  console.log("|---|---:|---:|---:|---:|---:|")
  const source = await new DataSource({ type: "sqlite", database: file, entities: [Post] }).initialize()
  try {
    const repo = source.getRepository(Post)
    await compare("TypeORM", "Express", {
      one: slug => repo.findOneBy({ slug }),
      list: author => repo.find({ where: { author }, order: { slug: "ASC" }, take: limit })
    }, direct, db, table)
  } finally { await source.destroy(); table.close() }
  const sql = new Sequelize({ dialect: "sqlite", storage: file, logging: false })
  try {
    const model = definePost(sql)
    await compare("Sequelize", "Fastify", {
      one: slug => model.findOne({ where: { slug }, raw: true }),
      list: author => model.findAll({ where: { author }, order: [["slug", "ASC"]], limit, raw: true })
    }, direct, db, sequelizeTable(db, model))
  } finally { await sql.close() }
  await cacheHits(file, db)
} finally { rmSync(root, { recursive: true, force: true }) }
