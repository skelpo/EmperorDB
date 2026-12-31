// The same app, one active data source at a time. Include embedded reads in the
// same run so the cost of the extra hop is visible at each concurrency.
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { cpus, tmpdir, loadavg } from "node:os"
import { join } from "node:path"
import { open } from "emperordb"
import { sequelizeTable, typeormTable } from "emperordb-plugins"
import { Sequelize } from "sequelize"
import { Post, definePost } from "../posts.mjs"
import { native, post, rows, serve } from "../workload.mjs"
import { emperorClient, sqlClient } from "./clients.mjs"
import { time } from "./timing.mjs"

const rounds = Number(process.argv[2] ?? 5), count = Number(process.argv[3] ?? 1000)
const levels = (process.argv[4] ?? "1,10").split(",").map(Number)
const ports = ["MYSQL_PORT", "PG_PORT"].map(key => Number(process.env[key]))
for (const n of ports) assert(Number.isInteger(n) && n > 0 && n <= 65535, "Run bench:servers or supply SQL ports")
for (const n of [rounds, count, ...levels]) assert(Number.isSafeInteger(n) && n > 0, "use positive integers")
assert(Math.max(...levels) <= count, "use at least one operation per concurrent client")

function median(values) {
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[Math.floor((rounds - 1) / 2)] + sorted[Math.floor(rounds / 2)]) / 2
}

async function measure(label, runs, concurrency) {
  const samples = runs.map(() => [])
  for (let round = -1; round < rounds; round++) {
    for (let step = 0; step < runs.length; step++) {
      const index = (round + 1 + step) % runs.length
      const result = await runs[index](round < 0 ? Math.min(count, Math.max(200, concurrency)) : count, concurrency)
      if (round >= 0) samples[index].push(result)
    }
  }
  const ms = samples.map(s => median(s.map(v => v.ms)))
  const cells = samples.map((s, i) => {
    const p99 = median(s.map(v => v.p99))
    return [ms[i].toFixed(2), Math.round(count * 1000 / ms[i]), p99.toFixed(2)].join(" / ")
  })
  const savings = ms.slice(0, 2).map(total => (100 * (1 - ms[2] / total)).toFixed(1) + "%")
  console.log(`| ${label} | ${concurrency} | ${cells.join(" | ")} | ${savings.join(" | ")} |`)
}

async function compare(mode, db, posts, load, model) {
  await using resources = new AsyncDisposableStack()
  const clients = []
  for (const [dialect, port] of [["mysql", ports[0]], ["postgres", ports[1]]]) {
    const client = await sqlClient(dialect, port, mode)
    resources.defer(() => client.close())
    clients.push(client)
  }
  const emperor = await emperorClient(process.env.EMPEROR_URL, model)
  resources.defer(() => emperor.close())
  const embedded = native(posts)
  clients.push(emperor, embedded)
  const framework = mode === "Sequelize" ? "Fastify" : "Express"
  const servers = []
  for (const client of clients) {
    const store = client === embedded ? { db, tables: () => ({ posts }) } : client.store
    const server = await serve(framework, store, client.one)
    resources.defer(server.close)
    servers.push(server)
  }
  for (const level of levels) {
    for (const op of ["one", "list"]) {
      const runs = clients.map(client => {
        const read = op === "one" ? async key => post(await client.one(key)) : async key => (await client.list(key)).map(post)
        return (n, c) => time(read, op, n, c)
      })
      await measure(mode + (op === "one" ? " slug" : " list 10"), runs, level)
    }
    await measure(framework + " / " + mode, servers.map(({ url }) => async (count, concurrency) => {
      const reply = once(load, "message", { signal: AbortSignal.timeout(120000) })
      load.send({ url, count, concurrency })
      const [stats] = await reply
      if (stats.error) throw new Error(stats.error)
      return stats
    }), level)
  }
}

console.log(`${process.version}, ${cpus()[0].model}, pid ${process.pid}, ${rows.length} rows, ${rounds} rounds of ${count}, max pool 10`)
console.log("Median elapsed ms / operations per second / p99 ms. Savings use EmperorDB TLS.")
console.log("| Workload | Clients | MySQL | PostgreSQL | EmperorDB TLS | Embedded | vs MySQL | vs PostgreSQL |")
console.log("|---|---|---|---|---|---|---|---|")
const root = mkdtempSync(join(tmpdir(), "emperor-reference-"))
console.error("1-minute system load at start", loadavg()[0].toFixed(1), "on", cpus().length, "logical CPUs")
const load = fork(new URL("./load.mjs", import.meta.url))
try {
  using db = open(join(root, "store"), { memory: 64 })
  const posts = typeormTable(db, Post)
  for (const row of rows) {
    posts.insert(row)
    if (row.id % 1000 === 0) db.commit()
  }
  await compare("Prepared", db, posts, load)
  await compare("TypeORM", db, posts, load)
  posts.close()
  const sql = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false })
  const model = definePost(sql)
  try { await compare("Sequelize", db, sequelizeTable(db, model), load, model) }
  finally { await sql.close() }
} finally {
  console.error("1-minute system load at end", loadavg()[0].toFixed(1))
  load.kill()
  rmSync(root, { recursive: true, force: true })
}
