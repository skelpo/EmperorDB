// Fixed cases on the simulated disk: damage is reported, never passed over, and `create` destroys nothing.
import { BAD_ARGUMENT, DAMAGED, type Engine, EXISTS, IN_USE, IO_ERROR, NOT_FOUND, OK, READ_ONLY, TOO_SMALL } from "../src/engine.ts"
import { checkpoint, closeStore, commit, create, del, openForReading, openStore, put, begin } from "../src/store.ts"
import { find } from "../src/tree.ts"
import { beginOperation, fix } from "../src/pool.ts"
import { copyValueOut, valueLength, durableSeq, lastSeq, pageCount, rowCount, storeStatus } from "../src/access.ts"
import { simByte, simCalls, simCrash, simDamage, simPlan, simReset, simSize } from "../src/disk.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; console.log("FAILED " + what) }
}
const folder = new Uint8Array([100]), value = new Uint8Array(4096), PAGES = 0, JOURNAL = 1, BLOCK = 4096, PAGE = 16384
const keyOf = (i: number): Uint8Array => new Uint8Array([107, i >> 8, i & 255])
function start(rows: number, perGroup: number, frames = 100, logSize = 256 * BLOCK): Engine {
  simReset(7)
  check(create(folder, logSize) === OK, "create")
  const e = openStore(folder, frames)
  check(storeStatus(e) === OK, "open")
  for (let i = 0; i < rows; i++) {
    check(put(e, 0, keyOf(i), 3, value, 50, BigInt(i)) === OK, "put")
    if ((i + 1) % perGroup === 0) check(commit(e) === OK, "commit")
  }
  return e
}
function reopened(frames = 100): number {
  const e = openStore(folder, frames), s = storeStatus(e)
  closeStore(e)
  return s
}
/** A close that cannot empty the journal, as if the program had ended without one. */
function closeWithJournal(e: Engine): void {
  check(commit(e) === OK, "commit")
  simPlan(0, 1)
  check(closeStore(e) === OK && simSize(JOURNAL) > PAGE, "there is a journal")
  simPlan(0, 0)
}
function openAndClose(): void { check(reopened() === OK, "open again") }
// The generation of the first open is 2, so its records are in log-0, file 2.
const LOG = 2

{ // arguments
  const e = start(3, 1)
  check(put(e, 0, keyOf(1), 0, value, 1, 0n) === BAD_ARGUMENT, "an empty key")
  check(put(e, 0, new Uint8Array(1025), 1025, value, 1, 0n) === BAD_ARGUMENT, "a key of 1025 bytes")
  check(put(e, 0, keyOf(1), 3, new Uint8Array(16777217), 16777217, 0n) === BAD_ARGUMENT, "a value of 16777217 bytes")
  check(put(e, 0, new Uint8Array(1024), 1024, value, 4096, 0n) === OK, "the largest row")
  check(del(e, 0, keyOf(9), 3, 0n) === NOT_FOUND && Number(lastSeq(e)) === 4, "a delete of nothing is no change")
  check(find(e, 0, keyOf(2), 3) !== 0 && find(e, 0, keyOf(3), 3) === 0, "find")
  check(create(folder, 256 * BLOCK) === EXISTS, "create where a database is")
  check(create(folder, BLOCK) === BAD_ARGUMENT, "a log of one block")
  check(closeStore(e) === OK, "close")
  const again = openStore(folder, 100)
  check(Number(rowCount(again, 0)) === 4 && Number(lastSeq(again)) === 4, "close commits")
  closeStore(again)
}
{ // a confirmed record in the middle of the log is damaged: a later group proves it
  closeStore(start(6, 1))
  simDamage(LOG, 3 * BLOCK + 70, 1)
  check(reopened() === DAMAGED, "a damaged record before others")
  simDamage(LOG, 3 * BLOCK + 70, 1)
  check(reopened() === OK, "the same without the damage")
}
{ // the last record cannot be told from one that was never whole
  closeStore(start(6, 1))
  simDamage(LOG, 6 * BLOCK + 70, 1)
  const e = openStore(folder, 100)
  check(storeStatus(e) === OK && Number(lastSeq(e)) === 5, "a damaged last record ends the log")
  closeStore(e)
}
{ // records that a crash left after the end do not come back
  const e = start(6, 1)
  closeStore(e)
  simDamage(LOG, 5 * BLOCK + 70, 1) // number 5 is gone, 6 is whole, but must not be proof: take its flag
  check(reopened() === DAMAGED, "number 6 proves that 5 was safe")
}
{ // for reading only: many at once, but not beside one that writes; nothing changes, and a full disk is enough
  closeStore(start(400, 7))
  simPlan(0, 0)
  const a = openForReading(folder, 100), b = openForReading(folder, 100)
  check(storeStatus(a) === OK && storeStatus(b) === OK && Number(rowCount(b, 0)) === 400, "two readers")
  check(put(a, 0, keyOf(1), 3, value, 1, 0n) === READ_ONLY && del(a, 0, keyOf(1), 3, 0n) === READ_ONLY && begin(a, 0n) === READ_ONLY && checkpoint(a) === READ_ONLY, "no changes")
  check(put(a, 0, keyOf(1), 0, value, 1, 0n) === BAD_ARGUMENT && commit(a) === OK && storeStatus(a) === OK, "a refused change is no damage")
  check(find(a, 0, keyOf(1), 3) !== 0 && Number(rowCount(a, 0)) === 400 && Number(durableSeq(a)) === 400, "all is as before")
  check(reopened() === IN_USE, "no writer beside readers")
  closeStore(a)
  check(reopened() === IN_USE, "nor beside the other one")
  closeStore(b)
  check(simCalls() === 0, "nothing was written")
  const w = openStore(folder, 100), r = openForReading(folder, 100)
  check(storeStatus(w) === OK && storeStatus(r) === IN_USE, "no reader beside a writer")
  closeStore(r)
  put(w, 0, keyOf(1), 3, value, 60, 0n)
  closeWithJournal(w)
  const j = openForReading(folder, 100)
  check(storeStatus(j) === OK && Number(rowCount(j, 0)) === 400, "with a journal")
  closeStore(j)
  check(simSize(JOURNAL) > PAGE, "the journal stays")
  simDamage(PAGES, 40, 1)
  const repaired = openForReading(folder, 100)
  check(storeStatus(repaired) === OK && Number(rowCount(repaired, 0)) === 400, "the meta page comes from the journal")
  closeStore(repaired)
  const few = openForReading(folder, 55)
  check(storeStatus(few) === BAD_ARGUMENT, "55 frames")
  closeStore(few)
}
{ // damaged pages
  const e = start(400, 50)
  check(checkpoint(e) === OK, "checkpoint")
  closeWithJournal(e)
  simDamage(PAGES, 40, 1)
  const again = openStore(folder, 100)
  check(storeStatus(again) === OK, "the journal repairs the meta page")
  closeWithJournal(again)
  simDamage(PAGES, 40, 1)
  simDamage(2, 100, 1)
  simDamage(3, 100, 1)
  check(create(folder, 256 * BLOCK) === EXISTS, "create where only the journal is whole")
  simDamage(2, 100, 1)
  simDamage(3, 100, 1)
  simDamage(JOURNAL, 20, 1)
  check(reopened() === DAMAGED, "a damaged meta page without a journal")
  simDamage(PAGES, 40, 1)
  check(reopened() === OK, "the same without the damage")
}
{ // after a close the journal is empty, and a log is what says that a database was here
  for (const opens of [0, 1, 2]) {
    closeStore(start(3, 1))
    for (let i = 0; i < opens; i++) openAndClose() // the newest log is log-0 or log-1
    check(simSize(JOURNAL) === 0, "no journal")
    simDamage(PAGES, 40, 1)
    check(reopened() === DAMAGED && create(folder, 256 * BLOCK) === EXISTS, "create where only a log is whole")
    if (opens > 0) { // both logs were in use: each says it alone
      for (const log of [2, 3]) {
        simDamage(log, 100, 1)
        check(create(folder, 256 * BLOCK) === EXISTS, "create where only the other log is whole")
        simDamage(log, 100, 1)
      }
    }
    simDamage(PAGES, 40, 1)
    const e = openStore(folder, 100)
    check(storeStatus(e) === OK && Number(rowCount(e, 0)) === 3, "nothing was destroyed")
    closeStore(e)
  }
}
{ // each damage is noticed by the checksum itself, in bytes that nothing else looks at
  const e = start(400, 50)
  check(checkpoint(e) === OK, "checkpoint")
  closeStore(e) // generation 3, in log-1
  simDamage(3, 100, 1)
  check(reopened() === DAMAGED, "a damaged header of the log")
  simDamage(3, 100, 1)
  simDamage(PAGES, 56, 1)
  check(reopened() === DAMAGED, "a damaged count of pages")
  simDamage(PAGES, 56, 1)
  simDamage(PAGES, 3 * PAGE - 20, 1)
  const d = openStore(folder, 100)
  let status = storeStatus(d)
  for (let i = 0; i < 400 && status === OK; i++) {
    find(d, 0, keyOf(i), 3)
    status = storeStatus(d)
  }
  check(status === DAMAGED, "a damaged value in a page")
  closeStore(d)
}
{ // a page of a long value is damaged: the row is found, its value is not given
  const e = start(0, 1), long = new Uint8Array(40000).fill(6)
  check(put(e, 0, keyOf(1), 3, long, 40000, 0n) === OK && checkpoint(e) === OK, "a long value")
  closeStore(e)
  openAndClose()
  simDamage(PAGES, 2 * PAGE + 5000, 1) // it was written first, so it has the pages 1 to 3
  const d = openStore(folder, 100), at = find(d, 0, keyOf(1), 3)
  check(at !== 0 && valueLength(d, at) === 40000, "its length is there")
  check(!copyValueOut(d, at, long) && storeStatus(d) === DAMAGED, "a damaged page of a long value")
  closeStore(d)
}
{ // the log does not grow
  const e = start(100, 1, 100, 8 * BLOCK)
  closeStore(e)
  check(simSize(2) === 8 * BLOCK && simSize(3) === 8 * BLOCK, "the logs keep their size")
}
{ // an engine that failed stays failed
  const e = start(5, 5)
  put(e, 0, keyOf(9), 3, value, 9, 0n)
  simPlan(0, 2) // the sync of the log
  check(commit(e) === IO_ERROR, "a sync that fails")
  check(commit(e) === IO_ERROR && put(e, 0, keyOf(9), 3, value, 9, 0n) === IO_ERROR && del(e, 0, keyOf(1), 3, 0n) === IO_ERROR && checkpoint(e) === IO_ERROR, "after it everything is refused")
  check(Number(durableSeq(e)) === 5, "and nothing more is durable")
  check(closeStore(e) === IO_ERROR, "close says it too")
}
{ // too little memory for the log's changes is an answer, not a crash
  const e = start(0, 1, 400)
  for (let i = 0; i < 360; i++) put(e, 0, keyOf(i * 77 % 360), 3, value, 4000 - (i & 7), 0n), i % 20 === 0 && commit(e) // not in order: that would fill the pages
  closeStore(e)
  check(reopened(56) === TOO_SMALL, "opened with 56 frames")
  check(reopened(55) === BAD_ARGUMENT, "55 frames are too few for any use")
  check(reopened(400) === OK, "and again with 400")
}
{ // no page of an operation leaves memory before its end
  closeStore(start(30000, 1000))
  const e = openStore(folder, 56)
  check(storeStatus(e) === OK && pageCount(e) > 60, "more pages than frames")
  beginOperation(e)
  let all = true
  for (let p = 1; p <= 56; p++) all = fix(e, p) !== 0 && all
  check(all, "56 pages in 56 frames")
  check(fix(e, 57) === 0 && storeStatus(e) === TOO_SMALL, "no room for number 57")
  closeStore(e)
}
{ // the order of the calls: a commit is one write and one sync
  const e = start(0, 1)
  put(e, 0, keyOf(1), 3, value, 9, 0n)
  simPlan(0, 0)
  commit(e)
  check(simCalls() === 2, "a commit takes two calls, not " + simCalls())
  check(simByte(LOG, BLOCK) === 1, "the record is in block 1")
  simCrash()
}
console.log(`damage: ${checks} checks, ${failed} failed`)
if (failed > 0) process.exit(1)
