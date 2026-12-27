// Several changes as one, on the simulated disk: fixed cases, then random ones against a model.
import { BAD_ARGUMENT, CHANGED, DAMAGED, type Engine, IO_ERROR, NOT_FOUND, OK, TOO_LARGE } from "../src/engine.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openStore, put, undo } from "../src/store.ts"
import { copyCellOut, durableSeq, lastSeq, rowCount, storeStatus, treeHeight } from "../src/access.ts"
import { cursorStatus, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { find } from "../src/tree.ts"
import { simCrash, simDamage, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) }
}
const folder = new Uint8Array([100]), value = new Uint8Array(4096), row = new Uint8Array(8192), BLOCK = 4096
const keyOf = (i: number): Uint8Array => new Uint8Array([107, i >> 8, i & 255])
function start(frames = 200, logSize = 256 * BLOCK): Engine {
  simReset(3)
  check(create(folder, logSize) === OK, "create")
  return openStore(folder, frames)
}
function set(e: Engine, i: number, size: number, fill: number): number { value.fill(fill, 0, size); return put(e, 0, keyOf(i), 3, value, size, 0n) }
/** The size of a value and its first byte, or -1. */
function get(e: Engine, i: number): number {
  const at = find(e, 0, keyOf(i), 3)
  if (at === 0) return -1
  copyCellOut(e, at, row)
  return (row[2] | (row[3] << 8)) * 256 + row[7]
}

/** One number for all rows in their order; how they lie in the pages does not count. */
function digest(e: Engine): number {
  const c = newCursor()
  let h = 7
  seek(e, c, 0, keyOf(0), 0)
  for (let at = next(e, c); at !== 0; at = next(e, c)) {
    const n = copyCellOut(e, at, row)
    for (let i = 0; i < n; i++) h = Math.imul(h ^ row[i], 16777619)
  }
  check(cursorStatus(c) === OK, "all rows can be read")
  return h
}

{ // one number, one record, all there after a crash
  const e = start()
  check(set(e, 1, 10, 1) === OK && set(e, 2, 20, 2) === OK && commit(e) === OK, "two rows before")
  check(begin(e, 5n) === OK && set(e, 1, 11, 3) === OK && del(e, 0, keyOf(2), 3, 0n) === OK && set(e, 3, 30, 4) === OK, "three changes")
  check(get(e, 1) === 11 * 256 + 3 && get(e, 2) === -1 && get(e, 3) === 30 * 256 + 4, "it sees its own changes")
  check(Number(durableSeq(e)) === 2, "nothing of it is durable")
  check(end(e) === OK && Number(lastSeq(e)) === 3 && commit(e) === OK && Number(durableSeq(e)) === 3, "three changes are one number")
  simCrash()
  const f = openStore(folder, 200)
  check(storeStatus(f) === OK && Number(lastSeq(f)) === 3 && get(f, 1) === 11 * 256 + 3 && get(f, 2) === -1 && get(f, 3) === 30 * 256 + 4, "all three after a crash")
}
{ // taken back: as if it had not been, in memory and after opening again
  const e = start()
  for (let i = 0; i < 500; i++) set(e, i, i % 300, i & 255)
  check(commit(e) === OK, "commit")
  const before = digest(e), seq = lastSeq(e)
  check(begin(e, 0n) === OK, "begin")
  for (let i = 0; i < 700; i++) check((i % 3 === 0 ? del(e, 0, keyOf(i), 3, 0n) : set(e, i, (i * 7) % 900, 9)) !== TOO_LARGE, "a change")
  for (let i = 0; i < 700; i += 2) set(e, i, 5, 8) // the same keys again: the oldest value must come back
  check(digest(e) !== before, "there is something to take back")
  check(undo(e) === OK && digest(e) === before && lastSeq(e) === seq && treeProblem(e) === 0, "undo gives the rows back")
  check(set(e, 900, 1, 1) === OK && lastSeq(e) === seq + 1n && commit(e) === OK, "and work goes on")
  const after = digest(e)
  closeStore(e)
  const f = openStore(folder, 200)
  check(digest(f) === after && treeProblem(f) === 0, "the same after opening again")
  closeStore(f)
}
{ // trees do not see each other, and one transaction changes several of them
  const e = start(), k = keyOf(1), none = keyOf(0)
  const c = newCursor(), d = newCursor()
  check(find(e, 5, k, 3) === 0 && Number(rowCount(e, 5)) === 0 && treeHeight(e, 5) === 0, "a tree without rows")
  check(del(e, 5, k, 3, 0n) === NOT_FOUND && Number(lastSeq(e)) === 0, "nothing to delete in it")
  seek(e, c, 5, none, 0)
  check(next(e, c) === 0 && cursorStatus(c) === OK, "a scan of it ends at once")
  seek(e, c, 5, none, 0)
  check(begin(e, 0n) === OK && put(e, 5, k, 3, value, 10, 0n) === OK && put(e, 999, k, 3, value, 20, 0n) === OK && set(e, 1, 30, 1) === OK && end(e) === OK, "one key in three trees")
  check(next(e, c) === 0 && cursorStatus(c) === CHANGED, "a cursor on it notices its first row")
  const size = (f: Engine, t: number): number => { const at = find(f, t, k, 3); if (at === 0) return -1; copyCellOut(f, at, row); return row[2] | (row[3] << 8) }
  check(size(e, 5) === 10 && size(e, 999) === 20 && size(e, 0) === 30 && size(e, 4) === -1, "three values")
  seek(e, c, 5, none, 0); seek(e, d, 999, none, 0)
  check(put(e, 999, keyOf(2), 3, value, 1, 0n) === OK, "a change of one tree")
  check(next(e, c) !== 0 && next(e, d) === 0 && cursorStatus(d) === CHANGED, "ends the cursors of this tree only")
  check(begin(e, 0n) === OK && del(e, 5, k, 3, 0n) === OK && put(e, 6, k, 3, value, 5, 0n) === OK && del(e, 999, k, 3, 0n) === OK, "changes in three trees")
  check(treeHeight(e, 5) === 0 && treeHeight(e, 6) === 1, "a tree goes with its last row")
  check(undo(e) === OK && size(e, 5) === 10 && size(e, 6) === -1 && size(e, 999) === 20 && treeHeight(e, 6) === 0 && treeProblem(e) === 0, "taken back in each tree")
  check(put(e, 1000, k, 3, value, 1, 0n) === BAD_ARGUMENT && del(e, 1000, k, 3, 0n) === BAD_ARGUMENT, "there is no tree 1000")
  check(begin(e, 0n) === OK && set(e, 9, 1, 1) === OK && put(e, 1000, k, 3, value, 1, 0n) === BAD_ARGUMENT && end(e) === BAD_ARGUMENT && get(e, 9) === -1, "nor in a transaction")
  check(commit(e) === OK && Number(lastSeq(e)) === 2, "two numbers")
  simCrash()
  let f = openStore(folder, 200) // from the log
  check(size(f, 5) === 10 && size(f, 999) === 20 && size(f, 0) === 30 && Number(rowCount(f, 999)) === 2 && treeProblem(f) === 0, "the same after a crash")
  closeStore(f)
  f = openStore(folder, 200) // from the pages
  check(size(f, 5) === 10 && size(f, 999) === 20 && size(f, 0) === 30 && Number(rowCount(f, 999)) === 2 && treeHeight(f, 999) === 1 && treeHeight(f, 6) === 0, "and after a checkpoint")
  closeStore(f)
}
{ // what is not allowed
  const e = start()
  check(end(e) === BAD_ARGUMENT && undo(e) === BAD_ARGUMENT, "end and undo without a begin")
  check(begin(e, 0n) === OK && begin(e, 0n) === BAD_ARGUMENT, "begin in a begin")
  set(e, 1, 1, 1)
  check(commit(e) === BAD_ARGUMENT && checkpoint(e) === BAD_ARGUMENT, "commit and checkpoint inside")
  check(end(e) === OK && commit(e) === OK, "it is still good")
  check(begin(e, 0n) === OK && end(e) === OK && Number(lastSeq(e)) === 1, "nothing in it: no number")
  check(begin(e, 0n) === OK && del(e, 0, keyOf(77), 3, 0n) === NOT_FOUND && end(e) === OK && Number(lastSeq(e)) === 1, "a delete of nothing is no change")
  check(begin(e, 0n) === OK && set(e, 5, 1, 1) === OK, "begin")
  check(closeStore(e) === OK, "close in the middle")
  const f = openStore(folder, 200)
  check(get(f, 5) === -1 && get(f, 1) === 257, "takes it back")
  const c = newCursor()
  seek(f, c, 0, keyOf(0), 0)
  begin(f, 0n); set(f, 6, 1, 1); undo(f)
  check(next(f, c) === 0 && cursorStatus(c) === CHANGED, "a cursor does not outlive an undo")
  closeStore(f)
}
{ // the commit in close does not fit into the log and becomes a checkpoint; the open transaction must not get into it
  const e = start(200, 2 * BLOCK)
  set(e, 1, 4096, 1)
  begin(e, 0n)
  set(e, 2, 10, 2)
  check(closeStore(e) === OK, "close with a full log")
  const f = openStore(folder, 200)
  check(get(f, 1) === 4096 * 256 + 1 && get(f, 2) === -1 && Number(lastSeq(f)) === 1, "only the row before the transaction")
  closeStore(f)
}
{ // a refused change spoils all of it, even if nobody looks
  const e = start()
  set(e, 1, 1, 1)
  begin(e, 0n)
  set(e, 2, 1, 1)
  check(put(e, 0, keyOf(3), 0, value, 1, 0n) === BAD_ARGUMENT, "an empty key")
  check(set(e, 4, 1, 1) === BAD_ARGUMENT, "the next change says it again")
  check(end(e) === BAD_ARGUMENT, "end says it")
  check(get(e, 2) === -1 && get(e, 4) === -1 && get(e, 1) === 257 && storeStatus(e) === OK && Number(lastSeq(e)) === 1, "and nothing of it is there")
  check(set(e, 2, 1, 1) === OK && commit(e) === OK, "the engine is fine")
  closeStore(e)
}
for (const [what, frames, size, grow] of [["bytes", 1000, 4096, true], ["memory", 60, 2000, true], ["old values", 1000, 4096, false]] as const) { // too much for one
  const e = start(frames, 2048 * BLOCK)
  for (let i = 0; i < 1000; i++) set(e, i, size, 1)
  commit(e)
  const before = digest(e)
  let n = 0, s = begin(e, 0n)
  while (s === OK) { s = grow ? set(e, (n * 37) % 5000, size, 2) : del(e, 0, keyOf(n), 3, 0n); n++ }
  check(s === TOO_LARGE && n > 5, `${what}: refused after ${n}`)
  check(end(e) === TOO_LARGE && storeStatus(e) === OK && digest(e) === before && treeProblem(e) === 0, what + ": all taken back")
  closeStore(e)
}
{ // the largest one goes through the log, also beside others in a group
  const e = start(1000, 2048 * BLOCK)
  for (let round = 0; round < 3; round++) {
    set(e, 4000 + round, 100, 1)
    begin(e, 0n)
    for (let i = 0; i < 127; i++) check(set(e, i, 4096, round + 1) === OK, "a change of a large one")
    check(end(e) === OK, "a large one")
  }
  commit(e)
  const before = digest(e), at = lastSeq(e)
  simCrash()
  const f = openStore(folder, 1000)
  check(storeStatus(f) === OK && digest(f) === before && lastSeq(f) === at, "large ones after a crash")
  closeStore(f)
}
// A large record at any place against the 1 MB that recovery reads at once: it is applied, and it proves
// that damage before it is damage, even when it is the only whole record left.
for (const blocks of [1, 100, 126, 127, 128, 129, 130, 200, 254, 255, 256, 257]) {
  for (const damaged of [false, true]) {
    const e = start(1000, 2048 * BLOCK)
    for (let i = 0; i < blocks; i++) { set(e, 2, 10, i & 255); commit(e) }
    begin(e, 0n)
    for (let i = 0; i < 127; i++) set(e, i + 10, 4096, 7)
    end(e); commit(e)
    const before = digest(e)
    simCrash()
    if (damaged) for (let i = 0; i < blocks; i++) simDamage(2, (1 + i) * BLOCK + 50, 1)
    const f = openStore(folder, 1000)
    if (damaged) check(storeStatus(f) === DAMAGED, `only the large record is whole, ${blocks} blocks before it: ${storeStatus(f)}`)
    else check(storeStatus(f) === OK && digest(f) === before, `a large record after ${blocks} blocks`)
    closeStore(f)
  }
}
{ // an empty transaction leaves nothing in the log that hides what comes after it
  const e = start()
  set(e, 1, 1, 1)
  begin(e, 0n); end(e)
  set(e, 2, 1, 1)
  commit(e)
  simCrash()
  const f = openStore(folder, 200)
  check(get(f, 1) === 257 && get(f, 2) === 257, "both rows around an empty transaction")
  closeStore(f)
}
{ // a crash at every call around a commit: all or nothing
  for (let cut = 1; cut <= 3; cut++) for (let seed = 0; seed < 40; seed++) {
    simReset(seed * 8 + cut)
    create(folder, 64 * BLOCK)
    const e = openStore(folder, 100)
    begin(e, 0n)
    for (let i = 0; i < 40; i++) set(e, i, 300, 1)
    end(e)
    simPlan(cut, 0)
    const s = commit(e)
    closeStore(e)
    simCrash()
    const f = openStore(folder, 100), n = Number(rowCount(f, 0))
    check(storeStatus(f) === OK && (n === 40 || (n === 0 && s !== OK)), `cut ${cut}: ${n} rows of 40, commit said ${s}`)
    closeStore(f)
  }
}
{ // the sync fails inside: nothing works until the next open
  const e = start()
  set(e, 1, 1, 1)
  simPlan(0, 2)
  check(commit(e) === IO_ERROR && begin(e, 0n) === IO_ERROR, "no begin after an error")
  closeStore(e)
}
{ // random ones against a model, no disk between
  let x = 12345
  const random = (n: number): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) % n }
  const e = start(300, 1024 * BLOCK)
  let model = new Map<number, number>()
  for (let t = 0; t < 1500; t++) {
    const inside = new Map(model), many = 1 + random(random(4) === 0 ? 80 : 6)
    if (begin(e, 0n) !== OK) { check(false, "begin " + storeStatus(e)); break }
    let refused = false
    for (let j = 0; j < many && !refused; j++) {
      const k = random(600), size = random(10) === 0 ? random(4097) : 1 + random(120), fill = random(256)
      const s = random(5) < 2 ? del(e, 0, keyOf(k), 3, 0n) : set(e, k, size, fill)
      refused = s === TOO_LARGE
      if (s === OK) { if (find(e, 0, keyOf(k), 3) === 0) inside.delete(k); else inside.set(k, size * 256 + (size === 0 ? -1 : fill)) }
    }
    if (random(3) === 0) check(undo(e) === OK, "undo")
    else if (end(e) === OK) model = inside
    else check(refused, "end")
    if (t % 50 === 0) {
      check(treeProblem(e) === 0 && Number(rowCount(e, 0)) === model.size, "tree and count after " + t)
      for (const [k, v] of model) if (v % 256 !== 255 && get(e, k) !== v) check(false, `row ${k} after ${t}`)
    }
  }
  closeStore(e)
}
console.log(`transactions: ${checks} checks, ${failed} failed`)
if (failed > 0) process.exit(1)
