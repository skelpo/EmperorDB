// load.ts <groups> <mix> <connections> <seconds> <port>: requests per second and how long they take. Each connection sends its
// next request when the last is answered. Mixes: read; mixed (5 % saves); editor (50 % saves); saves.
import { Agent, request } from "node:http"
import { fieldsOf, idOf, isDraft, LOCALES, Random, slugOf, tokenOf, typeOf, TYPES } from "./seed.ts"

const [g, mix, c, s, port] = process.argv.slice(2), groups = Number(g), connections = Number(c), seconds = Number(s)
const saves = { read: 0, mixed: 5, editor: 50, saves: 100 }[mix]
if (saves === undefined) throw new Error("read, mixed, editor or saves")
const agent = new Agent({ keepAlive: true, maxSockets: connections }), WARM = 2000, FIRST = Number(process.env.FIRST ?? 0) // so that several of these do not ask for the same
const bodies = Array.from({ length: 200 }, (_, i) => { const r = new Random(i + 1); return JSON.stringify({ title: "Saved " + i, fields: JSON.parse(fieldsOf(r, 2000 + r.below(18_000))) as unknown }) })
const times: Record<string, number[]> = {}
let failed = 0, bytes = 0

function ask(method: string, path: string, user: number, body: string): Promise<number> {
  return new Promise((done, fail) => {
    const headers: Record<string, string | number> = user > 0 ? { Cookie: `skelpoSession=${tokenOf(user)}` } : {}
    if (body !== "") headers["Content-Length"] = Buffer.byteLength(body)
    const q = request({ port, host: "127.0.0.1", method, path, agent, headers }, res => {
      res.on("data", (b: Buffer) => { bytes += b.length })
      res.on("end", () => done(res.statusCode ?? 0))
    })
    q.on("error", fail)
    q.end(body)
  })
}
const start = performance.now(), from = start + WARM, to = from + seconds * 1000
async function connection(n: number): Promise<void> {
  const r = new Random(1000 + FIRST + n)
  while (performance.now() < to) {
    let group = 1 + r.below(groups)
    while (isDraft(group)) group = 1 + r.below(groups)
    const l = r.below(3), type = TYPES[typeOf(group)], what = r.below(100), user = 2 + r.below(11)
    let kind: string, method = "GET", path: string, as = 0, body = ""
    if (r.below(100) < saves!) {
      as = user
      if (what < 90) { kind = "save"; method = "PATCH"; path = `/api/v1/content/by-id/${idOf(group, l)}`; body = bodies[r.below(bodies.length)] }
      else { kind = "publish"; method = "POST"; path = `/api/v1/content/by-id/${idOf(group, l)}/publish` }
    } else if (what < 60) { kind = "page"; path = `/api/v1/content/by-slug/${type}/${slugOf(group)}?locale=${LOCALES[l]}&include=relations` }
    else if (what < 80) { kind = "menu"; path = `/api/v1/menus/main?locale=${LOCALES[l]}` }
    else if (what < 95) { kind = "list"; path = `/api/v1/content?type=${type}&sort=-publishedAt&locale=${LOCALES[l]}` }
    else { kind = "drafts"; as = user; path = `/api/v1/content?type=${type}&status=draft&locale=${LOCALES[l]}&authorId=${user}` }
    const t = performance.now(), status = await ask(method, path, as, body), end = performance.now()
    if (status !== 200 && !(status === 409 && method !== "GET")) failed++
    if (t >= from && end <= to) (times[kind] ??= []).push(end - t)
  }
}
await Promise.all(Array.from({ length: connections }, (_, n) => connection(n)))
const at = (a: number[], q: number): string => a[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(2).padStart(8)
const all = Object.values(times).flat()
console.log(`${mix}, ${connections} connections: ${Math.round(all.length / seconds)} requests/s, ${failed} failed`)
for (const [kind, a] of [["all", all] as [string, number[]], ...Object.entries(times).sort()]) { a.sort((x, y) => x - y); console.log(`  ${kind.padEnd(8)}${String(a.length).padStart(8)}  p50${at(a, 0.5)}  p99${at(a, 0.99)} ms`) }
agent.destroy()
