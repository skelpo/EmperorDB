// The standalone server: `emperordb-server <folder>` for the programs of this user on this machine, over a socket in the folder. With `--port` also for
// others over the network: then this program is the gate, and starts the database as a second process.
import { spawn } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { availableParallelism, hostname } from "node:os"
import { emperor_close, emperor_open, emperor_status } from "../lib/emperordb.ts"
import { addApp, changeAccess, isName, readAccess, removeApp, RIGHTS } from "./access.ts"
import { freeService, newService } from "./answer.ts"
import { openGate } from "./gate.ts"
import { finish, newLoop, run } from "./loop.ts"

const USE = `emperordb-server <folder> [--memory <MB>] [--backups <folder>]       for programs on this machine
emperordb-server <folder> --port 7700 [--host <address>] [...]      also over the network
                          [--gates <number>]                        programs that share the encryption (Linux)
emperordb-server <folder> add <app> [--read | --write | --manage]   lets an app in over the network, and shows its key once
                          [--port 7700] [--host <name>]             under which it finds this machine
emperordb-server <folder> remove <app>
emperordb-server <folder> list`
const PROBLEMS = ["", "not found", "bad argument", "the disk could not read or write", "the files are damaged, and stay as they are", "", "too small", "exists", "too large", "another program has it open", "", "", "read only"]
function stop(why: string): never { console.error(why); process.exit(1) }
const given = process.argv.slice(2), options: Record<string, string> = { port: "", host: "", memory: "256", backups: "", gates: "" }, words: string[] = []
let right = 0, child = false, gate = false
for (let i = 0; i < given.length; i++) {
  const a = given[i]
  if (a === "--help" || a === "-h") { console.log(USE); process.exit(0) }
  if (!a.startsWith("--")) { words.push(a); continue }
  const name = a.slice(2), value = given[i + 1]
  if (name === "child") { child = true; continue }
  if (name === "gate") { gate = true; continue }
  if (RIGHTS.indexOf(name) > 0) { if (right !== 0) stop("one right: --read, --write or --manage"); right = RIGHTS.indexOf(name); continue }
  if (options[name] === undefined || value === undefined) stop(`${a}?\n${USE}`)
  options[name] = value
  i++
}
let folder = words[0] ?? ""
while (folder.length > 1 && folder.endsWith("/")) folder = folder.slice(0, -1)
if (folder === "") stop(USE)
const whole = (name: string, most: number): number => { const n = Number(options[name]); return Number.isInteger(n) && n > 0 && n <= most ? n : stop(`--${name} is a number from 1 to ${most}`) }
const access = folder + ".access", socket = folder + "/socket"

if (words.length > 1) {
  const [, what, name] = words
  try {
    if (what === "list" && words.length === 2) for (const a of readAccess(access)?.apps ?? []) console.log(`${a.name} ${RIGHTS[a.right]}`)
    else if (words.length !== 3 || !isName(name)) stop(words.length === 3 ? "the name of an app has letters, digits, - and _" : USE)
    else if (what === "remove") removeApp(access, name)
    else if (what === "add") {
      const host = options.host === "" ? hostname() : options.host
      if (!/^[A-Za-z0-9.-]+$/.test(host)) stop("--host is the name or address of this machine")
      if (options.port === "") options.port = "7700"
      const line = addApp(access, name, right === 0 ? 2 : right, host, whole("port", 65535))
      console.log(`${line}\n`)
      console.error(`${name} may ${RIGHTS[right === 0 ? 2 : right]}. The line above is its key: connect(...) takes it. It is shown only now, and whoever has it can do the same as ${name}.`)
    } else stop(USE)
  } catch (e) { stop((e as Error).message) }
  process.exit(0)
}
if (right !== 0) stop(USE)
const memory = whole("memory", 65536)
if (options.backups !== "") mkdirSync(options.backups, { recursive: true })

if (gate) { // one more gate for the same port; it ends with the program that has started it
  // Ctrl-C reaches all of them at once. The end of the database is what counts, and the others wait for it.
  process.on("SIGINT", () => {})
  process.on("SIGTERM", () => {})
  process.stdin.on("end", () => process.exit(0))
  process.stdin.on("error", () => process.exit(0))
  process.stdin.resume()
  openGate(access, options.host, whole("port", 65535), socket, true, why => { if (why !== null) stop(`${options.host}:${options.port}: ${why}`); console.log("ready") })
} else if (options.port !== "") {
  const port = whole("port", 65535), host = options.host === "" ? "0.0.0.0" : options.host
  // Encryption is most of the work, and one gate uses one core. Only Linux shares the connections of a port out among several programs.
  const many = process.platform === "linux"
  if (options.gates === "") options.gates = many ? String(Math.max(1, Math.min(4, availableParallelism() >> 1))) : "1"
  const gates = whole("gates", many ? 64 : 1)
  let apps = 0
  try { apps = (readAccess(access) ?? changeAccess(access, () => {})).apps.length } catch (e) { stop((e as Error).message) }
  // The database ends when it cannot read from here any more, so it never stays behind alone.
  const db = spawn(process.execPath, [folder, "--memory", String(memory), "--backups", options.backups, "--child"], { stdio: ["pipe", "pipe", "inherit"] })
  const end = (): void => { db.stdin!.end() }
  let code = 0
  process.on("SIGTERM", end)
  process.on("SIGINT", end)
  db.stdin!.on("error", () => {})
  db.on("exit", (c: number | null) => process.exit(code || (c ?? 1)))
  const fail = (why: string): void => { if (code === 0) console.error(`${host}:${port}: ${why}`); code = 1; end() }
  /** Starts the other gates, one after the other, and then calls `then`. */
  const more = (n: number, then: () => void): void => {
    if (n === 0) { then(); return }
    const g = spawn(process.execPath, [folder, "--gate", "--host", host, "--port", String(port)], { stdio: ["pipe", "pipe", "inherit"] })
    g.stdin!.on("error", () => {})
    g.on("exit", () => fail("a gate has stopped"))
    g.stdout!.once("data", () => more(n - 1, then))
  }
  /** A shared port would also be shared with a stranger, so first it has to be free. */
  const free = (then: () => void): void => {
    if (gates === 1) { then(); return }
    const probe = createServer()
    probe.on("error", e => fail((e as Error).message))
    probe.listen(port, host, () => probe.close(() => then()))
  }
  db.stdout!.once("data", () => free(() => openGate(access, host, port, socket, gates > 1, why => {
    if (why !== null) { fail(why); return }
    more(gates - 1, () => {
    if (apps === 0) console.log(`no app may come in over the network yet: emperordb-server ${folder} add <app>`)
    console.log(`ready on ${host}:${port} and ${socket}`)
    })
  })))
} else {
  const bytes = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "utf8"))
  const db = emperor_open(bytes(folder), memory, 1), status = emperor_status(db)
  if (status !== 0) stop(`${folder}: ${PROBLEMS[status] ?? status}`)
  const service = newService(db), loop = newLoop(service, bytes(socket), bytes("EMPEROR\u0001"), bytes(options.backups === "" ? "" : options.backups.replace(/\/*$/, "/")), child)
  if (loop === null) stop(`${socket}: there can be no socket. Its path may have 103 bytes: with a shorter one, or from inside the folder above, it works`)
  console.log(child ? "ready" : `ready on ${socket}`)
  run(loop)
  rmSync(socket, { force: true })
  const saved = finish(loop)
  freeService(service)
  const closed = emperor_close(db)
  if (saved !== 0 || closed !== 0) stop(`the database has stopped: ${PROBLEMS[saved !== 0 ? saved : closed]}`)
}
