// kill.ts <child program> <empty folder> <kills> <lanes>: starts the child, kills it at a random time, again and
// again on the same files. It may only ever kill the process that it started itself.
import { spawn } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

const [program, folder, kills, lanes] = [process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5])]
const CHECKED = 1n << 62n
let early = 0, writing = 0, changes = 0, failed = false

/** One life of the child. Returns the highest confirmed number, or null after a fault. */
function life(path: string, seed: number, confirmed: bigint | null, wait: number): Promise<bigint | null> {
  return new Promise(done => {
    const child = spawn(program, [path, String(seed), confirmed === null ? "new" : String(confirmed)], { stdio: ["ignore", "pipe", "inherit"] })
    const parts: Buffer[] = []
    // One in four is killed at any time from its start, most of these in recovery; the others while they write.
    const anywhere = Math.random() < 0.25
    let timer = setTimeout(() => child.kill("SIGKILL"), anywhere ? wait : 20_000)
    child.stdout.on("data", (b: Buffer) => {
      parts.push(b)
      if (parts.length > 1 || anywhere) return
      clearTimeout(timer)
      timer = setTimeout(() => child.kill("SIGKILL"), wait)
    })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      if (signal !== "SIGKILL") {
        console.log(`FAILED ${path} seed ${seed}: the child ended by itself with ${code ?? signal}, confirmed ${confirmed}`)
        failed = true
        return done(null)
      }
      const all = Buffer.concat(parts)
      let checked = false, best = confirmed ?? 0n
      for (let i = 0; i + 8 <= all.length; i += 8) {
        const x = all.readBigUInt64LE(i)
        if (x === CHECKED) checked = true
        else if (x > best) best = x
      }
      if (checked) writing++; else early++
      done(best)
    })
  })
}
async function lane(l: number): Promise<void> {
  const path = join(folder, "k" + l), seed = 1000 + l
  rmSync(path, { recursive: true, force: true })
  mkdirSync(path, { recursive: true })
  let confirmed: bigint | null = null
  for (let i = 0; i < Math.ceil(kills / lanes) && !failed; i++) {
    const best: bigint | null = await life(path, seed, confirmed, Math.random() * 60)
    if (best === null) return // the files stay for a look
    confirmed = best
  }
  changes += Number(confirmed)
  if (!failed) rmSync(path, { recursive: true, force: true })
}
const from = Date.now()
await Promise.all(Array.from({ length: lanes }, (_, l) => lane(l)))
console.log(`kill: ${early + writing} kills (${writing} while writing, ${early} before the check was done), ${changes} confirmed changes, ` +
  `${failed ? "FAILED" : "none lost"}, ${Math.round((Date.now() - from) / 1000)} s`)
process.exit(failed ? 1 : 0)
