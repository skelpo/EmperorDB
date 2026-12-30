// http-parse.ts against the parser of Node.js: whatever ours takes, Node.js has to read in the same way, and a request that is
// right has to be taken. Runs in Node.js: `node app/lean/http-parse.test.ts [seeds] [first]`.
import { createServer, type IncomingMessage, METHODS } from "node:http"
import { Duplex } from "node:stream"
import { Chunks, type Head, headEnd, MORE, MOST_HEAD, newHead, readChunks, readHead, startChunks, WHOLE } from "./http-parse.ts"
import { toWords, WORDS } from "./words.ts"

const [seeds, first] = [Number(process.argv[2] ?? 6000), Number(process.argv[3] ?? 1)]
const { bytes, starts } = toWords(WORDS), head: Head = newHead(bytes, starts), MOST = 300
let checks = 0, failed = 0
function check(ok: boolean, what: () => string): void { checks++; if (!ok && failed++ < 12) console.log("FAILED", what()) }

interface Read { method: string; path: string; body: string; keep: boolean }
interface Result { all: Read[]; refused: number; rest: boolean }

/** As the server does it: bytes come in pieces, and a request is taken when it is whole. */
function ours(b: Uint8Array, pieces: number[]): Result {
  const all: Read[] = [], buffer = new Uint8Array(b.length + 64).fill(13), chunks = new Chunks(), text = (from: number, to: number): string => Buffer.from(buffer.subarray(from, to)).toString("latin1")
  let n = 0, at = 0, seen = 0, inBody = false
  const refuse = (refused: number): Result => ({ all, refused, rest: false })
  for (const size of pieces) {
    buffer.set(b.subarray(n, n + size), n)
    n += size
    for (;;) {
      if (!inBody) {
        while (n - at >= 2 && buffer[at] === 13 && buffer[at + 1] === 10) at += 2
        const end = headEnd(buffer, at, Math.max(seen, at), n)
        if (end === 0) { if (n - at > MOST_HEAD) return refuse(431); seen = n; break }
        const s = readHead(head, buffer, at, end)
        if (s !== WHOLE) return refuse(s)
        if (head.length > MOST) return refuse(413)
        startChunks(chunks, end)
        inBody = true
      }
      let to: number
      if (head.chunked) {
        const s = readChunks(head, chunks, buffer, n, head.end, MOST)
        if (s === MORE) break
        if (s !== WHOLE) return refuse(s)
        to = chunks.to
        at = chunks.at
      } else {
        if (n - head.end < head.length) break
        to = at = head.end + head.length
      }
      const q = head.query > head.pathEnd
      all.push({ method: text(head.method, head.methodEnd), path: text(head.path, q ? head.queryEnd : head.pathEnd), body: text(head.end, to), keep: head.keep })
      inBody = false
      seen = at
      if (!head.keep) return { all, refused: 0, rest: false }
    }
  }
  return { all, refused: 0, rest: inBody || n > at }
}

async function nodes(b: Uint8Array): Promise<Result> {
  const all: Read[] = []
  let refused = 0
  const server = createServer({ keepAliveTimeout: 0, requestTimeout: 0, headersTimeout: 0 }, (q: IncomingMessage, r) => {
    const parts: Buffer[] = [], i = all.push({ method: q.method!, path: q.url!, body: "?", keep: r.shouldKeepAlive }) - 1
    q.on("data", (x: Buffer) => parts.push(x)).on("error", () => {}).on("end", () => { all[i].body = Buffer.concat(parts).toString("latin1"); r.end() })
  })
  server.on("clientError", () => { refused = 400 })
  server.on("checkContinue", (q, r) => server.emit("request", q, r))
  const s = new Duplex({ read() {}, write(_x, _e, done) { done() } })
  s.on("error", () => {})
  server.emit("connection", s)
  s.push(Buffer.from(b))
  for (let i = 0; i < 6; i++) await new Promise(done => setImmediate(done))
  s.destroy()
  return { all, refused, rest: false }
}

class Random {
  private x: number
  constructor(seed: number) { this.x = (seed * 2654435761) >>> 0 || 1 }
  below(n: number): number { let x = this.x; x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; this.x = x >>> 0; return this.x % n }
  of<T>(a: T[]): T { return a[this.below(a.length)] }
}
function chunked(r: Random, body: string): string {
  let out = "", at = 0
  while (at < body.length) { const k = 1 + r.below(body.length - at); out += (r.below(2) ? k.toString(16) : k.toString(16).toUpperCase().padStart(3, "0")) + r.of(["", "", ";a=b", ";x"]) + "\r\n" + body.slice(at, at + k) + "\r\n"; at += k }
  return out + "0\r\n" + r.of(["", "", "X-T: 1\r\n"]) + "\r\n"
}
/** A request that is right. */
function valid(r: Random): string {
  const old = r.below(8) === 0, method = r.of(["GET", "GET", "POST", "PATCH", "DELETE", "HEAD", "OPTIONS"]), body = r.below(2) ? "" : Array.from({ length: r.below(120) }, () => r.of(["a", "\r\n", "0", "{", "GET / HTTP/1.1\r\n", "\n"])).join("").slice(0, MOST)
  const path = r.of(["/", "/api/v1/content?type=a&x=%20", "/a?b?c", "/?", "/a/b//c", "//x/y", "/a:b@c;d='e'!*()"])
  const lines = [r.of(["Host: a", "host:a", "HOST:  a:80 \t"])]
  for (let i = r.below(5); i > 0; i--) lines.push(r.of(["Cookie: a=b; c=d", "Accept: */*", "X-Empty:", "X-Tab:\ta\tb\t", "X-High: \xe9\xff", "Contention: close", "X: Content-Length: 5", "Hosts: b", "Connections: close"]))
  const kind = body === "" && r.below(2) ? 0 : old ? 1 : 1 + r.below(2)
  if (kind === 1) lines.push(r.of(["Content-Length: ", "content-length:", "CONTENT-LENGTH: 00"]) + body.length)
  if (kind === 2) lines.push(r.of(["Transfer-Encoding: chunked", "transfer-encoding:Chunked "]))
  if (r.below(5) === 0) lines.push(r.of(["Connection: close", "Connection: keep-alive", "connection: foo, Close", "Connection: Keep-Alive , x"]))
  if (r.below(8) === 0 && !old && kind > 0) lines.push("Expect: 100-continue")
  for (let i = lines.length - 1; i > 0; i--) { const j = r.below(i + 1), x = lines[i]; lines[i] = lines[j]; lines[j] = x }
  return `${method} ${path} HTTP/1.${old ? 0 : 1}\r\n${lines.join("\r\n")}\r\n\r\n${kind === 2 ? chunked(r, body) : body}`
}
const PIECES = ["\r", "\n", "\r\n", " ", "\t", ":", "\0", "\x7f", "\x0b", "0", "5", "-1", "+3", ",", ";", "Content-Length: 5\r\n", "Content-Length: 0\r\n", "Transfer-Encoding: chunked\r\n", "Transfer-Encoding: gzip\r\n",
  "Transfer-Encoding: chunked, chunked\r\n", "Transfer-Encoding:\x0bchunked\r\n", "Transfer-Encoding : chunked\r\n", "Content-Length: 5, 5\r\n", "Content-Length: 0x5\r\n", "Host: b\r\n", " folded: 1\r\n", "Connection: close\r\n", "HTTP/1.1", "HTTP/2.0", "0\r\n\r\n", "ffffffff\r\n", "\x85", "#", "GET / HTTP/1.1\r\n"]
function spoiled(r: Random, s: string): string {
  for (let k = 1 + r.below(3); k > 0; k--) {
    const at = r.below(s.length + 1), line = s.indexOf("\r\n", at), put = line >= 0 && r.below(2) ? line + 2 : at, what = r.below(4)
    if (what === 0) s = s.slice(0, at) + s.slice(at + 1 + r.below(3))
    else if (what === 1) s = s.slice(0, at) + r.of(PIECES) + s.slice(at + 1)
    else s = s.slice(0, put) + r.of(PIECES) + s.slice(put)
  }
  return s
}
const cuts = (r: Random, n: number, most: number): number[] => { const out: number[] = []; while (n > 0) { const k = Math.min(n, 1 + r.below(most)); out.push(k); n -= k } return out }

let taken = 0, refusedByUs = 0, onlyByUs = 0
const why = new Map<string, number>()
for (let seed = first; seed < first + seeds; seed++) {
  const r = new Random(seed), good = r.below(3) === 0, n = 1 + r.below(3)
  let s = Array.from({ length: n }, () => valid(r)).join(r.of(["", "", "\r\n"]))
  if (!good) s = spoiled(r, s)
  const b = Buffer.from(s, "latin1"), whole = ours(b, [b.length]), show = (): string => `seed ${seed}: ${JSON.stringify(s)}\n  ours ${JSON.stringify(whole)}`
  for (const most of [1, 7, 60]) { const x = ours(b, cuts(r, b.length, most)); check(JSON.stringify(x) === JSON.stringify(whole), () => `${show()}\n  in pieces ${JSON.stringify(x)}`) }
  const node = await nodes(b), odd = whole.all.findIndex(x => !METHODS.includes(x.method)) // Node.js refuses methods it does not know; we hand them on
  if (odd >= 0) { whole.all.length = odd; node.all.length = Math.min(node.all.length, odd) }
  const same = whole.all.every((x, i) => JSON.stringify(x) === JSON.stringify(node.all[i]))
  check(same, () => `${show()}\n  Node ${JSON.stringify(node)}`)
  if (whole.refused === 0 && odd < 0) check(node.all.length === whole.all.length || (whole.rest && node.all.length === whole.all.length + 1), () => `not as many\n${show()}\n  Node ${JSON.stringify(node)}`)
  if (good) check(whole.refused === 0 && !whole.rest && (whole.all.length === n || !whole.all.at(-1)!.keep), () => `refused though right\n${show()}\n  Node ${JSON.stringify(node)}`)
  taken += whole.all.length
  if (whole.refused !== 0) { refusedByUs++; if (node.refused === 0) { onlyByUs++; why.set(String(whole.refused), (why.get(String(whole.refused)) ?? 0) + 1) } }
}
console.log(`http-parse: ${seeds} seeds, ${taken} requests taken, ${refusedByUs} times refused, ${onlyByUs} of them only by ours ${JSON.stringify(Object.fromEntries(why))}; ${checks} checks, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
