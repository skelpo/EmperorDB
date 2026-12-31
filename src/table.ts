"use native"
// Tables: rows, the entries of their indexes, and texts that are too long for a row. One change of a row changes all three
// in one transaction. Each table, each index and the long texts of a table have a tree of their own; FORMATS.md has the keys.
// Field 0 is the id, an i64.
import { alloc, free, type i32, i64, u32, type u64, u8 } from "@perryts/native"
import { r16, r64, w64 } from "./bytes.ts"
import { see } from "./pool.ts"
import { Cursor, freeCursor, newCursor, next, seek } from "./cursor.ts"
import { BAD_ARGUMENT, DAMAGED, Engine, EXISTS, NOT_FOUND, OK, TOO_LARGE } from "./engine.ts"
import { idAt, keyBool, keyI32, keyI64, keyNull, keyText, keyThere, turnRound } from "./key.ts"
import { readValue, valueSize } from "./long.ts"
import { MAX_INLINE, MAX_KEY, MAX_VALUE, RECORD_HEADER } from "./record.ts"
import { BOOL, freeLayout, freeWriter, getBool, getI32, getI64, I32, I64, isNull, isOutside, Layout, layoutOf, newLayout, newWriter, putNull, putOutside, putText, rowEnd, textLength, textStart, upgradeRow, valueOf, Writer } from "./row.ts"
import { begin, del, end, put } from "./store.ts"
import { compare, find } from "./tree.ts"

const MOST_INDEXES = 32
const MOST_PARTS = 256 // fields of all indexes of a table
const SMALL_ROW = 1024
const LONG_TEXT = 512 // a shorter one costs more outside than it saves
export const COPY_ROOM = 8192 // for a row in today's layout: one of an older version can have more than 4,096 bytes there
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
  status: i32 = OK // of `openTable`
  fields: Uint8Array | null = null // of the program -> their numbers here: dropped ones lie between them
  building: Uint8Array | null = null // index -> 1 as long as it does not have all rows, 2 when it was given up
  from: BigInt64Array | null = null // then only those with an id below this one
  wide: Uint8Array | null = null // a row with texts brought in
  wideWriter: Writer | null = null
  definition: Uint8Array | null = null // as the catalog has it; null for a table that is not in it
  definitionEnd: u32 = 0
  name: Uint8Array | null = null // its key in the catalog
  tidying: boolean = false // `tidyTable` writes a row anew: indexes that do not have it yet get their turn later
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
  t.old = alloc(u8, COPY_ROOM)
  t.building = alloc(u8, MOST_INDEXES)
  t.from = alloc(i64, MOST_INDEXES)
  t.key = alloc(u8, MAX_KEY + 9 * MOST_PARTS + 8) // texts stop at its end, and the others have room behind them
  t.oldKey = alloc(u8, MAX_KEY + 9 * MOST_PARTS + 8)
  t.id = alloc(u8, 9)
  t.cursor = newCursor()
  return t
}
export function freeTable(t: Table): void {
  if (t.definition !== null) free(t.definition!)
  if (t.name !== null) free(t.name!)
  if (t.fields !== null) free(t.fields!)
  if (t.layout === null) { // it could not be opened
    free(t)
    return
  }
  if (t.wide !== null) {
    freeWriter(t.wideWriter!)
    free(t.wide!)
  }
  free(t.building!)
  free(t.from!)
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

/** Whether index `i` has, or must get, the entry of the row with this id. */
export function covers(t: Table, i: u32, id: i64): boolean { return t.building![i] === 0 || id < t.from![i] }

/** Index `i` cannot be built: from now on the table is as if it did not have it. */
export function giveUp(t: Table, i: u32): void {
  t.building![i] = 2
  t.from![i] = -0x8000000000000000n
  t.indexed!.fill(0)
  for (let j: u32 = 0; j < t.indexCount; j++) {
    if (t.building![j] === 2) continue
    const last = t.indexes![4 * j + 3]
    for (let p = t.indexes![4 * j + 2]; p < last; p++) t.indexed![t.parts![2 * p]] = 1
  }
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
export function anyNull(t: Table, i: u32, b: Uint8Array): boolean {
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
/** Copies a row, in today's layout, and returns how many bytes it has, less than COPY_ROOM; 0 when there is none or after an error. */
export function copyRow(e: Engine, t: Table, id: i64, out: Uint8Array): u32 {
  const r = findRow(e, t, id)
  return r === 0 ? 0 : copyRowAt(e, t, r, out)
}
/** The same for a row that is known to start at `r`. */
/**
 * The same for whoever wants this row and nothing else: only the last change of the row itself counts as seen, not those of its
 * neighbours on the page. When there is no such row, it may be so since any change of the page.
 */
export function findOnly(e: Engine, t: Table, id: i64): u32 {
  const before = e.seen, r = findRow(e, t, id)
  if (r !== 0) {
    e.seen = before
    see(e, r64(e.mem!, r + 4))
  }
  return r
}
export function copyRowAt(e: Engine, t: Table, r: u32, out: Uint8Array): u32 {
  const m = e.mem!, n = r16(m, r - ROW_AT + 2), now = t.layout!
  if (r16(m, r) === now.version) {
    out.set(m.subarray(r, r + n))
    return n
  }
  const then = layoutOf(now, r16(m, r))
  if (then === null) {
    e.status = DAMAGED
    return 0
  }
  return upgradeRow(then!, now, m, r, n, out)
}
/** Copies a text of a row, wherever it is; `out` has room for it. False when there is none or after an error. */
export function copyText(e: Engine, t: Table, id: i64, f: u32, out: Uint8Array): boolean {
  const r = findRow(e, t, id), m = e.mem!
  if (r === 0) return false
  const x = layoutOf(t.layout!, r16(m, r))
  if (x === null) {
    e.status = DAMAGED
    return false
  }
  const l = x!
  if (f >= l.count) { // the row is older than the field
    const now = t.layout!, value = f < now.count ? valueOf(now, f) : 0
    if (value === 0) return false
    out.set(now.values!.subarray(value, value + now.values![value - 1]))
    return true
  }
  if (isNull(m, r, f)) return false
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

/**
 * Decides where each text of the row in `b` goes. The longest go outside until the row fits into its cell, and long ones until it is
 * small: a query that looks at many rows then has few pages to read.
 */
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
  while (size > SMALL_ROW) {
    let most: u32 = 4, longest: u32 = 0 // field 0 is the id
    for (let f: u32 = 1; f < count; f++) {
      if (l.texts![f] === 0 || place[f] !== INSIDE || t.indexed![f] === 1) continue
      const n = textLength(l, b, 0, f)
      if (n > most) {
        most = n
        longest = f
      }
    }
    if (size <= MAX_INLINE && most < LONG_TEXT) return OK
    if (longest === 0) return TOO_LARGE
    place[longest] = MOVED
    size -= most - 4
  }
  return OK
}

/** Whether the row may have its places in the indexes. */
function checkIndexes(e: Engine, t: Table, b: Uint8Array, had: boolean): i32 {
  const key = t.key!, oldKey = t.oldKey!
  const id = rowId(t, b)
  for (let i: u32 = 0; i < t.indexCount; i++) {
    if (t.building![i] === 2 || (t.tidying && !covers(t, i, id))) continue
    const kn = indexKey(t, i, b, key)
    if (kn === 0) return TOO_LARGE
    if (!covers(t, i, id)) continue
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
    if (!covers(t, i, id)) continue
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
  if (!keepsIndexed(t, b, t.indexed!)) return change(e, t, b, true, time)
  const status = bringIn(e, t, b, t.indexed!)
  return status === OK ? change(e, t, t.wide!, true, time) : status
}

/** Whether a text is outside that is in an index, one of the fields with 1 in `on`: it was put there before the index was. */
export function keepsIndexed(t: Table, b: Uint8Array, on: Uint8Array): boolean {
  const l = t.layout!
  for (let f: u32 = 1; f < l.count; f++) if (on[f] === 1 && l.texts![f] === 1 && isOutside(l, b, 0, f)) return true
  return false
}
/** Writes the row in `b` to `wide`, with the texts in it that have 1 in `on`. The outside ones are those of the stored row. */
export function bringIn(e: Engine, t: Table, b: Uint8Array, on: Uint8Array): i32 {
  const l = t.layout!, id = rowId(t, b)
  let size: u32 = l.fixed
  for (let f: u32 = 1; f < l.count; f++) {
    if (l.texts![f] === 0) continue
    const n = textLength(l, b, 0, f), outside = isOutside(l, b, 0, f)
    if (outside && on[f] === 1 && n > MAX_KEY) return TOO_LARGE
    size += outside && on[f] === 0 ? 4 : n
  }
  if (t.wide === null || t.wide!.length < size) {
    if (t.wide !== null) {
      freeWriter(t.wideWriter!)
      free(t.wide!)
    }
    t.wide = alloc(u8, size + COPY_ROOM)
    t.wideWriter = newWriter(l, t.wide!)
  }
  const w = t.wideWriter!, wide = t.wide!
  wide.set(b.subarray(0, l.fixed))
  w.end = l.fixed
  for (let f: u32 = 1; f < l.count; f++) {
    if (l.texts![f] === 0) continue
    if (isNull(b, 0, f)) {
      putNull(w, f)
      continue
    }
    const from = textStart(l, b, 0, f), n = textLength(l, b, 0, f)
    if (!isOutside(l, b, 0, f)) putText(w, f, b.subarray(from, from + n), n)
    else if (on[f] === 0) putOutside(w, f, n)
    else {
      const at = find(e, t.outside, t.id!, textKey(t.id!, id, f))
      if (at === 0) return missing(e, e.status === OK ? NOT_FOUND : e.status)
      if (valueSize(e.mem!, at) !== n) return BAD_ARGUMENT
      if (!readValue(e, at, wide.subarray(w.end))) return e.status
      putText(w, f, wide.subarray(w.end), n)
    }
  }
  return OK
}
/** The change of a row that `tidyTable` needs: the row in `wide` takes the place of the one in `old`. */
export function rewriteRow(e: Engine, t: Table): i32 {
  t.tidying = true
  const status = change(e, t, t.wide!, true, 0n)
  t.tidying = false
  return status
}

function erase(e: Engine, t: Table, id: i64): i32 {
  const l = t.layout!, old = t.old!, key = t.key!
  for (let f: u32 = 1; f < l.count; f++) {
    if (l.texts![f] === 0 || !isOutside(l, old, 0, f)) continue
    const status = del(e, t.outside, key, textKey(key, id, f), 0n)
    if (status !== OK) return status
  }
  for (let i: u32 = 0; i < t.indexCount; i++) {
    if (!covers(t, i, id)) continue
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
