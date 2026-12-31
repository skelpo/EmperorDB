"use native"
// Changes that last: the log, checkpoints and recovery. FORMATS.md has the
// files. Between two checkpoints `pages` is not written, so it always has the
// state of the last one, or the journal has it whole.
import { alloc, free, type i32, type i64, u32, type u64, u8 } from "@perryts/native"
import { r16, r32, r64 } from "./bytes.ts"
import { diskClose, diskEmpty, diskLock, diskRead, diskSize, diskSync, diskSyncEnd, diskWrite } from "./disk.ts"
import { BAD_ARGUMENT, DAMAGED, Engine, EXISTS, FRAMES_OF_ONE, freeEngine, GROUP, GROUP_ROOM, IN_USE, IO_ERROR, LEAST_FRAMES, newEngine, NO_PAGE, NOT_FOUND, OK, READ_ONLY, TOO_LARGE } from "./engine.ts"
import { claimedCount, entryCrc, entryPage, journalHeaderIsWhole, journalHeaderSize } from "./journal.ts"
import { beginCheckpoint, finishCheckpoint, logOf, oweForLog, startLog, STEP, stepCheckpoint } from "./checkpoint.ts"
import { stopBackup } from "./backup.ts"
import { beginMaking, endMaking, JOURNAL, LOG_0, LOG_1, openFile, openOld, PAGES, whatIs } from "./folder.ts"
import { freeOld, pagesOf } from "./long.ts"
import { metaIsWhole, PAGE, pageIsWhole, sealPage, TREE_LIST, TREES, WITH_ROOM, writeMeta } from "./page.ts"
import { growTable } from "./pool.ts"
import { addChange, BLOCK, CHANGE_HEADER, changeEnd, claimedLength, DELETE, finishRecord, FIRST_OF_GROUP, logHeaderIsWhole, MAX_INLINE, MAX_KEY, MAX_LOGGED, MAX_TRANSACTION, MAX_VALUE, padGroup, PUT, RECORD_HEADER, recordEnd, writeLogHeader, writeRecord } from "./record.ts"
import { insert, remove } from "./tree.ts"
import { shrinkUndo, takeBack, undoHasRoom } from "./undo.ts"

const MOST_PAGES = 1 << 22 // of a journal; a larger count is no count

/** Makes an empty database in a folder that is there, but not where one is, also a damaged one: EXISTS. `logSize` is the size of each log file, in blocks of 4 KB. */
export function create(folder: Uint8Array, logSize: u32): i32 {
  if (logSize < 2 * BLOCK || logSize % BLOCK !== 0) return BAD_ARGUMENT
  using b = alloc(u8, GROUP)
  const is = whatIs(folder)
  if (is !== NOT_FOUND) return is === OK ? EXISTS : is
  const pages = beginMaking(folder)
  if (pages < 0) return IO_ERROR
  const ok = makeFiles(folder, logSize, pages, b)
  diskClose(pages)
  return ok && endMaking(folder) ? OK : IO_ERROR
}
function makeFiles(folder: Uint8Array, logSize: u32, pages: i32, b: Uint8Array): boolean {
  b.fill(0, 0, PAGE)
  for (let file: u32 = LOG_0; file <= LOG_1; file++) {
    const fd = openFile(folder, file, true)
    if (fd < 0) return false
    let ok = true
    for (let at: u32 = 0; at < logSize && ok; at += GROUP) ok = diskWrite(fd, b, 0, logSize - at < GROUP ? logSize - at : GROUP, BigInt(at))
    if (file === LOG_1 && ok) {
      writeLogHeader(b, 1n, 1n)
      ok = diskWrite(fd, b, 0, BLOCK, 0n)
    }
    ok = ok && diskSync(fd)
    diskClose(fd)
    if (!ok) return false
  }
  const journal = openFile(folder, JOURNAL, true)
  if (journal < 0) return false
  const empty = diskSync(journal)
  diskClose(journal)
  writeMeta(b, 0, 0n, 1n, 1, NO_PAGE) // no tree has a page yet
  sealPage(b, 0)
  return empty && diskWrite(pages, b, 0, PAGE, 0n) && diskSync(pages)
}

/** Opens a database and brings it to its last durable change. Look at `status` before using it. */
export function openStore(folder: Uint8Array, frames: u32): Engine { return openAs(folder, frames, false) }

/**
 * Opens a database for reading only. Nothing is written, so a full disk or files without the right to write are no trouble,
 * and many can have it open like this at once, but not while one has it open for changes. What a crash left is brought in order
 * in memory only: `frames` must have room for the pages that the log changes, or `status` is TOO_SMALL.
 */
export function openForReading(folder: Uint8Array, frames: u32): Engine { return openAs(folder, frames, true) }

function openAs(folder: Uint8Array, frames: u32, readOnly: boolean): Engine {
  const e = newEngine(frames)
  e.readOnly = readOnly
  if (frames < LEAST_FRAMES) {
    e.status = BAD_ARGUMENT
    return e
  }
  e.pagesFile = openOld(folder, PAGES, readOnly)
  e.journalFile = openOld(folder, JOURNAL, readOnly)
  e.logFile0 = openOld(folder, LOG_0, readOnly)
  e.logFile1 = openOld(folder, LOG_1, readOnly)
  if (e.pagesFile < 0 || e.journalFile < 0 || e.logFile0 < 0 || e.logFile1 < 0) e.status = IO_ERROR
  else if (!diskLock(e.pagesFile, readOnly)) e.status = IN_USE
  if (e.status === OK) e.status = applyJournal(e)
  if (e.status === OK) e.status = readMeta(e)
  if (e.status === OK) e.status = replay(e)
  if (e.status === OK && otherLogGoesOn(e)) {
    // A checkpoint was open, and its changes go on in the other log. It is ended first, because this log must stay until
    // `pages` has all of it.
    if (readOnly) startLog(e, e.generation + 1n)
    else if (beginCheckpoint(e, false) === OK) finishCheckpoint(e)
    if (e.status === OK) e.status = replay(e)
  }
  if (readOnly) {
    e.durable = e.seq // nobody waits for a sync here
    return e
  }
  // What a crash left after the last whole record must not be continued by new
  // records, so writing starts in a new generation. The other log may have records of the next one that never counted, because
  // its header was lost: two generations are left out, so that none is used twice and the log is still the other one.
  if (e.status === OK) {
    e.generation = e.generation + 2n
    // An open that was cut off here may have left parts of the same journal. The first pages could make it whole again, so the
    // header of the log that it names is safe before them.
    if (beginCheckpoint(e, true) === OK) {
      e.headIsSafe = diskSync(logOf(e, e.generation))
      if (e.headIsSafe) finishCheckpoint(e)
      else e.status = IO_ERROR
    }
  }
  return e
}

export function closeStore(e: Engine): i32 {
  if (e.inside) undo(e)
  stopBackup(e)
  const status = commit(e)
  if (e.syncing !== null) diskSyncEnd(e.syncing!) // the next open ends the checkpoint
  // `pages` has all that a finished checkpoint wrote to the journal. If this fails, the file only stays as large as it is.
  if (status === OK && e.phase === 0 && !e.readOnly) diskEmpty(e.journalFile)
  if (e.pagesFile >= 0) diskClose(e.pagesFile)
  if (e.journalFile >= 0) diskClose(e.journalFile)
  if (e.logFile0 >= 0) diskClose(e.logFile0)
  if (e.logFile1 >= 0) diskClose(e.logFile1)
  freeEngine(e)
  return status
}

function fail(e: Engine, status: i32): i32 {
  e.status = status
  return status
}

function badChange(e: Engine): i32 {
  if (e.inside && e.refused === OK) e.refused = BAD_ARGUMENT
  return BAD_ARGUMENT
}

/** Whether a change with a value of `vn` bytes may need more pages than are left for it. */
function memoryIsShort(e: Engine, vn: u32): boolean {
  const pages: u32 = vn <= MAX_INLINE ? 0 : pagesOf(vn)
  const changed: u32 = e.dirtyCount + e.oldPages // freeing old values can change the same pages again and again
  return (changed < e.pages ? changed : e.pages) + (e.inside ? e.dropped : 0) + pages + FRAMES_OF_ONE >= e.frames
}

function memoryIsFull(e: Engine): boolean { return e.dirtyCount >= e.mostDirty }

/** Room for one more record and the pages that a change may need. */
function prepare(e: Engine, size: u32, vn: u32): i32 {
  if (e.status !== OK) return e.status
  if (e.readOnly) return READ_ONLY
  if (e.phase !== 0) {
    if (e.owed >= STEP) stepCheckpoint(e)
    if (e.phase !== 0 && (memoryIsFull(e) || memoryIsShort(e, vn))) finishCheckpoint(e) // the changes were faster
    if (e.status !== OK) return e.status
  }
  if (memoryIsFull(e) || memoryIsShort(e, vn)) return checkpoint(e)
  if (e.groupEnd + size > (e.shared ? GROUP_ROOM : GROUP)) return commit(e)
  // A commit begins a checkpoint when it is time. Without commits it is done here, before the memory is full.
  if (e.phase !== 0 || e.dirtyCount < e.manyDirty) return OK
  if (e.groupEnd === 0) return beginCheckpoint(e, true)
  return e.shared || e.unsynced ? OK : commit(e)
}

function record(e: Engine, t: u32, op: u32, time: u64, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): void {
  e.groupEnd = writeRecord(e.group!, e.groupEnd, e.seed, e.groupEnd === 0 ? FIRST_OF_GROUP : 0, e.seq, time, t, op, k, kn, v, vn)
}

/**
 * Starts a transaction: the changes up to `end` are all there after a crash, or none.
 * `find` and cursors see them at once. `time` goes into the log for all of them.
 * Half of the pages in memory can change in it. When its changes are too many for a record of the log, `end` makes a checkpoint.
 */
export function begin(e: Engine, time: u64): i32 {
  if (e.status !== OK) return e.status
  if (e.inside) return BAD_ARGUMENT
  const status = prepare(e, RECORD_HEADER + MAX_TRANSACTION, 0)
  if (status !== OK) return status
  e.inside = true
  e.saving = true
  e.refused = OK
  e.time = time
  e.changeEnd = e.groupEnd + RECORD_HEADER
  e.undoEnd = 0
  e.unlogged = false
  e.dropped = 0
  return OK
}

/** Whether the pages for one more change are there. The end of an open checkpoint can set some free. */
function changeHasRoom(e: Engine, kn: u32, vn: u32): boolean {
  if (memoryIsShort(e, vn) && e.phase !== 0) finishCheckpoint(e)
  return !memoryIsShort(e, vn) && undoHasRoom(e, kn)
}

function changeInside(e: Engine, t: u32, op: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): i32 {
  if (e.status !== OK) return e.status
  if (e.refused !== OK) return e.refused
  const from = e.changeEnd, first: u32 = e.groupEnd + RECORD_HEADER
  if (!changeHasRoom(e, kn, vn)) {
    if (e.status !== OK) return e.status
    e.refused = TOO_LARGE
    return TOO_LARGE
  }
  if (from === first) e.seq++
  const status = op === PUT ? insert(e, t, k, kn, v, vn) : remove(e, t, k, kn)
  if (status === NOT_FOUND) {
    if (from === first) e.seq--
    return NOT_FOUND
  }
  if (status !== OK) return fail(e, status)
  if (vn > MAX_LOGGED || from + CHANGE_HEADER + kn + vn > first + MAX_TRANSACTION) e.unlogged = true
  if (!e.unlogged) e.changeEnd = addChange(e.group!, from, t, op, k, kn, v, vn)
  else if (from === first) e.changeEnd = from + 1 // so that it is seen to have a change
  return OK
}

/**
 * Ends a transaction. It lasts once `commit` has returned OK. If one of its
 * changes was refused, all are taken back and the reason is returned.
 */
export function end(e: Engine): i32 {
  if (!e.inside) return BAD_ARGUMENT
  const refused = e.refused
  if (e.status !== OK || refused !== OK) {
    const status = undo(e)
    return status === OK ? refused : status
  }
  e.inside = false
  e.saving = false
  if (e.changeEnd === e.groupEnd + RECORD_HEADER) return OK // no change
  const status = freeOld(e)
  if (status !== OK) return fail(e, status)
  shrinkUndo(e)
  // The checkpoint has all of it or nothing. The log has nothing of it, and goes on after it.
  if (e.unlogged) return checkpoint(e)
  finishRecord(e.group!, e.groupEnd, e.changeEnd, e.seed, e.groupEnd === 0 ? FIRST_OF_GROUP : 0, e.seq, e.time)
  e.groupEnd = e.changeEnd
  return OK
}

/** Ends a transaction and takes all its changes back. */
export function undo(e: Engine): i32 {
  if (!e.inside) return BAD_ARGUMENT
  e.inside = false
  e.saving = false
  if (e.status !== OK) return e.status
  if (e.changeEnd === e.groupEnd + RECORD_HEADER) return OK // no change
  e.seq--
  const status = takeBack(e)
  shrinkUndo(e)
  return status === OK ? OK : fail(e, status === NOT_FOUND ? DAMAGED : status)
}

/** Puts a key into tree `t` or replaces its value. It lasts once `commit` has returned OK. `time` goes into the log, but not inside a transaction. */
export function put(e: Engine, t: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32, time: u64): i32 {
  if (t >= TREES || kn === 0 || kn > MAX_KEY || vn > MAX_VALUE) return badChange(e)
  if (e.inside) return changeInside(e, t, PUT, k, kn, v, vn)
  const large = vn > MAX_LOGGED
  let status = prepare(e, RECORD_HEADER + (large ? MAX_TRANSACTION : CHANGE_HEADER + kn + vn), vn)
  if (status !== OK) return status
  if (large) {
    status = begin(e, time)
    if (status !== OK) return status
    changeInside(e, t, PUT, k, kn, v, vn)
    return end(e)
  }
  e.seq++
  status = insert(e, t, k, kn, v, vn)
  if (status === OK) status = freeOld(e)
  if (status !== OK) return fail(e, status)
  record(e, t, PUT, time, k, kn, v, vn)
  return OK
}

/** Takes a key out; NOT_FOUND if there is none, and then nothing changes. */
export function del(e: Engine, t: u32, k: Uint8Array, kn: u32, time: u64): i32 {
  if (t >= TREES || kn === 0 || kn > MAX_KEY) return badChange(e)
  if (e.inside) return changeInside(e, t, DELETE, k, kn, k, 0)
  let status = prepare(e, RECORD_HEADER + CHANGE_HEADER + kn, 0)
  if (status !== OK) return status
  e.seq++
  status = remove(e, t, k, kn)
  if (status === NOT_FOUND) {
    e.seq--
    return NOT_FOUND
  }
  if (status === OK) status = freeOld(e)
  if (status !== OK) return fail(e, status)
  record(e, t, DELETE, time, k, kn, k, 0)
  return OK
}

/** Returns OK when no change so far can be lost any more. After an error nobody knows, until the next open. */
export function commit(e: Engine): i32 {
  if (e.unsynced) {
    // Another sync of this log could hide the error of the one that is under way. A checkpoint does not need the log.
    return e.status !== OK || (e.durable === e.seq && !e.inside) ? e.status : checkpoint(e)
  }
  const status = writeGroup(e)
  if (status !== OK || !e.unsynced) return status
  return synced(e, e.seq, diskSync(e.groupLog === 0 ? e.logFile0 : e.logFile1))
}

/**
 * Commits without waiting for the disk. If `isUnsynced` says so afterwards, the caller has to sync the log of
 * `currentLog` and then call `synced`, and until then it must not call this again. Everything else may go on meanwhile.
 */
export function writeGroup(e: Engine): i32 {
  if (e.status !== OK) return e.status
  if (e.inside || e.unsynced) return BAD_ARGUMENT
  if (e.groupEnd === 0) return OK
  const size = padGroup(e.group!, e.groupEnd)
  if (size > e.logSize - e.logEnd) return checkpoint(e) // it has the changes of the group too
  e.groupLog = Number(e.generation & 1n)
  if (!diskWrite(logOf(e, e.generation), e.group!, 0, size, BigInt(e.logEnd))) return fail(e, IO_ERROR)
  e.logEnd += size
  e.groupEnd = 0
  e.unsynced = true
  // All changes are in this log now, so the next ones can go to the other. They are written only after this group is synced.
  if (e.phase === 0) return e.dirtyCount >= e.manyDirty || 4 * e.logEnd >= 3 * e.logSize ? beginCheckpoint(e, true) : OK
  oweForLog(e, size)
  return e.owed >= STEP ? stepCheckpoint(e) : OK
}

/** The sync after `writeGroup` has ended; `seq` was the last change then. */
export function synced(e: Engine, seq: u64, ok: boolean): i32 {
  e.unsynced = false
  if (e.status !== OK) return e.status
  if (!ok) return fail(e, IO_ERROR)
  if (e.groupLog === Number(e.generation & 1n)) e.headIsSafe = true // the sync took the header with it
  if (seq > e.durable) e.durable = seq // a checkpoint may have been faster
  return OK
}

/** Brings `pages` to the state of now, whatever it takes: ends the checkpoint that is open, then makes one at once. */
export function checkpoint(e: Engine): i32 {
  if (e.status !== OK) return e.status
  if (e.readOnly) return READ_ONLY
  if (e.inside) return BAD_ARGUMENT
  if (e.phase !== 0 && finishCheckpoint(e) !== OK) return e.status
  // The changes that are not in the log yet are in the pages, so the log does not need them.
  if (beginCheckpoint(e, true) !== OK) return e.status
  return finishCheckpoint(e)
}

/** If the journal is whole, a crash may have cut its pages off on their way to their places: writes them again. */
function applyJournal(e: Engine): i32 {
  const b = e.group!, got = diskRead(e.journalFile, b, 0, PAGE, 0n)
  if (got < 0) return IO_ERROR
  if (got < PAGE) return OK
  const count = claimedCount(b)
  if (count === 0 || count > MOST_PAGES) return OK
  const header = journalHeaderSize(count)
  using list = alloc(u8, header)
  const all = diskRead(e.journalFile, list, 0, header, 0n)
  if (all < 0) return IO_ERROR
  if (all < header || !journalHeaderIsWhole(list, count)) return OK
  // First whether all pages are there, then the writing.
  for (let writing: u32 = 0; writing < (e.readOnly ? 1 : 2); writing++) {
    for (let i: u32 = 0; i < count; i++) {
      const p = entryPage(list, i), n = diskRead(e.journalFile, b, 0, PAGE, BigInt(header) + BigInt(i) * 16384n)
      if (n < 0) return IO_ERROR
      if (n < PAGE || !pageIsWhole(b, 0, p) || r32(b, 0) !== entryCrc(list, i)) return writing === 0 ? OK : IO_ERROR
      if (writing === 1 && !diskWrite(e.pagesFile, b, 0, PAGE, BigInt(p) * 16384n)) return IO_ERROR
    }
  }
  if (!e.readOnly) return diskSync(e.pagesFile) ? OK : IO_ERROR
  // The pages stay where they are, and are read from there.
  let last: u32 = 0
  for (let i: u32 = 0; i < count; i++) if (entryPage(list, i) > last) last = entryPage(list, i)
  const places = alloc(u32, last + 1)
  for (let i: u32 = 0; i < count; i++) places[entryPage(list, i)] = i + 1
  e.inJournal = places
  e.inJournalAt = BigInt(header)
  return OK
}

function readMeta(e: Engine): i32 {
  // The meta page is the first one of a journal.
  const b = e.tmp!, got = e.inJournal !== null ? diskRead(e.journalFile, b, 0, PAGE, e.inJournalAt) : diskRead(e.pagesFile, b, 0, PAGE, 0n)
  if (got < 0) return IO_ERROR
  if (got < PAGE || !metaIsWhole(b, 0)) return DAMAGED
  e.seq = r64(b, 40)
  e.pages = r32(b, 56)
  e.freePage = r32(b, 60)
  for (let t: u32 = 0; t < TREES; t++) {
    const at: u32 = TREE_LIST + 16 * t
    e.roots![t] = r32(b, at)
    e.heights![t] = r32(b, at + 4)
    e.rows![t] = r64(b, at + 8)
  }
  for (let kind: u32 = 0; kind < 3; kind++) e.withRoom![kind] = r32(b, WITH_ROOM + 4 * kind)
  startLog(e, r64(b, 48))
  let capacity = e.capacity
  while (capacity <= e.pages) capacity *= 2
  if (capacity !== e.capacity) growTable(e, capacity)
  return OK
}

/** Whether the other log has the next generation and begins with the next change: then a checkpoint was open. */
function otherLogGoesOn(e: Engine): boolean {
  const b = e.group!, next: u64 = e.generation + 1n, got = diskRead(logOf(e, next), b, 0, BLOCK, 0n)
  if (got < 0) e.status = IO_ERROR
  return got === BLOCK && logHeaderIsWhole(b) && r64(b, 16) === next && r64(b, 24) === e.seq + 1n
}

/** Does the changes of the log again, up to the last whole record. */
function replay(e: Engine): i32 {
  const log = logOf(e, e.generation), b = e.group!
  const size = diskSize(log)
  if (size < 0n) return IO_ERROR
  e.logSize = Number(size)
  const head = diskRead(log, b, 0, BLOCK, 0n)
  if (head < 0) return IO_ERROR
  if (head !== BLOCK || !logHeaderIsWhole(b) || r64(b, 16) !== e.generation || r64(b, 24) !== e.seq + 1n) return DAMAGED
  // `b` has `have` bytes of the file from `base` on. A record is not larger than half of that, so after a read the next one is there.
  let base: u32 = BLOCK, have: u32 = 0, at: u32 = 0, first = true
  while (true) {
    if (base + have < e.logSize && (at + RECORD_HEADER > have || at + claimedLength(b, at) > have)) {
      base += at & -BLOCK
      at &= BLOCK - 1
      const got = diskRead(log, b, 0, GROUP, BigInt(base))
      if (got < 0) return IO_ERROR
      have = got
    }
    const end = recordEnd(b, at, have, e.seed)
    if (end === 0 || r64(b, at + 16) !== e.seq + 1n || ((r16(b, at + 2) & FIRST_OF_GROUP) !== 0) !== first) {
      if (first) break
      at = (at + BLOCK - 1) & -BLOCK // the next group starts at a block
      first = true
      continue
    }
    first = false
    e.seq++
    for (let c: u32 = at + RECORD_HEADER; c < end; c = changeEnd(b, c, end)) {
      const t = r32(b, c), kn = r16(b, c + 6), vn = r32(b, c + 8), k: u32 = c + CHANGE_HEADER
      const status = b[c + 4] === PUT
        ? insert(e, t, b.subarray(k, k + kn), kn, b.subarray(k + kn, k + kn + vn), vn)
        : remove(e, t, b.subarray(k, k + kn), kn)
      if (status !== OK) return status === NOT_FOUND ? DAMAGED : status
    }
    if (freeOld(e) !== OK) return e.status
    at = end
  }
  // A group is written after the one before it is safe. So if a later one is
  // here, what is missing was there once, and somebody was told that it lasts.
  let from: u32 = base + at
  while (from < e.logSize) {
    const got = diskRead(log, b, 0, GROUP, BigInt(from))
    if (got < 0) return IO_ERROR
    if (got === 0) break
    let i: u32 = 0
    for (; i < got; i += BLOCK) {
      if (b[i] !== 1 || (r16(b, i + 2) & FIRST_OF_GROUP) === 0) continue
      if (i > 0 && i + claimedLength(b, i) > got) break // read again from here, to have all of it
      if (recordEnd(b, i, got, e.seed) !== 0) return DAMAGED
    }
    from += i
  }
  return OK
}
