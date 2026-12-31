// Several changes as one, on the simulated disk: fixed cases, then random ones against a model.
import { BAD_ARGUMENT, CHANGED, DAMAGED, type Engine, IO_ERROR, NOT_FOUND, OK, TOO_LARGE } from "../src/engine.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openStore, put, undo } from "../src/store.ts"
import { checkpointCount, copyCellOut, copyValueOut, durableSeq, lastSeq, pageCount, rowCount, seenSeq, startSeeing, storeStatus, treeHeight, valueLength } from "../src/access.ts"
import { cursorStatus, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { find } from "../src/tree.ts"
import { simByte, simCrash, simDamage, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) }
}
const folder = new Uint8Array([100]), value = new Uint8Array(262145), long = new Uint8Array(262145), row = new Uint8Array(8192), BLOCK = 4096
const keyOf = (i: number): Uint8Array => new Uint8Array([107, i >> 8, i & 255])
function start(frames = 200, logSize = 256 * BLOCK): Engine {
  simReset(3)
  check(create(folder, logSize) === OK, "create")
  return openStore(folder, frames)
}
function set(e: Engine, i: number, size: number, fill: number): number { value.fill(fill, 0, size); return put(e, 0, keyOf(i), 3, value, size, 0n) }
/** The size of a value and its first byte, or -1; -2 when its bytes are not all the same. */
function get(e: Engine, i: number): number {
  const at = find(e, 0, keyOf(i), 3)
  if (at === 0) return -1
  const n = valueLength(e, at)
  if (n === 0) return 255
  if (!copyValueOut(e, at, long)) return -3
  for (let j = 1; j < n; j++) if (long[j] !== long[0]) return -2
  return n * 256 + long[0]
}

/** One number for all rows in their order; how they lie in the pages does not count. */
function digest(e: Engine): number {
  const c = newCursor()
  let h = 7
  seek(e, c, 0, keyOf(0), 0)
  for (let at = next(e, c); at !== 0; at = next(e, c)) {
    const vn = valueLength(e, at)
    copyCellOut(e, at, row)
    const kn = row[0] | (row[1] << 8)
    for (let i = 4; i < 4 + kn; i++) h = Math.imul(h ^ row[i], 16777619)
    check(copyValueOut(e, at, long), "a value can be read")
    h = Math.imul(h ^ vn, 16777619)
    for (let i = 0; i < vn; i++) h = Math.imul(h ^ long[i], 16777619)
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
  startSeeing(e, 0n)
  check(undo(e) === OK && size(e, 5) === 10 && size(e, 6) === -1 && size(e, 999) === 20 && treeHeight(e, 6) === 0 && treeProblem(e) === 0, "taken back in each tree")
  size(e, 5); size(e, 999)
  check(seenSeq(e) <= lastSeq(e), "nobody waits for a change that was taken back")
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
for (const [what, frames, size, grow] of [["much memory", 1000, 4096, true], ["memory", 60, 2000, true], ["old values", 200, 4096, false]] as const) { // too much for one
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
{ // long values: every size around an end of a page, after a crash and from the pages
  const sizes = [4096, 4097, 6132, 6133, 8177, 10221, 12264, 12265, 16352, 16353, 18397, 32704, 32705, 100000, 262144]
  const e = start(400, 1024 * BLOCK)
  sizes.forEach((n, i) => check(set(e, i, n, i + 1) === OK, "a value of " + n))
  check(put(e, 0, keyOf(99), 3, value, 16777217, 0n) === BAD_ARGUMENT, "one that is too long")
  const right = (f: Engine): boolean => sizes.every((n, i) => get(f, i) === n * 256 + i + 1) && treeProblem(f) === 0
  check(right(e) && commit(e) === OK, "they are there")
  simCrash()
  let f = openStore(folder, 400)
  check(storeStatus(f) === OK && right(f), "and after a crash")
  closeStore(f)
  f = openStore(folder, 56)
  check(storeStatus(f) === OK && right(f), "and from the pages, in little memory")
  const c = newCursor() // reading a long value in a scan does not disturb the scan
  let n = 0
  seek(f, c, 0, keyOf(0), 0)
  for (let at = next(f, c); at !== 0; at = next(f, c)) { check(valueLength(f, at) === sizes[n] && copyValueOut(f, at, long) && long[0] === n + 1, "a long value in a scan"); n++ }
  check(n === sizes.length && cursorStatus(c) === OK, "the scan reaches the end")
  closeStore(f)
}
{ // replaced and deleted: the pages are used again, and only one of them has to be written
  const e = start(400, 1024 * BLOCK)
  set(e, 1, 10, 1); set(e, 2, 262144, 2)
  const pages = pageCount(e)
  for (let i = 0; i < 100; i++) {
    check(set(e, 2, i % 3 === 0 ? 20 : 262144 - i, i) === OK, "replace")
    if (i % 5 === 0) check(del(e, 0, keyOf(2), 3, 0n) === OK, "delete")
  }
  check(pageCount(e) <= pages + 17 && treeProblem(e) === 0, `${pageCount(e)} pages after 100 changes, ${pages} before`)
  set(e, 2, 262144, 5)
  check(checkpoint(e) === OK && del(e, 0, keyOf(2), 3, 0n) === OK && checkpoint(e) === OK && simByte(1, 16) === 4, `deleting it writes ${simByte(1, 16)} pages: meta, leaf, its last page and the one with its rest`)
  closeStore(e)
}
{ // taken back: long to long, long to short, short to long, twice in a row, deleted and new
  const e = start(400, 1024 * BLOCK)
  for (let i = 0; i < 6; i++) set(e, i, i % 2 === 0 ? 50000 : 100, i + 1)
  const before = digest(e)
  let pages = 0
  for (let round = 0; round < 20; round++) {
    begin(e, 0n)
    set(e, 0, 50000, 9); set(e, 0, 60000, 10); set(e, 2, 5, 9); set(e, 1, 70000, 9); set(e, 1, 5, 9); set(e, 7, 30000, 9)
    check(del(e, 0, keyOf(4), 3, 0n) === OK && set(e, 4, 20000, 8) === OK && del(e, 0, keyOf(0), 3, 0n) === OK, "changes of long values")
    check(get(e, 4) === 20000 * 256 + 8 && get(e, 0) === -1 && get(e, 7) === 30000 * 256 + 9, "it sees them")
    check(undo(e) === OK && digest(e) === before && treeProblem(e) === 0, "undo gives them back, and no page is lost")
    if (round === 0) pages = pageCount(e)
  }
  check(pageCount(e) === pages, `${pageCount(e)} pages after 20 rounds, ${pages} after one`)
  begin(e, 0n)
  set(e, 0, 50000, 9); set(e, 0, 60000, 10); set(e, 2, 5, 9); del(e, 0, keyOf(4), 3, 0n)
  check(end(e) === OK && treeProblem(e) === 0 && commit(e) === OK, "the same, kept")
  const after = digest(e)
  simCrash()
  const f = openStore(folder, 400)
  check(storeStatus(f) === OK && digest(f) === after && treeProblem(f) === 0, "and after a crash")
  closeStore(f)
}
{ // the longest value in the least memory, again and again
  const e = start(56, 1024 * BLOCK)
  for (let i = 0; i < 60; i++) {
    set(e, 100 + i, 3000, 1)
    check(set(e, i % 4, 262144, i) === OK, "the longest value in 56 frames: " + storeStatus(e))
  }
  begin(e, 0n)
  let s = OK
  for (let i = 0; i < 4 && s === OK; i++) s = set(e, i, 262144, 77)
  check(s === TOO_LARGE && end(e) === TOO_LARGE && get(e, 0) === 262144 * 256 + 56 && treeProblem(e) === 0, "four in one transaction are too many")
  closeStore(e)
}
{ // 4,096 bytes are the most that a leaf takes
  const e = start()
  check(set(e, 1, 4096, 1) === OK && pageCount(e) === 2 && set(e, 2, 4097, 1) === OK && pageCount(e) === 4, "two pieces in shared pages from 4,097 bytes on")
  closeStore(e)
}
{ // little memory, most of it with changed pages, and then a long value is read or written
  let e = start(400, 1024 * BLOCK)
  for (let i = 0; i < 300; i++) set(e, i * 10, 3000, 1)
  for (let i = 0; i < 5; i++) put(e, 10, keyOf(i), 3, value, 3000, 0n) // a full leaf
  set(e, 5000, 262144, 5)
  check(checkpoint(e) === OK, "a checkpoint, or the log would need more memory than there is next")
  closeStore(e)
  let tight = 0
  for (let many = 0; many < 24; many++) {
    for (const reading of [true, false]) {
      e = openStore(folder, 56) // no page is changed
      check(begin(e, 0n) === OK, "begin")
      let s = OK
      for (let i = 0; i < many && s === OK; i++) s = set(e, i * 130 + 5, 4096, 2) // each splits another leaf
      if (s === OK) s = put(e, 10, keyOf(9), 3, value, 4096, 0n) // splits a root: three more
      if (reading) check(get(e, 5000) === 262144 * 256 + 5, `read after ${many} changes: ${storeStatus(e)}`)
      else if (s === OK) s = set(e, 5000, 262144, 6)
      if (s === TOO_LARGE) tight++
      check(undo(e) === OK, `after ${many} changes the engine is fine: ${storeStatus(e)}`)
      closeStore(e)
    }
  }
  e = openStore(folder, 56)
  check(tight > 5 && get(e, 5000) === 262144 * 256 + 5 && treeProblem(e) === 0, tight + " times too large")
  closeStore(e)
}
{ // the same for a long value that splits a full leaf below two inner pages
  const far = (i: number, last: number): Uint8Array => { const k = new Uint8Array(1000).fill(107); k[997] = i >> 8; k[998] = i & 255; k[999] = last; return k }
  const build = (extra: number): Engine => { // `extra` small rows go into the leaf of number 100
    const e = start(400, 1024 * BLOCK)
    for (let i = 0; i < 200; i++) set(e, i * 10, 3000, 1)
    for (let i = 0; i < 200; i++) put(e, 11, far(i, 0), 1000, value, 3000, 0n)
    for (let i = 1; i <= extra; i++) put(e, 11, far(100, i), 1000, value, 12, 0n)
    return e
  }
  let full = 0
  for (let n = 1, pages = pageCount(build(0)); full === 0 && n < 20; n++) if (pageCount(build(n)) > pages) full = n - 1
  let e = build(full)
  check(full > 0 && treeHeight(e, 11) === 3 && checkpoint(e) === OK, `a full leaf with ${full} more rows, height ${treeHeight(e, 11)}`)
  closeStore(e)
  let tight = 0
  for (let many = 0; many < 24; many++) {
    e = openStore(folder, 56)
    begin(e, 0n)
    let s = OK
    for (let i = 0; i < many && s === OK; i++) s = set(e, i * 80, 3000, 2) // changes one page each
    if (s === OK) s = put(e, 11, far(100, 200), 1000, value, 262144, 0n)
    if (s === TOO_LARGE) tight++
    check(undo(e) === OK, `after ${many} changes and a long value: ${storeStatus(e)}`)
    closeStore(e)
  }
  check(tight > 5, tight + " times too large")
}
{ // many long values deleted in one transaction, more than memory could hold
  const e = start(700, 1024 * BLOCK)
  for (let i = 0; i < 100; i++) check(set(e, i, 100000, i) === OK, "100 of them")
  check(begin(e, 0n) === OK, "begin")
  for (let i = 0; i < 100; i++) check(del(e, 0, keyOf(i), 3, 0n) === OK, "delete " + i)
  check(end(e) === OK && Number(rowCount(e, 0)) === 0 && treeProblem(e) === 0, "all in one")
  closeStore(e)
}
{ // little memory: many long values deleted in one transaction are too many, which is an answer; a few are fine, again and again
  let e = start(400, 1024 * BLOCK)
  for (let i = 0; i < 300; i++) check(set(e, i, i % 2 === 0 ? 12000 : 30000, i) === OK, "300 of them")
  check(checkpoint(e) === OK, "a checkpoint")
  closeStore(e)
  e = openStore(folder, 100)
  let refused = 0
  for (let many = 5; many < 60; many += 3) {
    check(checkpoint(e) === OK && begin(e, 0n) === OK, "begin")
    let s = OK
    for (let i = 0; i < many && s === OK; i++) s = del(e, 0, keyOf(i * 37 % 300), 3, 0n)
    if (s === TOO_LARGE) refused++
    const status = s === OK && many > 5 ? end(e) : undo(e)
    check((s === OK || s === TOO_LARGE) && status === OK && storeStatus(e) === OK, `${many} deleted: ${s}, ${status}, ${storeStatus(e)}`)
    if (s === OK) for (let i = 0; i < many; i++) set(e, i * 37 % 300, 12000, i)
  }
  check(refused > 5, `${refused} times too many`)
  for (const back of [true, false]) for (let round = 0; round < 60; round++) {
    check(begin(e, 0n) === OK && set(e, round, 9000 + round, 1) === OK && set(e, round + 1, 5000, 1) === OK && (back ? undo(e) : end(e)) === OK, `round ${round}, ${back ? "taken back" : "kept"}: ${storeStatus(e)}`)
  }
  const before = checkpointCount(e)
  for (let i = 0; i < 40; i++) check(set(e, 200, 10, i) === OK, "small ones")
  check(checkpointCount(e) - before <= 1 && treeProblem(e) === 0, `${checkpointCount(e) - before} checkpoints for nothing`)
  closeStore(e)
}
{ // 4 MB of memory are enough for a transaction that replaces eight long texts, whatever came before it
  const e = start(256, 256 * BLOCK)
  for (let i = 0; i < 400; i++) check(set(e, i, 5000 + i * 131 % 11000, i) === OK, "400 of them")
  for (let round = 0; round < 600; round++) {
    let s = begin(e, 0n)
    for (let i = 0; i < 8 && s === OK; i++) s = set(e, (round * 97 + i * 53) % 400, 4097 + (round * 389 + i * 1777) % 12000, round)
    check(s === OK && end(e) === OK && (round % 5 !== 0 || commit(e) === OK), `round ${round}: ${s}, ${storeStatus(e)}`)
  }
  check(treeProblem(e) === 0, "tree problem")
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
      const k = random(600), size = random(40) === 0 ? 4097 + random(50000) : random(10) === 0 ? random(4097) : 1 + random(120), fill = random(256)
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
