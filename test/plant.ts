// plant.ts [name] [file]: puts one mistake at a time into a copy of the sources; the named test must fail each time.
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"

type Plant = [test: string, file: string, from: string, to: string]
const plants: Plant[] = JSON.parse(readFileSync("test/plants.json", "utf8"))
const root = mkdtempSync(join(tmpdir(), "plant-"))
const chosen = plants.filter(p => !process.argv[2] || p[0] === process.argv[2]).filter(p => !process.argv[3] || p[1] === process.argv[3])
// Without a mistake each test must pass, or its failures say nothing.
const clean: Plant[] = [...new Set(chosen.map(p => p[0]))].map(test => [test, "src/page.ts", "export const PAGE = 16384", "export const PAGE = 16384 "])
const wanted = [...clean, ...chosen]
let missed = 0, next = 0, endless = 0
const limit = new Map<string, number>() // ten times what a test needs without a mistake
const ARGS: Record<string, string[]> = { crash: ["1", "24"], backup: ["1", "24"], tree: ["1", "12", "3000"], tables: ["1", "4"], catalog: ["1", "12"], alter: ["1", "4"], lib: ["1", "6"], steps: ["1", "6", "97"], large: ["6"], find: ["1", "20"], view: ["1", "16"], answer: ["1", "20"], "long-sim": ["d", "3", "15", "3000", "90", "512"] }

const running = new Set<ReturnType<typeof spawn>>()
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "SIGALRM"] as const) process.on(signal, () => { // no test may go on alone
  for (const child of running) child.kill("SIGKILL")
  rmSync(root, { recursive: true, force: true })
  process.exit(1)
})

function run(i: number): Promise<void> {
  const [test, file, from, to] = wanted[i], dir = join(root, String(i))
  cpSync("src", join(dir, "src"), { recursive: true })
  cpSync("test", join(dir, "test"), { recursive: true })
  cpSync("lib", join(dir, "lib"), { recursive: true })
  if (test === "answer") for (const folder of ["server", "js"]) cpSync(folder, join(dir, folder), { recursive: true })
  cpSync("package.json", join(dir, "package.json"))
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"))
  const onDisk = test === "crash" || test === "damage" || test === "transactions" || test === "large" || test === "find" || test === "view" || test === "answer" || test === "tables" || test === "shared" || test === "errors" || test === "catalog" || test === "alter" || test === "lib" || test === "steps" || test === "long-sim" || test === "backup"
  if (onDisk) for (const f of ["disk", "sync"]) cpSync(`test/${f}.sim.ts`, join(dir, `src/${f}.ts`))
  if (onDisk) writeFileSync(join(dir, "lib/emperordb.ts"), readFileSync("lib/emperordb.ts", "utf8").replace("const LOG = 32 << 20", "const LOG = 1 << 20"))
  const text = readFileSync(join(dir, file), "utf8")
  if (text.split(from).length !== 2) throw new Error(`${file} has not exactly one: ${from}`)
  writeFileSync(join(dir, file), text.replace(from, () => to))
  const began = Date.now()
  return new Promise(done => {
    const child = spawn(process.execPath, [test === "answer" ? "server/answer.test.ts" : `test/${test}.ts`, ...(ARGS[test] ?? [])], { cwd: dir, timeout: limit.get(test) ?? 120_000 })
    running.add(child)
    let out = ""
    child.stdout.on("data", d => out += d)
    child.stderr.on("data", d => out += d)
    child.on("close", (code, signal) => {
      running.delete(child)
      // An exception or a run without end is noticed too; a mistake that does not even parse proves nothing.
      const caught = code !== 0 && !/SyntaxError|ReferenceError|ERR_MODULE/.test(out)
      if (i < clean.length) {
        limit.set(test, Math.max(10_000, 10 * (Date.now() - began)))
        console.log(`${test} without a mistake: ${Date.now() - began} ms`)
        if (code !== 0) { missed++; console.log(`${test} FAILS WITHOUT A MISTAKE\n${out.slice(0, 400)}`) }
      } else if (signal !== null) { endless++; console.log(`WITHOUT END ${file}: ${from}  ->  ${to}`) }
      else if (!caught) { missed++; console.log(`MISSED (exit ${code}) ${file}: ${from}  ->  ${to}\n${out.slice(0, 400)}`) }
      done()
    })
  })
}
await Promise.all(clean.map(() => run(next++)))
if (missed > 0) process.exit(1)
async function worker(): Promise<void> { while (next < wanted.length) await run(next++) }
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker))
rmSync(root, { recursive: true })
console.log(`plants: ${chosen.length} mistakes, ${missed} not caught, ${endless} ran without end`)
process.exit(missed > 0 ? 1 : 0)
