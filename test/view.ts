// A state that is read in steps while others change the trees, on the simulated disk: random changes, several views, each compared with
// a record of what was there when it was opened. view.ts [first seed] [seeds]
import { OK, TOO_LARGE } from "../src/engine.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openStore, put, undo } from "../src/store.ts"
import { copyCellOut, copyValueOut, lastSeq, rowCount, seenSeq, startSeeing, storeStatus, valueLength } from "../src/access.ts"
import { cursorStatus, freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { closeView, copyCount, enterView, isLost, keptCount, leaveView, openView } from "../src/view.ts"
import { simReset } from "../src/disk.ts"

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 20), TREES = 3, BLOCK = 4096
const folder = new Uint8Array([118]), cell = new Uint8Array(8192), got = new Uint8Array(40000), v = new Uint8Array(40000)
let seed = 0, step = 0, x = 1, compared = 0, lost = 0, most = 0, steps = 0
function fail(what: string): never { console.log(`FAILED seed ${seed}, step ${step}: ${what}`); process.exit(1) }
function random(n: number): number {
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5
  return (x >>> 0) % n
}
const keyOf = (i: number): Uint8Array => { const k = new Uint8Array(4 + i % 60); k.fill(7); k[0] = i >> 8; k[1] = i & 255; return k }
type Model = Map<number, number>[] // for each tree: key -> what the value is made of
const sizeOf = (c: number): number => c % 41 === 0 ? 4097 + c * 131 % 35000 : c % 7 === 0 ? c * 17 % 4000 : c % 150

{ // memory full of what may not be dropped: the copies, the pages they stand in for, and as many new pages as a transaction may have
  simReset(9)
  if (create(folder, 256 * BLOCK) !== OK) fail("create")
  const e = openStore(folder, 200), N = 3000, c = newCursor(), key = (i: number): Uint8Array => new Uint8Array([i >> 16, i >> 8, i])
  const set = (i: number, n: number): number => put(e, 0, key(i), 3, v.fill(i & 255, 0, n), n, 0n)
  for (let i = 0; i < N; i++) if (set(i, 2000) !== OK) fail("put")
  const id = openView(e)
  for (let i = 0; copyCount(e) < 50; i += 8) if (set(i, 1999) !== OK) fail("change")
  if (checkpoint(e) !== OK || begin(e, 1n) !== OK) fail("checkpoint")
  let fit = 0
  for (let i = N, status = OK as number; status === OK; i++) { fit = i; status = set(i, 2000); if (status !== OK && status !== TOO_LARGE) fail(`put gives ${status}`) }
  if (undo(e) !== OK || begin(e, 1n) !== OK) fail("undo")
  for (let i = N; i < fit; i++) if (set(i, 2000) !== OK) fail("put again")
  if (end(e) !== OK) fail("end")
  const kept = enterView(e, id); let n = 0
  if (kept) { seek(e, c, 0, key(0), 0); while (next(e, c) !== 0) n++; leaveView(e, id) }
  if (storeStatus(e) !== OK || n !== (kept ? N : 0)) fail(`full memory: ${n} rows, the database says ${storeStatus(e)}`)
  closeView(e, id); freeCursor(c)
  if (set(1, 5) !== OK || closeStore(e) !== OK) fail("it does not go on")
}
for (seed = first; seed < first + seeds; seed++) {
  x = (seed * 2654435761 + 1) >>> 0
  simReset(seed)
  // Every fourth has more pages than memory, and so few changes that a view still gets to its end.
  const large = seed % 4 === 3, KEYS = large ? 5000 : 900
  const frames = large ? 350 + random(200) : seed % 4 === 0 ? 56 + random(30) : seed % 4 === 1 ? 300 + random(1500) : 8000 + random(8000)
  if (create(folder, 256 * BLOCK) !== OK) fail("create")
  const e = openStore(folder, frames)
  let model: Model = Array.from({ length: TREES }, () => new Map()), number = 0
  const views: { id: number, model: Model, tree: number, keys: number[], at: number, seq: bigint, c: ReturnType<typeof newCursor> }[] = []
  const change = (inside = false): boolean => { // false when a transaction has become too large
    const t = random(TREES), i = random(KEYS), k = keyOf(i)
    if (random(5) < 2) {
      const status = del(e, t, k, k.length, 0n)
      if (status === TOO_LARGE && inside) return false
      const was = model[t].delete(i)
      if (status !== (was ? 0 : 1)) fail(`delete gives ${status}`)
    } else {
      const c = ++number, n = sizeOf(c)
      for (let j = 0; j < n; j++) v[j] = (c + j) & 255
      const status = put(e, t, k, k.length, v, n, 0n)
      if (status === TOO_LARGE && inside) return false
      if (status !== OK) fail(`put of ${n} bytes gives ${status}`)
      model[t].set(i, c)
    }
    return true
  }
  const show = (): void => {
    const id = openView(e)
    if ((id < 0) !== (views.length === 8)) fail(`view ${id} with ${views.length} open`)
    if (id >= 0) views.push({ id, model: copy(), tree: -1, keys: [], at: 0, seq: BigInt(lastSeq(e)), c: newCursor() })
  }
  const copy = (): Model => model.map(m => new Map(m))
  for (let i = 0; i < (large ? 12000 : 1500); i++) change()
  for (step = 0; step < 900; step++) {
    const what = random(100)
    if (what < 45) for (let n = large ? 0 : random(8); n >= 0; n--) change()
    else if (what < 52) { // a transaction, half of them taken back
      const before = copy()
      let back = random(2) === 0
      if (begin(e, 1n) !== OK) fail("begin")
      for (let n = seed % 4 === 0 && random(3) === 0 ? 3000 : random(large ? 4 : 30); n >= 0; n--) if (!change(true)) { back = true; break }
      if ((back ? undo(e) : end(e)) !== OK) fail("the end of a transaction")
      if (back) model = before
    } else if (what < 55) { if (commit(e) !== OK) fail("commit") }
    else if (what < 57) { if (checkpoint(e) !== OK) fail("checkpoint") }
    else if (what < 58 && !large) {
      const had = model[0].size > 0
      for (const i of [...model[0].keys()]) { const k = keyOf(i); if (del(e, 0, k, k.length, 0n) !== OK) fail("empty") }
      model[0].clear()
      show() // for this view the tree became empty by what was before it, not by what comes now
      const k = keyOf(1)
      if (put(e, 0, k, k.length, v, 9, 0n) !== OK || del(e, 0, k, k.length, 0n) !== OK) fail("empty again")
      const w = views[views.length - 1]
      if (had && w.seq === BigInt(lastSeq(e)) - 2n && enterView(e, w.id)) { // who hears that it is empty has to wait for the change that emptied it, and for no later one
        const c = newCursor()
        startSeeing(e, 0n)
        seek(e, c, 0, keyOf(0), 0)
        if (next(e, c) !== 0 || BigInt(seenSeq(e)) !== w.seq) fail(`an empty tree is from change ${seenSeq(e)}, not ${w.seq}`)
        leaveView(e, w.id)
        freeCursor(c)
      }
    } else if (what < 66) show()
    else if (views.length > 0) { // some rows of one of them
      const i = random(views.length), w = views[i]
      let over = false
      if (!enterView(e, w.id)) { lost++; if (!isLost(e, w.id)) fail("it is not lost") ; over = true }
      else {
        startSeeing(e, 0n)
        for (let n = 1 + random(large ? 2500 : 250); n > 0 && !over; n--) {
          if (w.at === w.keys.length) {
            if (w.tree >= 0 && (next(e, w.c) !== 0 || cursorStatus(w.c) !== OK)) fail(`tree ${w.tree} has more rows, or the cursor says ${cursorStatus(w.c)}`)
            if (++w.tree === TREES) { over = true; steps++; break }
            w.keys = [...w.model[w.tree].keys()].sort((a, b) => a - b)
            w.at = 0
            if (Number(rowCount(e, w.tree)) !== w.keys.length) fail("the number of rows")
            seek(e, w.c, w.tree, keyOf(0), 0)
            continue
          }
          const at = next(e, w.c), key = w.keys[w.at++], c = w.model[w.tree].get(key)!
          if (at === 0) fail(`a row is missing, the cursor says ${cursorStatus(w.c)}`)
          const size = valueLength(e, at)
          copyCellOut(e, at, cell)
          if (cell[4] * 256 + cell[5] !== key || size !== sizeOf(c)) fail(`key ${cell[4] * 256 + cell[5]}, not ${key}`)
          if (!copyValueOut(e, at, got)) fail("a value cannot be read")
          for (let j = 0; j < size; j++) if (got[j] !== ((c + j) & 255)) fail(`the value of key ${key} at ${j}`)
          compared++
        }
        if (BigInt(seenSeq(e)) > w.seq) fail(`it has seen change ${seenSeq(e)}, and is from ${w.seq}`)
        leaveView(e, w.id)
      }
      if (over || random(40) === 0) { closeView(e, w.id); freeCursor(w.c); views.splice(i, 1) }
    }
    if (storeStatus(e) !== OK) fail(`the database says ${storeStatus(e)}`)
    most = Math.max(most, copyCount(e))
    if (views.length === 0 && copyCount(e) !== 0) fail("copies that nobody needs")
    if (step % 20 === 0 && keptCount(e) !== copyCount(e)) fail(`${keptCount(e)} frames are kept for ${copyCount(e)} copies`)
  }
  for (const w of views) { closeView(e, w.id); freeCursor(w.c) }
  if (copyCount(e) !== 0) fail("copies are left")
  for (let t = 0; t < TREES; t++) if (Number(rowCount(e, t)) !== model[t].size) fail("the number of rows now")
  const problem = treeProblem(e)
  if (problem !== 0) fail(`check.ts says ${problem} of the trees now`)
  if (closeStore(e) !== OK) fail("close")
  const f = openStore(folder, 300) // what the files have is the state of now
  for (let t = 0; t < TREES; t++) {
    const c = newCursor()
    seek(f, c, t, keyOf(0), 0)
    for (const key of [...model[t].keys()].sort((a, b) => a - b)) {
      const at = next(f, c)
      if (at === 0) fail("a row is missing in the files")
      copyCellOut(f, at, cell)
      if (cell[4] * 256 + cell[5] !== key || valueLength(f, at) !== sizeOf(model[t].get(key)!)) fail("another row in the files")
    }
    if (next(f, c) !== 0) fail("more rows in the files")
    freeCursor(c)
  }
  if (closeStore(f) !== OK) fail("close again")
}
console.log(`views: ${seeds} seeds, ${compared} rows compared, ${steps} views read to their end, ${lost} lost, at most ${most} copies`)
