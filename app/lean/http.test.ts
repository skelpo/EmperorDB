// http.test.ts <port>: what a browser never does, against a running lean server: requests in small pieces, several at once,
// broken ones, bodies in chunks, slow readers, connections that are cut, and more of them than there is room for.
import { connect, type Socket } from "node:net"
import { idOf, tokenOf } from "../seed.ts"

const port = Number(process.argv[2]), pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))
let checks = 0, failed = 0
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; console.log("FAILED", what) } }
interface Got { status: number; headers: string; body: string }
/** All answers on one connection until it ends, or `most` of them, or nothing comes for a while. */
async function talk(pieces: (string | Buffer)[], most: number, wait = 0, headOnly = false): Promise<{ all: Got[]; ended: boolean }> {
  const s = connect(port, "127.0.0.1"), all: Got[] = []
  let b = Buffer.alloc(0), ended = false, last = Date.now()
  s.setNoDelay(true)
  s.on("data", (x: Buffer) => { b = Buffer.concat([b, x]); last = Date.now() }).on("end", () => { ended = true }).on("close", () => { ended = true }).on("error", () => { ended = true })
  const read = (): void => {
    for (;;) {
      const end = b.indexOf("\r\n\r\n")
      if (end < 0) return
      const headers = b.toString("latin1", 0, end), status = Number(headers.slice(9, 12)), n = status === 100 || headOnly ? 0 : Number(/content-length: (\d+)/.exec(headers)?.[1] ?? 0)
      if (b.length < end + 4 + n) return
      all.push({ status, headers, body: b.toString("utf8", end + 4, end + 4 + n) })
      b = b.subarray(end + 4 + n)
    }
  }
  for (const p of pieces) { if (ended) break; s.write(p); if (wait >= 0) await pause(wait) }
  while (all.length < most && !ended && Date.now() - last < 3000) { read(); await pause(1) }
  await pause(3)
  read()
  s.destroy()
  return { all, ended }
}
const H = "Host: a\r\n", menu = `GET /api/v1/menus/main?locale=en HTTP/1.1\r\n${H}\r\n`, list = `GET /api/v1/content?type=page&limit=100 HTTP/1.1\r\n${H}\r\n`
const good = (await talk([menu], 1)).all[0], long = (await talk([list], 1)).all[0], cookie = `Cookie: x=y; skelpoSession=${tokenOf(1)}\r\n`, page = `/api/v1/content/by-id/${idOf(3, 0)}`
check(good.status === 200 && good.body.startsWith('{"data":{"slug":"main"') && /date: \w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT/.test(good.headers), "a menu")
check(Math.abs(Date.parse(/date: (.*)/.exec(good.headers)![1]) - Date.now()) < 2500, "the date is that of now")
const right = async (name: string, pieces: (string | Buffer)[], want: Got[], wait = 0): Promise<void> => {
  const { all } = await talk(pieces, want.length, wait)
  check(all.length === want.length && all.every((x, i) => x.status === want[i].status && x.body === want[i].body), `${name}: ${all.map(x => x.status + " " + x.body.length).join(", ")}`)
}
await right("in single bytes", [...menu], [good])
await right("two in one packet", [menu + menu], [good, good])
await right("forty in one packet", [menu.repeat(40)], Array<Got>(40).fill(good))
await right("a thousand in one packet, more than a buffer holds", [menu.repeat(1000)], Array<Got>(1000).fill(good))
await right("long answers one after the other", [(list + menu).repeat(20)], Array.from({ length: 40 }, (_, i) => i % 2 ? good : long))
await right("cut between two requests", [menu + menu.slice(0, 30), menu.slice(30)], [good, good], 20)
await right("empty lines before a request", ["\r\n\r\n" + menu], [good])
await right("an absolute address", [menu.replace("GET /", "GET http://a:80/")], [good])

// Saves: with a length, in chunks, in pieces, with Expect.
const title = async (): Promise<string> => (JSON.parse((await talk([`PATCH ${page} HTTP/1.1\r\n${H}${cookie}Content-Length: 2\r\n\r\n{}`], 1)).all[0].body) as { data: { title: string } }).data.title
const save = (t: string): string => JSON.stringify({ title: t }), head = `PATCH ${page} HTTP/1.1\r\n${H}${cookie}`
const chunked = (s: string, k: number): string => { let out = ""; for (let i = 0; i < s.length; i += k) { const x = s.slice(i, i + k); out += x.length.toString(16) + "\r\n" + x + "\r\n" } return out + "0\r\n\r\n" }
for (const [name, pieces] of [["length", [`${head}Content-Length: ${save("length").length}\r\n\r\n${save("length")}`]], ["body later", [`${head}Content-Length: ${save("body later").length}\r\n\r\n`, ...save("body later")]],
  ["chunks", [`${head}Transfer-Encoding: chunked\r\n\r\n${chunked(save("chunks"), 3)}`]], ["chunk bytes", [...`${head}Transfer-Encoding: chunked\r\n\r\n${chunked(save("chunk bytes"), 2)}`]]] as [string, string[]][]) {
  const { all } = await talk(pieces, 1)
  check(all.length === 1 && all[0].status === 200 && (await title()) === name, `a save, ${name}: ${all[0]?.status}`)
}
const big = JSON.stringify({ title: "big", fields: { body: "ü".repeat(100_000) } }), bigBytes = Buffer.from(big)
for (const k of [1, 7, 1000, 70_000]) {
  const parts: Buffer[] = [Buffer.from(`${head}Transfer-Encoding: chunked\r\n\r\n`)]
  for (let i = 0; i < bigBytes.length; i += k) parts.push(Buffer.from(Math.min(k, bigBytes.length - i).toString(16) + "\r\n"), bigBytes.subarray(i, i + k), Buffer.from("\r\n"))
  parts.push(Buffer.from("0\r\n\r\n"))
  const all = (await talk([Buffer.concat(parts), menu], 2)).all
  check(all.length === 2 && all[0].status === 200 && all[0].body.includes("ü".repeat(100_000)) && all[1].body === good.body, `200 KB in chunks of ${k}: ${all.map(x => x.status).join()}`)
}
for (const [name, pieces] of [["at once", [bigBytes]], ["in pieces", Array.from({ length: 21 }, (_, i) => bigBytes.subarray(i * 10_000, (i + 1) * 10_000))]] as [string, Buffer[]][]) {
  const all = (await talk([`${head}Content-Length: ${bigBytes.length}\r\n\r\n`, ...pieces, menu], 2, 2)).all
  check(all.length === 2 && all[0].status === 200 && all[0].body.includes("ü".repeat(100_000)) && all[1].body === good.body, `200 KB with their length, ${name}: ${all.map(x => x.status).join()}`)
}
const expects = await talk([`${head}Expect: 100-continue\r\nContent-Length: ${save("expected").length}\r\n\r\n`, save("expected")], 2, 30)
check(expects.all.map(x => x.status).join() === "100,200", `Expect: ${expects.all.map(x => x.status).join()}`)
await right("a save and a read behind it in one packet", [`${head}Content-Length: 2\r\n\r\n{}${menu}`], [(await talk([`${head}Content-Length: 2\r\n\r\n{}`], 1)).all[0], good].map((x, i) => i === 0 ? { ...x, body: x.body.replace(/"revision":(\d+)/, (_, n: string) => `"revision":${Number(n) + 1}`) } : x))

// How long a connection stays.
const closes = async (name: string, request: string, status: number, stays: boolean): Promise<void> => {
  const { all, ended } = await talk([request, menu], 2, 30)
  check(/\r\nconnection: close/.test(all[0]?.headers ?? "") === !stays, `${name}: the answer says whether the connection ends`)
  check(all[0]?.status === status && ended === !stays && all.length === (stays ? 2 : 1), `${name}: ${all.map(x => x.status).join()} ${ended ? "closed" : "open"}`)
}
await closes("Connection: close", menu.replace(H, H + "Connection: close\r\n"), 200, false)
await closes("HTTP/1.0", menu.replace("1.1", "1.0"), 200, false)
await closes("HTTP/1.0 that stays", menu.replace("1.1\r\n", "1.0\r\nConnection: keep-alive\r\n"), 200, true)
await closes("close and keep-alive", menu.replace(H, H + "Connection: keep-alive, close\r\n"), 200, false)
await closes("no such address", `GET /none HTTP/1.1\r\n${H}\r\n`, 404, true)
for (const [name, request, status] of [["no host", "GET / HTTP/1.1\r\n\r\n", 400], ["two hosts", `GET / HTTP/1.1\r\n${H}${H}\r\n`, 400], ["not HTTP", "hello\r\n\r\n", 400], ["a line feed alone", `GET / HTTP/1.1\n${H}\n\r\n\r\n`, 400],
  ["length and chunks", `POST / HTTP/1.1\r\n${H}Content-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`, 400], ["chunks in HTTP/1.0", `POST / HTTP/1.0\r\n${H}Transfer-Encoding: chunked\r\n\r\n0\r\n\r\n`, 400], ["chunked twice", `POST / HTTP/1.1\r\n${H}Transfer-Encoding: chunked\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n`, 400],
  ["two lengths", `POST / HTTP/1.1\r\n${H}Content-Length: 5\r\nContent-Length: 6\r\n\r\nhello`, 400],
  ["space before the colon", `GET / HTTP/1.1\r\n${H}A : b\r\n\r\n`, 400], ["a tab after chunked", `POST / HTTP/1.1\r\n${H}Transfer-Encoding: chunked\t\r\n\r\n0\r\n\r\n`, 400], ["a folded line", `GET / HTTP/1.1\r\n${H}A: b\r\n c\r\n\r\n`, 400], ["a bad chunk", `POST / HTTP/1.1\r\n${H}Transfer-Encoding: chunked\r\n\r\nxyz\r\n`, 400],
  ["gzip", `POST / HTTP/1.1\r\n${H}Transfer-Encoding: gzip\r\n\r\n`, 501], ["HTTP/2.0", `GET / HTTP/2.0\r\n${H}\r\n`, 505], ["a long head", `GET / HTTP/1.1\r\n${H}A: ${"b".repeat(17_000)}\r\n\r\n`, 431], ["a head without end", `GET / HTTP/1.1\r\n${H}A: ${"b".repeat(20_000)}`, 431],
  ["many lines", `GET / HTTP/1.1\r\n${H}${"A: b\r\n".repeat(120)}\r\n`, 431], ["a large body", `POST / HTTP/1.1\r\n${H}Content-Length: 2000000\r\n\r\n`, 413], ["a huge length", `POST / HTTP/1.1\r\n${H}Content-Length: 99999999999999999999\r\n\r\n`, 413],
  ["large chunks", `POST / HTTP/1.1\r\n${H}Transfer-Encoding: chunked\r\n\r\n1fffff\r\n`, 413], ["another expectation", `POST / HTTP/1.1\r\n${H}Expect: x\r\nContent-Length: 1\r\n\r\na`, 417]] as [string, string, number][]) await closes(name, request, status, false)
const only = await talk([`HEAD /api/v1/menus/main HTTP/1.1\r\n${H}\r\n`, `HEAD /none HTTP/1.1\r\n${H}\r\n`], 2, 20, true)
check(only.all.length === 2 && only.all.every(x => x.status === 404), `HEAD: ${only.all.map(x => x.status).join()}`)

// Clients that do not read, or go away in the middle.
// Each reads a list of its own, so that it shows when one gets what belongs to another; meanwhile others are answered.
const noDate = (x: Buffer): string => x.toString("latin1").replace(/\r\ndate: [^\r]*/g, "")
const from = [""] // where the lists start: each one entry further, or they would begin with the same bytes
while (from.length < 20) {
  const next = JSON.parse((await talk([list.replace("limit=100", `limit=1${from[from.length - 1]}`)], 1)).all[0].body).pagination.nextCursor
  from.push(`&cursor=${encodeURIComponent(next)}`)
}
const slow = await Promise.all(Array.from({ length: 20 }, async (_, k) => {
  const own = list.replace("limit=100", `limit=100${from[k]}`), one = (await talk([own], 1)).all[0], s = connect(port, "127.0.0.1"), got: Buffer[] = []
  const wanted = noDate(Buffer.from(`${one.headers}\r\n\r\n${one.body}`)).repeat(30)
  let ended = false
  s.on("error", () => {}); s.on("close", () => { ended = true }); s.pause(); s.write(own.repeat(30)); await pause(300)
  await right(`answers while client ${k} does not read`, [menu], [good])
  let n = 0
  s.on("data", (x: Buffer) => { got.push(x); n += x.length }); s.resume()
  const all = 30 * (Buffer.byteLength(one.body) + one.headers.length + 4)
  for (let i = 0; i < 3000 && n < all && !ended; i++) await pause(1)
  s.destroy()
  return noDate(Buffer.concat(got)) === wanted
}))
check(slow.every(x => x), `slow readers: ${slow.filter(x => x).length} of 20 got everything`)
for (let i = 0; i < 300; i++) { const s = connect(port, "127.0.0.1"); s.on("error", () => {}); s.write((i % 3 ? list : `${head}Content-Length: 2\r\n\r\n{}`).repeat(3).slice(0, 40 + i * 2)); if (i % 2) s.end(); setTimeout(() => s.destroy(), i % 7) ; if (i % 20 === 0) await pause(1) }
await right("after connections that were cut", [menu], [good])
// More connections than there is room for: the rest waits until others go. A system that has just run many tests can be out of
// port numbers for the clients (EADDRNOTAVAIL): that says nothing about the server, so it is tried again later.
let many: Socket[] = []
for (let round = 0; ; round++) {
  const answered = new Set<number>(), errors: string[] = []
  many = []
  for (let i = 0; i < 1200; i++) { const s = connect(port, "127.0.0.1"); many.push(s); s.on("error", (e: Error & { code?: string }) => errors.push(e.code ?? "")); s.on("data", () => answered.add(i)); s.write(menu); if (i % 50 === 49) await pause(5) }
  for (let i = 0; i < 800 && answered.size + errors.length < 1024; i++) await pause(10)
  await pause(300) // nobody else may get an answer now
  const first = answered.size
  for (const i of [...answered].slice(0, 400)) many[i].destroy() // not simply the first 400: they are not served in that order
  for (let i = 0; i < 1200 && answered.size + errors.length < 1200; i++) await pause(10) // macOS keeps 128 waiting; the others ask again after seconds
  if (errors.length > 0 && errors.every(e => e === "EADDRNOTAVAIL") && round < 3) {
    console.log(`${errors.length} clients had no port; again in 10 s`)
    for (const s of many) s.destroy()
    await pause(10_000)
    continue
  }
  check(first === 1024 && answered.size === 1200, `1,200 connections: ${first} answered at first, ${answered.size} in the end; ${errors.length} errors ${errors[0]}`)
  break
}
for (const s of many) s.destroy()
await pause(100)
await right("after many connections", [menu + menu], [good, good])
console.log(`http: ${checks} checks, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
