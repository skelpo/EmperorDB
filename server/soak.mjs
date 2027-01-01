// server/soak.mjs <server program> <empty folder> [seconds] [clients] [socket]: a long run through the gate, or over the socket. Every client
// knows what its rows and values must be and compares every answer; clients leave and come back all the time. It shows the memory of each
// process as time goes on, and how long a small request takes meanwhile and after a rest. At the end all data is compared again, also after a restart.
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync } from "node:fs"
import { createServer } from "node:net"
import { resolve } from "node:path"
import { connect } from "../js/client.mjs"

const program = resolve(process.argv[2]), folder = process.argv[3], seconds = Number(process.argv[4] ?? 30), CLIENTS = Number(process.argv[5] ?? 40), LOCAL = process.argv[6] === "socket"
mkdirSync(folder, { recursive: true }); process.chdir(folder)
const sleep = ms => new Promise(done => setTimeout(done, ms)), show = v => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x + "n" : x)
let failed = 0, server = null, lost = false, told = "" // what the server has written
const fail = what => { if (failed++ < 10) console.log("FAILED " + what.slice(0, 400)) }
process.on("exit", () => server?.kill("SIGKILL")); process.on("SIGTERM", () => process.exit(1)); process.on("SIGALRM", () => process.exit(1))
const port = await new Promise(done => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)) }) })
const net = LOCAL ? [] : ["--port", String(port), "--host", "127.0.0.1"]
let way = "db"
if (!LOCAL) { const r = spawnSync(program, ["db", "add", "soak", "--manage", "--host", "127.0.0.1", "--port", String(port)], { encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); way = r.stdout.trim() }
function start() {
  return new Promise((done, no) => {
    let said = ""; const p = server = spawn(program, ["db", "--memory", "64", ...net]), hear = b => { said += b; told = said; if (/^ready on/m.test(said)) done() }
    p.stdout.on("data", hear); p.stderr.on("data", hear); p.on("exit", (code, signal) => { if (server === p) { lost = true; fail(`the server ended by itself: ${code ?? signal}, ${said}`) } no(new Error(said)) })
  })
}
const stop = () => { const p = server; server = null; return new Promise(done => { p.on("close", code => { if (code !== 0) fail(`the end: ${code}`); for (const l of told.split("\n")) if (/^\[|panic|FATAL/.test(l)) console.log(l); done() }); p.kill("SIGTERM") }) }
/** The memory of the first process and of its children, in MB. */
const memory = () => {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map(l => l.trim().split(/\s+/).map(Number)), me = server.pid
  return rows.filter(([pid, parent]) => pid === me || parent === me).sort((a, b) => a[0] - b[0]).map(r => Math.round(r[2] / 1024))
}
const ABOUT = "id i64, who i32, k i32, name text, note text null, n i64, raw bytes null; unique who, k; index who, n desc", SIGNS = ["a", "ß", "€", "𝄞", "line\n", "\u0000", "Zürich "]
const begun = performance.now(), until = begun + seconds * 1000
let asked = 0, visits = 0

async function client(who) {
  let seed = who * 7919 + 1
  const any = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }, text = n => { let s = ""; for (let i = any(n); i > 0; i--) s += SIGNS[any(SIGNS.length)]; return s }
  const mine = new Map(), values = new Map(); let k = 0
  const same = (got, want, what) => { asked++; const a = show(got), b = show(want); if (a !== b) fail(`client ${who}, ${what}: ${a.slice(0, 150)}, not ${b.slice(0, 150)}`) }
  const check = async (rows, things) => {
    same((await rows.list("who, k", [who])).map(r => ({ ...r, raw: r.raw && hash(r.raw) })), [...mine.values()].map(r => ({ ...r, raw: r.raw && hash(r.raw) })), "all rows")
    for (const [key, h] of values) same(hash(await things.get(key)), h, `value ${key}`)
  }
  while (performance.now() < until && !lost) {
    visits++
    const db = await connect(way), rows = await db.table("rows", ABOUT), things = await db.bucket("things")
    const one = async () => {
      const ids = [...mine.keys()], id = ids[any(ids.length || 1)]
      switch (ids.length < 5 ? 0 : any(9)) {
        case 0: case 1: { const r = { who, k: k++, name: text(40), note: any(3) ? text(300) : null, n: BigInt(any(1e6)), raw: any(4) ? null : new Uint8Array(any(5000)).fill(any(256)) }; const at = await rows.insert(r); mine.set(at, { id: at, ...r }); asked++; break }
        case 2: case 3: same(await rows.get(id), mine.get(id), "get"); break
        case 4: { const change = { note: text(400), n: BigInt(any(1e6)) }; same(await rows.update(id, change), true, "update"); Object.assign(mine.get(id), change); break }
        case 5: if (ids.length > 60) { same(await rows.delete(id), true, "delete"); mine.delete(id) } break
        case 6: { const got = await rows.find({ where: { who, n: { ">=": 500000 } }, order: "n desc", fields: ["id", "n", "name"] }); same([...got].map(r => r.id).sort(), [...mine.values()].filter(r => r.n >= 500000n).map(r => r.id).sort(), "find"); for (const r of got) same(r.name, mine.get(r.id).name, "a name found"); break }
        case 7: { const key = `${who}-${any(6)}`, v = new Uint8Array(any(20) ? any(3000) : 300000 + any(900000)).map((_, i) => i * 31 + who >> 2); await things.put(key, v); values.set(key, hash(v)); same(hash(await things.get(key)), values.get(key), "a value"); break }
        case 8: { const a = ids[0], b = ids[1]; await db.transaction(t => { t.add(rows, a, { n: 5n }); t.update(rows, b, { name: "both" + k }) }); mine.get(a).n += 5n; mine.get(b).name = "both" + k; same([await rows.get(a), await rows.get(b)], [mine.get(a), mine.get(b)], "a transaction"); break }
      }
    }
    for (let i = 20 + any(150); i > 0 && performance.now() < until && !lost; i--) await one()
    if (any(4) === 0) await check(rows, things)
    await db.close()
  }
  return check
}
const hash = b => b === null ? null : createHash("sha256").update(b).digest("hex")
const line = (name, list) => { list.sort((a, b) => a - b); const at = q => list[Math.min(list.length - 1, Math.floor(list.length * q))].toFixed(1); console.log(`${name}: half under ${at(0.5)} ms, 99 % under ${at(0.99)}, longest ${at(1)} (${list.length} times)`) }

await start()
const probe = await connect(way), small = await probe.bucket("probe"), times = []; await small.put("x", "y")
let on = true
const look = (async () => { while (on && !lost) { const t = performance.now(); await small.get("x"); times.push(performance.now() - t); await sleep(5) } })()
const watch = (async () => { for (let i = 0; i <= 10 && !lost; i++) { await sleep(Math.max(0, begun + i * seconds * 100 - performance.now())); if (on) console.log(`${Math.round((performance.now() - begun) / 1000)} s: ${memory().join(" + ")} MB, ${asked} answers compared`) } })()
const work = await Promise.allSettled(Array.from({ length: CLIENTS }, (_, i) => client(i)))
for (const w of work) if (w.status === "rejected") fail(`a client ended: ${w.reason.stack}`)
on = false; if (!lost) await Promise.all([look, watch])
if (!lost) {
  line("a small request meanwhile", times)
  const rest = []; for (let i = 0; i < 8; i++) { await sleep(1500); for (let j = 0; j < 20; j++) { const t = performance.now(); await small.get("x"); rest.push(performance.now() - t) } }
  line("after a rest", rest); console.log(`after the rest: ${memory().join(" + ")} MB`)
  for (const again of [false, true]) {
    if (again) { await probe.close(); await stop(); await start() }
    const db = await connect(way), rows = await db.table("rows", ABOUT), things = await db.bucket("things")
    for (const w of work) if (w.status === "fulfilled") await w.value(rows, things)
    await db.close()
  }
  await stop()
}
console.log(`soak${LOCAL ? "" : " over the network"}: ${asked} answers compared, ${visits} visits of ${CLIENTS} clients in ${seconds} s, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
