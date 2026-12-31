// crash.ts [first seed] [seeds]: random changes on the simulated disk, which loses its power or fails
// at a random call, also in the middle of a recovery. After each, the database must have a state that it
// went through, not older than the last one that was confirmed. Then it goes on from there.
import { type Engine, IO_ERROR, NOT_FOUND, OK, TOO_LARGE } from "../src/engine.ts"
import { begin, closeStore, commit, create, del, end, openForReading, openStore, put, undo } from "../src/store.ts"
import { cursorStatus, freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { checkpointCount, copyCellOut, copyValueOut, valueLength, durableSeq, lastSeq, pageCount, rowCount, storeStatus } from "../src/access.ts"
import { simCalls, simCrash, simPlan, simReset, simSize } from "../src/disk.ts"

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 60)
const CRASHES = 12
let rng = 0
function random(n: number): number {
  rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5
  return (rng >>> 0) % n
}
const folder = new Uint8Array([100])
const key = new Uint8Array(1024), value = new Uint8Array(262144), long = new Uint8Array(262144), row = new Uint8Array(8192)
type Change = { tree: number; key: number; size: number; value: number; put: boolean }
let place = ""
function fail(what: string): never {
  console.log(`FAILED ${place}: ${what}`)
  process.exit(1)
}
function keyOf(k: number): number { // 20 to 40 bytes, equal at the start
  const n = 20 + (k % 21)
  for (let i = 0; i < n; i++) key[i] = i < 16 ? 3 : (k >>> ((i & 1) * 8)) & 255
  return n
}
function valueOf(c: Change): void { for (let i = 0; i < c.size; i++) value[i] = (c.value + i) & 255 }

const MOST_KEYS = 900
const USED = [0, 5, 999] // the trees that get rows
/** Whether key `a` comes before key `b`, byte by byte, the shorter one first. */
function before(a: number, b: number): boolean {
  const n = keyOf(a), x = key.slice(0, n), m = keyOf(b)
  for (let i = 0; i < n && i < m; i++) if (x[i] !== key[i]) return x[i] < key[i]
  return n < m
}
const order: number[] = Array.from({ length: MOST_KEYS }, (_, i) => i).sort((a, b) => a === b ? 0 : before(a, b) ? -1 : 1)

let crashes = 0, looks = 0, looksInJournal = 0, inRecovery = 0, failures = 0, checkpoints = 0, lostTail = 0, kept = 0, outgrown = 0, together = 0, undone = 0, refused = 0, longOnes = 0
/** `history[i]` are the changes of number i + 1. */
function compare(e: Engine, history: Change[][], seq: number): void {
  const last: (Change | null)[] = new Array(3 * MOST_KEYS).fill(null) // for each tree and key the change it has its value from
  const rows = [0, 0, 0]
  for (let i = 0; i < seq; i++) for (const c of history[i]) {
    const at = c.tree * MOST_KEYS + c.key
    rows[c.tree] += (c.put ? 1 : 0) - (last[at] !== null ? 1 : 0)
    last[at] = c.put ? c : null
  }
  const problem = treeProblem(e)
  if (problem !== 0) fail("tree problem " + problem)
  for (let t = 0; t < 3; t++) {
    if (Number(rowCount(e, USED[t])) !== rows[t]) fail(`${rowCount(e, USED[t])} rows, not ${rows[t]}, at sequence ${seq}`)
    const cursor = newCursor()
    seek(e, cursor, USED[t], key, 0)
    for (let o = 0; o < MOST_KEYS; o++) {
      const k = order[o]
      const c = last[t * MOST_KEYS + k]
      if (c === null) continue
      const at = next(e, cursor)
      if (at === 0) fail("a row is missing at sequence " + seq)
      copyCellOut(e, at, row)
      const n = row[0] | (row[1] << 8), m = valueLength(e, at)
      if (n !== keyOf(k)) fail("a key of another size at sequence " + seq)
      for (let i = 0; i < n; i++) if (row[4 + i] !== key[i]) fail("another key at sequence " + seq)
      if (m !== c.size) fail("a value of another size at sequence " + seq)
      if (!copyValueOut(e, at, long)) fail("a value cannot be read at sequence " + seq)
      for (let i = 0; i < m; i++) if (long[i] !== ((c.value + i) & 255)) fail("another value at sequence " + seq)
    }
    const extra = next(e, cursor)
    if (extra !== 0 || cursorStatus(cursor) !== OK) fail(`after the last row there is ${extra}, status ${cursorStatus(cursor)}`)
    freeCursor(cursor)
  }
}

/**
 * The power goes again and again while a small database is brought in order. Each time that writes the same journal, so the
 * parts of an earlier one that lasted can make it whole before its sync.
 */
function cutAgainAndAgain(seed: number): void {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  place = "cut again, seed " + seed
  simReset(seed); simPlan(0, 0)
  if (create(folder, 4096 * 8) !== OK) fail("create")
  let e = openStore(folder, 64)
  const history: Change[][] = []
  for (let i = 0; i < 3; i++) {
    const c: Change = { tree: 0, key: i, size: 100, value: i, put: true }, n = keyOf(i)
    valueOf(c)
    if (put(e, USED[0], key, n, value, c.size, 5n) !== OK || commit(e) !== OK) fail("a change")
    history.push([c])
  }
  simPlan(1, 0); commit(e); closeStore(e); simCrash()
  for (let round = 0; round < 30; round++) {
    simPlan(1 + random(8), 0)
    e = openStore(folder, 64)
    const status = storeStatus(e)
    if (status !== OK && status !== IO_ERROR) fail(`open gives ${status} in round ${round}`)
    closeStore(e); simCrash()
  }
  e = openStore(folder, 64)
  if (storeStatus(e) !== OK) fail("the last open gives " + storeStatus(e))
  compare(e, history, 3)
  closeStore(e)
}
for (let seed = 1; seed <= 300; seed++) cutAgainAndAgain(seed)

for (let seed = first; seed < first + seeds; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  place = "seed " + seed
  simReset(seed)
  // Three sizes: all in memory, more than the memory, and many changed pages in one checkpoint.
  const kind = seed % 3, frames = kind === 0 ? 56 + random(60) : kind === 1 ? 56 + random(8) : 200 + random(100)
  const logSize = 4096 * (2 + random(kind === 2 ? 600 : 40)), keys = kind === 0 ? 20 + random(400) : 500 + random(400), group = 1 + random(20)
  const large = kind === 0 ? 6 : 2
  // Making the database can be cut off too; then it is made again.
  if (random(3) === 0) simPlan(1 + random(12), 0)
  if (create(folder, logSize) !== OK) {
    simCrash()
    if (storeStatusAfter() !== OK && create(folder, logSize) !== OK) fail("create after a crash")
  } else simPlan(0, 0)

  let history: Change[][] = [], confirmed = 0
  let e = openStore(folder, frames)
  if (storeStatus(e) !== OK) fail("first open gives " + storeStatus(e))
  for (let crash = 0; crash < CRASHES; crash++) {
    place = `seed ${seed} crash ${crash}`
    const broken = random(5) === 0, when = 1 + random(random(2) === 0 ? 12 : kind === 0 ? 90 : 300)
    simPlan(broken ? 0 : when, broken ? when : 0)
    let status = OK
    while (status === OK) {
      // Half are changes on their own, the others 1 to 12 as one, and some of these are taken back.
      const many = random(2) === 0 ? 0 : 1 + random(12), back = many > 0 && random(4) === 0, made: Change[] = []
      if (many > 0) status = begin(e, 5n)
      if (status !== OK) break
      history.push(made) // from here on it may be there after a crash
      for (let j = 0; j < Math.max(many, 1) && status === OK; j++) {
        const c: Change = { tree: random(3), key: random(keys), size: random(30) === 0 ? 4097 + random(random(6) === 0 ? 258048 : 40000) : random(large) === 0 ? random(4097) : random(200), value: random(256), put: random(10) < 6 }
        const n = keyOf(c.key)
        if (c.put) {
          valueOf(c)
          if (c.size > 4096) longOnes++
          made.push(c) // a change on its own can reach the disk before `put` returns an error
          status = put(e, USED[c.tree], key, n, value, c.size, 5n)
          if (status !== OK && many > 0) made.pop()
        } else {
          made.push(c)
          status = del(e, USED[c.tree], key, n, 5n)
          if (status !== OK) made.pop()
          if (status === NOT_FOUND) status = OK
        }
      }
      if (status === TOO_LARGE) {
        refused++
        status = end(e)
        if (status === OK) fail("end after a refused change says OK")
        if (status === TOO_LARGE) status = OK
        history.pop()
      } else if (many > 0 && status === OK) {
        status = back ? undo(e) : end(e)
        if (back) { undone++; history.pop() } else if (made.length === 0) history.pop()
        else together++
      } else if (made.length === 0) history.pop()
      if (status !== OK) break
      if (Number(lastSeq(e)) !== history.length) fail(`the sequence number is ${lastSeq(e)} after ${history.length} transactions`)
      if (random(group) === 0) status = commit(e)
      if (status === OK) confirmed = Number(durableSeq(e))
      if (status === OK && random(40) === 0) { // what it holds in memory, before any crash
        const at = Number(lastSeq(e))
        if (random(4) === 0) compare(e, history, at)
      }
    }
    if (commit(e) === OK) fail("a commit after an error says OK")
    confirmed = Number(durableSeq(e)) // what it says now must hold too
    if (pageCount(e) > frames) outgrown++
    checkpoints += checkpointCount(e)
    closeStore(e)
    // Power off now, whatever was the reason; perhaps again while it recovers.
    crashes++
    if (broken) failures++
    simCrash()
    for (let again = 0; ; again++) {
      const look = (seed + crash + again) % 2 === 0 ? lookAt(history, confirmed) : -1
      const cut = again < 3 && random(3) === 0
      simPlan(cut ? 1 + random(10) : 0, 0)
      e = openStore(folder, frames)
      if (storeStatus(e) === OK) {
        if (look >= 0 && Number(lastSeq(e)) !== look) fail(`${lastSeq(e)} changes, but opened for reading there were ${look}`)
        break
      }
      if (!cut) fail("open gives " + storeStatus(e))
      inRecovery++
      closeStore(e)
      simCrash()
    }
    simPlan(0, 0)
    const seq = Number(lastSeq(e))
    if (seq < confirmed) fail(`confirmed up to ${confirmed}, but only ${seq} is there`)
    if (seq > history.length) fail(`${seq} changes are there, but only ${history.length} were made`)
    if (seq === history.length) kept++
    else lostTail++
    compare(e, history, seq)
    history = history.slice(0, seq)
    confirmed = seq
  }
  if (closeStore(e) !== OK) fail("the last close")
}
/** Opens for reading only, before anything is repaired: all must be there, and nothing may be written. Gives the last change. */
function lookAt(history: Change[][], confirmed: number): number {
  looks++
  simPlan(0, 0)
  if (simSize(1) > 0) looksInJournal++
  const e = openForReading(folder, 1500), seq = Number(lastSeq(e))
  if (storeStatus(e) !== OK) fail("open for reading gives " + storeStatus(e))
  if (seq < confirmed || seq > history.length) fail(`confirmed up to ${confirmed}, but for reading only ${seq} is there`)
  compare(e, history, seq)
  if (closeStore(e) !== OK) fail("close after reading")
  if (simCalls() !== 0) fail(`reading made ${simCalls()} writes`)
  return seq
}
function storeStatusAfter(): number {
  const e = openStore(folder, 64), s = storeStatus(e)
  closeStore(e)
  return s
}
console.log(`crash: ${seeds} seeds, ${crashes} crashes (${failures} after a failed call, ${inRecovery} more in recovery), ${looks} looks for reading only, ` +
  `${checkpoints} checkpoints, ${kept} times all changes were there and ${lostTail} times some unconfirmed were gone, ${outgrown} times the memory was too small for all pages, ` +
  `${together} transactions of several changes, ${undone} taken back, ${refused} too large, ${longOnes} long values`)
// A test that never reaches the hard cases proves nothing.
if (seeds >= 40 && (inRecovery < 20 || looksInJournal < 200 || checkpoints < seeds || lostTail < 20 || kept < 20 || outgrown < 20 || together < 1000 || undone < 200 || longOnes < 500)) fail("the hard cases are missing")
