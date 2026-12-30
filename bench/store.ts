// store.ts <what> <folder> ...: the same as rust/src/bin/store_tool.rs, line for line.
import { type Engine } from "../src/engine.ts"
import { newCursor } from "../src/cursor.ts"
import { closeStore, create, openStore } from "../src/store.ts"
import { digest, mixedStore, readRows, scanRows, writeRows } from "../src/work.ts"
import { checkpointCount, lastSeq, pageCount, rowCount, storeStatus, waitForSyncs } from "../src/access.ts"

const [what, path, ...rest] = process.argv.slice(2), n = rest.map(Number)
const folder = new Uint8Array(path.length)
for (let i = 0; i < path.length; i++) folder[i] = path.charCodeAt(i)
function must(got: number, what: string): void { if (got !== 0) { console.log(`FAILED ${what}: ${got}`); process.exit(1) } }
function opened(frames: number): Engine {
  const e = openStore(folder, frames)
  waitForSyncs(e) // the twins must make the same files
  must(storeStatus(e), "open")
  return e
}
let from = 0n, used = process.cpuUsage()
function start(): void { used = process.cpuUsage(); from = process.hrtime.bigint() }
const since = (): number => Number(process.hrtime.bigint() - from)
function cpu(): number { const c = process.cpuUsage(); return (c.user - used.user + c.system - used.system) * 1000 }
function writes(e: Engine, first: number, rows: number, group: number): void {
  start()
  must(writeRows(e, first, rows, group), "write")
  const wall = since(), c = cpu()
  console.log(`write ${(wall / rows).toFixed(1)} cpu ${(c / rows).toFixed(1)}`)
  must(closeStore(e), "close")
}

if (what === "mixed") {
  const made = create(folder, n[3] * 4096)
  if (made !== 7) must(made, "create")
  const e = opened(n[2])
  must(mixedStore(e, n[0], n[1]), "mixed")
  console.log(`seq ${lastSeq(e)} rows ${rowCount(e, 0)} ${rowCount(e, 1)} ${rowCount(e, 2)} pages ${pageCount(e)} checkpoints ${checkpointCount(e)} digest ${digest(e)}`)
  must(closeStore(e), "close")
} else if (what === "fill") {
  must(create(folder, 64 << 20), "create")
  writes(opened(n[2]), 0, n[0], n[1])
} else if (what === "more") {
  writes(opened(n[3]), n[0], n[1], n[2])
} else if (what === "read") {
  const e = opened(n[2]), c = newCursor()
  must(scanRows(e, c) - ((n[0] * 7) >>> 0), "scan")
  readRows(e, n[0], n[1], 99)
  for (let r = 0; r < 3; r++) {
    start()
    must(readRows(e, n[0], n[1], r + 1) - ((n[1] * 7) >>> 0), "get")
    console.log("get " + (since() / n[1]).toFixed(1))
    start()
    must(scanRows(e, c) - ((n[0] * 7) >>> 0), "scan")
    console.log("scan " + (since() / n[0]).toFixed(2))
  }
  must(closeStore(e), "close")
}
