"use native"
// A checkpoint brings `pages` to the state after one change and frees the log before it. It begins between two groups: from then
// on changes go to the other log, and the pages that had changed are frozen. In small steps between later changes they go to the
// journal, and from there to their places. A frozen page that is about to change goes to the journal first. FORMATS.md has the
// files and what an open does with them after a crash.
import { type i32, type i64, type u32, type u64 } from "@perryts/native"
import { keepForBackup } from "./backup.ts"
import { r32 } from "./bytes.ts"
import { diskRead, diskSync, diskSyncEnd, diskSyncIsDone, diskSyncStart, diskWrite } from "./disk.ts"
import { type Engine, GROUP, IO_ERROR, OK } from "./engine.ts"
import { entryPage, initJournal, journalHeaderSize, sealJournal, setEntry } from "./journal.ts"
import { PAGE, sealPage, setTree, setWithRoom, TREES, writeMeta } from "./page.ts"
import { BLOCK, generationSeed, writeLogHeader } from "./record.ts"

// What `dirty` says of a page that is not as in `pages`
const CHANGED_PAGE = 1 // changed after the last checkpoint began
const FROZEN = 2 // it belongs to the open checkpoint, and the journal does not have it yet
const SAVED = 4 // the journal has it, but `pages` may not: it cannot leave the memory

// What the open checkpoint does next
const TO_JOURNAL = 1
const SEAL = 2
const SEALED = 3 // the sync of the journal is under way
const TO_PAGES = 4
const PLACED = 5 // the sync of `pages` is

export const STEP: u32 = GROUP / PAGE // pages of one step
// It begins at two thirds of `mostDirty`, writes each page twice, and must end before the last third is changed: with 4 pages
// written for each that changes it would end just in time.
const PACE = 6
const LOG_PACE = 3 // the same for the log, of which three quarters are left: 2 2/3 would be just in time

export function logOf(e: Engine, generation: u64): i32 { return (generation & 1n) === 0n ? e.logFile0 : e.logFile1 }

function fail(e: Engine): i32 {
  e.status = IO_ERROR
  return IO_ERROR
}

export function startLog(e: Engine, generation: u64): void {
  e.generation = generation
  e.seed = generationSeed(generation)
  e.logEnd = BLOCK
}

/** Freezes the state of now. All changes are in the log, or nobody was told of them. Without `newLog` the other one has its header already. */
export function beginCheckpoint(e: Engine, newLog: boolean): i32 {
  const b = e.gather!, dirty = e.dirty!, generation: u64 = e.generation + 1n
  if (newLog) {
    writeLogHeader(b, generation, e.seq + 1n)
    if (!diskWrite(logOf(e, generation), b, 0, BLOCK, 0n)) return fail(e)
  }
  writeMeta(b, 0, e.seq, generation, e.pages, e.freePage)
  for (let t: u32 = 0; t < TREES; t++) setTree(b, 0, t, e.roots![t], e.heights![t], e.rows![t])
  for (let kind: u32 = 0; kind < 3; kind++) setWithRoom(b, 0, kind, e.withRoom![kind])
  sealPage(b, 0)
  const count: u32 = e.dirtyCount + 1
  initJournal(e.list!, count, e.seq)
  setEntry(e.list!, 0, 0, r32(b, 0))
  for (let frame: u32 = 1; frame < e.taken; frame++) if (dirty[frame] !== 0) dirty[frame] = FROZEN
  e.phase = TO_JOURNAL
  e.frozenSeq = e.seq
  e.frozenPages = e.pages
  e.frozenCount = count
  e.scan = 1
  e.entry = 1
  e.gathered = PAGE
  e.journalAt = BigInt(journalHeaderSize(count))
  e.placed = 0
  e.owed = 0
  e.headIsSafe = false
  e.groupEnd = 0
  startLog(e, generation)
  return OK
}

/** Before the first change of a page since the checkpoint began. */
export function keepFrozen(e: Engine, frame: u32): void {
  e.owed += PACE
  if (e.dirty![frame] !== FROZEN) return
  e.savedEarly++
  save(e, frame)
}

/** Puts a frozen page behind the others in the journal. After an error the engine refuses everything. */
function save(e: Engine, frame: u32): void {
  const g: u32 = frame * PAGE, mem = e.mem!
  sealPage(mem, g)
  setEntry(e.list!, e.entry++, r32(mem, g + 4), r32(mem, g))
  if (e.gathered === GROUP) flush(e)
  e.gather!.set(mem.subarray(g, g + PAGE), e.gathered)
  e.gathered += PAGE
  e.dirty![frame] = SAVED
}
function flush(e: Engine): void {
  if (!diskWrite(e.journalFile, e.gather!, 0, e.gathered, e.journalAt)) e.status = IO_ERROR
  e.journalAt += BigInt(e.gathered)
  e.gathered = 0
}

/** A group of `size` bytes went to the log: the checkpoint must end before the log is full, and goes on with every group. */
export function oweForLog(e: Engine, size: u32): void {
  const share: u32 = LOG_PACE * e.frozenCount * (size / 4096) / (e.logSize / 4096) >>> 0
  e.owed += share > STEP / 2 ? share : STEP / 2
}

/** Writes the pages that are owed. */
export function stepCheckpoint(e: Engine): i32 {
  while (e.owed >= STEP && e.phase !== 0 && e.status === OK) {
    e.owed -= STEP
    if (!step(e, false)) e.owed = 0
  }
  return e.status
}
/** Whether `pages` has the state of the last checkpoint that has ended, and nothing of a later one. */
export function pagesAreStill(e: Engine): boolean { return e.phase < TO_PAGES }

/** A step for somebody who waits for the end of the checkpoint, also when nothing changes any more. */
export function pushCheckpoint(e: Engine, atOnce: boolean): void {
  if (e.phase === SEAL && !e.headIsSafe) {
    if (e.unsynced) return // the sync that is due takes the header along
    if (!diskSync(logOf(e, e.generation))) { fail(e); return }
    e.headIsSafe = true
  }
  step(e, atOnce)
}
/** Writes all that is left, and waits for the disk. */
export function finishCheckpoint(e: Engine): i32 {
  while (e.phase !== 0 && e.status === OK) step(e, true)
  return e.status
}

/** One step, up to STEP pages. False when there is nothing to do before the caller has made more changes. */
function step(e: Engine, atOnce: boolean): boolean {
  if (e.phase === TO_JOURNAL) {
    const table = e.table!, dirty = e.dirty!
    let left = STEP
    while (left > 0 && e.scan < e.frozenPages) {
      const frame = table[e.scan++]
      if (frame === 0 || dirty[frame] !== FROZEN) continue
      save(e, frame)
      left--
    }
    if (e.scan === e.frozenPages) {
      flush(e)
      e.phase = SEAL
    }
    return true
  }
  if (e.phase === SEAL) {
    // The meta page in the journal names the new log, so that one must have its header. A group that was synced took it along.
    if (!e.headIsSafe) {
      if (!atOnce) return false
      if (!diskSync(logOf(e, e.generation))) { fail(e); return false }
      e.headIsSafe = true
    }
    sealJournal(e.list!, e.frozenCount)
    if (!diskWrite(e.journalFile, e.list!, 0, journalHeaderSize(e.frozenCount), 0n)) { fail(e); return false }
    e.syncing = diskSyncStart(e.journalFile)
    e.phase = SEALED
    return false
  }
  if (e.phase === TO_PAGES) {
    place(e)
    if (e.placed < e.frozenCount || e.status !== OK) return true
    e.syncing = diskSyncStart(e.pagesFile)
    e.phase = PLACED
    return false
  }
  // A sync is under way.
  if (!atOnce && !e.waits && !diskSyncIsDone(e.syncing!)) return false
  const ok = diskSyncEnd(e.syncing!)
  e.syncing = null
  if (!ok) { fail(e); return false }
  if (e.phase === SEALED) e.phase = TO_PAGES
  else close(e)
  return true
}

/** The next pages of the journal go to their places, neighbours together. They come from the file: in memory they may be newer. */
function place(e: Engine): void {
  const b = e.gather!, list = e.list!, left: u32 = e.frozenCount - e.placed, n: u32 = left < STEP ? left : STEP
  const at: i64 = BigInt(journalHeaderSize(e.frozenCount)) + BigInt(e.placed) * 16384n
  if (diskRead(e.journalFile, b, 0, n * PAGE, at) !== n * PAGE) { fail(e); return }
  let from: u32 = 0
  while (from < n) {
    const first = entryPage(list, e.placed + from)
    let to: u32 = from + 1
    while (to < n && entryPage(list, e.placed + to) === first + to - from) to++
    if (e.backup !== null) keepForBackup(e, first, to - from)
    if (!diskWrite(e.pagesFile, b, from * PAGE, (to - from) * PAGE, BigInt(first) * 16384n)) { fail(e); return }
    from = to
  }
  e.placed += n
}

function close(e: Engine): void {
  const dirty = e.dirty!
  let count: u32 = 0
  for (let frame: u32 = 1; frame < e.taken; frame++) {
    if (dirty[frame] === 0) continue
    dirty[frame] = dirty[frame] & CHANGED_PAGE
    count += dirty[frame]
  }
  e.dirtyCount = count
  e.phase = 0
  if (e.frozenSeq > e.durable) e.durable = e.frozenSeq
  e.checkpoints++
}
