// The standalone server: `emperordb-server <folder> [--port 7700] [--host 127.0.0.1] [--memory 256] [--backups <folder>]`.
// The password is EMPERORDB_PASSWORD, or the one of `<folder>.login`, which is made at the first start and shown once.
import { mkdirSync } from "node:fs"
import { emperor_close, emperor_open, emperor_status } from "../lib/emperordb.ts"
import { freeService, newService } from "./answer.ts"
import { check, greeting, loginIn, loginOf } from "./login.ts"
import { admit, finish, newLoop, proofOf, run } from "./loop.ts"

const USE = "emperordb-server <folder> [--port 7700] [--host 127.0.0.1] [--memory <MB>] [--backups <folder>]"
const PROBLEMS = ["", "not found", "bad argument", "the disk could not read or write", "the files are damaged, and stay as they are", "", "too small", "exists", "too large", "another program has it open", "", "", "read only"]
function stop(why: string): never { console.error(why); process.exit(1) }
const given = process.argv.slice(2), options: Record<string, string> = { port: "7700", host: "127.0.0.1", memory: "256", backups: "" }
let folder = ""
for (let i = 0; i < given.length; i++) {
  const a = given[i]
  if (a === "--help" || a === "-h") { console.log(USE); process.exit(0) }
  if (!a.startsWith("--")) { if (folder !== "") stop(USE); folder = a; continue }
  const name = a.slice(2), value = given[++i]
  if (options[name] === undefined || value === undefined) stop(`${a}: ${USE}`)
  options[name] = value
}
while (folder.length > 1 && folder.endsWith("/")) folder = folder.slice(0, -1)
if (folder === "") stop(USE)
const whole = (name: string, most: number): number => { const n = Number(options[name]); return Number.isInteger(n) && n > 0 && n <= most ? n : stop(`--${name} is a number from 1 to ${most}`) }
const port = whole("port", 65535), memory = whole("memory", 65536), host = options.host === "localhost" ? "127.0.0.1" : options.host
const parts = host.split(".").map(p => /^[0-9]{1,3}$/.test(p) ? Number(p) : 256)
if (parts.length !== 4 || parts.some(p => p > 255)) stop("--host is an address like 127.0.0.1, or 0.0.0.0 for all networks of this machine")
if (options.backups !== "") mkdirSync(options.backups, { recursive: true })

const bytes = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "utf8"))
const db = emperor_open(bytes(folder), memory, 1), status = emperor_status(db)
if (status !== 0) stop(`${folder}: ${PROBLEMS[status] ?? status}`)
const secret = process.env.EMPERORDB_PASSWORD, { login, password } = secret !== undefined && secret !== "" ? { login: loginOf(secret), password: null } : loginIn(folder + ".login")
const service = newService(db), address = (parts[0] * 2 ** 24 + parts[1] * 65536 + parts[2] * 256 + parts[3]) >>> 0
const loop = newLoop(service, port, address, new Uint8Array(greeting(login)), bytes(options.backups === "" ? "" : options.backups.replace(/\/*$/, "/")))
if (loop === null) stop(`${host}:${port} is not free`)
if (password !== null) console.log(`password ${password} (shown only now; ${folder}.login keeps what checks it)`)
console.log(`ready on ${host}:${port}`)

const said = Buffer.alloc(124), none = new Uint8Array(32)
for (let i = run(loop); i >= 0; i = run(loop)) {
  proofOf(loop, i, said)
  const proof = check(login, said)
  admit(loop, i, proof !== null, proof === null ? none : new Uint8Array(proof))
}
const saved = finish(loop)
freeService(service)
const closed = emperor_close(db)
if (saved !== 0 || closed !== 0) stop(`the database has stopped: ${PROBLEMS[saved !== 0 ? saved : closed]}`)
