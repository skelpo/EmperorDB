// plants.mjs: puts one mistake at a time into the EmperorDB layer; the comparison with SQLite must notice each, with the
// answers written as bytes or with the cache, for which they are made of objects. Runs in Node.js on
// the simulated disk, which is in memory, so loading and serving are one process here. The check of the revision in `save` is not among
// them: here a request does all its work in one go, so none can come between its reading and its saving.
import { spawn } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const DB = "app/db-emperor.ts", JSON_TS = "app/json.ts", ANSWERS = "app/answers.ts", root = mkdtempSync(join(tmpdir(), "app-plant-"))
const plants = [
  ["", ""],
  ['turnRound(key, id, at)', ''],
  ['if (after !== null && after.publishedAt !== null && id === BigInt(after.id) && !isNull(got, 0, PUBLISHED)) continue', ''],
  ['id >= BigInt(after.id)) {', 'id > BigInt(after.id)) {'],
  ['getI64(l, got, 0, AUTHOR) !== BigInt(q.authorId)', 'getI64(l, got, 0, AUTHOR) === BigInt(q.authorId)'],
  ['s.expiresAt <= now', 's.expiresAt > now'],
  ['if (status === EXISTS) { undo(e); return "slugTaken" }', 'if (status === EXISTS) { undo(e); return "conflict" }'],
  ['!changed.includes(name)) keep.set', 'true) keep.set'],
  ['(spots[f * 3 + 1] >>> 0)', '(spots[f * 3 + 1] >>> 1)'],
  ['[false, "fromId", "fromField", "sortOrder"]', '[false, "fromId", "sortOrder"]'],
  ['[false, "menuId", "parentId", "sortOrder"]', '[false, "menuId"]'],
  ['ids.length < q.limit', 'ids.length < q.limit - 1'],
  ['if (q.after !== null || q.authorId === 0) return undefined', ''],
  ['q.limit, q.authorId ?? 0, relations', 'q.limit, 0, relations'],
  ['if (!isPublished(o)) return HIDDEN', '', JSON_TS],
  ['o.n += size\n', 'o.n += size - 1\n', JSON_TS],
  ['else if (c === 10) short = 110', '', JSON_TS],
  ['c !== QUOTE && c !== BACKSLASH', 'c !== QUOTE', JSON_TS],
  ['o.b![at + 11] = 84', '', JSON_TS],
  ['if (c === SLASH && o.n > from && o.b![o.n - 1] === SLASH) return', '', JSON_TS],
  ['ln !== 2 || r[locale] !== 101', 'ln !== 2 || r[locale] === 101', JSON_TS],
  ['if (same) byte(o, COMMA)', 'if (any) byte(o, COMMA)', JSON_TS],
  ['if (count === limit) {', 'if (count > limit) {', JSON_TS],
  ['o.more = true\n', '', JSON_TS],
  ['  o.lastTime = lastTime\n', '', JSON_TS],
  ['none !== root || (', '(', JSON_TS],
  ['if (size === 2 && r[name] === 101', 'if (size === 2 && r[name] === 100', JSON_TS],
  ['indexTree(items, 0), k, kn', 'indexTree(items, 0), k, 0', JSON_TS],
  ['if (!o.full && k <= o.b!.length - o.n) return true', 'return true', JSON_TS],
  ['.replace("T", " ")', '', ANSWERS],
  ['time === 0 ? null', 'time !== 0 ? null', ANSWERS],
  ['(cut < 0 ? 0 : 1), at', '0, at', ANSWERS],
]
const start = (cwd, args, env = {}) => { const c = spawn(process.execPath, args, { cwd, env: { ...process.env, CLOCK: "2026-12-28 12:00:00", ...env } }); c.text = ""; c.stdout.on("data", d => c.text += d); c.stderr.on("data", d => c.text += d); c.end = new Promise(d => c.on("close", d)); return c }
const ready = async c => { for (let i = 0; i < 200 && !c.text.includes("ready") && c.exitCode === null; i++) await new Promise(d => setTimeout(d, 50)) }
let missed = 0
async function run(i) {
  const [from, to, file = DB] = plants[i], source = readFileSync(file, "utf8"), dir = join(root, String(i)), port = 4800 + 4 * i
  for (const d of ["app", "src"]) cpSync(d, join(dir, d), { recursive: true })
  cpSync("test/disk.sim.ts", join(dir, "src/disk.ts")); cpSync("test/sync.sim.ts", join(dir, "src/sync.ts")); cpSync("package.json", join(dir, "package.json")); symlinkSync(resolve("node_modules"), join(dir, "node_modules"))
  if (from !== "" && source.split(from).length !== 2) throw new Error("not exactly once: " + from)
  writeFileSync(join(dir, file), from === "" ? source : source.replace(from, () => to))
  const small = readFileSync(join(dir, DB), "utf8").replace("LOG = 32 << 20", "LOG = 2 << 20") // a simulated file is small
  if (!small.includes("LOG = 2 << 20")) throw new Error("the size of the log is not where it was")
  writeFileSync(join(dir, DB), small)
  writeFileSync(join(dir, "app/both.ts"), `import { loadEmperor, openEmperor } from "./db-emperor.ts"\nimport { seed } from "./seed.ts"\nimport { run } from "./server.ts"\nimport { simReset } from "../src/disk.ts"\nsimReset(1)\nawait seed(await loadEmperor("x"), 100, 0)\nawait run(openEmperor, loadEmperor)\n`)
  await start(dir, ["app/sqlite.ts", "load", join(dir, "s.db"), "100", "0"]).end
  let noticed = false, all = true, said = ""
  for (const CACHE of ["0", "1"]) {
    const db = join(dir, `s${CACHE}.db`), at = port + 2 * Number(CACHE)
    cpSync(join(dir, "s.db"), db)
    const a = start(dir, ["app/sqlite.ts", "serve", db, String(at)], { CACHE }), b = start(dir, ["app/both.ts", "serve", "x", String(at + 1)], { MEMORY: "64", CACHE })
    await ready(a); await ready(b)
    const c = start(dir, ["app/compare.ts", "100", "1200", String(at), String(at + 1)]), limit = setTimeout(() => c.kill(), 40_000), code = await c.end
    clearTimeout(limit); a.kill(); b.kill(); await a.end; await b.end
    if (code !== 0) all = false
    if (code !== 0 && /DIFFERENT|WRONG/.test(c.text)) noticed = true
    said += `cache ${CACHE}: ${c.text.slice(-500)}\n${b.text.slice(-900)}\n`
    if (noticed) break
  }
  const good = i === 0 ? all : noticed
  if (!good) { missed++; console.log(`${i === 0 ? "FAILS WITHOUT A MISTAKE" : "MISSED"} ${from}\n${said}`) }
}
await run(0)
if (missed === 0) for (let i = 1; i < plants.length; i += 4) await Promise.all([0, 1, 2, 3].filter(k => i + k < plants.length).map(k => run(i + k)))
rmSync(root, { recursive: true })
console.log(`app plants: ${plants.length - 1} mistakes, ${missed} not caught`)
process.exit(missed > 0 ? 1 : 0)
