// tree.ts <rows> <reads> <mixed steps>: the same lines as rust/src/bin/tree_bench.rs.
import { freeEngine, newEngine } from "../src/engine.ts"
import { newCursor } from "../src/cursor.ts"
import { newTree } from "../src/tree.ts"
import { digest, fillRows, mixedWork, readRows, scanRows } from "../src/work.ts"
import { pageCount, rowCount, treeHeight } from "../src/access.ts"

const [n, reads, steps] = process.argv.slice(2).map(Number)
function must(ok: boolean, what: string): void { if (!ok) { console.log("FAILED " + what); process.exit(1) } }
let from = process.hrtime.bigint()
const start = (): void => { from = process.hrtime.bigint() }
const since = (): number => Number(process.hrtime.bigint() - from)

const m = newEngine(4000)
must(newTree(m) === 0 && mixedWork(m, steps, 1) === 0, "mixed")
console.log(`mixed ${steps} pages ${pageCount(m)} height ${treeHeight(m)} rows ${rowCount(m)} digest ${digest(m)}`)
freeEngine(m)
const e = newEngine(16000), c = newCursor()
must(newTree(e) === 0, "tree")
start()
must(fillRows(e, n) === 0, "insert")
console.log("insert " + (since() / n).toFixed(1))
for (let r = 0; r < 5; r++) {
  start()
  must(readRows(e, n, reads, r + 1) === (reads * 7) >>> 0, "get")
  console.log("get " + (since() / reads).toFixed(1))
  start()
  must(scanRows(e, c) === (n * 7) >>> 0, "scan")
  console.log("scan " + (since() / n).toFixed(2))
}
console.log(`rows ${n} pages ${pageCount(e)} height ${treeHeight(e)} digest ${digest(e)}`)
