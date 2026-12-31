// The way in from the network: TLS 1.3, where both sides show their key. Only who has the key of an app gets through to the database,
// which runs in a process of its own and never sees a byte of anybody else.
import { statSync } from "node:fs"
import { connect } from "node:net"
import { createServer, type TLSSocket } from "node:tls"
import { identity, keyIn, keyOf, written } from "../js/keys.mjs"
import { type App, readAccess } from "./access.ts"

const GREETING = 8, FIRST = GREETING + 9 // the greeting of the database, and its answer to `limit`
const MOST = 1000, NO = Buffer.from("EMPEROR\0", "latin1") // connections, and what somebody with a key that is not known is told
/** Calls `ready` with null, or with why it cannot listen. `socket` is where the database listens. A `shared` port has several gates. */
export function openGate(file: string, host: string, port: number, socket: string, shared: boolean, ready: (why: string | null) => void): void {
  let access = readAccess(file)!, look = ""
  const me = identity(keyOf(access.secret)!), inside = new Map<TLSSocket, App>()
  const stamp = (): string => { try { const s = statSync(file); return `${s.ino} ${s.size} ${s.mtimeMs}` } catch { return "gone" } }
  look = stamp()
  /** Looks whether the file has changed, and sends away who may not be here any more, or not with this right. */
  const again = (): void => {
    const now = stamp()
    if (now === look) return
    look = now
    try { access = readAccess(file) ?? { secret: "", apps: [] } } catch (e) { access = { secret: "", apps: [] }; console.error(`nobody can come in: ${(e as Error).message}`) }
    for (const [c, app] of inside) if (!access.apps.some(a => a.key === app.key && a.right === app.right)) c.destroy()
  }
  setInterval(again, 1000)

  const server = createServer({ key: me.key, cert: me.cert, minVersion: "TLSv1.3", requestCert: true, rejectUnauthorized: false, handshakeTimeout: 10_000 }, c => {
    c.on("error", () => c.destroy())
    again()
    const shown = keyIn(c.getPeerCertificate()?.raw), key = shown === null ? "" : written(shown), app = access.apps.find(a => a.key === key)
    if (app === undefined || inside.size >= MOST) { c.end(NO); setTimeout(() => c.destroy(), 1000); return }
    inside.set(c, app)
    c.setNoDelay(true)
    c.setKeepAlive(true)
    const d = connect(socket), parts: Buffer[] = []
    let size = 0
    c.on("close", () => { inside.delete(c); d.destroy() })
    d.on("error", () => c.destroy())
    d.on("close", () => c.destroy())
    d.on("connect", () => d.write(Buffer.from([6, 0, 0, 0, 0, 0, 0, 0, 17, app.right]))) // `limit`, before anything of the app
    const first = (b: Buffer): void => {
      parts.push(b)
      size += b.length
      if (size < FIRST) return
      d.off("data", first)
      const all = Buffer.concat(parts)
      // Without this answer nobody knows that the right is limited.
      if (size !== FIRST || !all.subarray(GREETING).equals(Buffer.from([5, 0, 0, 0, 0, 0, 0, 0, 0])) || !inside.has(c)) { c.destroy(); return }
      c.write(all.subarray(0, GREETING))
      d.pipe(c)
      c.pipe(d)
    }
    d.on("data", first)
  })
  server.on("tlsClientError", (_, c) => c.destroy())
  server.on("error", e => ready((e as Error).message))
  server.listen({ port, host, reusePort: shared }, () => ready(null))
}
