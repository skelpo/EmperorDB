// long.ts <folder> <seed> <rounds> <keys> <frames> <size of a log in KB> [memory]: long use in one run. The database fills up, shrinks almost to nothing and
// is half replaced, again and again, with long values, transactions, some taken back, and new opens. After each round everything
// is compared with a record of what must be there. Neither the files nor the memory may grow from one such cycle to the next.
// The numbers of changes and of operations pass 2^32 on the way.
// `memory` checks the memory too, for the compiled program: that of Node also grows while nothing is kept.
import { closeStore, begin, checkpoint, commit, create, del, end, openStore, put, undo } from "../src/store.ts"
import { find } from "../src/tree.ts"
import { newCursor, next, seek, cursorStatus, freeCursor } from "../src/cursor.ts"
import { checkpointCount, copyValueOut, lastSeq, pageCount, rowCount, setOperation, setSeq, storeStatus, valueLength } from "../src/access.ts"
import { treeProblem } from "../src/check.ts"
import { pagesOf, piecesOf } from "../src/long.ts"

const path = process.argv[2], [seed, rounds, KEYS, frames, logSize] = process.argv.slice(3).map(Number)
const folder = new Uint8Array(path.length)
for (let i = 0; i < path.length; i++) folder[i] = path.charCodeAt(i)
const TREES = 3, LONGEST = 40000, FULL = [90, 3, 50] // per cent of the keys that are there at the end of a round
let x = (seed * 2654435761 + 1) >>> 0
function random(n: number): number {
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5
  return (x >>> 0) % n
}
function mix(n: number): number {
  let h = Math.imul(n ^ (n >>> 16), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  return (h ^ (h >>> 16)) >>> 0
}
function fail(what: string): never { console.log(`FAILED round ${round}: ${what}`); process.exit(1) }
function must(status: number, what: string): void { if (status !== 0) fail(`${what} gives ${status}`) }

const k = new Uint8Array(1100), v = new Uint8Array(LONGEST), got = new Uint8Array(LONGEST)
/** Key i: some are long, and neighbours in the order are far apart in i. */
function keyOf(i: number): number {
  const n = i % 97 === 0 ? 300 + i % 700 : 8 + i % 50
  k.fill(9, 0, n)
  const h = mix(i)
  for (let b = 0; b < 4; b++) { k[b] = (h >>> (24 - 8 * b)) & 255; k[4 + b] = (i >>> (8 * b)) & 255 }
  return n
}
function sizeOf(c: number): number {
  const r = mix(c ^ 0x5bd1e995)
  return r % 50 === 0 ? 4097 + (r >>> 8) % (LONGEST - 4097) : r % 10 === 0 ? (r >>> 8) % 3000 : (r >>> 8) % 200
}
/** The value of change c. */
function valueOf(c: number): number {
  const n = sizeOf(c)
  for (let i = 0; i < n; i++) v[i] = (c + i * 3) & 255
  return n
}

const last = new Uint32Array(KEYS) // the change that key i has its value from, 0: it is not there
let long = 0, mostLong = 0 // pages of long values now, and the most there have been
let there = 0, change = 0, round = 0, undone = 0, opens = 0, checkpoints = 0
must(create(folder, logSize * 1024), "create")
let e = openStore(folder, frames)
must(storeStatus(e), "open")
setSeq(e, 4294967296n - BigInt(KEYS)) // the numbers pass 2^32 in the first round
must(checkpoint(e), "checkpoint")

/** Key i has its value from change c now. */
function set(i: number, c: number): void {
  for (const [one, sign] of [[last[i], -1], [c, 1]]) if (one !== 0 && sizeOf(one) > 4096) long += sign * (pagesOf(sizeOf(one)) + piecesOf(sizeOf(one)) / 8)
  last[i] = c
  if (long > mostLong) mostLong = long
}
function reopen(): void {
  const seq = lastSeq(e)
  checkpoints += checkpointCount(e)
  must(closeStore(e), "close")
  e = openStore(folder, frames)
  must(storeStatus(e), "open")
  if (lastSeq(e) !== seq) fail(`after an open the last change is ${lastSeq(e)}, not ${seq}`)
  setOperation(e, 4294967295 - random(3 * frames))
  opens++
}
function verify(): void {
  const problem = treeProblem(e)
  if (problem !== 0) fail(`tree problem ${problem}`)
  const counts = [0, 0, 0]
  for (let i = 0; i < KEYS; i++) {
    const kn = keyOf(i), at = find(e, i % TREES, k, kn)
    if ((at !== 0) !== (last[i] !== 0)) fail(`key ${i} is ${at !== 0 ? "" : "not "}there`)
    if (at === 0) { must(storeStatus(e), "find"); continue }
    counts[i % TREES]++
    const vn = valueOf(last[i])
    if (valueLength(e, at) !== vn || !copyValueOut(e, at, got)) fail(`the length of key ${i}`)
    for (let j = 0; j < vn; j++) if (got[j] !== v[j]) fail(`byte ${j} of key ${i}`)
  }
  const c = newCursor()
  for (let t = 0; t < TREES; t++) {
    let n = 0
    seek(e, c, t, k, 0)
    while (next(e, c) !== 0) n++
    must(cursorStatus(c), "cursor")
    if (n !== counts[t] || rowCount(e, t) !== BigInt(n)) fail(`tree ${t} has ${n} rows, ${rowCount(e, t)} counted, ${counts[t]} expected`)
  }
  freeCursor(c)
}
/** One change that brings the number of keys nearer to `goal`. */
function step(goal: number, kept: number[] | null): void {
  let i = random(KEYS)
  const remove = there > goal ? random(16) !== 0 : random(16) === 0
  if (remove) for (let tries = 0; last[i] === 0 && tries < 40; tries++) i = random(KEYS)
  if (random(16) === 0) { // a key that is not there: nothing happens
    const none = random(KEYS)
    if (last[none] === 0 && del(e, none % TREES, k, keyOf(none), 0n) !== 1) fail(`key ${none} can be deleted`)
  }
  if (remove && last[i] === 0) return
  if (kept) kept.push(i, last[i])
  const kn = keyOf(i)
  if (remove) {
    must(del(e, i % TREES, k, kn, 0n), "del")
    set(i, 0)
    there--
  } else {
    const c = ++change
    must(put(e, i % TREES, k, kn, v, valueOf(c), 0n), "put")
    if (last[i] === 0) there++
    set(i, c)
  }
}

const pages: number[] = [], others: number[] = [], memory: number[] = []
for (round = 1; round <= rounds; round++) {
  const goal = Math.floor(KEYS * FULL[(round - 1) % 3] / 100)
  // First to the goal, then as many changes again around it.
  for (let more = Math.floor(KEYS / 2), near = false; !near || more > 0; ) {
    if (!near && Math.abs(there - goal) <= KEYS / 100) near = true
    if (near) more--
    if (random(20) === 0) {
      const kept: number[] = [], n = 1 + random(12), before = there
      must(begin(e, 0n), "begin")
      for (let j = 0; j < n; j++) step(goal, kept)
      if (random(4) === 0) {
        must(undo(e), "undo")
        for (let j = kept.length - 2; j >= 0; j -= 2) set(kept[j], kept[j + 1])
        there = before
        undone++
      } else must(end(e), "end")
    } else step(goal, null)
    if (random(50 + Math.floor(KEYS / 100)) === 0) must(commit(e), "commit")
  }
  must(commit(e), "commit")
  if (random(2) === 0) reopen()
  verify()
  pages.push(pageCount(e))
  others.push(Math.round(pageCount(e) - mostLong))
  memory.push(Math.round(process.memoryUsage().rss / 1048576))
  // From the third cycle on nothing may grow any more, but for the pages that the long values once needed at the same time:
  // how many of these there are is chance. A transaction keeps the pages it frees until it has ended.
  if (round > 9) {
    const had = Math.max(...others.slice(0, 6)), now = others[round - 1]
    if (now > 1.05 * had + 20) fail(`${now} pages without those of long values, there were ${had} in the first two cycles`)
  }
}
round = rounds
reopen()
verify()
if (lastSeq(e) <= 4294967296n) fail("the numbers did not pass 2^32")
if (process.argv[8] === "memory") { // needs 15 rounds
  const had = Math.max(...memory.slice(6, 12)), now = Math.max(...memory.slice(-3))
  if (now > 1.15 * had + 8) fail(`memory grew from ${had} to ${now} MB`)
}
must(closeStore(e), "close")
const some = (a: number[]): string => a.filter((_, i) => i % Math.ceil(a.length / 12) === 0).join(" ")
console.log(`long: ${rounds} rounds, ${change} puts, ${undone} transactions taken back, ${opens} opens, ${checkpoints} checkpoints, pages ${some(pages)}, without long values ${some(others)}, memory ${some(memory)} MB, 0 failed`)
