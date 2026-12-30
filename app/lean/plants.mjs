// plants.mjs: puts one mistake at a time into the lean server; the tests must notice each. Runs on the machine with Perry, in this
// folder's copy there: node app/lean/plants.mjs <perry> <rust app> [part of a mistake]. The parser's tests need no compiling.
import { spawn, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const [perry, rust, only = ""] = process.argv.slice(2), P = "http-parse.ts", H = "http.ts", L = "loop.ts", N = "net.ts", A = "app.ts", root = resolve("out/plants")
const plants = [
  ["", "", H],
  // the parser
  ["if (h.chunked && lengths > 0) return BAD", "", P], ["if (++lengths > 1 || value === last) return BAD", "if (value === last) return BAD", P], ["if (minor === 49 && hosts === 0) return BAD", "", P],
  ["&& ++hosts > 1) return BAD", "&& ++hosts > 9) return BAD", P], ["if (b[i - 3] === TAB) return BAD", "", P], ["if (h.chunked || minor === 48) return BAD", "", P], ["if (i === name || b[i] !== 58) return BAD", "if (i === name) return BAD", P],
  ["if (p === c.at || b[p] !== 58) return BAD", "", P], ["if (b[c.at] !== CR || b[c.at + 1] !== LF) return BAD", "", P], ["x = x * 16 + hexOf(b[p])", "x = x * 10 + hexOf(b[p])", P], ["if (close) h.keep = false", "if (close && !stay) h.keep = false", P],
  ["c.trailer += i + 2 - c.at", "c.at += 0", P, "slow"], ["let i: u32 = seen > from + 3 ? seen : from + 3", "let i: u32 = seen > from + 3 ? seen + 3 : from + 3", P], ["if (c.to - start + x > most) return TOO_LARGE", "", P],
  // connections
  ["if (h.length > MOST_BODY) return refuse(s, i, 17)", "", H], ["c.after = c.bodyEnd\n      c.phase", "c.after = c.n\n      c.phase", H], ["if (!h.chunked) grow(c, end + h.length)", "", H], ["  c.from = FRONT - k\n", "  c.from = FRONT - k + 1\n", H],
  ["if (c.out === null) keepRoom(s, c)\n      c.deadline", "c.deadline", H], ["  s.room = takeRoom(s)", "  s.room = c.out", H], ["if (c.phase !== HELD || (ok && c.need > safe)) continue", "if (c.phase !== HELD) continue", H, "kill"], ["  if (need > safe) {", "  if (false) {", H, "kill"],
  ["c.generation = (c.generation + 1) & 0x7fffffff", "c.waits = 0", H, "rare"], ["if (c.more) again(s, i)\n    return", "return", H, "rare"], ["if (got === i32(room)) c.more = true", "", H], ["  c.at = c.after\n", "  c.at = c.after + 1\n", H],
  ["if (!s.accepting) s.second = 0n", "if (false) s.second = 0n", H, "slower only"], ["if (!s.accepting && s.freeCount > 0) s.accepting", "if (false) s.accepting", H], ["if (end - c.at > MOST_HEAD) return refuse(s, i, 20)", "", H], ["c.n -= k.at - k.to", "c.n -= 0", H],
  ["if (!c.keep) k = put(s, t, k, 3)", "if (false) k = 0", H], ["c.to = FRONT + (isHead ? 0 : n)", "c.to = FRONT + n", H], ["const month: u32 = mp < 10 ? mp + 2 : mp - 10", "const month: u32 = mp < 10 ? mp + 1 : mp - 10", H],
  // answers and syncs
  ["if (b[p] === 37) return false\n  let what", "if (b[p] === 0) return false\n  let what", L, "same"], ["if (b[q] === 37 || b[q] === 43) return false", "", L], ["} else if (a.limit === 0 && same", "} else if (same", L], ["|| a.author !== 0 ||", "||", L], ["limit = limit < 1 ? 1 :", "limit = limit < 1 ? 0 :", L],
  ["|| (a.cursor !== 0 && a.cursor !== a.cursorEnd)", "", L], ["if (kn >= KEY) return false", "", L, "same"], ["k += digits", "k += digits - 1", L], ["t[k + 11] = 32", "", L], ["else if (k - i === 2) {", "else if (false) {", L], ["      e.seen = 0n\n      if (!a.slow", "      if (!a.slow", L, "slower only"],
  ["  release(s, a.flightSeq, status === OK)", "  release(s, a.e!.seq, status === OK)", L, "kill"], ["b[0] = diskSync(b[0] === 0 ? j.log0 : j.log1) ? 1 : 0", "b[0] = 1", L, "power"], ["answer(s, i, word, n, a.e!.seen, a.e!.durable)", "answer(s, i, word, n, 0n, a.e!.durable)", L, "rare"], ["if (!outFull(o)) {\n      answer(s, i, 10, outEnd(o), e.seen, e.durable)", "if (!outFull(o)) {\n      answer(s, i, 10, outEnd(o), 0n, e.durable)", L, "kill"],
  ['if (saved === "conflict")', 'if (false)', A, "same"], ['if (!can(auth, "readDrafts", typeSlug))', "if (false)", A, "same"], ['if (!can(auth, "readOthersDrafts", typeSlug)) authorId', "if (false) authorId", A],
]
// Not to be noticed here: "rare" needs events in one order, "slower only" and "same" change no answer to the requests there are, "power" needs a power failure.
const SKIP = ["rare", "slower only", "same", "power", "slow"]
const env = { ...process.env, CLOCK: "2026-12-28 12:00:00" }, wait = ms => new Promise(d => setTimeout(d, ms))
const go = (cmd, args, cwd, ms, more = {}) => new Promise(done => { const c = spawn(cmd, args, { cwd, env: { ...env, ...more } }); let text = ""; c.stdout.on("data", d => text += d); c.stderr.on("data", d => text += d); const t = setTimeout(() => { text += " TIME IS OVER"; c.kill("SIGKILL") }, ms); c.on("close", code => { clearTimeout(t); done({ code, text }) }) })
const serve = async (cmd, dir, port, cwd) => { const c = spawn(cmd, ["serve", dir, String(port)], { cwd, env }); let text = ""; c.stdout.on("data", d => text += d); c.stderr.on("data", d => text += d); for (let i = 0; i < 100 && !text.includes("ready") && c.exitCode === null; i++) await wait(30); return c }
let missed = 0
async function run(k) {
  const [from, to, file, kind = ""] = plants[k], dir = join(root, String(k)), port = 5000 + 4 * k, text = readFileSync(join("app/lean", file), "utf8")
  if (from !== "" && text.split(from).length !== 2) { missed++; console.log("NOT EXACTLY ONCE", from); return }
  mkdirSync(dir, { recursive: true })
  for (const d of ["app", "src", "package.json"]) cpSync(d, join(dir, d), { recursive: true })
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"))
  if (from !== "") writeFileSync(join(dir, "app/lean", file), text.replace(from, () => to))
  const said = []
  let noticed = false
  const see = async (name, p) => { const r = await p; said.push(`${name}: ${r.code} ${r.text.slice(-300)}`); if (r.code !== 0) noticed = true; return r.code === 0 }
  if (file === P || k === 0) await see("parser", go(process.execPath, ["app/lean/http-parse.test.ts", "3000"], dir, 40_000))
  if (!noticed) {
    const c = await go(resolve(perry), ["compile", "app/lean/main.ts", "-o", "lean"], dir, 60_000, { PERRY_NO_CACHE: "1" })
    if (c.code !== 0) { missed++; console.log("DOES NOT COMPILE", from, c.text.slice(-500)); return }
    for (const x of ["a", "b", "c"]) cpSync(join(root, "fresh"), join(dir, x), { recursive: true })
    if (kind === "kill" || k === 0) await see("kill", go(process.execPath, ["app/kill.ts", "15", "./lean", "serve", join(dir, "c"), String(port + 2)], dir, 40_000, { SEED: String(k + 1) }))
    if (!noticed && kind !== "kill") {
      const s = await serve(join(dir, "lean"), join(dir, "a"), port, dir), r = await serve(resolve(rust), join(dir, "b"), port + 1, dir)
      if (await see("compare", go(process.execPath, ["app/compare.ts", "200", "700", String(port + 1), String(port)], dir, 40_000))) await see("http", go(process.execPath, ["app/lean/http.test.ts", String(port)], dir, 60_000))
      s.kill("SIGKILL"); r.kill("SIGKILL")
    }
  }
  if (noticed === (k === 0)) { missed++; console.log(k === 0 ? "FAILS WITHOUT A MISTAKE" : "MISSED", from, "\n  " + said.join("\n  ")) }
  rmSync(dir, { recursive: true, force: true })
}
rmSync(root, { recursive: true, force: true })
mkdirSync(join(root, "fresh"), { recursive: true })
if (spawnSync("out/app", ["load", join(root, "fresh"), "200", "1"], { env }).status !== 0) throw new Error("no database")
if (only === "") await run(0)
const todo = plants.map((_, i) => i).filter(i => i > 0 && !SKIP.includes(plants[i][3]) && plants[i][0].includes(only)), count = todo.length
if (missed === 0) await Promise.all([0, 1, 2].map(async () => { for (;;) { const k = todo.shift(); if (k === undefined) return; await run(k) } }))
rmSync(root, { recursive: true, force: true })
console.log(`lean plants: ${count} mistakes, ${missed} not caught`)
process.exit(missed > 0 ? 1 : 0)
