// bench/servers.mjs [rounds] [ms] [clients,...]: EmperorDB's server beside MySQL and Postgres, each a process of its own on this machine, from one
// Node.js program over TCP. Every client has a connection of its own and one request at a time, with prepared statements in SQL.
// Every change is on the disk before its answer comes, in all three. bench/servers.sh starts them.
import assert from "node:assert/strict"
import mysql from "mysql2/promise"
import pg from "pg"
import { connect } from "../js/client.mjs"

const rounds = Number(process.argv[2] ?? 3), ms = Number(process.argv[3] ?? 500), levels = (process.argv[4] ?? "1,10,100").split(",").map(Number), MOST = Math.max(...levels)
const POSTS = 10000, AUTHORS = 200, host = "127.0.0.1"
const seed = Array.from({ length: POSTS }, (_, i) => ({ id: i + 1, slug: "post-" + String(i + 1).padStart(5, "0"), author: i % AUTHORS, title: "Article " + (i + 1), views: i * 7, note: i % 3 ? null : "An editor\u2019s note" }))
const plain = r => ({ id: Number(r.id), slug: r.slug, author: r.author, title: r.title, views: r.views, note: r.note })

async function emperor() {
  const about = "id i64, slug text, author i32, title text, views i32, note text null; unique slug; index author, slug", all = await Promise.all(Array.from({ length: MOST }, () => connect({ port: Number(process.env.EMPEROR_PORT), password: process.env.EMPERORDB_PASSWORD })))
  const posts = await Promise.all(all.map(db => db.table("posts", about))), authors = await Promise.all(all.map(db => db.table("authors", "id i64, posts i32")))
  for (let i = 0; i < POSTS; i += 500) await all[0].transaction(t => { for (const r of seed.slice(i, i + 500)) t.insert(posts[0], r) })
  await all[0].transaction(t => { for (let a = 0; a < AUTHORS; a++) t.insert(authors[0], { id: a + 1, posts: 0 }) })
  return {
    name: "EmperorDB",
    one: async (c, slug) => plain(await posts[c].first("slug", [slug])),
    list: async (c, author) => (await posts[c].list("author, slug", [author], { limit: 10 })).map(plain),
    insert: (c, r) => posts[c].insert(r),
    update: (c, id, views) => posts[c].update(id, { views }),
    // Both or none, and only if the number is still what was read, so that no other one gets lost.
    async both(c, r) { for (;;) { const a = await authors[c].get(r.author + 1); try { await all[c].transaction(t => { t.expect(authors[c], a.id, { posts: a.posts }); t.insert(posts[c], r); t.update(authors[c], a.id, { posts: a.posts + 1 }) }); return } catch (e) { if (e.name !== "ConflictError") throw e } } },
    state: async () => [await posts[0].count(), (await authors[0].list()).reduce((n, a) => n + a.posts, 0)],
    close: () => Promise.all(all.map(db => db.close())),
  }
}
async function sql(name) {
  const my = name === "MySQL", all = await Promise.all(Array.from({ length: MOST }, async () => { if (my) return mysql.createConnection({ host, port: Number(process.env.MYSQL_PORT), user: "root", database: "app" }); const c = new pg.Client({ host, port: Number(process.env.PG_PORT), user: "postgres", database: "postgres" }); await c.connect(); return c }))
  const run = my ? async (c, _, text, values) => (await all[c].execute(text, values))[0] : async (c, name, text, values) => (await all[c].query({ name, text: text.replace(/\?/g, (n => () => "$" + ++n)(0)), values })).rows, plainly = text => all[0].query(text)
  await plainly("CREATE TABLE posts (id BIGINT PRIMARY KEY, slug VARCHAR(255) NOT NULL UNIQUE, author INTEGER NOT NULL, title VARCHAR(255) NOT NULL, views INTEGER NOT NULL, note TEXT)")
  await plainly("CREATE INDEX by_author ON posts(author, slug)"); await plainly("CREATE TABLE authors (id BIGINT PRIMARY KEY, posts INTEGER NOT NULL)")
  const q = v => v === null ? "NULL" : typeof v === "number" ? v : `'${v}'`
  for (let i = 0; i < POSTS; i += 500) await plainly("INSERT INTO posts VALUES " + seed.slice(i, i + 500).map(r => `(${Object.values(r).map(q)})`))
  await plainly("INSERT INTO authors VALUES " + Array.from({ length: AUTHORS }, (_, a) => `(${a + 1}, 0)`)); await plainly(my ? "ANALYZE TABLE posts" : "ANALYZE posts")
  const add = (c, r) => run(c, "insert", "INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?)", Object.values(r))
  return {
    name,
    one: async (c, slug) => plain((await run(c, "one", "SELECT * FROM posts WHERE slug = ?", [slug]))[0]),
    list: async (c, author) => (await run(c, "list", "SELECT * FROM posts WHERE author = ? ORDER BY slug LIMIT 10", [author])).map(plain),
    insert: add,
    update: (c, id, views) => run(c, "update", "UPDATE posts SET views = ? WHERE id = ?", [views, id]),
    async both(c, r) { await all[c].query("BEGIN"); await add(c, r); await run(c, "more", "UPDATE authors SET posts = posts + 1 WHERE id = ?", [r.author + 1]); await all[c].query("COMMIT") },
    state: async () => [Number((await run(0, "count", "SELECT COUNT(*) AS n FROM posts", []))[0].n), Number((await run(0, "sum", "SELECT SUM(posts) AS n FROM authors", []))[0].n)],
    close: () => Promise.all(all.map(c => c.end())),
  }
}

const lists = Array.from({ length: AUTHORS }, (_, a) => seed.filter(r => r.author === a).slice(0, 10))
const databases = [await sql("MySQL"), await sql("Postgres"), await emperor()], next = new Map(databases.map(d => [d, { id: POSTS, both: 0 }]))
const fresh = d => { const id = ++next.get(d).id; return { id, slug: "z-" + id, author: id * 7919 % AUTHORS, title: "Article " + id, views: 0, note: null } }
const WORK = {
  "a row by its slug": async (d, c, i) => { const r = seed[i * 7919 % POSTS], got = await d.one(c, r.slug); if (got.id !== r.id || got.title !== r.title) throw new Error("another row") },
  "10 rows of an author": async (d, c, i) => { const a = i * 7919 % AUTHORS, got = await d.list(c, a); if (got.length !== 10 || got[9].id !== lists[a][9].id) throw new Error("other rows") },
  "insert a row": (d, c) => d.insert(c, fresh(d)),
  "change a row": (d, c, i) => d.update(c, 1 + i * 7919 % POSTS, i),
  "insert and count, as one": (d, c) => { next.get(d).both++; return d.both(c, fresh(d)) },
  "9 reads, 1 change": (d, c, i) => i % 10 === 9 ? d.update(c, 1 + i * 7919 % POSTS, i) : WORK["a row by its slug"](d, c, i),
}
async function time(work, d, clients) {
  let i = 0, on = true; const took = [], begun = performance.now(); setTimeout(() => { on = false }, ms)
  await Promise.all(Array.from({ length: clients }, async (_, c) => { while (on) { const t = performance.now(); await work(d, c, i++); took.push(performance.now() - t) } }))
  const all = performance.now() - begun; took.sort((a, b) => a - b); return { rate: took.length / all * 1000, p99: took[Math.ceil(took.length * 0.99) - 1] }
}
const middle = list => list.toSorted((a, b) => a - b)[list.length >> 1]
for (const d of databases) { assert.deepEqual(await d.one(0, seed[0].slug), seed[0]); assert.deepEqual(await d.list(0, 3), lists[3]) }
console.log("Requests per second (p99 in ms)\n\n| | Clients | " + databases.map(d => d.name).join(" | ") + " |\n|---|---|" + databases.map(() => "---|").join(""))
for (const [name, work] of Object.entries(WORK)) for (const clients of levels) {
  const got = databases.map(() => [])
  for (let r = -1; r < rounds; r++) for (let k = 0; k < databases.length; k++) { const x = (k + r + 1) % databases.length, one = await time(work, databases[x], clients); if (r >= 0) got[x].push(one) }
  console.log(`| ${name} | ${clients} | ` + got.map(g => `${Math.round(middle(g.map(x => x.rate))).toLocaleString("en")} (${middle(g.map(x => x.p99)).toFixed(1)})`).join(" | ") + " |")
}
for (const d of databases) { assert.deepEqual(await d.state(), [next.get(d).id, next.get(d).both], d.name + ": all that was confirmed is there"); await d.close() }
