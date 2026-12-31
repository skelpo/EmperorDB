"use native"
// A copy of a database into another folder, made in small steps while the database goes on changing.
//
// Between two checkpoints the file `pages` has the state after one change. The copy is one of these states. When a later
// checkpoint is about to write a page that is not copied yet, the old one goes to the copy first. The pages get their name last:
// without it the folder has no database. What goes wrong with the copy is no error of the database.
import { alloc, free, type i32, type u32, type u64, u8 } from "@perryts/native"
import { r64, w64 } from "./bytes.ts"
import { beginCheckpoint, pagesAreStill, pushCheckpoint } from "./checkpoint.ts"
import { diskClose, diskLock, diskRead, diskSyncEnd, diskSyncIsDone, diskSyncStart, diskWrite } from "./disk.ts"
import { Backup, BAD_ARGUMENT, DAMAGED, type Engine, EXISTS, GROUP, IN_USE, IO_ERROR, MORE, NOT_FOUND, OK, READ_ONLY } from "./engine.ts"
import { beginMaking, endMaking, JOURNAL, LOG_0, LOG_1, openFile, openFolder, whatIs } from "./folder.ts"
import { metaIsWhole, PAGE, pageIsWhole, pagesOfMeta, sealPage } from "./page.ts"
import { BLOCK, writeLogHeader } from "./record.ts"
import { commit } from "./store.ts"

// What the next step does
const WAIT = 0 // for a checkpoint that has all changes from before the beginning
const COPY = 1
const LOGS = 2 // empty ones
const SYNC_LOG_0 = 3
const SYNC_LOG_1 = 4
const SYNC_JOURNAL = 5
const SYNC_PAGES = 6

const STEP: u32 = GROUP / PAGE

/**
 * Begins a copy of the database into `folder`, which must be there and have no database, also no damaged one: EXISTS. The copy will have every
 * change made so far, and perhaps some of the next ones. Not inside a transaction, and one at a time.
 * IN_USE: somebody else makes a database or a copy there. The folder is locked before the first look into it, until the end.
 */
export function beginBackup(e: Engine, folder: Uint8Array): i32 {
  if (e.status !== OK) return e.status
  if (e.readOnly) return READ_ONLY
  if (e.inside || e.backup !== null) return BAD_ARGUMENT
  const lock = openFolder(folder)
  if (lock < 0) return IO_ERROR
  const mine = diskLock(lock, false), is = mine ? whatIs(folder) : OK
  if (is !== NOT_FOUND) {
    diskClose(lock)
    return !mine ? IN_USE : is === IO_ERROR ? IO_ERROR : EXISTS
  }
  const b = new Backup()
  e.backup = b
  b.lock = lock
  b.wanted = e.seq
  b.logSize = e.logSize
  b.buffer = alloc(u8, GROUP)
  b.meta = alloc(u8, PAGE)
  b.folder = alloc(u8, folder.length)
  b.folder!.set(folder)
  b.pagesFile = beginMaking(folder)
  if (b.pagesFile >= 0) {
    b.journalFile = openFile(folder, JOURNAL, true)
    b.logFile0 = openFile(folder, LOG_0, true)
    b.logFile1 = openFile(folder, LOG_1, true)
    if (b.journalFile >= 0 && b.logFile0 >= 0 && b.logFile1 >= 0) return OK
  }
  stopBackup(e)
  return IO_ERROR
}

/**
 * Copies up to 1 MB. MORE says to call it again; with OK the copy is done and safe. Anything else ends it without a copy; the
 * database itself goes on, unless `status` of it says something else. With `atOnce` it waits for the disk; without, MORE
 * can also mean that the disk is not done yet.
 */
export function stepBackup(e: Engine, atOnce: boolean): i32 {
  const b = e.backup
  if (b === null || e.inside) return BAD_ARGUMENT
  let status = e.status !== OK ? e.status : b.status
  if (status === OK) status = advance(e, b, atOnce)
  if (status !== MORE) stopBackup(e)
  return status
}

/** Ends a copy that is not done; what is there of it is no database. */
export function stopBackup(e: Engine): void {
  const b = e.backup
  if (b === null) return
  e.backup = null
  if (b.syncing !== null) diskSyncEnd(b.syncing!)
  if (b.pagesFile >= 0) diskClose(b.pagesFile)
  if (b.journalFile >= 0) diskClose(b.journalFile)
  if (b.logFile0 >= 0) diskClose(b.logFile0)
  if (b.logFile1 >= 0) diskClose(b.logFile1)
  diskClose(b.lock)
  if (b.buffer !== null) free(b.buffer)
  if (b.meta !== null) free(b.meta)
  if (b.folder !== null) free(b.folder)
  if (b.kept !== null) free(b.kept)
  free(b)
}

function advance(e: Engine, b: Backup, atOnce: boolean): i32 {
  if (b.syncing !== null) {
    if (!atOnce && !diskSyncIsDone(b.syncing!)) return MORE
    const ok = diskSyncEnd(b.syncing!)
    b.syncing = null
    if (!ok) return IO_ERROR
    if (b.next === SYNC_PAGES) return endMaking(b.folder!) ? OK : IO_ERROR
    b.next++
  }
  if (b.next === WAIT) return wait(e, b, atOnce)
  if (b.next === COPY) return copy(e, b)
  if (b.next === LOGS) return writeLogs(b)
  b.syncing = diskSyncStart(b.next === SYNC_LOG_0 ? b.logFile0 : b.next === SYNC_LOG_1 ? b.logFile1 : b.next === SYNC_JOURNAL ? b.journalFile : b.pagesFile)
  return MORE
}

function wait(e: Engine, b: Backup, atOnce: boolean): i32 {
  if (pagesAreStill(e)) {
    const meta = b.meta!, got = diskRead(e.pagesFile, meta, 0, PAGE, 0n)
    if (got < 0) return IO_ERROR
    if (got < PAGE || !metaIsWhole(meta, 0)) return DAMAGED
    if (r64(meta, 40) >= b.wanted) {
      b.pages = pagesOfMeta(meta)
      b.kept = alloc(u8, b.pages)
      b.page = 1
      b.next = COPY
      return MORE
    }
  }
  if (e.phase !== 0) {
    pushCheckpoint(e, atOnce)
    return e.status === OK ? MORE : e.status
  }
  if (e.unsynced) return MORE // whoever wrote that group syncs it
  // The changes since the last commit must be in the log before the next one begins.
  if (commit(e) === OK && e.phase === 0) beginCheckpoint(e, true)
  return e.status === OK ? MORE : e.status
}

function copy(e: Engine, b: Backup): i32 {
  const kept = b.kept!
  while (b.page < b.pages && kept[b.page] !== 0) b.page++
  let n: u32 = 0
  while (n < STEP && b.page + n < b.pages && kept[b.page + n] === 0) n++
  if (n > 0) {
    const status = copyPages(e, b, b.page, n)
    if (status !== OK) return status
    b.page += n
  }
  if (b.page === b.pages) {
    b.buffer!.fill(0)
    b.next = LOGS
  }
  return MORE
}

function copyPages(e: Engine, b: Backup, first: u32, n: u32): i32 {
  const buffer = b.buffer!, got = diskRead(e.pagesFile, buffer, 0, n * PAGE, BigInt(first) * 16384n)
  if (got < 0) return IO_ERROR
  if (got !== n * PAGE) return DAMAGED
  for (let i: u32 = 0; i < n; i++) if (!pageIsWhole(buffer, i * PAGE, first + i)) return DAMAGED
  return diskWrite(b.pagesFile, buffer, 0, n * PAGE, BigInt(first) * 16384n) ? OK : IO_ERROR
}

/** Before a checkpoint writes `n` pages from `first` on to their places. */
export function keepForBackup(e: Engine, first: u32, n: u32): void {
  const b = e.backup!
  if (b.next !== COPY || b.status !== OK) return
  for (let p = first; p < first + n; p++) {
    if (p < b.page || p >= b.pages || b.kept![p] !== 0) continue
    b.status = copyPages(e, b, p, 1)
    if (b.status !== OK) return
    b.kept![p] = 1
  }
}

/** Two empty logs of the same size, and the meta page. The copy begins with generation 1, as a new database does. */
function writeLogs(b: Backup): i32 {
  const buffer = b.buffer!, left: u32 = b.logSize - b.logAt, n: u32 = left < GROUP ? left : GROUP
  if (n > 0) {
    if (!diskWrite(b.logFile0, buffer, 0, n, BigInt(b.logAt)) || !diskWrite(b.logFile1, buffer, 0, n, BigInt(b.logAt))) return IO_ERROR
    b.logAt += n
    return MORE
  }
  const meta = b.meta!
  w64(meta, 48, 1n)
  sealPage(meta, 0)
  writeLogHeader(buffer, 1n, r64(meta, 40) + 1n)
  if (!diskWrite(b.logFile1, buffer, 0, BLOCK, 0n) || !diskWrite(b.pagesFile, meta, 0, PAGE, 0n)) return IO_ERROR
  b.next = SYNC_LOG_0
  return MORE
}
