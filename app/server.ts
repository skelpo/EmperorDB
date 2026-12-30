// run(...): `<program> load <where> <groups> <revisions>` fills a new database, `<program> serve <where> <port>` is the app over
// HTTP. MEMORY is what the database may keep in memory, in MB; CACHE=1 turns the app's cache on; CLOCK holds the time still.
import { createServer } from "node:http"
import { App } from "./app.ts"
import type { Data, Loader } from "./data.ts"
import { seed } from "./seed.ts"

export async function run(open: (where: string, megabytes: number) => Promise<Data>, load: (where: string) => Promise<Loader>): Promise<void> {
  const [what, where, a, b] = process.argv.slice(2)
  if (what === "load") return seed(await load(where), Number(a), Number(b))
  if (what !== "serve") throw new Error("load or serve")
  serve(await open(where, Number(process.env.MEMORY ?? 256)), Number(a))
}

export function token(cookie: string | undefined): string | null {
  if (cookie === undefined) return null
  for (const part of cookie.split(";")) { const p = part.trim(); if (p.startsWith("skelpoSession=")) return p.slice(14) }
  return null
}

function serve(data: Data, port: number): void {
  const clock = process.env.CLOCK
  const now = clock !== undefined ? (): string => clock : (): string => new Date().toISOString().slice(0, 19).replace("T", " ")
  const app = new App(data, now, process.env.CACHE === "1")
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on("data", (b: Buffer) => parts.push(b))
    req.on("end", () => {
      const auth = token(req.headers.cookie)
      app.handle(req.method ?? "GET", req.url ?? "/", auth, parts.length === 0 ? "" : Buffer.concat(parts).toString("utf8")).then(a => {
        const headers: Record<string, string | number> = { "Content-Type": "application/json; charset=utf-8", "Content-Length": a.bytes === undefined ? Buffer.byteLength(a.body) : a.bytes.size }
        if (a.etag !== undefined) headers.ETag = a.etag
        res.writeHead(a.status, headers)
        const x = a.bytes
        if (x === undefined) res.end(a.body)
        else {
          res.on("close", () => app.data.fast!.free(x)) // sent, or given up: then nobody reads the buffer any more
          res.end(x.buffer.subarray(0, x.size))
        }
      }, e => {
        console.error(e)
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" })
        res.end('{"error":{"code":"internalError","message":"Internal server error"}}')
      })
    })
  })
  server.listen(port, "127.0.0.1", () => console.log("ready"))
  process.on("SIGTERM", () => { server.close(); server.closeAllConnections(); data.close().then(() => process.exit(0)) })
}
