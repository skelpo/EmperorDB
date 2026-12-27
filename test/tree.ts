// tree.ts [first seed] [seeds] [steps]: random changes against a sorted list of keys.

import { type Engine, freeEngine, newEngine, NOT_FOUND, OK, CHANGED } from "../src/engine.ts"
import { find, insert, newTree, remove } from "../src/tree.ts"
import { cursorStatus, freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { copyCellOut, pageCount, rowCount, setSeq, treeHeight } from "../src/access.ts"

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 12), steps = Number(process.argv[4] ?? 6000)
let rng = 0
function random(n: number): number { // xorshift, the same everywhere
  rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5
  return (rng >>> 0) % n
}
const text = (b: Uint8Array, n: number): string => { let s = ""; for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]); return s }
const key = new Uint8Array(1024), value = new Uint8Array(4096), row = new Uint8Array(8192)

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
function makeValue(kind: number): number {
  const n = kind === 0 ? random(8) : random(10) === 0 || kind === 3 ? 4096 - random(3) : random(400)
  const b = random(256)
  for (let i = 0; i < n; i++) value[i] = (b + i * 3) & 255
  return n
}
function fail(seed: number, step: number, what: string): never {
  console.log(`FAILED seed ${seed} step ${step}: ${what}`)
  process.exit(1)
}

let highest = 0, most = 0
for (let seed = first; seed < first + seeds; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  const e: Engine = newEngine(6000), c = newCursor(), kind = seed % 4
  if (newTree(e) !== OK) fail(seed, 0, "newTree")
  const model = new Map<string, string>()
  let seq = 0n, peak = 0
  for (let step = 0; step < steps; step++) {
    // Phases that grow and phases that shrink, down to nothing.
    const phase = Math.floor(step / (steps / 4)) % 2
    const kn = makeKey(kind), k = text(key, kn), grow = phase === 0 ? 75 : 15
    setSeq(e, ++seq)
    if (random(100) < grow) {
      const vn = makeValue(kind)
      if (insert(e, key, kn, value, vn) !== OK) fail(seed, step, "insert")
      model.set(k, text(value, vn))
    } else {
      let gone = k
      if (model.size > 0 && random(4) > 0) { // a key that is there
        seek(e, c, key, kn)
        const at = next(e, c)
        if (at !== 0) {
          copyCellOut(e, at, row)
          const n = row[0] | (row[1] << 8)
          for (let i = 0; i < n; i++) key[i] = row[4 + i]
          gone = text(key, n)
          if (!model.has(gone)) fail(seed, step, "a cursor gave a key that is not there")
          if (remove(e, key, n) !== OK) fail(seed, step, "remove")
          if (next(e, c) !== 0 || cursorStatus(c) !== CHANGED) fail(seed, step, "a cursor goes on after a change")
          model.delete(gone)
          continue
        }
      }
      if (remove(e, key, kn) !== (model.has(k) ? OK : NOT_FOUND)) fail(seed, step, "remove of any key")
      model.delete(k)
    }
    const probe = makeKey(kind), p = text(key, probe), at = find(e, key, probe), want = model.get(p)
    if ((at !== 0) !== (want !== undefined)) fail(seed, step, "find says " + (at !== 0))
    if (at !== 0) {
      copyCellOut(e, at, row)
      const n = row[2] | (row[3] << 8)
      if (n !== want!.length || text(row.subarray(4 + probe), n) !== want) fail(seed, step, "wrong value")
    }
    if (pageCount(e) > peak) peak = pageCount(e)
    if (step % (kind === 0 ? 97 : 499) === 0 || step === steps - 1) {
      const problem = treeProblem(e)
      if (problem !== 0) fail(seed, step, "tree problem " + problem)
      if (Number(rowCount(e)) !== model.size) fail(seed, step, `rows ${rowCount(e)}, not ${model.size}`)
      // A full scan and one from somewhere.
      const keys = [...model.keys()].sort()
      const from = random(2) === 0 ? 0 : makeKey(kind), start = from === 0 ? "" : text(key, from)
      seek(e, c, key, from)
      for (const k of keys) {
        if (k < start) continue
        const at = next(e, c)
        if (at === 0) fail(seed, step, "the scan ends early")
        copyCellOut(e, at, row)
        const n = row[0] | (row[1] << 8), m = row[2] | (row[3] << 8)
        if (text(row.subarray(4), n) !== k || text(row.subarray(4 + n), m) !== model.get(k)) fail(seed, step, "the scan gives another row")
      }
      if (next(e, c) !== 0 || cursorStatus(c) !== OK) fail(seed, step, "the scan goes on after the end")
    }
    if (treeHeight(e) > highest) highest = treeHeight(e)
  }
  for (const k of [...model.keys()]) { // empty it: one leaf is left, all other pages are free
    for (let i = 0; i < k.length; i++) key[i] = k.charCodeAt(i)
    if (remove(e, key, k.length) !== OK) fail(seed, steps, "the last removes")
  }
  if (treeProblem(e) !== 0 || Number(rowCount(e)) !== 0 || treeHeight(e) !== 1) fail(seed, steps, `an empty tree of height ${treeHeight(e)}, problem ${treeProblem(e)}`)
  if (peak > most) most = peak
  freeCursor(c)
  freeEngine(e)
}
console.log(`tree: ${seeds} seeds of ${steps} steps, at most ${most} pages, height ${highest}`)
