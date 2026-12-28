// kill.ts <rounds> <program> <arguments>...: starts that server, saves over many connections, kills it in the middle (only the
// process started here) and starts it again: every save that was answered must be there, and no page may be half of one.
import { type ChildProcess, spawn } from "node:child_process"
import { Agent, request } from "node:http"
import { idOf, Random, slugOf, tokenOf, typeOf, TYPES } from "./seed.ts"

const [rounds, program, ...rest] = process.argv.slice(2), port = Number(rest.at(-1)), r = new Random(Number(process.env.SEED ?? 5)), GROUPS = 40
interface Row { revision: number; title: string; fields: { body?: string } }
const known = new Map<number, { revision: number; title: string }>() // the last save of a page that was answered
let confirmed = 0, reported = 0, faults = 0, serial = 0

function start(): Promise<ChildProcess> {
  return new Promise((done, fail) => {
    const child = spawn(program, rest, { stdio: ["ignore", "pipe", "inherit"] })
    child.stdout.on("data", (b: Buffer) => { if (b.toString().includes("ready")) done(child) })
    child.on("exit", code => { if (code !== null) fail(new Error(`the server ended with ${code}`)) })
  })
}
function ask(agent: Agent, method: string, path: string, body: string): Promise<{ status: number; data: Row } | null> {
  return new Promise(done => {
    const headers: Record<string, string | number> = { Cookie: `skelpoSession=${tokenOf(1)}` }
    if (body !== "") headers["Content-Length"] = Buffer.byteLength(body)
    const q = request({ port, host: "127.0.0.1", agent, method, path, headers }, res => {
      const parts: Buffer[] = []
      res.on("data", (b: Buffer) => parts.push(b))
      res.on("error", () => done(null))
      res.on("end", () => { if (!res.complete) done(null); else done({ status: res.statusCode ?? 0, data: (JSON.parse(Buffer.concat(parts).toString()) as { data: Row }).data }) })
    })
    q.on("error", () => done(null))
    q.end(body)
  })
}
for (let round = 0; round < Number(rounds); round++) {
  const child = await start(), agent = new Agent({ keepAlive: true, maxSockets: 32 })
  for (let g = 1; g <= GROUPS; g++) {
    const id = idOf(g, 0), k = known.get(id), got = await ask(agent, "GET", `/api/v1/content/by-slug/${TYPES[typeOf(g)]}/${slugOf(g)}`, "")
    if (got === null || got.status !== 200) { faults++; console.log(`round ${round}: page ${id} gives ${got?.status}`); continue }
    const { revision, title, fields } = got.data
    if (k !== undefined && (revision < k.revision || (revision === k.revision && title !== k.title))) { faults++; console.log(`LOST round ${round}: page ${id} has revision ${revision} "${title}", answered was ${k.revision} "${k.title}"`) }
    if (title.startsWith("save ") && !fields.body?.startsWith(title + ".")) { faults++; console.log(`HALF round ${round}: page ${id} "${title}"`) }
  }
  let going = true
  const work = Array.from({ length: 32 }, async () => {
    while (going) {
      const id = idOf(1 + r.below(GROUPS), 0), title = `save ${++serial}`
      const got = await ask(agent, "PATCH", `/api/v1/content/by-id/${id}`, JSON.stringify({ title, fields: { body: title + "." + "x".repeat(r.below(20_000)) } }))
      if (got === null) return
      if (got.status === 200) { confirmed++; const k = known.get(id); if (k === undefined || got.data.revision > k.revision) known.set(id, { revision: got.data.revision, title }) }
      else if (got.status !== 409) { faults++; if (++reported < 5) console.log("a save gives " + got.status) }
    }
  })
  await new Promise(done => setTimeout(done, 50 + r.below(400)))
  child.removeAllListeners("exit")
  const ended = new Promise(done => child.on("exit", done))
  child.kill("SIGKILL")
  going = false
  await ended
  await Promise.all(work)
  agent.destroy()
}
console.log(`kill: ${rounds} kills, ${confirmed} answered saves, ${faults} faults`)
process.exit(faults > 0 ? 1 : 0)
