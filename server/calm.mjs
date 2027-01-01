// server/calm.mjs <server program> <empty folder> [rounds] [seconds of load] [seconds of silence, …] [clients] [minutes of silence at the end]: load and silence in turns on an
// amount of data that stays the same. It shows how long requests take under load, how long the first ones take after a silence, and the memory
// of each process after both: it must not grow from round to round,
// which is checked from 5 rounds on.
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { createServer } from "node:net"
import { resolve } from "node:path"
import { connect } from "../js/client.mjs"

const program = resolve(process.argv[2]), folder = process.argv[3], rounds = Number(process.argv[4] ?? 3), load = Number(process.argv[5] ?? 10), silences = (process.argv[6] ?? "1,10").split(",").map(Number), CLIENTS = Number(process.argv[7] ?? 20), ROWS = 20000
mkdirSync(folder, { recursive: true }); process.chdir(folder)
const sleep = ms => new Promise(done => setTimeout(done, ms))
const port = await new Promise(done => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)) }) })
const made = spawnSync(program, ["db", "add", "calm", "--manage", "--host", "127.0.0.1", "--port", String(port)], { encoding: "utf8" })
if (made.status !== 0) throw new Error(made.stderr)
const way = made.stdout.trim(), server = spawn(program, ["db", "--memory", "64", "--port", String(port), "--host", "127.0.0.1"], { stdio: ["ignore", "pipe", "inherit"] })
let over = false
process.on("exit", () => server.kill("SIGKILL")); process.on("SIGTERM", () => process.exit(1)); process.on("SIGALRM", () => process.exit(1))
server.on("exit", code => { if (!over) { console.log(`FAILED the server ended by itself: ${code}`); process.exit(1) } })
await new Promise(done => { let said = ""; server.stdout.on("data", b => { said += b; if (/^ready on/m.test(said)) done() }) })
const ended = [], GROWTH = 10 // MB
const memory = () => execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map(l => l.trim().split(/\s+/).map(Number)).filter(([pid, parent]) => pid === server.pid || parent === server.pid).sort((a, b) => a[0] - b[0]).map(r => Math.round(r[2] / 1024)).join(" + ")
const line = list => { list.sort((a, b) => a - b); const at = q => list[Math.min(list.length - 1, Math.floor(list.length * q))].toFixed(2); return `half ${at(0.5)}, 99 % ${at(0.99)}, 99.9 % ${at(0.999)}, longest ${at(1)} ms (${list.length})` }
const clients = await Promise.all(Array.from({ length: CLIENTS }, () => connect(way))), ABOUT = "id i64, slug text, views i32, body text; unique slug; index views desc, slug"
const tables = await Promise.all(clients.map(c => c.table("posts", ABOUT)))
for (let i = 0; i < ROWS; i += 500) await clients[0].transaction(t => { for (let k = i; k < i + 500; k++) t.insert(tables[0], { slug: "s" + k, views: k % 100, body: "b".repeat(k % 700) }) })
console.log(`start: ${memory()} MB`)
for (let round = 1; round <= rounds; round++) {
  const until = performance.now() + load * 1000, reads = [], writes = []
  await Promise.all(tables.map(async (p, c) => {
    for (let n = c; performance.now() < until; n++) {
      const k = (n * 7919) % ROWS, change = n % 10 === 0, t = performance.now()
      if (change) await p.update(k + 1, { views: n % 100 }); else if (n % 10 === 5) { if ((await p.list("views desc, slug", [n % 100], { limit: 20 })).length === 0 && ROWS === 0) return } else if ((await p.first("slug", ["s" + k]))?.id !== BigInt(k + 1)) throw new Error("a wrong row");
      (change ? writes : reads).push(performance.now() - t)
    }
  }))
  const full = memory(); let said = ""
  for (const s of silences) { await sleep(s * 1000); const first = []; for (let i = 0; i < 20; i++) { const t = performance.now(); await tables[i % CLIENTS].get(1 + i); first.push(performance.now() - t) } said += `; after ${s} s: first ${first[0].toFixed(2)}, longest ${Math.max(...first).toFixed(2)}` }
  const empty = memory(); ended.push(empty.split(" + ").map(Number))
  console.log(`round ${round}, ${Math.round(performance.now() / 60000)} min: reads ${line(reads)}; changes ${line(writes)}${said}; memory ${full} MB, after the silence ${empty} MB`)
}
if (process.argv[8]) { await sleep(Number(process.argv[8]) * 60000); console.log(`after ${process.argv[8]} more minutes of silence: ${memory()} MB`) }
await Promise.all(clients.map(c => c.close())); over = true
await new Promise(done => { server.on("exit", code => { if (code !== 0) console.log(`FAILED the end: ${code}`); done() }); server.kill("SIGTERM") })
// Memory comes and goes, so the least that each process had counts: of the first half of the rounds, without round 1, which still fills the
// memory for pages, and of the second half.
const half = Math.ceil((ended.length + 1) / 2), least = list => list[0].map((_, p) => Math.min(...list.map(m => m[p])))
const before = ended.length < 5 ? [] : least(ended.slice(1, half)), after = ended.length < 5 ? [] : least(ended.slice(half)), grown = Math.max(0, ...after.map((m, p) => m - before[p]))
if (grown > GROWTH) console.log(`FAILED the memory of a process grew by ${grown} MB: ${before.join(" + ")}, then ${after.join(" + ")}`)
console.log("calm: done"); process.exit(grown > GROWTH ? 1 : 0)
