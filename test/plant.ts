// plant.ts [name]: puts one mistake at a time into a copy of the sources; the named test must fail each time.
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"

type Plant = [test: string, file: string, from: string, to: string]
const plants: Plant[] = JSON.parse(readFileSync("test/plants.json", "utf8"))
const root = mkdtempSync(join(tmpdir(), "plant-"))
const wanted = plants.filter(p => !process.argv[2] || p[0] === process.argv[2])
let missed = 0, next = 0

function run(i: number): Promise<void> {
  const [test, file, from, to] = wanted[i], dir = join(root, String(i))
  cpSync("src", join(dir, "src"), { recursive: true })
  cpSync("test", join(dir, "test"), { recursive: true })
  cpSync("package.json", join(dir, "package.json"))
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"))
  const onDisk = test === "crash" || test === "damage"
  if (onDisk) cpSync("test/disk.sim.ts", join(dir, "src/disk.ts"))
  const text = readFileSync(file, "utf8")
  if (text.split(from).length !== 2) throw new Error(`${file} has not exactly one: ${from}`)
  writeFileSync(join(dir, file), text.replace(from, () => to))
  return new Promise(done => {
    const child = spawn(process.execPath, [`test/${test}.ts`, ...(test === "crash" ? ["1", "60"] : [])], { cwd: dir, timeout: 20_000 })
    let out = ""
    child.stdout.on("data", d => out += d)
    child.stderr.on("data", d => out += d)
    child.on("close", code => {
      // An exception or a run without end is noticed too; a mistake that does not even parse proves nothing.
      const caught = code !== 0 && !/SyntaxError|ReferenceError|ERR_MODULE/.test(out)
      if (!caught) { missed++; console.log(`MISSED (exit ${code}) ${file}: ${from}  ->  ${to}\n${out.slice(0, 400)}`) }
      done()
    })
  })
}
async function worker(): Promise<void> { while (next < wanted.length) await run(next++) }
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker))
rmSync(root, { recursive: true })
console.log(`plants: ${wanted.length} mistakes, ${missed} not caught`)
process.exit(missed > 0 ? 1 : 0)
