// js/finds-plant.mjs: puts one mistake at a time into a copy of js/; js/finds.mjs must notice each. EMPERORDB is the library.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
const root = mkdtempSync(join(tmpdir(), "finds-")), plants = JSON.parse(readFileSync("js/finds.plants.json", "utf8"))
let missed = 0
for (const [i, [file, from, to]] of [["js/find.mjs", "", ""], ...plants].entries()) {
  const dir = join(root, String(i)), text = readFileSync(file, "utf8")
  cpSync("js", join(dir, "js"), { recursive: true })
  if (i > 0 && text.split(from).length !== 2) throw new Error(`${file} has not exactly one: ${from}`)
  writeFileSync(join(dir, file), i > 0 ? text.replace(from, () => to) : text)
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--experimental-ffi", "--no-warnings", join(dir, "js/finds.mjs"), join(dir, "db")], { encoding: "utf8", timeout: 60_000 })
  const noticed = status !== 0 && !/SyntaxError|ReferenceError|ERR_MODULE/.test(stderr)
  if (i === 0 && status !== 0) { console.log("FAILS WITHOUT A MISTAKE\n" + stdout + stderr); process.exit(1) }
  if (i > 0 && !noticed) { missed++; console.log(`MISSED (exit ${status}) ${file}: ${from}  ->  ${to}\n${(stdout + stderr).slice(0, 300)}`) }
}
rmSync(root, { recursive: true })
console.log(`plants: ${plants.length} mistakes, ${missed} not caught`)
process.exit(missed > 0 ? 1 : 0)
