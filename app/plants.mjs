// plants.mjs: puts one mistake at a time into the EmperorDB layer; the comparison with SQLite must notice each. Runs in Node.js on
// the simulated disk, which is in memory, so loading and serving are one process here. The check of the revision in `save` is not among
// them: here a request does all its work in one go, so none can come between its reading and its saving.
import { spawn } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const FILE = "app/db-emperor.ts", root = mkdtempSync(join(tmpdir(), "app-plant-"))
const plants = [
  ["", ""],
  ['turnRound(key, id, at)', ''],
  ['if (after !== null && after.publishedAt !== null && id === BigInt(after.id) && !isNull(got, 0, PUBLISHED)) continue', ''],
  ['id >= BigInt(after.id)) {', 'id > BigInt(after.id)) {'],
  ['getI64(l, got, 0, AUTHOR) !== BigInt(q.authorId)', 'getI64(l, got, 0, AUTHOR) === BigInt(q.authorId)'],
  ['s.expiresAt <= now', 's.expiresAt > now'],
  ['if (status === EXISTS) { undo(e); return "slugTaken" }', 'if (status === EXISTS) { undo(e); return "conflict" }'],
  ['!changed.includes(name)) keep.set', 'true) keep.set'],
  ['b * 4294967296 + (a >>> 0)', 'b * 4294967296 + (a >>> 1)'],
  ['[false, "fromId", "fromField", "sortOrder"]', '[false, "fromId", "sortOrder"]'],
  ['[false, "menuId", "parentId", "sortOrder"]', '[false, "menuId"]'],
  ['ids.length < q.limit', 'ids.length < q.limit - 1'],
]
const source = readFileSync(FILE, "utf8")
const start = (cwd, args, env = {}) => { const c = spawn(process.execPath, args, { cwd, env: { ...process.env, CLOCK: "2026-12-28 12:00:00", ...env } }); c.text = ""; c.stdout.on("data", d => c.text += d); c.stderr.on("data", d => c.text += d); c.end = new Promise(d => c.on("close", d)); return c }
const ready = async c => { for (let i = 0; i < 200 && !c.text.includes("ready") && c.exitCode === null; i++) await new Promise(d => setTimeout(d, 50)) }
let missed = 0
async function run(i) {
  const [from, to] = plants[i], dir = join(root, String(i)), port = 4800 + 2 * i
  for (const d of ["app", "src"]) cpSync(d, join(dir, d), { recursive: true })
  cpSync("test/disk.sim.ts", join(dir, "src/disk.ts")); cpSync("test/sync.sim.ts", join(dir, "src/sync.ts")); cpSync("package.json", join(dir, "package.json")); symlinkSync(resolve("node_modules"), join(dir, "node_modules"))
  if (from !== "" && source.split(from).length !== 2) throw new Error("not exactly once: " + from)
  writeFileSync(join(dir, FILE), (from === "" ? source : source.replace(from, () => to)).replace("LOG = 64 << 20", "LOG = 2 << 20")) // a simulated file is small
  writeFileSync(join(dir, "app/both.ts"), `import { loadEmperor, openEmperor } from "./db-emperor.ts"\nimport { seed } from "./seed.ts"\nimport { run } from "./server.ts"\nimport { simReset } from "../src/disk.ts"\nsimReset(1)\nawait seed(await loadEmperor("x"), 100, 0)\nawait run(openEmperor, loadEmperor)\n`)
  await start(dir, ["app/sqlite.ts", "load", join(dir, "s.db"), "100", "0"]).end
  const a = start(dir, ["app/sqlite.ts", "serve", join(dir, "s.db"), String(port)]), b = start(dir, ["app/both.ts", "serve", "x", String(port + 1)], { MEMORY: "64" })
  await ready(a); await ready(b)
  const c = start(dir, ["app/compare.ts", "100", "1200", String(port), String(port + 1)]), limit = setTimeout(() => c.kill(), 40_000), code = await c.end
  clearTimeout(limit); a.kill(); b.kill(); await a.end; await b.end
  const good = i === 0 ? code === 0 : code !== 0 && /DIFFERENT|WRONG/.test(c.text)
  if (!good) { missed++; console.log(`${i === 0 ? "FAILS WITHOUT A MISTAKE" : "MISSED"} ${from}\n${c.text.slice(-500)}\n${b.text.slice(-900)}`) }
}
await run(0)
if (missed === 0) for (let i = 1; i < plants.length; i += 4) await Promise.all([0, 1, 2, 3].filter(k => i + k < plants.length).map(k => run(i + k)))
rmSync(root, { recursive: true })
console.log(`app plants: ${plants.length - 1} mistakes, ${missed} not caught`)
process.exit(missed > 0 ? 1 : 0)
