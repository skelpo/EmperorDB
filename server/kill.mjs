// server/kill.mjs <server program> <empty folder> <kills> <lanes>: clients write and read over the network while the server is killed,
// again and again on the same files. What a client was told, and what it has read, must be there afterwards; a transaction is there
// as a whole or not at all. It only ever kills servers that it has started itself.
import { spawn } from "node:child_process"
import { mkdirSync } from "node:fs"
import { createServer } from "node:net"
import { connect } from "../js/client.mjs"

const [program, folder, kills, lanes] = [process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5])], CLIENTS = 6, AT_ONCE = 5
let failed = false, told = 0, seen = 0, lives = 0
const fail = what => { if (!failed) console.log("FAILED " + what); failed = true }
const freePort = () => new Promise(done => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)) }) })

async function lane(l) {
  const where = `${folder}/k${l}`, sure = new Array(CLIENTS).fill(0) // the highest number of each client that must be there
  let next = new Array(CLIENTS).fill(1)
  for (let life = 0; life < Math.ceil(kills / lanes) && !failed; life++) {
    const port = await freePort(), p = spawn(program, [where, "--port", String(port), "--memory", "8"], { env: { ...process.env, EMPERORDB_PASSWORD: "x" }, stdio: ["ignore", "pipe", "inherit"] })
    const gone = new Promise(done => p.on("exit", (code, signal) => { if (signal !== "SIGKILL") fail(`lane ${l}, life ${life}: the server ended by itself with ${code ?? signal}`); done() }))
    if (Math.random() < 0.15) { setTimeout(() => p.kill("SIGKILL"), Math.random() * 40); await gone; continue } // most of these while it repairs
    const ready = await Promise.race([new Promise(done => p.stdout.on("data", () => done(true))), gone.then(() => false)])
    if (!ready) break
    const about = "id i64, client i32, k i32, pad text; unique client, k", db = await connect({ port, password: "x" }), rows = await db.table("rows", about), counts = await db.table("counts", "id i64, k i32")
    for (let c = 0; c < CLIENTS; c++) {
      const all = (await rows.list("client, k", [c])).map(r => r.k), count = (await counts.get(c + 1))?.k ?? 0
      if (all.some((k, i) => k !== i + 1)) fail(`lane ${l}, life ${life}: the rows of client ${c} have a hole`)
      if (all.length < sure[c]) fail(`lane ${l}, life ${life}: client ${c} had ${sure[c]} rows for sure, and there are ${all.length}`)
      if (count !== all.length) fail(`lane ${l}, life ${life}: ${all.length} rows of client ${c} and a count of ${count}: half a transaction`)
      sure[c] = all.length; next[c] = all.length + 1
    }
    let on = true
    const work = Array.from({ length: CLIENTS }, async (_, c) => {
      try {
        const mine = await connect({ port, password: "x" }), r = await mine.table("rows", about), n = await mine.table("counts", "id i64, k i32"), one = async () => {
          while (on) {
            const k = next[c]++
            await mine.transaction(t => { t.insert(r, { client: c, k, pad: "x".repeat(k * 37 % 900) }); if (k === 1) t.insert(n, { id: c + 1, k }); else t.update(n, c + 1, { k }) })
            if (k > sure[c]) sure[c] = k
            told++
          }
        }
        await Promise.all(Array.from({ length: AT_ONCE }, one))
      } catch (e) { if (on && e.name !== "ConnectionError") fail(`lane ${l}: ${e}`) }
    })
    const look = (async () => { // what somebody has read is as sure as what somebody was told
      try { while (on) for (let c = 0; c < CLIENTS; c++) { const k = (await counts.get(c + 1))?.k ?? 0; if (k > sure[c]) { sure[c] = k; seen++ } } } catch (e) { if (on && e.name !== "ConnectionError") fail(`lane ${l}: ${e}`) }
    })()
    await new Promise(done => setTimeout(done, 10 + Math.random() * 120)); p.kill("SIGKILL"); await gone; on = false; lives++
    await Promise.all([...work, look]); await db.close()
  }
}
mkdirSync(folder, { recursive: true })
await Promise.all(Array.from({ length: lanes }, (_, l) => lane(l)))
console.log(`kill: ${lives} kills while clients worked, ${told} confirmed transactions, ${seen} times somebody read a newer one first${failed ? ", FAILED" : ", none lost"}`)
process.exit(failed ? 1 : 0)
