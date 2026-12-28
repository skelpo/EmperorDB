"use native"
// Tables: rows, the entries of their indexes, and texts that are too long for a row. One change of a row changes all three
// in one transaction. Each table, each index and the long texts of a table have a tree of their own; FORMATS.md has the keys.
// Field 0 is the id, an i64.
import { alloc, free, type i32, type i64, u32, type u64, u8 } from "@perryts/native"
import { r16, w64 } from "./bytes.ts"
import { Cursor, freeCursor, newCursor, next, seek } from "./cursor.ts"
import { BAD_ARGUMENT, DAMAGED, Engine, EXISTS, NOT_FOUND, OK, TOO_LARGE } from "./engine.ts"
import { idAt, keyBool, keyI32, keyI64, keyNull, keyText, keyThere, turnRound } from "./key.ts"
import { readValue } from "./long.ts"
import { MAX_INLINE, MAX_KEY, MAX_VALUE, RECORD_HEADER } from "./record.ts"
import { BOOL, freeLayout, freeWriter, getBool, getI32, getI64, I32, I64, isNull, isOutside, Layout, newLayout, newWriter, putNull, putOutside, putText, rowEnd, textLength, textStart, Writer } from "./row.ts"
import { begin, del, end, put } from "./store.ts"
import { compare, find } from "./tree.ts"

const MOST_INDEXES = 32
const MOST_PARTS = 256 // fields of all indexes of a table
export const ROW_AT = 12 // where the row starts in its cell: after the two lengths and the id

// Where a text of the new row goes
const INSIDE = 0
const MOVED = 1 // to the tree of the long texts
const KEPT = 2 // it is there already and stays

export class Table {
  tree: u32 = 0
  outside: u32 = 0
  layout: Layout | null = null
  kinds: Uint8Array | null = null
  optional: Uint8Array | null = null // field -> 1 when it may be null
  indexed: Uint8Array | null = null // field -> 1 when it is in an index; its text always stays in the row
  indexes: Uint32Array | null = null // for each: tree, 1 when unique, its first part, the one after its last
  indexCount: u32 = 0
  parts: Uint8Array | null = null // for each: field, 1 when it goes down
  partCount: u32 = 0
  clash: u32 = 0
  // For the change that is being made
  place: Uint8Array | null = null
  writer: Writer | null = null
  row: Uint8Array | null = null
  old: Uint8Array | null = null
  key: Uint8Array | null = null
  oldKey: Uint8Array | null = null
  id: Uint8Array | null = null
  cursor: Cursor | null = null
}

/** A table whose rows are in `tree` and its long texts in `outside`. At most 256 fields; the first is the id. */
export function newTable(version: u32, kinds: Uint8Array, optional: Uint8Array, tree: u32, outside: u32): Table {
  const t = new Table(), count = kinds.length
  t.tree = tree
  t.outside = outside
  t.layout = newLayout(version, kinds)
  t.kinds = alloc(u8, count)
  t.kinds!.set(kinds)
  t.optional = alloc(u8, count)
  t.optional!.set(optional)
  t.indexed = alloc(u8, count)
  t.indexes = alloc(u32, 4 * MOST_INDEXES)
  t.parts = alloc(u8, 2 * MOST_PARTS)
  t.place = alloc(u8, count)
  t.row = alloc(u8, MAX_INLINE)
  t.writer = newWriter(t.layout!, t.row!)
  t.old = alloc(u8, MAX_INLINE)
  t.key = alloc(u8, MAX_KEY + 9 * MOST_PARTS + 8) // texts stop at its end, and the others have room behind them
  t.oldKey = alloc(u8, MAX_KEY + 9 * MOST_PARTS + 8)
  t.id = alloc(u8, 9)
  t.cursor = newCursor()
  return t
}
export function freeTable(t: Table): void {
  freeWriter(t.writer!)
  freeLayout(t.layout!)
  freeCursor(t.cursor!)
  free(t.kinds!)
  free(t.optional!)
  free(t.indexed!)
  free(t.indexes!)
  free(t.parts!)
  free(t.place!)
  free(t.row!)
  free(t.old!)
  free(t.key!)
  free(t.oldKey!)
  free(t.id!)
  free(t)
}

/** An index over `fields`, in this order; `down[i]` is 1 for one that sorts down. Before the first row. */
export function addIndex(t: Table, tree: u32, unique: boolean, fields: Uint8Array, down: Uint8Array): void {
  const at: u32 = 4 * t.indexCount, x = t.indexes!, count = fields.length
  x[at] = tree
  x[at + 1] = unique ? 1 : 0
  x[at + 2] = t.partCount
  for (let i: u32 = 0; i < count; i++) {
    t.parts![2 * (t.partCount + i)] = fields[i]
    t.parts![2 * (t.partCount + i) + 1] = down[i]
    t.indexed![fields[i]] = 1
  }
  t.partCount += count
  x[at + 3] = t.partCount
  t.indexCount++
}

export function rowId(t: Table, b: Uint8Array): i64 { return getI64(t.layout!, b, 0, 0) }

/** The key of a row in index `i`: its fields, then the id. 0 when it is too long. */
export function indexKey(t: Table, i: u32, b: Uint8Array, out: Uint8Array): u32 {
  const l = t.layout!, last = t.indexes![4 * i + 3]
  let at: u32 = 0
  for (let p = t.indexes![4 * i + 2]; p < last; p++) {
    const f = t.parts![2 * p], from = at, kind = t.kinds![f]
    const none = isNull(b, 0, f)
    if (t.optional![f] === 1) at = none ? keyNull(out, at) : keyThere(out, at)
    if (none) { /* nothing follows */ }
    else if (kind === BOOL) at = keyBool(out, at, getBool(l, b, 0, f))
    else if (kind === I32) at = keyI32(out, at, getI32(l, b, 0, f))
    else if (kind === I64) at = keyI64(out, at, getI64(l, b, 0, f))
    else {
      const start = textStart(l, b, 0, f), n = textLength(l, b, 0, f)
      at = keyText(out, at, b.subarray(start, start + n), n)
      if (at === 0 || at > MAX_KEY) return 0
    }
    if (t.parts![2 * p + 1] === 1) turnRound(out, from, at)
  }
  at = keyI64(out, at, rowId(t, b))
  return at <= MAX_KEY ? at : 0
}

/** The key of an outside text: the id, then the field. */
export function textKey(out: Uint8Array, id: i64, f: u32): u32 {
  out[keyI64(out, 0, id)] = f
  return 9
}

/** Whether a unique index has no say, because a field is null. */
function anyNull(t: Table, i: u32, b: Uint8Array): boolean {
  const last = t.indexes![4 * i + 3]
  for (let p = t.indexes![4 * i + 2]; p < last; p++) if (isNull(b, 0, t.parts![2 * p])) return true
  return false
}

/** The first entry of tree `index` whose key starts with these bytes, until the next call of the engine; 0 when there is none. */
export function findEntry(e: Engine, t: Table, index: u32, k: Uint8Array, kn: u32): u32 {
  const c = t.cursor!
  seek(e, c, index, k, kn)
  const at = next(e, c)
  return at !== 0 && startsWith(e, at, k, kn) ? at : 0
}
/** Whether the key of the cell at `at` starts with these bytes: a scan of an index goes on as long as it does. */
export function startsWith(e: Engine, at: u32, k: Uint8Array, kn: u32): boolean {
  return r16(e.mem!, at) >= kn && compare(e.mem!, at + 4, kn, k, 0, kn) === 0
}
/** The id at the end of the key of a row or an entry. */
export function entryId(e: Engine, at: u32): i64 { return idAt(e.mem!, at + r16(e.mem!, at) - 4) }

/** Where a row starts in `mem`, until the next call of the engine; 0 when there is none or after an error. */
export function findRow(e: Engine, t: Table, id: i64): u32 {
  const at = find(e, t.tree, t.id!, keyI64(t.id!, 0, id))
  return at === 0 ? 0 : at + ROW_AT
}
/** Copies a row, at most 4,096 bytes, and returns how many; 0 when there is none or after an error. */
export function copyRow(e: Engine, t: Table, id: i64, out: Uint8Array): u32 {
  const r = findRow(e, t, id), m = e.mem!
  if (r === 0) return 0
  const n = r16(m, r - ROW_AT + 2)
  out.set(m.subarray(r, r + n))
  return n
}
/** Copies a text of a row, wherever it is; `out` has room for it. False when there is none or after an error. */
export function copyText(e: Engine, t: Table, id: i64, f: u32, out: Uint8Array): boolean {
  const r = findRow(e, t, id), m = e.mem!, l = t.layout!
  if (r === 0 || isNull(m, r, f)) return false
  if (isOutside(l, m, r, f)) {
    const at = find(e, t.outside, t.id!, textKey(t.id!, id, f))
    return at !== 0 && readValue(e, at, out)
  }
  const from = textStart(l, m, r, f)
  out.set(m.subarray(from, from + textLength(l, m, r, f)))
  return true
}
/** After EXISTS: the tree of the unique index that has these values already, or 0 for the id. */
export function clashOf(t: Table): u32 { return t.clash }

/** Decides where each text of the row in `b` goes, so that the row fits into its cell: the longest go outside. */
function placeTexts(t: Table, b: Uint8Array, had: boolean): i32 {
  const l = t.layout!, place = t.place!, old = t.old!, count = l.count
  let size = l.fixed
  for (let f: u32 = 0; f < count; f++) {
    place[f] = INSIDE
    if (isNull(b, 0, f)) {
      if (t.optional![f] === 0) return BAD_ARGUMENT
      continue
    }
    if (l.texts![f] === 0) continue
    const n = textLength(l, b, 0, f)
    if (isOutside(l, b, 0, f)) {
      if (!had || !isOutside(l, old, 0, f) || textLength(l, old, 0, f) !== n) return BAD_ARGUMENT
      place[f] = KEPT
      size += 4
    } else {
      if (n > MAX_VALUE) return TOO_LARGE
      size += n
    }
  }
  while (size > MAX_INLINE) {
    let most: u32 = 4, longest: u32 = 0 // field 0 is the id
    for (let f: u32 = 1; f < count; f++) {
      if (l.texts![f] === 0 || place[f] !== INSIDE || t.indexed![f] === 1) continue
      const n = textLength(l, b, 0, f)
      if (n > most) {
        most = n
        longest = f
      }
    }
    if (longest === 0) return TOO_LARGE
    place[longest] = MOVED
    size -= most - 4
  }
  return OK
}

/** Whether the row may have its places in the indexes. */
function checkIndexes(e: Engine, t: Table, b: Uint8Array, had: boolean): i32 {
  const key = t.key!, oldKey = t.oldKey!
  for (let i: u32 = 0; i < t.indexCount; i++) {
    const kn = indexKey(t, i, b, key)
    if (kn === 0) return TOO_LARGE
    if (t.indexes![4 * i + 1] === 0 || anyNull(t, i, b)) continue
    if (had && compare(key, 0, kn, oldKey, 0, indexKey(t, i, t.old!, oldKey)) === 0) continue
    if (findEntry(e, t, t.indexes![4 * i], key, kn - 8) !== 0) {
      t.clash = t.indexes![4 * i]
      return EXISTS
    }
    if (e.status !== OK) return e.status
  }
  return OK
}

/** What a row needs to have was not there: the database is damaged, and no change may last. */
function missing(e: Engine, status: i32): i32 {
  if (status !== NOT_FOUND) return status
  e.status = DAMAGED
  return DAMAGED
}

/** Writes what `b` has: the outside texts, the entries, and the row last. The transaction is open. */
function write(e: Engine, t: Table, b: Uint8Array, had: boolean): i32 {
  const l = t.layout!, w = t.writer!, row = t.row!, old = t.old!, place = t.place!, id = rowId(t, b), key = t.key!, oldKey = t.oldKey!
  row.set(b.subarray(0, l.fixed))
  w64(row, 4, e.changeEnd === e.groupEnd + RECORD_HEADER ? e.seq + 1n : e.seq) // the number that this transaction has or gets
  w.end = l.fixed
  for (let f: u32 = 1; f < l.count; f++) {
    if (l.texts![f] === 0) continue
    let status: i32 = OK
    if (had && place[f] === INSIDE && isOutside(l, old, 0, f)) status = del(e, t.outside, key, textKey(key, id, f), 0n)
    if (isNull(b, 0, f)) putNull(w, f)
    else {
      const from = textStart(l, b, 0, f), n = textLength(l, b, 0, f)
      if (place[f] === INSIDE) putText(w, f, b.subarray(from, from + n), n)
      else putOutside(w, f, n)
      if (place[f] === MOVED) status = put(e, t.outside, key, textKey(key, id, f), b.subarray(from, from + n), n, 0n)
    }
    if (status !== OK) return status
  }
  for (let i: u32 = 0; i < t.indexCount; i++) {
    const tree = t.indexes![4 * i], kn = indexKey(t, i, b, key)
    if (had) {
      const on = indexKey(t, i, old, oldKey)
      if (compare(key, 0, kn, oldKey, 0, on) === 0) continue
      const status = del(e, tree, oldKey, on, 0n)
      if (status !== OK) return status
    }
    const status = put(e, tree, key, kn, key, 0, 0n)
    if (status !== OK) return status
  }
  return put(e, t.tree, key, keyI64(key, 0, id), row, rowEnd(w), 0n)
}

/** Runs one change as a transaction of its own, or as a part of the one that is open. */
function change(e: Engine, t: Table, b: Uint8Array, had: boolean, time: u64): i32 {
  let status = placeTexts(t, b, had)
  if (status === OK) status = checkIndexes(e, t, b, had)
  if (status !== OK) return status
  if (e.inside) return missing(e, write(e, t, b, had))
  status = begin(e, time)
  if (status !== OK) return status
  missing(e, write(e, t, b, had)) // `end` returns why it failed
  return end(e)
}

/**
 * Adds the row in `b`, made with a Writer: all of its texts are in it, however long. EXISTS when the id or the fields of a
 * unique index are there already; see `clashOf`. After EXISTS, BAD_ARGUMENT for a null that may not be, and most TOO_LARGE
 * nothing has changed, and an open transaction can go on; if it cannot, its `end` says so.
 */
export function insertRow(e: Engine, t: Table, b: Uint8Array, time: u64): i32 {
  if (e.status !== OK) return e.status
  if (findRow(e, t, rowId(t, b)) !== 0) {
    t.clash = 0
    return EXISTS
  }
  return e.status !== OK ? e.status : change(e, t, b, false, time)
}

/** Replaces the row that has the id of the one in `b`. A field written with `putOutside` keeps the text that it has outside. */
export function updateRow(e: Engine, t: Table, b: Uint8Array, time: u64): i32 {
  if (e.status !== OK) return e.status
  if (copyRow(e, t, rowId(t, b), t.old!) === 0) return e.status !== OK ? e.status : NOT_FOUND
  return change(e, t, b, true, time)
}

function erase(e: Engine, t: Table, id: i64): i32 {
  const l = t.layout!, old = t.old!, key = t.key!
  for (let f: u32 = 1; f < l.count; f++) {
    if (l.texts![f] === 0 || !isOutside(l, old, 0, f)) continue
    const status = del(e, t.outside, key, textKey(key, id, f), 0n)
    if (status !== OK) return status
  }
  for (let i: u32 = 0; i < t.indexCount; i++) {
    const status = del(e, t.indexes![4 * i], key, indexKey(t, i, old, key), 0n)
    if (status !== OK) return status
  }
  return del(e, t.tree, key, keyI64(key, 0, id), 0n)
}

/** Takes a row out, with its entries and texts. NOT_FOUND when there is none. */
export function deleteRow(e: Engine, t: Table, id: i64, time: u64): i32 {
  if (e.status !== OK) return e.status
  if (copyRow(e, t, id, t.old!) === 0) return e.status !== OK ? e.status : NOT_FOUND
  if (e.inside) return missing(e, erase(e, t, id))
  const status = begin(e, time)
  if (status !== OK) return status
  missing(e, erase(e, t, id))
  return end(e)
}
