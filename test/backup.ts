// backup.ts [first seed] [seeds]: a copy of a database that is made while it changes, on the simulated disk with two folders.
// The copy must be the database after exactly one change, not older than the one at which it began. The power goes or a call
// fails at any place, also in the middle of the copy: then the database has all that was confirmed, and in the other folder
// there is no database or a whole one.
import { BAD_ARGUMENT, DAMAGED, type Engine, EXISTS, IN_USE, IO_ERROR, MORE, OK, READ_ONLY } from "../src/engine.ts"
import { begin, checkpoint, closeStore, commit, create, del, openForReading, openStore, put, synced, undo, writeGroup } from "../src/store.ts"
import { beginBackup, stepBackup, stopBackup } from "../src/backup.ts"
import { find } from "../src/tree.ts"
import { treeProblem } from "../src/check.ts"
import { checkpointCount, checkpointIsOpen, isUnsynced, copyValueOut, durableSeq, lastSeq, pageCount, rowCount, storeStatus, valueLength } from "../src/access.ts"
import { diskClose, diskLock, diskOpenForReading, simByte, simCalls, simCrash, simDamage, simExists, simForget, simFull, simPlan, simReset, simRoom, simSize, simSyncIsSlow } from "../src/disk.ts"

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 60)
let checks = 0, failed = 0, rng = 1, place = ""
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) } }
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }
const folder = new Uint8Array([100]), other = new Uint8Array([98]), key = new Uint8Array(8), value = new Uint8Array(40000), out = new Uint8Array(40000)
const KEYS = 700
type Change = { key: number; size: number; fill: number } // size -1 is a delete
let history: Change[] = [], longs = 15 // one of so many is a long text
function keyOf(k: number): number { key.fill(0); key[0] = k * 37 & 255; key[6] = k >> 8; key[7] = k & 255; return 8 }
function change(e: Engine): number {
  const k = random(KEYS), n = keyOf(k), there = find(e, 2, key, n) !== 0
  if (storeStatus(e) !== OK) return storeStatus(e)
  const c: Change = there && random(3) === 0 ? { key: k, size: -1, fill: 0 } : { key: k, size: random(longs) === 0 ? 4097 + random(35000) : random(900), fill: random(256) }
  if (c.size >= 0) value.fill(c.fill, 0, c.size)
  history.push(c)
  return c.size < 0 ? del(e, 2, key, n, 0n) : put(e, 2, key, n, value, c.size, 0n)
}
function compare(e: Engine, what: string): void {
  const seq = Number(lastSeq(e)), last = new Map<number, Change>()
  for (let i = 0; i < seq; i++) last.set(history[i].key, history[i])
  let rows = 0, wrong = treeProblem(e) === 0 ? "" : "tree problem " + treeProblem(e)
  for (const c of last.values()) if (c.size >= 0) rows++
  if (Number(rowCount(e, 2)) !== rows) wrong ||= `${rowCount(e, 2)} rows, not ${rows}`
  for (const [k, c] of last) {
    const at = find(e, 2, key, keyOf(k))
    if ((at !== 0) !== (c.size >= 0)) { wrong ||= `key ${k}`; continue }
    if (at === 0) continue
    if (valueLength(e, at) !== c.size || !copyValueOut(e, at, out)) { wrong ||= `size of ${k}`; continue }
    for (let i = 0; i < c.size; i++) if (out[i] !== c.fill) { wrong ||= `value of ${k}`; break }
  }
  check(wrong === "", `${what} after change ${seq}: ${wrong}`)
}
function start(changes: number, frames = 400, logSize = 4096 * 100): Engine {
  history = []
  check(create(folder, logSize) === OK, "create")
  const e = openStore(folder, frames)
  for (let i = 0; i < changes; i++) if (change(e) !== OK) check(false, "a change")
  check(commit(e) === OK, "commit")
  return e
}
/** All of it at once. */
function copyAll(e: Engine, atOnce = true, most = 1e6): number {
  let status = beginBackup(e, other)
  if (status !== OK) return status
  for (let i = 0; i < most; i++) if ((status = stepBackup(e, atOnce)) !== MORE) return status
  return MORE
}

{
  place = "fixed"
  simReset(3)
  let e = start(1500)
  check(stepBackup(e, true) === BAD_ARGUMENT, "a step of nothing")
  check(beginBackup(e, folder) === EXISTS, "into its own folder")
  begin(e, 0n); check(beginBackup(e, other) === BAD_ARGUMENT, "inside a transaction"); undo(e)
  check(copyAll(e) === OK, "a backup")
  let c = openStore(other, 400)
  check(storeStatus(c) === OK && lastSeq(c) === lastSeq(e), "it has all")
  compare(c, "the copy"); compare(e, "the original")
  // It is a database like any other.
  value.fill(1, 0, 10); check(put(c, 1, key, 8, value, 10, 0n) === OK && commit(c) === OK && closeStore(c) === OK, "it can be changed")
  simCrash(); e = openStore(folder, 400); c = openStore(other, 400)
  check(storeStatus(c) === OK && Number(rowCount(c, 1)) === 1 && Number(rowCount(e, 1)) === 0, "each on its own")
  check(beginBackup(e, other) === EXISTS, "over another database")
  closeStore(c)
  check(beginBackup(e, other) === EXISTS && storeStatus(e) === OK, "over one that nobody has open")
  closeStore(e)
  simPlan(0, 0)
  e = openForReading(folder, 400)
  check(beginBackup(e, new Uint8Array([98, 98])) === READ_ONLY && simCalls() === 0, "for reading only")
  closeStore(e)

  simReset(4) // nothing waits for the next change
  e = start(300)
  check(beginBackup(e, other) === OK, "begin")
  check(beginBackup(e, other) === BAD_ARGUMENT, "a second one")
  for (let i = 0; i < 5; i++) stepBackup(e, true)
  stopBackup(e)
  check(stepBackup(e, true) === BAD_ARGUMENT && storeStatus(e) === OK, "stopped")
  c = openStore(other, 400); check(storeStatus(c) !== OK, "half a copy is no database"); closeStore(c)
  check(copyAll(e) === OK, "again into the same folder")
  c = openStore(other, 400); compare(c, "the second copy"); closeStore(c); closeStore(e)

  { // Another copy on its way into the folder: nothing there is touched, and nobody gets in between while this one runs.
    simReset(13); e = start(300)
    const theirs = diskOpenForReading(new Uint8Array([98, 0]))
    check(diskLock(theirs, false), "the folder is free"); simPlan(0, 0)
    check(beginBackup(e, other) === IN_USE && simCalls() === 0 && storeStatus(e) === OK, "somebody else is at it")
    diskClose(theirs); check(beginBackup(e, other) === OK, "begin")
    const late = diskOpenForReading(new Uint8Array([98, 0]))
    while (stepBackup(e, true) === MORE) check(!diskLock(late, false), "the folder is ours until the end")
    check(diskLock(late, false), "and free afterwards"); diskClose(late)
    c = openStore(other, 400); compare(c, "the copy"); closeStore(c); closeStore(e)
  }
  // A copy that nobody has opened yet is damaged: it stays as it is.
  for (const [file, at] of [[4, 100], [4, 40], [4, 0]]) {
    simReset(14); e = start(300); check(copyAll(e) === OK, "a backup")
    simDamage(file, at, 1); simPlan(0, 0)
    c = openStore(other, 400); check(storeStatus(c) === DAMAGED, "damaged"); closeStore(c)
    check(create(other, 4096 * 100) === EXISTS && beginBackup(e, other) === EXISTS && simCalls() === 0, "nothing is made over it")
    simDamage(file, at, 1); c = openStore(other, 400); compare(c, "without the damage"); closeStore(c); closeStore(e)
  }

  simReset(5) // closed in the middle
  e = start(300); beginBackup(e, other)
  for (let i = 0; i < 5; i++) stepBackup(e, true)
  check(closeStore(e) === OK, "close")
  e = openStore(folder, 400); compare(e, "closed in the middle"); check(copyAll(e) === OK, "and again"); closeStore(e)

  simReset(6) // a page that is damaged does not get into a copy, and does not stop the database
  e = start(1500); check(checkpoint(e) === OK, "checkpoint")
  simDamage(0, 7 * 16384 + 99, 1)
  check(copyAll(e) === DAMAGED && storeStatus(e) === OK, "a damaged page")
  c = openStore(other, 400); check(storeStatus(c) !== OK, "a damaged copy is no database"); closeStore(c)
  closeStore(e)

  simReset(7) // no room for the copy: the database goes on
  e = start(1500); check(checkpoint(e) === OK, "checkpoint")
  simFull(700_000)
  check(copyAll(e) === IO_ERROR && storeStatus(e) === OK, "no room")
  simRoom()
  check(change(e) === OK && commit(e) === OK && copyAll(e) === OK, "with room again")
  c = openStore(other, 400); compare(c, "after no room"); closeStore(c); closeStore(e)

  longs = 3
  // A large checkpoint, whose pages go to their places in several steps; nobody changes anything and nobody waits for the disk.
  for (const slow of [false, true]) {
    simReset(8); simSyncIsSlow(slow)
    e = start(1200, 1000, 4096 * 2000)
    check(pageCount(e) > 150 && Number(lastSeq(e)) === 1200, `${pageCount(e)} pages`)
    check(copyAll(e, false, 2000) === OK, "without waiting")
    let zeros = true
    for (let i = 0; i < 4096 * 2000; i++) if (simByte(6, i) !== 0 || (i >= 4096 && simByte(7, i) !== 0)) zeros = false
    check(zeros && simSize(6) === 4096 * 2000 && simSize(7) === 4096 * 2000, "the logs are empty")
    simCrash()
    check(simSize(6) === 4096 * 2000 && simSize(7) === 4096 * 2000, "and stay so")
    c = openStore(other, 1000)
    check(storeStatus(c) === OK && Number(lastSeq(c)) === 1200, "all of it")
    compare(c, "after a large checkpoint"); closeStore(c); closeStore(e)
  }
  simSyncIsSlow(false)

  for (let seed = 1; seed <= 12; seed++) { // changes that are in no log yet when the copy begins a checkpoint are confirmed only when they are safe
    rng = seed; simReset(9)
    e = start(200)
    for (let i = 0; i < 10; i++) check(change(e) === OK, "change")
    beginBackup(e, other); stepBackup(e, false); stepBackup(e, false)
    check(commit(e) === OK && Number(durableSeq(e)) === 210, `commit says OK, and ${durableSeq(e)} of 210 are safe`)
    closeStore(e); simCrash()
    e = openStore(folder, 400); check(Number(lastSeq(e)) === 210, "all are there"); compare(e, "after the power went"); closeStore(e)
  }

  { // Somebody syncs the log at this moment: a second sync of it could hide the error of the first. The copy waits.
    simReset(12)
    e = start(200)
    check(change(e) === OK && beginBackup(e, other) === OK, "begin")
    while (!checkpointIsOpen(e)) check(stepBackup(e, false) === MORE, "a step")
    check(change(e) === OK && writeGroup(e) === OK && isUnsynced(e), "a group whose sync is under way")
    for (let i = 0; i < 100; i++) check(stepBackup(e, false) === MORE, "a step meanwhile")
    check(checkpointIsOpen(e), "the checkpoint waits for that sync")
    check(synced(e, lastSeq(e), true) === OK && isUnsynced(e) === false, "it is done")
    let status = MORE
    for (let i = 0; i < 2000 && status === MORE; i++) status = stepBackup(e, false)
    check(status === OK, `the copy goes on: ${status}`)
    c = openStore(other, 400); compare(c, "after the sync"); closeStore(c); closeStore(e)
  }

  // A damaged page that the database changes before its turn: the old one was to be copied, and could not be.
  for (let page = 70; page < 150; page += 7) {
    simReset(10)
    e = start(1200, 1000, 4096 * 2000); check(checkpoint(e) === OK && beginBackup(e, other) === OK, "begin")
    stepBackup(e, true); stepBackup(e, true) // 64 pages are there
    simDamage(0, page * 16384 + 16000, 1)
    for (let i = 0; i < 400; i++) check(change(e) === OK, "change")
    check(checkpoint(e) === OK, "a checkpoint meanwhile")
    let status = MORE
    for (let i = 0; i < 2000 && status === MORE; i++) status = stepBackup(e, true)
    check(status === DAMAGED && storeStatus(e) === OK, `page ${page} was damaged: ${status}`)
    closeStore(e)
  }

  let calls = 0
  for (let fail = 1; failed === 0; fail++) { // every call fails once
    simReset(11)
    e = start(200, 1000, 4096 * 600); check(change(e) === OK, "change")
    simPlan(0, fail)
    const status = copyAll(e), engine = storeStatus(e), made = simCalls()
    simPlan(0, 0)
    if (engine === OK) { check(change(e) === OK && commit(e) === OK, "it goes on"); compare(e, "after a failed call") }
    closeStore(e); simCrash()
    if (made < fail) { check(status === OK, `no call failed: ${status}`); break }
    calls++
    check(status === IO_ERROR, `call ${fail} fails: ${status}`)
    e = openStore(folder, 1000); check(storeStatus(e) === OK, "open after a failed call"); compare(e, "opened after a failed call")
    check(copyAll(e) === OK, "again after a failed call"); closeStore(e)
  }
  check(calls > 15, `only ${calls} calls`)
  let whole = 0, none = 0
  for (let cut = 1; cut <= calls && failed === 0; cut++) for (let seed = 1; seed <= 8; seed++) { // the power goes at every call of the last part, and just after it
    place = `cut ${cut}, seed ${seed}`; simReset(seed * 1000 + cut); e = start(100, 1000, 4096 * 60)
    simPlan(cut, 0); const status = copyAll(e); closeStore(e); simCrash(); simPlan(0, 0)
    c = openStore(other, 1000); if (storeStatus(c) === OK) { whole++; check(Number(lastSeq(c)) === 100, "all changes"); compare(c, "a whole copy") } else { none++; check(status !== OK, "a finished copy is gone") }
    closeStore(c); e = openStore(folder, 1000); compare(e, "the original")
    const want = simExists(4) ? EXISTS : OK; check(copyAll(e) === want, "again into the same folder"); closeStore(e)
  }
  place = "fixed"; check(whole > 3 && none > 50, `${whole} whole copies, ${none} times none`)
  longs = 15
}

let done = 0, whileChanging = 0, cut = 0, engineFailed = 0, copyFailed = 0, wholeAfterCut = 0, noneAfterCut = 0, larger = 0
for (let seed = first; seed < first + seeds && failed === 0; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  simReset(seed); simPlan(0, 0); simSyncIsSlow(seed % 2 === 0)
  const frames = seed % 3 === 0 ? 70 : 300, group = 1 + random(12), busy = random(4)
  let e = start(random(1200), frames, 4096 * (20 + random(100)))
  for (let round = 0; round < 6 && failed === 0; round++) {
    place = `seed ${seed} round ${round}`
    const how = random(3) // 0: nothing happens, 1: the power goes, 2: a call fails
    const when = 1 + random(random(3) === 0 ? 250 : 40)
    simPlan(how === 1 ? when : 0, how === 2 ? when : 0)
    const wanted = Number(lastSeq(e)), before = checkpointCount(e)
    let status = beginBackup(e, other), copied = false, engine = storeStatus(e)
    if (status === OK) for (let i = 0; i < 100_000; i++) {
      status = stepBackup(e, random(3) === 0)
      if (status !== MORE) break
      for (let j = busy === 0 ? 0 : random(busy * 30); j > 0 && engine === OK; j--) {
        engine = change(e)
        if (engine === OK && random(group) === 0) { engine = commit(e); if (engine === OK) check(durableSeq(e) === lastSeq(e), "commit says OK, and it is not safe") }
      }
    }
    engine = storeStatus(e)
    copied = status === OK
    check(status !== MORE, "it has no end")
    if (how === 0) check(copied && engine === OK, `status ${status}, of the database ${engine}`)
    if (copied) { done++; if (checkpointCount(e) > before + 1) whileChanging++; if (pageCount(e) > frames) larger++ }
    if (how === 2 && status !== OK) { if (engine === OK) copyFailed++; else engineFailed++ }
    if (engine === OK && how !== 1) { // the database goes on, whatever became of the copy
      simPlan(0, 0)
      for (let i = 0; i < 20; i++) check(change(e) === OK, "a change after it")
      check(commit(e) === OK, "commit after it")
      compare(e, "the original")
    }
    const safe = Number(durableSeq(e))
    if (how === 1) cut++
    closeStore(e)
    if (how !== 0 || random(2) === 0) simCrash()
    simPlan(0, 0)
    e = openStore(folder, 400)
    const seq = Number(lastSeq(e))
    check(storeStatus(e) === OK && seq >= safe && seq <= history.length, `status ${storeStatus(e)}, change ${seq}, confirmed ${safe}`)
    if (failed > 0) break
    compare(e, "the original, opened again")
    const c = openStore(other, 400), there = storeStatus(c) === OK
    check(there || !copied, "a finished copy cannot be opened: " + storeStatus(c))
    if (there) {
      check(Number(lastSeq(c)) >= wanted && Number(lastSeq(c)) <= history.length, `the copy ends at ${lastSeq(c)}, it began at ${wanted}`)
      compare(c, "the copy")
      if (!copied) wholeAfterCut++
    } else noneAfterCut++
    closeStore(c)
    history.length = seq
    closeStore(e)
    // The next round copies into an empty folder, or over what is left of this one.
    if (there) for (const file of [4, 5, 6, 7, 9]) simForget(file)
    e = openStore(folder, frames)
    check(storeStatus(e) === OK, "open")
  }
  closeStore(e)
}
simSyncIsSlow(false)
console.log(`backup: ${checks} checks, ${failed} failed, ${done} copies (${whileChanging} with other checkpoints meanwhile, ${larger} of more pages than the memory has), power gone ${cut} times, a call failed: ${engineFailed} times the database, ${copyFailed} times only the copy; after that ${noneAfterCut} times no copy and ${wholeAfterCut} times a whole one`)
if (seeds >= 40 && (done < 80 || whileChanging < 20 || larger < 10 || cut < 40 || engineFailed < 5 || copyFailed < 10 || noneAfterCut < 40)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (failed > 0) process.exit(1)
