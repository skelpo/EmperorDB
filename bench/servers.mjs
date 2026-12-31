// bench/servers.mjs [rounds] [ms] [clients,...] [programs]: EmperorDB's server beside MySQL and Postgres, each a process of its own on this machine,
// asked by so many Node.js programs, which share the clients: over the sockets of the machine, or with TLS=1 encrypted over TCP. With one program, Node.js is the limit of most reads. Every client has a connection of its own and one request at a time, with prepared statements in SQL.
// Every change is on the disk before its answer comes, in all three. bench/servers.sh starts them.
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import mysql from "mysql2/promise"
import pg from "pg"
import { connect } from "../js/client.mjs"

const rounds = Number(process.argv[2] ?? 3), ms = Number(process.argv[3] ?? 500), levels = (process.argv[4] ?? "1,10,100").split(",").map(Number), programs = Number(process.argv[5] ?? 1), me = Number(process.env.PROGRAM ?? -1), MOST = Math.ceil(Math.max(...levels) / programs)
const POSTS = 10000, AUTHORS = 200, host = "127.0.0.1"
const seed = Array.from({ length: POSTS }, (_, i) => ({ id: i + 1, slug: "post-" + String(i + 1).padStart(5, "0"), author: i % AUTHORS, title: "Article " + (i + 1), views: i * 7, note: i % 3 ? null : "An editor\u2019s note" }))
const TLS = Boolean(process.env.TLS)
const plain = r => ({ id: Number(r.id), slug: r.slug, author: r.author, title: r.title, views: r.views, note: r.note })

async function emperor() {
  const about = "id i64, slug text, author i32, title text, views i32, note text null; unique slug; index author, slug", all = await Promise.all(Array.from({ length: MOST }, () => connect(process.env.EMPEROR)))
  const posts = await Promise.all(all.map(db => db.table("posts", about))), authors = await Promise.all(all.map(db => db.table("authors", "id i64, posts i32")))
  if (me === 0) for (let i = 0; i < POSTS; i += 500) await all[0].transaction(t => { for (const r of seed.slice(i, i + 500)) t.insert(posts[0], r) })
  if (me === 0) await all[0].transaction(t => { for (let a = 0; a < AUTHORS; a++) t.insert(authors[0], { id: a + 1, posts: 0 }) })
  return {
    name: "EmperorDB",
    one: async (c, slug) => plain(await posts[c].first("slug", [slug])),
    list: async (c, author) => (await posts[c].list("author, slug", [author], { limit: 10 })).map(plain),
    insert: (c, r) => posts[c].insert(r),
    update: (c, id, views) => posts[c].update(id, { views }),
    both: (c, r) => all[c].transaction(t => { t.insert(posts[c], r); t.add(authors[c], r.author + 1, { posts: 1 }) }),
    state: async () => [await posts[0].count(), (await authors[0].list()).reduce((n, a) => n + a.posts, 0)],
    close: () => Promise.all(all.map(db => db.close())),
  }
}
async function sql(name) {
  const my = name === "MySQL", all = await Promise.all(Array.from({ length: MOST }, async () => { if (my) return mysql.createConnection({ ...(TLS ? { host, port: Number(process.env.MYSQL_PORT), ssl: { rejectUnauthorized: false, minVersion: "TLSv1.3" } } : { socketPath: process.env.DB + "/m.sock" }), user: "root", database: "app" }); const c = new pg.Client({ host: TLS ? host : process.env.DB, port: Number(process.env.PG_PORT), ssl: TLS && { rejectUnauthorized: false, minVersion: "TLSv1.3" }, user: "postgres", database: "postgres" }); await c.connect(); return c }))
  const run = my ? async (c, _, text, values) => (await all[c].execute(text, values))[0] : async (c, name, text, values) => (await all[c].query({ name, text: text.replace(/\?/g, (n => () => "$" + ++n)(0)), values })).rows, plainly = text => all[0].query(text)
  if (me === 0) {
  await plainly("CREATE TABLE posts (id BIGINT PRIMARY KEY, slug VARCHAR(255) NOT NULL UNIQUE, author INTEGER NOT NULL, title VARCHAR(255) NOT NULL, views INTEGER NOT NULL, note TEXT)")
  await plainly("CREATE INDEX by_author ON posts(author, slug)"); await plainly("CREATE TABLE authors (id BIGINT PRIMARY KEY, posts INTEGER NOT NULL)")
  const q = v => v === null ? "NULL" : typeof v === "number" ? v : `'${v}'`
  for (let i = 0; i < POSTS; i += 500) await plainly("INSERT INTO posts VALUES " + seed.slice(i, i + 500).map(r => `(${Object.values(r).map(q)})`))
  await plainly("INSERT INTO authors VALUES " + Array.from({ length: AUTHORS }, (_, a) => `(${a + 1}, 0)`)); await plainly(my ? "ANALYZE TABLE posts" : "ANALYZE posts")
  }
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
const NAMES = ["MySQL", "Postgres", "EmperorDB"], WORK = {
  "a row by its slug": async (d, c, i) => { const r = seed[i * 7919 % POSTS], got = await d.one(c, r.slug); if (got.id !== r.id || got.title !== r.title) throw new Error("another row") },
  "10 rows of an author": async (d, c, i) => { const a = i * 7919 % AUTHORS, got = await d.list(c, a); if (got.length !== 10 || got[9].id !== lists[a][9].id) throw new Error("other rows") },
  "insert a row": (d, c) => d.insert(c, fresh(d)),
  "change a row": (d, c, i) => d.update(c, 1 + i * 7919 % POSTS, i),
  "insert and count, as one": (d, c) => { d.both1++; return d.both(c, fresh(d)) },
  "9 reads, 1 change": (d, c, i) => i % 10 === 9 ? d.update(c, 1 + i * 7919 % POSTS, i) : WORK["a row by its slug"](d, c, i),
}
/** New rows of this program: no other one uses these numbers. */
const fresh = d => { const id = POSTS + 1 + me * 10_000_000 + d.made++; return { id, slug: "z-" + id, author: id * 7919 % AUTHORS, title: "Article " + id, views: 0, note: null } }

if (me >= 0) { // one of the programs that ask
  const databases = [await sql("MySQL"), await sql("Postgres"), await emperor()]
  for (const d of databases) { d.made = 0; d.both1 = 0 }
  process.on("message", async ({ check, end, name, which, clients }) => {
    if (end) { for (const d of databases) await d.close(); process.disconnect(); return }
    if (check) { const out = []; for (const d of databases) { assert.deepEqual(await d.one(0, seed[0].slug).then(r => r.title), seed[0].title); out.push({ state: await d.state(), made: d.made, both: d.both1 }) } process.send(out); return }
    let i = me * 1_000_003, on = true; const took = [], begun = performance.now(), d = databases[which]; setTimeout(() => { on = false }, ms)
    await Promise.all(Array.from({ length: clients }, async (_, c) => { while (on) { const t = performance.now(); await WORK[name](d, c, i++); took.push(performance.now() - t) } }))
    process.send({ rate: took.length / (performance.now() - begun) * 1000, took: took.sort((a, b) => a - b).filter((_, k) => k >= Math.floor(took.length * 0.98)), all: took.length })
  })
  process.send("ready")
} else {
  const all = []
  for (let k = 0; k < programs; k++) { const p = fork(process.argv[1], process.argv.slice(2), { env: { ...process.env, PROGRAM: String(k) } }); p.on("exit", code => { if (code !== 0) { console.log("a program has failed"); process.exit(1) } }); await once(p, "message"); all.push(p) }
  const ask = (p, m) => { const answer = once(p, "message").then(([a]) => a); p.send(m); return answer }
  const time = async (name, which, clients) => {
    const share = all.map((_, k) => Math.floor(clients / programs) + (k < clients % programs ? 1 : 0)), got = await Promise.all(all.map((p, k) => share[k] === 0 ? { rate: 0, took: [], all: 0 } : ask(p, { name, which, clients: share[k] })))
    const slow = got.flatMap(g => g.took).sort((a, b) => b - a), count = got.reduce((n, g) => n + g.all, 0); return { rate: got.reduce((n, g) => n + g.rate, 0), p99: slow[Math.floor(count * 0.01)] ?? slow[0] }
  }
  const middle = list => list.toSorted((a, b) => a - b)[list.length >> 1]
  console.log(`Requests per second (p99 in ms), ${programs} program${programs > 1 ? "s" : ""} asking, ${TLS ? "TLS 1.3 over TCP on one machine" : "sockets of this machine"}\n\n| | Clients | ${NAMES.join(" | ")} |\n|---|---|${NAMES.map(() => "---|").join("")}`)
  for (const name of Object.keys(WORK)) for (const clients of levels) {
    const got = NAMES.map(() => [])
    for (let r = -1; r < rounds; r++) for (let k = 0; k < 3; k++) { const x = (k + r + 1) % 3, one = await time(name, x, clients); if (r >= 0) got[x].push(one) }
    console.log(`| ${name} | ${clients} | ` + got.map(g => `${Math.round(middle(g.map(x => x.rate))).toLocaleString("en")} (${middle(g.map(x => x.p99)).toFixed(1)})`).join(" | ") + " |")
  }
  const ends = []; for (const p of all) ends.push(await ask(p, { check: true }))
  NAMES.forEach((name, x) => assert.deepEqual(ends[0][x].state, [POSTS + ends.reduce((n, e) => n + e[x].made, 0), ends.reduce((n, e) => n + e[x].both, 0)], name + ": all that was confirmed is there"))
  for (const p of all) p.send({ end: true })
}
