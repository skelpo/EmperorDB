// tool.ts <emperor> <tool-make> <empty folder>: the program `emperor` on real files. Runs in Node.
import { spawn, spawnSync } from "node:child_process"
import { chmodSync, closeSync, cpSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs"
import { join } from "node:path"

const [emperor, make, root] = process.argv.slice(2)
let checks = 0, failed = 0
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; console.log("FAILED " + what) } }
function run(...args: string[]): { code: number | null; text: string } {
  const r = spawnSync(emperor, args, { encoding: "utf8", timeout: 60_000 })
  return { code: r.status, text: (r.stdout + r.stderr).trim() }
}
const at = (name: string): string => { const p = join(root, name); mkdirSync(p); return p }
const files = (folder: string): string => readdirSync(folder).sort().map(f => f + readFileSync(join(folder, f)).toString("latin1")).join("|")

const a = at("a"), made = spawnSync(make, [a, "5000"], { encoding: "utf8" })
check(made.stdout.trim() === "made", `a database: ${made.status} ${made.stderr}`)
const before = files(a)
let r = run("check", a)
check(r.code === 0 && /: whole, \d+ pages, \d+ transactions$/.test(r.text), `check: ${r.code} ${r.text}`)
const transactions = r.text.split(", ")[2]
check(files(a) === before, "a check changes nothing")
for (const f of readdirSync(a)) chmodSync(join(a, f), 0o444)
chmodSync(a, 0o555)
r = run("check", a); check(r.code === 0, `files that nobody may write: ${r.code} ${r.text}`)
chmodSync(a, 0o755)
for (const f of readdirSync(a)) chmodSync(join(a, f), 0o644)

const b = at("b")
r = run("backup", a, b); check(r.code === 0 && r.text.startsWith(`${b}: whole`) && r.text.endsWith(transactions), `backup: ${r.code} ${r.text}`)
r = run("check", a); check(r.code === 0 && r.text.endsWith(transactions), `the original after it: ${r.code} ${r.text}`)
r = run("backup", a, b); check(r.code === 2 && r.text.includes("already"), `over a copy: ${r.code} ${r.text}`)
r = run("backup", a, join(root, "no")); check(r.code === 2, `into nothing: ${r.code} ${r.text}`)
r = run("check", at("empty")); check(r.code === 2, `an empty folder: ${r.code} ${r.text}`)
r = run(); check(r.code === 2 && r.text.includes("emperor check"), "no arguments")

// One byte of any page is enough.
const size = statSync(join(b, "pages")).size
for (let i = 0; i < 12; i++) {
  const c = join(root, "c"); rmSync(c, { recursive: true, force: true }); cpSync(b, c, { recursive: true })
  const place = Math.floor((i + 0.37) * size / 12), byte = readFileSync(join(c, "pages"))[place], f = openSync(join(c, "pages"), "r+")
  writeSync(f, new Uint8Array([byte ^ 4]), 0, 1, place); closeSync(f)
  r = run("check", c); check(r.code === 1, `byte ${place} is another: ${r.code} ${r.text}`)
  const d = join(root, "d"); rmSync(d, { recursive: true, force: true }); mkdirSync(d)
  r = run("backup", c, d); check(r.code === 1 && run("check", d).code !== 0, `and no copy is made of it: ${r.code} ${r.text}`)
}

// Beside a program that has it open.
const s = at("s"), child = spawn(make, [s, "300", "stay"], { stdio: ["ignore", "pipe", "inherit"] })
await new Promise(done => child.stdout.once("data", done))
r = run("check", s); check(r.code === 2 && r.text.includes("another program"), `check while it is open: ${r.code} ${r.text}`)
r = run("backup", s, at("t")); check(r.code === 2 && r.text.includes("another program"), `backup while it is open: ${r.code} ${r.text}`)
child.kill("SIGKILL"); await new Promise(done => child.once("close", done))
r = run("check", s); check(r.code === 0, `after it was killed: ${r.code} ${r.text}`)

console.log(`tool: ${checks} checks, ${failed} failed`)
if (failed > 0) process.exit(1)
