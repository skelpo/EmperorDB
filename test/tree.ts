// tree.ts [first seed] [seeds] [steps]: random changes against a sorted list of keys.

import { type Engine, freeEngine, newEngine, NOT_FOUND, OK, CHANGED } from "../src/engine.ts"
import { find, insert, remove } from "../src/tree.ts"
import { cursorStatus, freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { freeOld } from "../src/long.ts"
import { copyCellOut, copyValueOut, valueLength, pageCount, rowCount, setSeq, treeHeight } from "../src/access.ts"

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 12), steps = Number(process.argv[4] ?? 6000)
let rng = 0
function random(n: number): number { // xorshift, the same everywhere
  rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5
  return (rng >>> 0) % n
}
const text = (b: Uint8Array, n: number): string => { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]); return s }
const key = new Uint8Array(1024), value = new Uint8Array(262144), long = new Uint8Array(262144), row = new Uint8Array(8192)

// Kinds of keys: short with many repeats, shared long beginnings, any length up to the limit.
function makeKey(kind: number): number {
  if (kind === 0) { const n = 1 + random(3); for (let i = 0; i < n; i++) key[i] = random(12) * 23; return n }
  if (kind === 1) { const n = 20 + random(3); for (let i = 0; i < n; i++) key[i] = i < 16 ? 7 : random(40); return n }
  if (kind === 3) { // few children in a page, so a tall tree; the difference comes late
    const n = 990 + random(35)
    for (let i = 0; i < n; i++) key[i] = i < 900 ? 9 : random(256)
    return n
  }
  const n = random(8) === 0 ? 1000 + random(25) : 1 + random(200)
  for (let i = 0; i < n; i++) key[i] = i < 2 ? random(256) : (i * 31) & 255
  return n
}
// Around the ends of a cell, of the pages of a long value and of the pieces that its rest gets.
const LONG = [4096, 4097, 6132, 6133, 8176, 8177, 10220, 10221, 12264, 12265, 16352, 16353, 18396, 18397, 32704, 32705, 60000, 262143, 262144]
let longOnes = 0
function makeValue(kind: number): number {
  const isLong = random(40) === 0
  if (isLong) longOnes++
  const n = isLong ? LONG[random(LONG.length)] : kind === 0 ? random(8) : random(10) === 0 || kind === 3 ? 4096 - random(3) : random(400)
  const b = random(256)
  for (let i = 0; i < n; i++) value[i] = (b + i * 3) & 255
  return n
}
function valueAt(e: Engine, at: number): string {
  const n = valueLength(e, at)
  return copyValueOut(e, at, long) ? text(long, n) : "not readable"
}
function fail(seed: number, step: number, what: string): never {
  console.log(`FAILED seed ${seed} step ${step}: ${what}`)
  process.exit(1)
}

let highest = 0, most = 0
for (let seed = first; seed < first + seeds; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  const e: Engine = newEngine(6000), c = newCursor(), kind = seed % 4
  const T = seed % 3 === 0 ? 0 : 999, other = 1, beside = new Uint8Array([1, 2]) // the tree tested, and one whose pages lie between its own
  let besideRows = 0
  const model = new Map<string, string>()
  let seq = 0n, peak = 0
  for (let step = 0; step < steps; step++) {
    // Phases that grow and phases that shrink, down to nothing.
    const phase = Math.floor(step / (steps / 4)) % 2
    const kn = makeKey(kind), k = text(key, kn), grow = phase === 0 ? 75 : 15
    setSeq(e, ++seq)
    if (random(4) === 0) {
      beside[0] = random(256); beside[1] = random(64)
      const there = find(e, other, beside, 2) !== 0
      if (random(100) < grow) { if (insert(e, other, beside, 2, value, random(900)) !== OK) fail(seed, step, "insert beside"); if (!there) besideRows++ }
      else { if (remove(e, other, beside, 2) !== (there ? OK : NOT_FOUND)) fail(seed, step, "remove beside"); if (there) besideRows-- }
    }
    if (random(100) < grow) {
      const vn = makeValue(kind)
      if (insert(e, T, key, kn, value, vn) !== OK || freeOld(e) !== OK) fail(seed, step, "insert")
      model.set(k, text(value, vn))
    } else {
      let gone = k
      if (model.size > 0 && random(4) > 0) { // a key that is there
        seek(e, c, T, key, kn)
        const at = next(e, c)
        if (at !== 0) {
          copyCellOut(e, at, row)
          const n = row[0] | (row[1] << 8)
          for (let i = 0; i < n; i++) key[i] = row[4 + i]
          gone = text(key, n)
          if (!model.has(gone)) fail(seed, step, "a cursor gave a key that is not there")
          if (remove(e, T, key, n) !== OK || freeOld(e) !== OK) fail(seed, step, "remove")
          if (next(e, c) !== 0 || cursorStatus(c) !== CHANGED) fail(seed, step, "a cursor goes on after a change")
          model.delete(gone)
          continue
        }
      }
      if (remove(e, T, key, kn) !== (model.has(k) ? OK : NOT_FOUND) || freeOld(e) !== OK) fail(seed, step, "remove of any key")
      model.delete(k)
    }
    const probe = makeKey(kind), p = text(key, probe), at = find(e, T, key, probe), want = model.get(p)
    if ((at !== 0) !== (want !== undefined)) fail(seed, step, "find says " + (at !== 0))
    if (at !== 0) {
      if (valueAt(e, at) !== want) fail(seed, step, "wrong value")
    }
    if (pageCount(e) > peak) peak = pageCount(e)
    if (step % (kind === 0 ? 97 : 499) === 0 || step === steps - 1) {
      const problem = treeProblem(e)
      if (problem !== 0) fail(seed, step, "tree problem " + problem)
      if (Number(rowCount(e, T)) !== model.size) fail(seed, step, `rows ${rowCount(e, T)}, not ${model.size}`)
      if (Number(rowCount(e, other)) !== besideRows) fail(seed, step, `rows beside ${rowCount(e, other)}, not ${besideRows}`)
      // A full scan and one from somewhere.
      const keys = [...model.keys()].sort()
      const from = random(2) === 0 ? 0 : makeKey(kind), start = from === 0 ? "" : text(key, from)
      seek(e, c, T, key, from)
      for (const k of keys) {
        if (k < start) continue
        const at = next(e, c)
        if (at === 0) fail(seed, step, "the scan ends early")
        copyCellOut(e, at, row)
        const n = row[0] | (row[1] << 8)
        if (text(row.subarray(4), n) !== k || valueAt(e, at) !== model.get(k)) fail(seed, step, "the scan gives another row")
      }
      if (next(e, c) !== 0 || cursorStatus(c) !== OK) fail(seed, step, "the scan goes on after the end")
    }
    if (treeHeight(e, T) > highest) highest = treeHeight(e, T)
  }
  for (const k of [...model.keys()]) { // empty it: all its pages are free
    for (let i = 0; i < k.length; i++) key[i] = k.charCodeAt(i)
    if (remove(e, T, key, k.length) !== OK || freeOld(e) !== OK) fail(seed, steps, "the last removes")
  }
  if (treeProblem(e) !== 0 || Number(rowCount(e, T)) !== 0 || treeHeight(e, T) !== 0) fail(seed, steps, `an empty tree of height ${treeHeight(e, T)}, problem ${treeProblem(e)}`)
  if (peak > most) most = peak
  freeCursor(c)
  freeEngine(e)
}
// Keys that only grow leave full pages behind, on all levels. Between them other keys grow in a tree of their own, and a key that
// is there already gets a longer value, the last one too.
const fullness: string[] = []
for (const [name, kn, vn, rows, least] of [["small rows", 8, 20, 40000, 95], ["rows", 12, 180, 20000, 95], ["long keys", 1000, 10, 3000, 91]] as const) {
  const e: Engine = newEngine(6000), c = newCursor()
  let bytes = 0, seq = 0n
  key.fill(0)
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < 4; j++) key[kn - 1 - j] = (i >>> (8 * j)) & 255
    setSeq(e, ++seq)
    if (insert(e, 5, key, kn, value, vn - 1) !== OK || insert(e, 5, key, kn, value, vn) !== OK) fail(0, i, "insert " + name)
    if (i % 7 === 0 && insert(e, 6, key, kn, value, vn) !== OK) fail(0, i, "insert beside " + name)
    bytes += (6 + kn + vn) * (i % 7 === 0 ? 2 : 1)
  }
  const problem = treeProblem(e), full = 100 * bytes / 16352 / (pageCount(e) - 1)
  fullness.push(full.toFixed(1))
  if (problem !== 0) fail(0, rows, `${name}: tree problem ${problem}`)
  if (full < least) fail(0, rows, `${name} in order: pages ${full.toFixed(1)}% full`)
  let n = 0
  seek(e, c, 5, key, 0)
  while (next(e, c) !== 0) n++
  if (n !== rows) fail(0, rows, `${name}: ${n} rows`)
  freeCursor(c)
  freeEngine(e)
}
{ // Long values share pages: replaced again and again they need little more room than their bytes, and none when they are gone.
  const e: Engine = newEngine(6000), sizes = new Map<number, number>()
  rng = 77
  let seq = 0n, bytes = 0
  const put = (i: number, n: number): void => {
    key[0] = i >>> 8; key[1] = i & 255
    value.fill(i + n & 255, 0, n)
    setSeq(e, ++seq)
    if (insert(e, 5, key, 2, value, n) !== OK || freeOld(e) !== OK) fail(0, i, "insert of a long value")
    bytes += n - (sizes.get(i) ?? 0)
    sizes.set(i, n)
  }
  for (let i = 0; i < 1000; i++) put(i, 4097 + random(16000))
  for (let i = 0; i < 6000; i++) put(random(1000), 4097 + random(16000))
  const full = 100 * bytes / 16352 / (pageCount(e) - 1), problem = treeProblem(e)
  if (problem !== 0 || full < 78) fail(0, 0, `long values: pages ${full.toFixed(1)}% full, tree problem ${problem}`)
  fullness.push(full.toFixed(1))
  for (const [i, n] of sizes) {
    key[0] = i >>> 8; key[1] = i & 255
    const at = find(e, 5, key, 2)
    if (at === 0 || valueLength(e, at) !== n || !copyValueOut(e, at, long)) fail(0, i, "a long value is not readable")
    for (let j = 0; j < n; j++) if (long[j] !== (i + n & 255)) fail(0, i, `byte ${j} of ${n}`)
  }
  const before = pageCount(e)
  for (const i of sizes.keys()) { key[0] = i >>> 8; key[1] = i & 255; setSeq(e, ++seq); if (remove(e, 5, key, 2) !== OK || freeOld(e) !== OK) fail(0, i, "remove of a long value") }
  if (treeProblem(e) !== 0) fail(0, 0, "tree problem after the last long value")
  for (let i = 0; i < 40000; i++) { key[0] = i >>> 8; key[1] = i & 255; setSeq(e, ++seq); if (insert(e, 6, key, 2, value, 300) !== OK) fail(0, i, "insert") } // all pages can be used for rows
  if (pageCount(e) > before) fail(0, 0, `${pageCount(e)} pages, there were ${before} before`)
  freeEngine(e)
}
console.log(`tree: ${seeds} seeds of ${steps} steps, at most ${most} pages, height ${highest}, ${longOnes} long values; pages ${fullness.join(", ")}% full with keys in order and with long values`)
