"use native"
// The C interface: `perry compile lib/emperordb.ts --output-type cdylib` makes the library that every other language uses.
// include/emperordb.h is its description, and the names here are the names there. Unlike the engine, these functions check
// what they are given: a wrong field number or kind is BAD_ARGUMENT, or a value of nothing, but never a wrong place in memory.
import { alloc, free, type i32, i64, u32, type u64, u8 } from "@perryts/native"
import { r16, r32, w32, w64 } from "../src/bytes.ts"
import { idAt, keyBool, keyI32, keyI64, keyNull, keyText, keyThere, turnRound } from "../src/key.ts"
import { indexIsReady, openBucket, tidyTable, treeOfTable } from "../src/catalog.ts"
import { beginBackup, stepBackup } from "../src/backup.ts"
import { Cursor, cursorStatus, freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { Description, freeDescription, openDescribed, readDescription, takeParts } from "../src/describe.ts"
import { diskClose, diskLock, diskSyncEnd, diskSyncIsDone, diskSyncStart, SyncJob } from "../src/disk.ts"
import { addCondition, canAsk, type Filter, freeFilter, IS_NULL, newFilter, NOT_NULL, passes } from "../src/filter.ts"
import { makeFolder, openFolder, whatIs } from "../src/folder.ts"
import { addBy, addField, addHaving, addRow, addToGroup, addTotal, chooseGroups, freeFound, isFull, keepFirst, newFound, NUMBER, ROWS, SLOTS, sortAll, sortGroups, SUM, totalOf, type Found } from "../src/found.ts"
import { Engine, BAD_ARGUMENT, CHANGED, EXISTS, IN_USE, IO_ERROR, MORE, NO_PAGE, NOT_FOUND, OK, TOO_LARGE } from "../src/engine.ts"
import { readValue, valueSize } from "../src/long.ts"
import { beginOperation, fix, mustPause, spend } from "../src/pool.ts"
import { MAX_KEY, MAX_VALUE } from "../src/record.ts"
import { BOOL, freeWriter, getBool, getI32, getI64, I32, I64, isNull, isOutside, newWriter, putBool, putI32, putI64, putNull, putOutside, putText, startRow, TEXT, textLength, textStart, valueOf, Writer } from "../src/row.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openForReading, openStore, put, synced, undo, writeGroup } from "../src/store.ts"
import { COPY_ROOM, copyRow, copyRowAt, copyText, deleteRow, entryId, findOnly, freeTable, insertRow, ROW_AT, startsWith, Table, updateRow } from "../src/table.ts"
import { cellAt, childPage, compare, find } from "../src/tree.ts"

export const EMPEROR_OK = 0
export const EMPEROR_NOT_FOUND = 1
export const EMPEROR_BAD_ARGUMENT = 2
export const EMPEROR_IO_ERROR = 3
export const EMPEROR_DAMAGED = 4
export const EMPEROR_TOO_SMALL = 6
export const EMPEROR_EXISTS = 7
export const EMPEROR_TOO_LARGE = 8
export const EMPEROR_IN_USE = 9
export const EMPEROR_OTHER_TABLE = 10
export const EMPEROR_MORE = 11
export const EMPEROR_READ_ONLY = 12
export const EMPEROR_CREATE = 1
export const EMPEROR_ONLY_READ = 2

const LOG = 32 << 20 // bytes of each log file
const SHORT = 4096 // a value up to this size is copied when a scan comes to it
const BUCKET = 1
const TABLE = 2
const UNSET = 0
const NULL = 1
const VALUE = 2

export class emperor_db {
  e: Engine | null = null
  status: i32 = OK
  trees: Uint8Array | null = null // tree -> BUCKET when it is a bucket that was opened, TABLE when it has the rows of a table that is open
  tables: u32 = 0 // open ones
  saving: SyncJob | null = null // the sync that `emperor_save_start` began
  savedTo: u64 = 0n // the last change that it covers
}
export class emperor_table {
  db: emperor_db | null = null
  t: Table | null = null
  d: Description | null = null
  status: i32 = OK
}
export class emperor_row {
  table: emperor_table | null = null
  got: Uint8Array | null = null // the row that was read
  has: boolean = false
  id: i64 = 0n
  set: Uint8Array | null = null // field of the rows -> UNSET, NULL or VALUE
  numbers: BigInt64Array | null = null // values of fields that are no text
  from: Uint32Array | null = null // where a text starts in `texts`
  size: Uint32Array | null = null
  texts: Uint8Array | null = null
  textEnd: u32 = 0
  out: Uint8Array | null = null // the row as it is written
}
export class emperor_query {
  table: emperor_table | null = null
  index: i32 = -1 // -1 is the id
  part: u32 = 0 // the next field of the index
  c: Cursor | null = null
  key: Uint8Array | null = null
  keyEnd: u32 = 0
  equal: u32 = 0 // bytes that every key must start with
  ranged: boolean = false // the last field is a lowest value
  last: Uint8Array | null = null // the key of the last row
  lastEnd: u32 = 0
  started: boolean = false
  status: i32 = OK
  top: Uint8Array | null = null // no row comes behind this key and those that begin with it
  topEnd: u32 = 0
  others: Uint8Array | null = null // more of what the index must have: for each the lengths of the key, of its equal part and of the top, then key and top
  othersEnd: u32 = 0
  other: u32 = 0 // where the next one starts
  filter: Filter | null = null
  found: Found | null = null // when the rows are wanted in another order, or in groups
  grouped: boolean = false
  row: emperor_row | null = null // for rows that only the engine looks at
  skip: i64 = 0n
  most: i64 = -1n // -1 for all
  given: i64 = 0n
  phase: u32 = 0 // of what has to be done before the first row can be given
  held: boolean = false // `row` was read already, and had no room in the last answer
}
export class emperor_scan {
  db: emperor_db | null = null
  tree: u32 = 0
  c: Cursor | null = null
  last: Uint8Array | null = null
  lastEnd: u32 = 0
  started: boolean = false
  has: boolean = false
  value: Uint8Array | null = null
  size: u32 = 0
}

// The database

export function emperor_open(folder: Uint8Array, memory_mb: u32, how: u32): emperor_db {
  const db = new emperor_db()
  db.trees = alloc(u8, 1000)
  const frames: u32 = (memory_mb === 0 ? 64 : memory_mb > 65536 ? 65536 : memory_mb) * 64
  if (folder.length === 0 || how > 2) {
    db.status = BAD_ARGUMENT
    return db
  }
  // One is made only where none is for sure. A damaged one says so, and stays as it is.
  const is = whatIs(folder)
  if (is === OK) db.e = how === EMPEROR_ONLY_READ ? openForReading(folder, frames) : openStore(folder, frames)
  else if (is === NOT_FOUND && how === EMPEROR_CREATE) makeIn(db, folder, frames)
  else db.status = is
  return db
}
/** Makes a database and opens it. Only one program at a time does that in a folder: the lock is on the folder itself. */
function makeIn(db: emperor_db, folder: Uint8Array, frames: u32): void {
  const fd = makeFolder(folder) ? openFolder(folder) : -1
  if (fd < 0) db.status = IO_ERROR
  else {
    db.status = diskLock(fd, false) ? create(folder, LOG) : IN_USE
    if (db.status === OK || db.status === EXISTS) db.e = openStore(folder, frames) // another one may have made it just now
    diskClose(fd)
  }
}
export function emperor_status(db: emperor_db): i32 { return db.e === null ? db.status : db.e!.status }
export function emperor_close(db: emperor_db): i32 {
  if (db.tables > 0) return BAD_ARGUMENT
  if (db.saving !== null) saved(db)
  const status = db.e === null ? db.status : closeStore(db.e!)
  free(db.trees!)
  free(db)
  return status
}
export function emperor_begin(db: emperor_db): i32 { return db.e === null ? db.status : begin(db.e!, 0n) }
export function emperor_end(db: emperor_db): i32 { return db.e === null ? db.status : end(db.e!) }
export function emperor_undo(db: emperor_db): i32 { return db.e === null ? db.status : undo(db.e!) }
export function emperor_commit(db: emperor_db): i32 {
  if (db.e === null) return db.status
  if (db.saving !== null) saved(db)
  return commit(db.e!)
}
/** The end of the sync that is under way; waits for it. */
function saved(db: emperor_db): i32 {
  const ok = diskSyncEnd(db.saving!)
  db.saving = null
  return synced(db.e!, db.savedTo, ok)
}
export function emperor_save_start(db: emperor_db): i32 {
  if (db.e === null) return db.status
  if (db.saving !== null) return MORE
  const e = db.e!
  if (e.readOnly) return e.status
  e.shared = true // so that a full group does not wait for the disk either
  const status = writeGroup(e)
  if (status !== OK || !e.unsynced) return status
  db.savedTo = e.seq
  db.saving = diskSyncStart(e.groupLog === 0 ? e.logFile0 : e.logFile1)
  return MORE
}
export function emperor_save_done(db: emperor_db): i32 {
  if (db.saving === null) return emperor_status(db)
  return diskSyncIsDone(db.saving!) ? saved(db) : MORE
}
export function emperor_last_change(db: emperor_db): u64 { return db.e === null ? 0n : db.e!.seq }
export function emperor_safe_change(db: emperor_db): u64 { return db.e === null ? 0n : db.e!.durable }
export function emperor_checkpoint(db: emperor_db): i32 { return db.e === null ? db.status : checkpoint(db.e!) }
export function emperor_backup(db: emperor_db, folder: Uint8Array): i32 {
  if (db.e === null) return db.status
  if (folder.length === 0) return BAD_ARGUMENT
  if (!makeFolder(folder)) return IO_ERROR
  let status = beginBackup(db.e!, folder)
  if (status !== OK) return status
  do status = stepBackup(db.e!, true)
  while (status === MORE)
  return status
}

// Keys and values

export function emperor_bucket(db: emperor_db, name: Uint8Array): u32 {
  const tree: u32 = db.e === null ? 0 : openBucket(db.e!, name)
  if (tree !== 0) db.trees![tree] = BUCKET
  return tree
}
function isBucket(db: emperor_db, bucket: u32): boolean { return bucket < 1000 && db.trees![bucket] === BUCKET }
function isKey(db: emperor_db, bucket: u32, k: Uint8Array): boolean { return isBucket(db, bucket) && k.length > 0 && k.length <= MAX_KEY && db.e !== null }

export function emperor_put(db: emperor_db, bucket: u32, key: Uint8Array, value: Uint8Array): i32 {
  if (!isKey(db, bucket, key)) return db.e === null ? db.status : BAD_ARGUMENT
  return value.length > MAX_VALUE ? TOO_LARGE : put(db.e!, bucket, key, key.length, value, value.length, 0n)
}
export function emperor_delete(db: emperor_db, bucket: u32, key: Uint8Array): i32 {
  if (!isKey(db, bucket, key)) return db.e === null ? db.status : BAD_ARGUMENT
  return del(db.e!, bucket, key, key.length, 0n)
}
const READING = 1, SORTING = 2, CHOOSING = 3, RANKING = 4, COUNTING = 5 // phases of a query
/** A count that has to go on later. Nothing pauses unless `left` of the engine is set, which only the server does. */
export const PAUSED: i64 = -2n
/** From now on a query pauses with MORE after about so much work, one for each row that it looks at; 0 is never. */
export function letPause(db: emperor_db, work: u32): void { db.e!.left = work === 0 ? 0 : work + 1 }
const FETCH_COSTS = 9 // rows that could be looked at in their order while one is fetched by its id
const NONE = -1 // instead of a size: there is no value
const FAILED = -2 // nobody can say, and the status of the database has the reason
/** Copies the value at a cell, if `out` has room for it, and returns its size. */
function valueTo(e: Engine, at: u32, out: Uint8Array): i32 {
  const n = valueSize(e.mem!, at)
  if (n <= out.length && !readValue(e, at, out)) return FAILED
  return n
}
export function emperor_get(db: emperor_db, bucket: u32, key: Uint8Array, out: Uint8Array): i32 {
  const e = db.e
  if (e === null || e.status !== OK || !isBucket(db, bucket)) return FAILED
  if (key.length === 0 || key.length > MAX_KEY) return NONE // no value has such a key
  const at = find(e!, bucket, key, key.length)
  return at !== 0 ? valueTo(e!, at, out) : e!.status === OK ? NONE : FAILED
}

export function emperor_scan_new(db: emperor_db, bucket: u32, from: Uint8Array): emperor_scan {
  const s = new emperor_scan()
  s.db = db
  s.tree = from.length <= MAX_KEY && isBucket(db, bucket) ? bucket : 0
  s.c = newCursor()
  s.last = alloc(u8, MAX_KEY)
  s.value = alloc(u8, SHORT)
  if (s.tree !== 0) {
    s.last!.set(from)
    s.lastEnd = from.length
  }
  return s
}
/** The cell of the next key behind `last`, or the first one from it on. The tree may have changed since the last call. */
function step(e: Engine, c: Cursor, tree: u32, last: Uint8Array, n: u32, started: boolean): u32 {
  let at: u32 = 0
  if (started) {
    at = next(e, c)
    if (at !== 0 || cursorStatus(c) !== CHANGED) return at
  }
  seek(e, c, tree, last, n)
  at = next(e, c)
  if (started && at !== 0 && compare(e.mem!, at + 4, r16(e.mem!, at), last, 0, n) === 0) at = next(e, c)
  return at
}
export function emperor_scan_next(s: emperor_scan): i32 {
  const e = s.db!.e
  if (e === null) return s.db!.status
  if (s.tree === 0) return BAD_ARGUMENT
  if (s.started && !s.has) return NOT_FOUND
  const at = step(e!, s.c!, s.tree, s.last!, s.lastEnd, s.started), m = e!.mem!
  s.started = true
  s.has = at !== 0
  if (at === 0) return e!.status === OK ? NOT_FOUND : e!.status
  s.lastEnd = r16(m, at)
  s.last!.set(m.subarray(at + 4, at + 4 + s.lastEnd))
  s.size = valueSize(m, at)
  return s.size > SHORT || readValue(e!, at, s.value!) ? OK : e!.status
}
export function emperor_scan_key(s: emperor_scan, out: Uint8Array): i32 {
  if (!s.has) return -1
  if (s.lastEnd <= out.length) out.set(s.last!.subarray(0, s.lastEnd))
  return s.lastEnd
}
export function emperor_scan_value(s: emperor_scan, out: Uint8Array): i32 {
  if (!s.has) return -1
  if (s.size > SHORT) return emperor_get(s.db!, s.tree, s.last!.subarray(0, s.lastEnd), out)
  if (s.size <= out.length) out.set(s.value!.subarray(0, s.size))
  return s.size
}
export function emperor_scan_free(s: emperor_scan): void {
  freeCursor(s.c!)
  free(s.last!)
  free(s.value!)
  free(s)
}

// Tables

export function emperor_table_open(db: emperor_db, name: Uint8Array, description: Uint8Array): emperor_table {
  const t = new emperor_table()
  t.db = db
  t.d = readDescription(description)
  if (db.e === null) {
    t.status = db.status
    return t
  }
  // Two open at once would not know of each other's indexes.
  const tree = treeOfTable(db.e!, name)
  if (tree !== 0 && db.trees![tree] === TABLE) {
    t.status = IN_USE
    return t
  }
  t.t = openDescribed(db.e!, name, t.d!)
  t.status = t.t!.status
  if (t.status !== OK) return t
  db.trees![t.t!.tree] = TABLE
  db.tables++
  return t
}
export function emperor_table_status(t: emperor_table): i32 { return t.status }
export function emperor_table_mistake(t: emperor_table): i32 { return t.d!.ok ? -1 : t.d!.at }
export function emperor_table_tidy(t: emperor_table, most: u32): i32 { return t.status !== OK ? t.status : tidyTable(t.db!.e!, t.t!, most) }
export function emperor_table_rows(t: emperor_table): u64 { return t.status !== OK ? 0n : t.db!.e!.rows![t.t!.tree] }
export function emperor_table_close(t: emperor_table): void {
  if (t.t !== null) {
    if (t.status === OK) {
      t.db!.trees![t.t!.tree] = 0
      t.db!.tables--
    }
    freeTable(t.t!)
  }
  freeDescription(t.d!)
  free(t)
}
export function emperor_field(t: emperor_table, name: Uint8Array): i32 {
  const d = t.d!
  for (let i: u32 = 0; i < d.count; i++) {
    const at: u32 = 256 * i, n: u32 = d.names![at]
    if (n === name.length && compare(d.names!, at + 1, n, name, 0, n) === 0) return i
  }
  return -1
}
export function emperor_delete_row(t: emperor_table, id: i64): i32 { return t.status !== OK ? t.status : deleteRow(t.db!.e!, t.t!, id, 0n) }

/** The highest id of a table; false when it has no rows or after an error. The key is copied to `out`. */
function lastId(e: Engine, tree: u32, out: Uint8Array): boolean {
  let number = e.roots![tree]
  if (number === NO_PAGE) return false
  beginOperation(e)
  for (let level: u32 = 1; ; level++) {
    const g = fix(e, number)
    if (g === 0) return false
    const n = r16(e.mem!, g + 18)
    if (level === e.heights![tree]) {
      const at = cellAt(e.mem!, g, n - 1)
      out.set(e.mem!.subarray(at + 4, at + 12))
      return true
    }
    number = childPage(e.mem!, g, n - 1)
  }
}

// Rows

export function emperor_row_new(t: emperor_table): emperor_row {
  const r = new emperor_row(), n: u32 = t.status !== OK ? 1 : t.t!.layout!.count
  r.table = t
  r.got = alloc(u8, COPY_ROOM)
  r.set = alloc(u8, n)
  r.numbers = alloc(i64, n)
  r.from = alloc(u32, n)
  r.size = alloc(u32, n)
  r.texts = alloc(u8, 4096)
  r.out = alloc(u8, 2 * COPY_ROOM)
  return r
}
export function emperor_row_free(r: emperor_row): void {
  free(r.got!)
  free(r.set!)
  free(r.numbers!)
  free(r.from!)
  free(r.size!)
  free(r.texts!)
  free(r.out!)
  free(r)
}
export function emperor_row_clear(r: emperor_row): void {
  r.set!.fill(0)
  r.textEnd = 0
  r.has = false
}
const NO_FIELD = 0xffffffff
/** The number that a field has in the rows, if it is of this kind; 0 as kind is any. */
function placeOf(r: emperor_row, field: u32, kind: u32): u32 {
  const t = r.table!
  if (t.status !== OK || field >= t.d!.count || (kind !== 0 && t.d!.kinds![field] !== kind)) return NO_FIELD
  return t.d!.place![field]
}
function setNumber(r: emperor_row, field: u32, kind: u32, v: i64): i32 {
  const f = placeOf(r, field, kind)
  if (f === NO_FIELD) return BAD_ARGUMENT
  r.set![f] = VALUE
  r.numbers![f] = v
  return OK
}
export function emperor_set_null(r: emperor_row, field: u32): i32 {
  const f = placeOf(r, field, 0)
  if (f === NO_FIELD || r.table!.t!.optional![f] === 0) return BAD_ARGUMENT
  r.set![f] = NULL
  return OK
}
export function emperor_set_bool(r: emperor_row, field: u32, v: boolean): i32 { return setNumber(r, field, BOOL, v ? 1n : 0n) }
export function emperor_set_i32(r: emperor_row, field: u32, v: i32): i32 { return setNumber(r, field, I32, BigInt(v)) }
export function emperor_set_i64(r: emperor_row, field: u32, v: i64): i32 { return setNumber(r, field, I64, v) }
export function emperor_set_text(r: emperor_row, field: u32, v: Uint8Array): i32 {
  const f = placeOf(r, field, TEXT), n = v.length
  if (f === NO_FIELD) return BAD_ARGUMENT
  if (n > MAX_VALUE) return TOO_LARGE
  if (r.set![f] !== VALUE || n > r.size![f]) { // else it takes the place of the text it had
    if (r.textEnd + n > r.texts!.length) moveTexts(r, f, n)
    r.from![f] = r.textEnd
    r.textEnd += n
  }
  r.set![f] = VALUE
  r.size![f] = n
  r.texts!.set(v, r.from![f])
  return OK
}
/** Makes room for a text of field `f` with `n` bytes, and leaves out what no field has any more. */
function moveTexts(r: emperor_row, f: u32, n: u32): void {
  const kinds = r.table!.t!.kinds!, old = r.texts!
  let size = n
  for (let i: u32 = 0; i < kinds.length; i++) if (i !== f && kinds[i] === TEXT && r.set![i] === VALUE) size += r.size![i]
  const b = alloc(u8, 2 * size)
  r.textEnd = 0
  for (let i: u32 = 0; i < kinds.length; i++) {
    if (i === f || kinds[i] !== TEXT || r.set![i] !== VALUE) continue
    b.set(old.subarray(r.from![i], r.from![i] + r.size![i]), r.textEnd)
    r.from![i] = r.textEnd
    r.textEnd += r.size![i]
  }
  free(old)
  r.texts = b
}

/** Writes the fields that were set to `out`. The others have what the row in `got` has, or without one their value or null. */
function build(r: emperor_row, id: i64, had: boolean): void {
  const t = r.table!.t!, l = t.layout!, got = r.got!
  let size: u32 = l.fixed + COPY_ROOM
  for (let f: u32 = 1; f < l.count; f++) if (l.texts![f] === 1 && r.set![f] === VALUE) size += r.size![f]
  if (size > r.out!.length) {
    free(r.out!)
    r.out = alloc(u8, 2 * size)
  }
  const w: Writer = newWriter(l, r.out!)
  startRow(w, 0n)
  putI64(w, 0, id)
  for (let f: u32 = 1; f < l.count; f++) {
    const kind: u32 = t.kinds![f], set: u32 = r.set![f]
    if (set === NULL) putNull(w, f)
    else if (set === VALUE) {
      const v = r.numbers![f]
      if (kind === TEXT) putText(w, f, r.texts!.subarray(r.from![f]), r.size![f])
      else if (kind === BOOL) putBool(w, f, v !== 0n)
      else if (kind === I32) putI32(w, f, Number(v))
      else putI64(w, f, v)
    } else if (had) {
      if (isNull(got, 0, f)) putNull(w, f)
      else if (kind === BOOL) putBool(w, f, getBool(l, got, 0, f))
      else if (kind === I32) putI32(w, f, getI32(l, got, 0, f))
      else if (kind === I64) putI64(w, f, getI64(l, got, 0, f))
      else if (isOutside(l, got, 0, f)) putOutside(w, f, textLength(l, got, 0, f))
      else putText(w, f, got.subarray(textStart(l, got, 0, f)), textLength(l, got, 0, f))
    } else {
      const at = valueOf(l, f)
      if (at === 0) putNull(w, f)
      else if (kind === TEXT) putText(w, f, l.values!.subarray(at), l.values![at - 1])
      else r.out!.set(l.values!.subarray(at, at + l.values![at - 1]), l.place![f])
    }
  }
  freeWriter(w)
}
export function emperor_insert(r: emperor_row): i32 {
  const t = r.table!
  if (t.status !== OK) return t.status
  const e = t.db!.e!
  if (e.status !== OK) return e.status
  let id: i64 = 1n
  if (r.set![0] === VALUE) id = r.numbers![0]
  else {
    using k = alloc(u8, 8)
    if (lastId(e, t.t!.tree, k)) {
      const last = idAt(k, 0)
      if (last === 0x7fffffffffffffffn) return TOO_LARGE
      id = last < 0n ? 1n : last + 1n
    } else if (e.status !== OK) return e.status
  }
  build(r, id, false)
  const status = insertRow(e, t.t!, r.out!, 0n)
  if (status === OK) r.id = id
  return status
}
export function emperor_update(r: emperor_row): i32 {
  const t = r.table!
  if (t.status !== OK) return t.status
  if (r.set![0] !== VALUE && !r.has) return BAD_ARGUMENT
  const e = t.db!.e!, id = r.set![0] === VALUE ? r.numbers![0] : r.id
  r.has = false
  if (copyRow(e, t.t!, id, r.got!) === 0) return e.status === OK ? NOT_FOUND : e.status
  r.id = id
  r.has = true
  build(r, id, true)
  return updateRow(e, t.t!, r.out!, 0n)
}
/** The id of the row that was read, inserted or updated last. */
export function emperor_row_id(r: emperor_row): i64 { return r.id }

/** Copies the row that starts at `at`; 0 when there is none or after an error. */
function load(r: emperor_row, id: i64, at: u32): i32 {
  const t = r.table!, e = t.db!.e!
  emperor_row_clear(r)
  r.id = id
  if (at === 0 || copyRowAt(e, t.t!, at, r.got!) === 0) return e.status === OK ? NOT_FOUND : e.status
  r.has = true
  return OK
}
export function emperor_read(r: emperor_row, id: i64): i32 {
  const t = r.table!
  return t.status !== OK ? t.status : load(r, id, findOnly(t.db!.e!, t.t!, id))
}

/** The number in the rows of a field that has a value of this kind in the row that was read. */
function valueIn(r: emperor_row, field: u32, kind: u32): u32 {
  const f = placeOf(r, field, kind)
  return f === NO_FIELD || !r.has || isNull(r.got!, 0, f) ? NO_FIELD : f
}
export function emperor_is_null(r: emperor_row, field: u32): boolean { return valueIn(r, field, 0) === NO_FIELD }
export function emperor_get_bool(r: emperor_row, field: u32): boolean {
  const f = valueIn(r, field, BOOL)
  return f !== NO_FIELD && getBool(r.table!.t!.layout!, r.got!, 0, f)
}
export function emperor_get_i32(r: emperor_row, field: u32): i32 {
  const f = valueIn(r, field, I32)
  return f === NO_FIELD ? 0 : getI32(r.table!.t!.layout!, r.got!, 0, f)
}
export function emperor_get_i64(r: emperor_row, field: u32): i64 {
  const f = valueIn(r, field, I64)
  return f === NO_FIELD ? 0n : getI64(r.table!.t!.layout!, r.got!, 0, f)
}
export function emperor_get_text(r: emperor_row, field: u32, out: Uint8Array): i32 {
  const f = valueIn(r, field, TEXT)
  if (f === NO_FIELD) return NONE
  const n = textLength(r.table!.t!.layout!, r.got!, 0, f)
  return n > out.length || textTo(r, f, out, n) ? n : FAILED
}
/** Copies the text of a field, which has `n` bytes, to the start of `out`. */
function textTo(r: emperor_row, f: u32, out: Uint8Array, n: u32): boolean {
  const t = r.table!, l = t.t!.layout!, got = r.got!
  if (!isOutside(l, got, 0, f)) {
    const from = textStart(l, got, 0, f)
    out.set(got.subarray(from, from + n))
    return true
  }
  // The row may have changed since: then this text has gone, or another one is in its place.
  using id = alloc(u8, 9)
  id[keyI64(id, 0, r.id)] = f
  const e = t.db!.e!, at = find(e, t.t!.outside, id, 9)
  return at !== 0 && valueSize(e.mem!, at) === n && readValue(e, at, out)
}
/**
 * Many fields with one call: those in `fields`, or all of them when it is empty. For each there is a 0 for null, or a 1 and then the
 * value: 1 byte for a bool, 4 for an i32, 8 for an i64, and for a text 4 with its length and the text. Numbers begin with the lowest byte.
 */
export function emperor_get_row(r: emperor_row, fields: Uint8Array, out: Uint8Array): i32 {
  if (!r.has || r.table!.status !== OK) return NONE
  const d = r.table!.d!, l = r.table!.t!.layout!, got = r.got!, count: u32 = fields.length > 0 ? fields.length : d.count
  let size: u32 = 0
  for (let i: u32 = 0; i < count; i++) {
    const field: u32 = fields.length > 0 ? fields[i] : i
    if (field >= d.count) return FAILED
    const f = d.place![field], kind = d.kinds![field]
    let n: u32 = 1
    if (!isNull(got, 0, f)) n += kind === BOOL ? 1 : kind === I32 ? 4 : kind === I64 ? 8 : 4 + textLength(l, got, 0, f)
    size += n
    if (size > 0x3fffffff) return FAILED
  }
  if (size > out.length) return size
  let at: u32 = 0
  for (let i: u32 = 0; i < count; i++) {
    const field: u32 = fields.length > 0 ? fields[i] : i, f = d.place![field], kind = d.kinds![field]
    if (isNull(got, 0, f)) { out[at++] = 0; continue }
    out[at++] = 1
    if (kind === BOOL) out[at++] = getBool(l, got, 0, f) ? 1 : 0
    else if (kind === I32) {
      w32(out, at, getI32(l, got, 0, f) >>> 0)
      at += 4
    } else if (kind === I64) {
      w64(out, at, BigInt.asUintN(64, getI64(l, got, 0, f)))
      at += 8
    } else {
      const n = textLength(l, got, 0, f)
      w32(out, at, n)
      at += 4
      if (!textTo(r, f, out.subarray(at, at + n), n)) return FAILED
      at += n
    }
  }
  return at
}

// Queries

export function emperor_query_new(t: emperor_table, index: Uint8Array): emperor_query {
  const q = new emperor_query()
  q.table = t
  q.c = newCursor()
  q.key = alloc(u8, MAX_KEY + 9 * 256 + 8)
  q.last = alloc(u8, MAX_KEY)
  q.status = t.status
  if (t.status === OK && index.length > 0) q.status = findIndex(q, index)
  return q
}
/** The index that has the fields in this text. */
function findIndex(q: emperor_query, text: Uint8Array): i32 {
  const t = q.table!.t!, d = q.table!.d!, was = d.text!, at = d.at
  using x = alloc(u8, 512)
  d.text = text
  d.at = 0
  const n = takeParts(d, x, 0), whole = d.at === text.length
  d.text = was
  d.at = at
  if (n === 0 || !whole) return BAD_ARGUMENT
  for (let i: u32 = 0; i < t.indexCount; i++) {
    const from = t.indexes![4 * i + 2]
    if (t.indexes![4 * i + 3] - from !== n) continue
    let same = true
    for (let p: u32 = 0; p < n; p++) if (t.parts![2 * (from + p)] !== d.place![x[2 * p]] || t.parts![2 * (from + p) + 1] !== x[2 * p + 1]) same = false
    if (!same) continue
    q.index = i
    return indexIsReady(t, i) ? OK : MORE
  }
  return BAD_ARGUMENT
}
export function emperor_query_clear(q: emperor_query): void {
  q.part = 0
  q.keyEnd = 0
  q.equal = 0
  q.lastEnd = 0
  q.started = false
  q.ranged = false
  q.topEnd = 0
  q.othersEnd = 0
  q.other = 0
  q.skip = 0n
  q.most = -1n
  q.given = 0n
  if (q.filter !== null) {
    freeFilter(q.filter!)
    q.filter = null
  }
  if (q.found !== null) {
    freeFound(q.found!)
    q.found = null
  }
  q.grouped = false
  q.phase = 0
  q.held = false
  if (q.status === NOT_FOUND || (q.status === TOO_LARGE && q.table!.status === OK)) q.status = OK // a sum was too large
}
/** Whether this part of the rows has none, before any was looked for: a value was longer than those of an index can be. */
function isEmpty(q: emperor_query): boolean { return q.status === NOT_FOUND && !q.started }
/** Adds the next field to the key: a null, a number, or a text. */
function addPart(q: emperor_query, kind: u32, v: i64, text: Uint8Array): i32 {
  if (q.status !== OK) return isEmpty(q) ? OK : q.status
  if (q.started || q.ranged) return BAD_ARGUMENT
  const t = q.table!.t!, k = q.key!, from = q.keyEnd
  let at = from
  if (q.index < 0) {
    if (q.part !== 0 || kind !== I64) return BAD_ARGUMENT
    at = keyI64(k, at, v)
  } else {
    const x: u32 = 4 * q.index, p: u32 = t.indexes![x + 2] + q.part
    if (p >= t.indexes![x + 3]) return BAD_ARGUMENT
    const f: u32 = t.parts![2 * p]
    if (kind === 0 ? t.optional![f] === 0 : t.kinds![f] !== kind) return BAD_ARGUMENT
    if (kind === 0) at = keyNull(k, at)
    else {
      if (t.optional![f] === 1) at = keyThere(k, at)
      if (kind === BOOL) at = keyBool(k, at, v !== 0n)
      else if (kind === I32) at = keyI32(k, at, Number(v))
      else if (kind === I64) at = keyI64(k, at, v)
      else at = keyText(k, at, text, text.length)
      if (at === 0 || at > MAX_KEY) { // no row has such a long one
        q.status = NOT_FOUND
        return OK
      }
    }
    if (t.parts![2 * p + 1] === 1) turnRound(k, from, at)
  }
  q.part++
  q.keyEnd = at
  q.equal = at
  return OK
}
export function emperor_where_null(q: emperor_query): i32 { return addPart(q, 0, 0n, q.key!) }
export function emperor_where_bool(q: emperor_query, v: boolean): i32 { return addPart(q, BOOL, v ? 1n : 0n, q.key!) }
export function emperor_where_i32(q: emperor_query, v: i32): i32 { return addPart(q, I32, BigInt(v), q.key!) }
export function emperor_where_i64(q: emperor_query, v: i64): i32 { return addPart(q, I64, v, q.key!) }
export function emperor_where_text(q: emperor_query, v: Uint8Array): i32 { return addPart(q, TEXT, 0n, v) }
/** The last value is where the rows start, not what they all have. */
export function emperor_where_from(q: emperor_query): i32 {
  if (q.status !== OK) return q.status === NOT_FOUND ? OK : q.status
  if (q.part === 0 || q.ranged || q.started) return BAD_ARGUMENT
  // The bytes before the last field: it is written again to see how long it is.
  q.ranged = true
  q.equal = beforeLast(q)
  return OK
}
function beforeLast(q: emperor_query): u32 {
  if (q.index < 0) return 0
  const t = q.table!.t!, k = q.key!, first: u32 = t.indexes![4 * q.index + 2]
  let at: u32 = 0
  for (let p: u32 = first; p < first + q.part - 1; p++) {
    const f: u32 = t.parts![2 * p], kind: u32 = t.kinds![f], turn: u32 = t.parts![2 * p + 1] === 1 ? 255 : 0
    if (t.optional![f] === 1 && (k[at++] ^ turn) === 0) continue
    if (kind === BOOL) at++
    else if (kind === I32) at += 4
    else if (kind === I64) at += 8
    else {
      while ((k[at] ^ turn) !== 0 || (k[at + 1] ^ turn) !== 0) at++ // a 0 in the text is 0 255
      at += 2
    }
  }
  return at
}
/** The last value is where the rows end, and it is not part of the key any more: a value to start from can follow. */
export function emperor_where_until(q: emperor_query): i32 {
  if (q.status !== OK) return q.status === NOT_FOUND ? OK : q.status
  if (q.part === 0 || q.ranged || q.started || q.topEnd > 0) return BAD_ARGUMENT
  if (q.top === null) q.top = alloc(u8, MAX_KEY + 9 * 256 + 8)
  q.top!.set(q.key!.subarray(0, q.keyEnd))
  q.topEnd = q.keyEnd
  q.keyEnd = beforeLast(q)
  q.equal = q.keyEnd
  q.part--
  return OK
}
/** What was given so far is one part of the rows, and what follows another one. */
export function emperor_where_or(q: emperor_query): i32 {
  if (isEmpty(q)) {
    q.status = OK
    nothingGiven(q)
    return OK
  }
  if (q.status !== OK) return q.status
  if (q.started) return BAD_ARGUMENT
  const size: u32 = 12 + q.keyEnd + q.topEnd
  if (q.others === null) q.others = alloc(u8, 4096)
  if (q.othersEnd + size > q.others!.length) {
    if (q.others!.length >= 1 << 28) return TOO_LARGE
    const small = q.others!, large = alloc(u8, 2 * small.length + size)
    large.set(small.subarray(0, q.othersEnd))
    free(small)
    q.others = large
  }
  const o = q.others!, at = q.othersEnd
  w32(o, at, q.keyEnd)
  w32(o, at + 4, q.equal)
  w32(o, at + 8, q.topEnd)
  o.set(q.key!.subarray(0, q.keyEnd), at + 12)
  if (q.topEnd > 0) o.set(q.top!.subarray(0, q.topEnd), at + 12 + q.keyEnd)
  q.othersEnd = at + size
  nothingGiven(q)
  return OK
}
function nothingGiven(q: emperor_query): void {
  q.part = 0
  q.keyEnd = 0
  q.equal = 0
  q.topEnd = 0
  q.ranged = false
}
/** Before the first row: the last part is the one that no `or` followed. False when there is no part with rows. */
function takeParted(q: emperor_query): boolean {
  if (q.othersEnd === 0) return q.status === OK
  if (q.other > 0) return true
  const status = emperor_where_or(q)
  if (status !== OK) {
    q.status = status
    return false
  }
  return nextPart(q)
}
/** Takes the next part of the rows; false when there is none. */
function nextPart(q: emperor_query): boolean {
  if (q.other >= q.othersEnd) return false
  const o = q.others!, at = q.other
  q.keyEnd = r32(o, at)
  q.equal = r32(o, at + 4)
  q.topEnd = r32(o, at + 8)
  q.key!.set(o.subarray(at + 12, at + 12 + q.keyEnd))
  if (q.topEnd > 0) {
    if (q.top === null) q.top = alloc(u8, MAX_KEY + 9 * 256 + 8)
    q.top!.set(o.subarray(at + 12 + q.keyEnd, at + 12 + q.keyEnd + q.topEnd))
  }
  q.other = at + 12 + q.keyEnd + q.topEnd
  q.started = false
  return true
}
/** Whether the entry at `at` is behind the top. */
function isBehind(q: emperor_query, e: Engine, at: u32): boolean {
  const n = r16(e.mem!, at)
  return compare(e.mem!, at + 4, n < q.topEnd ? n : q.topEnd, q.top!, 0, q.topEnd) > 0
}

// Conditions on any field. Those with the same number `any` follow each other, and one of them must hold.

function addMatch(q: emperor_query, any: u32, field: u32, kind: u32, op: u32, v: i64, text: Uint8Array): i32 {
  const t = q.table!
  if (t.status !== OK) return t.status
  if (q.started || field >= t.d!.count || (kind !== 0 && t.d!.kinds![field] !== kind) || !canAsk(t.d!.kinds![field], op)) return BAD_ARGUMENT
  if (q.filter === null) q.filter = newFilter()
  addCondition(q.filter!, any, t.d!.place![field], op, v, text)
  return OK
}
export function emperor_match_null(q: emperor_query, any: u32, field: u32, is: boolean): i32 { return addMatch(q, any, field, 0, is ? IS_NULL : NOT_NULL, 0n, q.key!.subarray(0, 0)) }
export function emperor_match_bool(q: emperor_query, any: u32, field: u32, op: u32, v: boolean): i32 { return op > 6 ? BAD_ARGUMENT : addMatch(q, any, field, BOOL, op, v ? 1n : 0n, q.key!.subarray(0, 0)) }
export function emperor_match_i32(q: emperor_query, any: u32, field: u32, op: u32, v: i32): i32 { return op > 6 ? BAD_ARGUMENT : addMatch(q, any, field, I32, op, BigInt(v), q.key!.subarray(0, 0)) }
export function emperor_match_i64(q: emperor_query, any: u32, field: u32, op: u32, v: i64): i32 { return op > 6 ? BAD_ARGUMENT : addMatch(q, any, field, I64, op, v, q.key!.subarray(0, 0)) }
export function emperor_match_text(q: emperor_query, any: u32, field: u32, op: u32, v: Uint8Array): i32 { return op > 8 ? BAD_ARGUMENT : addMatch(q, any, field, TEXT, op, 0n, v) }

/** Reads the fields in a text like "views desc, slug" into `x`. */
function takeOrder(q: emperor_query, x: Found, text: Uint8Array): boolean {
  const d = q.table!.d!, was = d.text!, at = d.at
  using parts = alloc(u8, 512)
  d.text = text
  d.at = 0
  const n = takeParts(d, parts, 0), whole = d.at === text.length
  d.text = was
  d.at = at
  if (n === 0 || !whole) return false
  for (let i: u32 = 0; i < n; i++) if (!addField(x, d.place![parts[2 * i]], parts[2 * i + 1] === 1)) return false
  return true
}
export function emperor_query_order(q: emperor_query, fields: Uint8Array): i32 {
  if (q.status !== OK && !isEmpty(q)) return q.status
  if (q.started || q.found !== null) return BAD_ARGUMENT
  const x = newFound()
  q.found = x
  return takeOrder(q, x, fields) ? OK : BAD_ARGUMENT
}
export function emperor_query_limit(q: emperor_query, skip: i64, most: i64): i32 {
  if (q.started || skip < 0n || most < -1n) return BAD_ARGUMENT
  q.skip = skip
  q.most = most
  return OK
}
/** How many rows there are, however many of them are wanted; -1 after an error. */
export function emperor_query_count(q: emperor_query): i64 {
  if (q.started && q.phase !== COUNTING) return -1n
  if (!takeParted(q)) return q.status === NOT_FOUND ? 0n : -1n
  const r = rowOf(q)
  q.phase = COUNTING
  let status = nextFit(q, r, q.filter !== null)
  while (status === OK) {
    q.given++
    status = nextFit(q, r, q.filter !== null)
  }
  if (status === MORE) return PAUSED
  q.phase = 0
  return q.status === NOT_FOUND ? q.given : -1n
}
function rowOf(q: emperor_query): emperor_row {
  if (q.row === null) q.row = emperor_row_new(q.table!)
  return q.row!
}

// Groups

export function emperor_group_by(q: emperor_query, fields: Uint8Array, per: i64): i32 {
  if (q.status !== OK && !isEmpty(q)) return q.status
  if (q.started || q.found !== null || per < 0n) return BAD_ARGUMENT
  const x = newFound()
  q.found = x
  q.grouped = true
  x.per = per
  return fields.length === 0 || takeOrder(q, x, fields) ? OK : BAD_ARGUMENT
}
export function emperor_group_total(q: emperor_query, field: u32): i32 {
  const t = q.table!
  if (!q.grouped || q.started || field >= t.d!.count || t.d!.kinds![field] === TEXT) return -1
  return addTotal(q.found!, t.d!.place![field])
}
/** Whether a group has such a value: `less` is the total whose sum is taken off a sum, -1 for none. */
function isValue(q: emperor_query, total: u32, what: u32, less: i32): boolean {
  if (!q.grouped || q.started) return false
  if (what === ROWS) return less === -1
  const n: i32 = q.found!.wantedCount | 0
  return (total | 0) >= 0 && (total | 0) < n && what < ROWS && less >= -1 && less < n && (less === -1 || what === SUM)
}
export function emperor_group_having(q: emperor_query, total: u32, what: u32, less: i32, op: u32, v: i64): i32 {
  return isValue(q, total, what, less) && op >= 1 && op <= 6 && addHaving(q.found!, total, what, (less + 1) >>> 0, op, v) ? OK : BAD_ARGUMENT
}
export function emperor_group_order(q: emperor_query, total: u32, what: u32, less: i32, down: boolean): i32 {
  return isValue(q, total, what, less) && addBy(q.found!, total, what, (less + 1) >>> 0, down) ? OK : BAD_ARGUMENT
}
export function emperor_group_rows(q: emperor_query): i64 {
  const x = q.found
  return !q.grouped || x === null || x!.rows === null || x!.next === 0 ? 0n : x!.rows![x!.order![x!.next - 1]]
}
export function emperor_group_value(q: emperor_query, total: u32, what: u32): i64 {
  const x = q.found
  return !q.grouped || x === null || x!.rows === null || x!.next === 0 || total >= x!.wantedCount || what > NUMBER ? 0n : totalOf(x!, x!.order![x!.next - 1], total, what)
}

/** Reads all rows that fit, for their order or their groups. */
/** Finds all rows and sorts them; MORE when it has to go on later. */
function gather(q: emperor_query): i32 {
  const x = q.found!, r = rowOf(q), e = q.table!.db!.e!, t = q.table!.t!, wanted: i64 = q.skip + q.most
  if (q.phase === 0) {
    if (!q.grouped && q.most >= 0n && wanted < 1000000n) x.most = wanted > 0n ? Number(wanted) : 1
    if (q.filter === null) q.filter = newFilter() // it has the room for texts
    q.phase = READING
  }
  while (q.phase === READING) {
    if (isFull(x) && !keepFirst(e, x)) return MORE
    const status = nextFit(q, r, true)
    if (status === NOT_FOUND) {
      q.status = OK
      q.phase = SORTING
      break
    }
    if (status !== OK) return status
    if (q.grouped) addToGroup(e, t, x, q.filter!, r.id, r.got!)
    else addRow(e, t, x, q.filter!, r.id, r.got!)
    if (x.tooMuch) {
      q.status = TOO_LARGE
      return TOO_LARGE
    }
    if (e.status !== OK) return e.status
  }
  if (q.phase === SORTING) {
    if (!sortAll(e, x)) return MORE
    q.phase = CHOOSING
  }
  if (q.grouped) {
    if (q.phase === CHOOSING) {
      if (!chooseGroups(e, x)) return MORE
      q.phase = RANKING
    }
    if (!sortGroups(e, x)) return MORE
    if (x.tooMuch) q.status = TOO_LARGE
  }
  return q.status
}
export function emperor_query_next(q: emperor_query, r: emperor_row): i32 {
  if (r.table !== q.table || q.held) return BAD_ARGUMENT
  if (!q.started && !takeParted(q)) return q.status
  if (q.status !== OK) return q.status
  if (q.most >= 0n && q.given >= q.most) return ended(q, r)
  if (q.found === null) {
    while (q.skip > 0n) {
      const status = nextFit(q, r, q.filter !== null)
      if (status !== OK) return status
      q.skip--
    }
    const status = nextFit(q, r, true)
    if (status === OK) q.given++
    return status
  }
  const x = q.found!, t = q.table!.t!, e = q.table!.db!.e!
  if (!q.started || q.phase !== 0) {
    const status = gather(q)
    if (status === MORE) return MORE
    q.phase = 0
    q.started = true
    if (status !== OK) {
      q.status = status
      return status
    }
    x.next = q.skip < BigInt(x.count) ? Number(q.skip) : x.count
  }
  while (x.next < x.count) {
    if (mustPause(e)) return MORE
    spend(e, FETCH_COSTS)
    const id = x.ids![x.order![x.next]]
    x.next++
    const status = load(r, id, findOnly(e, t, id))
    if (status === OK || q.grouped) { // the first row of a group may have gone meanwhile, but its totals are there
      q.given++
      return status === NOT_FOUND ? OK : status
    }
    if (status !== NOT_FOUND) {
      q.status = status
      return status
    }
  }
  return ended(q, r)
}
function ended(q: emperor_query, r: emperor_row): i32 {
  emperor_row_clear(r)
  q.status = NOT_FOUND
  return NOT_FOUND
}
/** The next row in the order of the index that fits; only with `whole` it is read. */
function nextFit(q: emperor_query, r: emperor_row, whole: boolean): i32 {
  const t = q.table!.t!, e = q.table!.db!.e!, tree: u32 = q.index < 0 ? t.tree : t.indexes![4 * q.index]
  if (e.status !== OK) {
    q.status = e.status
    return q.status
  }
  while (true) {
    if (mustPause(e)) return MORE
    if (!q.started) {
      q.last!.set(q.key!.subarray(0, q.keyEnd))
      q.lastEnd = q.keyEnd
    }
    const at = step(e, q.c!, tree, q.last!, q.lastEnd, q.started)
    q.started = true
    if (at === 0 || !startsWith(e, at, q.key!, q.equal) || (q.topEnd > 0 && isBehind(q, e, at))) {
      if (e.status === OK && nextPart(q)) continue
      emperor_row_clear(r)
      q.status = e.status === OK ? NOT_FOUND : e.status
      return q.status
    }
    q.lastEnd = r16(e.mem!, at)
    q.last!.set(e.mem!.subarray(at + 4, at + 4 + q.lastEnd))
    if (!whole) return OK
    const id = entryId(e, at), status = load(r, id, q.index < 0 ? at + ROW_AT : findOnly(e, t, id)) // by id the entry is the row
    if (status !== OK) return status
    if (q.filter === null || passes(e, t, q.filter!, id, r.got!)) return OK
    if (e.status !== OK) {
      q.status = e.status
      return q.status
    }
  }
}
const HEAD = 5 // how many rows, and whether there can be more
/** The next rows one behind the other, as many as have room, with the totals behind each group. */
export function emperor_query_rows(q: emperor_query, fields: Uint8Array, out: Uint8Array): i32 {
  const r = rowOf(q), length: u32 = out.length < 0x40000000 ? out.length : 0x40000000, totals: u32 = q.grouped && q.found !== null ? 1 + SLOTS * q.found!.wantedCount : 0
  const end: u32 = length > 8 * totals ? length - 8 * totals : 0 // the totals of the row need room too
  let at: u32 = HEAD, rows: u32 = 0, more: u32 = 1
  while (at < length || rows === 0) {
    if (!q.held) {
      const status = emperor_query_next(q, r)
      if (status === NOT_FOUND) {
        more = 0
        break
      }
      if (status !== OK) {
        if (rows === 0) return NONE
        break // these rows are right, and the next call says it
      }
    }
    q.held = false
    const n = emperor_get_row(r, fields, out.subarray(at < end ? at : end, end))
    if (n < 0) return NONE
    const size: u32 = (n >>> 0) + 8 * totals
    if (at + size > length) {
      q.held = true
      if (rows === 0) return at + size
      break
    }
    at += n
    if (totals > 0) {
      const x = q.found!, g = x.order![x.next - 1]
      w64(out, at, BigInt.asUintN(64, x.rows![g]))
      at += 8
      for (let i: u32 = 0; i + 1 < totals; i++) {
        w64(out, at, BigInt.asUintN(64, x.totals![g * (totals - 1) + i]))
        at += 8
      }
    }
    rows++
  }
  if (length < HEAD) return HEAD
  w32(out, 0, rows)
  out[4] = more
  return at
}
export function emperor_query_free(q: emperor_query): void {
  emperor_query_clear(q)
  if (q.row !== null) emperor_row_free(q.row!)
  if (q.top !== null) free(q.top!)
  if (q.others !== null) free(q.others!)
  freeCursor(q.c!)
  free(q.key!)
  free(q.last!)
  free(q)
}
