"use native"
// The tables that the database knows. Tree 0 has the definition of each: a table is opened by its name, and what the
// program says about it must fit to what is there. A field can be added at the end, and an index can be added or
// left out; `tidyTable` does the work of that in steps. FORMATS.md has the layout.
import { alloc, free, type i32, type i64, u32, u8 } from "@perryts/native"
import { r16, r32, r64, w16, w32, w64 } from "./bytes.ts"
import { freeCursor, newCursor, next, seek } from "./cursor.ts"
import { BAD_ARGUMENT, DAMAGED, type Engine, EXISTS, MORE, NO_PAGE, NOT_FOUND, OK, OTHER_TABLE, TOO_LARGE } from "./engine.ts"
import { idAt, keyI64 } from "./key.ts"
import { readValue, valueSize } from "./long.ts"
import { TREES } from "./page.ts"
import { BOOL, I32, I64, Layout, newLayout, TEXT } from "./row.ts"
import { begin, del, end, put, undo } from "./store.ts"
import { addIndex, anyNull, bringIn, copyRow, entryId, findEntry, freeTable, giveUp, indexKey, keepsIndexed, newTable, rewriteRow, Table } from "./table.ts"
import { find } from "./tree.ts"

const CATALOG = 0 // the tree of the definitions
const TABLE = 1 // the first byte of a key: then the name of the table
const PROGRESS = 2 // then the number of a tree: the lowest id that this index does not have yet
const BUCKET = 3 // then the name of a bucket: its tree
const VERSION = 1
const HEAD = 16
const MOST_FIELDS = 256
const MOST_INDEXES = 32
export const ROOM = 1 << 17 // bytes of the longest definition
const READY = 0
const BUILDING = 1
const GOING = 2 // nobody uses it, and its entries are taken out
const LOWEST: i64 = -0x8000000000000000n
const HIGHEST: i64 = 0x7fffffffffffffffn

// A field in a definition: kind, NULLABLE, DROPPED or WITH_VALUE, length of the name, name; with a value its length and its bytes.
const NULLABLE = 1
export const DROPPED = 3 // it may be null too, and has no name
const WITH_VALUE = 4 // rows that are older than the field have this value
const MOST_VALUES = 1024 // bytes of all values: COPY_ROOM has room for them
export function fieldSize(b: Uint8Array, at: u32): u32 {
  const n: u32 = 3 + b[at + 2]
  return b[at + 1] === WITH_VALUE ? n + 1 + b[at + n] : n
}
/** Whether the record of a field at `at` is whole and makes sense in a program's description. */
function isField(b: Uint8Array, at: u32): boolean {
  if (at + 3 > b.length) return false
  const kind = b[at], how = b[at + 1], n: u32 = at + 3 + b[at + 2]
  if (n > b.length || kind === 0 || kind > TEXT || (how > NULLABLE && how !== WITH_VALUE)) return false
  if (how !== WITH_VALUE) return true
  if (n + 1 > b.length || n + 1 + b[n] > b.length) return false
  if (kind === BOOL) return b[n] === 1 && b[n + 1] < 2
  return kind === TEXT || b[n] === (kind === I32 ? 4 : 8)
}
/** Whether two records say the same about a field. The value does not count: it was only for the start. */
function isSameField(a: Uint8Array, i: u32, b: Uint8Array, j: u32): boolean {
  return a[i] === b[j] && a[i + 2] === b[j + 2] && (a[i + 1] === NULLABLE) === (b[j + 1] === NULLABLE) && same(a, i + 3, b, j + 3, a[i + 2])
}
// An index: tree (4), state, 1 when unique, number of its fields, length of the name; for each field its number and 1
// when it goes down; name. What a program says has 0 as tree and state.
function indexSize(b: Uint8Array, at: u32): u32 { return 8 + 2 * b[at + 6] + b[at + 7] }
/** Whether two records are for the same index: its fields and whether it is unique decide, not its name. */
function isSameIndex(a: Uint8Array, i: u32, b: Uint8Array, j: u32): boolean {
  return a[i + 5] === b[j + 5] && a[i + 6] === b[j + 6] && same(a, i + 8, b, j + 8, 2 * a[i + 6])
}

function same(a: Uint8Array, i: u32, b: Uint8Array, j: u32, n: u32): boolean {
  for (let k: u32 = 0; k < n; k++) if (a[i + k] !== b[j + k]) return false
  return true
}
/** Where the fields of a definition start, behind the number of fields of each version. */
export function fieldsAt(d: Uint8Array): u32 { return HEAD + 2 * r16(d, 12) }
function indexesAt(d: Uint8Array): u32 {
  let at: u32 = fieldsAt(d)
  for (let f: u32 = 0; f < r16(d, 2); f++) at += fieldSize(d, at)
  return at
}

/** Whether a program's description makes sense: whole records, an id, kinds that there are, indexes on fields that there are. */
function isDescription(f: Uint8Array, fields: u32, x: Uint8Array, indexes: u32): boolean {
  if (fields === 0 || fields > MOST_FIELDS || indexes > MOST_INDEXES) return false
  let at: u32 = 0, values: u32 = 0
  for (let i: u32 = 0; i < fields; i++) {
    if (!isField(f, at) || (i === 0 && (f[at] !== I64 || f[at + 1] !== 0))) return false
    if (f[at + 1] === WITH_VALUE) values += f[at + 3 + f[at + 2]]
    at += fieldSize(f, at)
  }
  if (at !== f.length || values > MOST_VALUES) return false
  at = 0
  let parts: u32 = 0
  for (let i: u32 = 0; i < indexes; i++) {
    if (at + 8 > x.length || at + indexSize(x, at) > x.length) return false
    if (r32(x, at) !== 0 || x[at + 4] !== 0 || x[at + 5] > 1 || x[at + 6] === 0) return false
    parts += x[at + 6]
    for (let p: u32 = 0; p < x[at + 6]; p++) if (x[at + 8 + 2 * p] >= fields || x[at + 9 + 2 * p] > 1) return false
    let other: u32 = 0
    for (let j: u32 = 0; j < i; j++) {
      const a: u32 = at + 8 + 2 * x[at + 6], b: u32 = other + 8 + 2 * x[other + 6]
      if (x[at + 7] === x[other + 7] && same(x, a, x, b, x[at + 7])) return false // two with one name
      other += indexSize(x, other)
    }
    at += indexSize(x, at)
  }
  return at === x.length && parts <= 256
}

/** Marks the trees that some table has. False after an error. */
function markUsed(e: Engine, used: Uint8Array): boolean {
  using d = alloc(u8, ROOM)
  using k = alloc(u8, 257)
  used[CATALOG] = 1
  for (let t: u32 = 0; t < TREES; t++) if (e.roots![t] !== NO_PAGE) used[t] = 1
  let kn: u32 = 1
  k[0] = TABLE
  const c = newCursor()
  let ok = true
  while (ok) { // reading a long definition moves pages, so each one is looked up again
    seek(e, c, CATALOG, k, kn)
    let at = next(e, c)
    if (at !== 0 && kn > 1 && r16(e.mem!, at) === kn && same(e.mem!, at + 4, k, 0, kn)) at = next(e, c)
    if (at === 0 || e.mem![at + 4] !== TABLE) break
    kn = r16(e.mem!, at)
    k.set(e.mem!.subarray(at + 4, at + 4 + kn))
    if (valueSize(e.mem!, at) > ROOM || !readValue(e, at, d)) { ok = false; break }
    used[r32(d, 4)] = 1
    used[r32(d, 8)] = 1
    let x: u32 = indexesAt(d)
    for (let i: u32 = 0; i < d[1]; i++) {
      used[r32(d, x)] = 1
      x += indexSize(d, x)
    }
  }
  k[0] = BUCKET
  seek(e, c, CATALOG, k, 1)
  for (let at = next(e, c); ok && at !== 0 && e.mem![at + 4] === BUCKET; at = next(e, c)) used[r32(e.mem!, at + 4 + r16(e.mem!, at))] = 1
  freeCursor(c)
  return ok && e.status === OK
}
function freeTree(used: Uint8Array): u32 {
  for (let t: u32 = 1; t < TREES; t++) if (used[t] === 0) {
    used[t] = 1
    return t
  }
  return 0
}

/**
 * The tree of the bucket with this name, for `put`, `del`, `find` and cursors with keys and values of the program's own. It is
 * made when it is not there. 0 when that is not possible: `e.status` is OK then if the name is wrong, a transaction is open or
 * there are too many trees.
 */
export function openBucket(e: Engine, name: Uint8Array): u32 {
  if (e.status !== OK || name.length === 0 || name.length > 255) return 0
  using key = alloc(u8, name.length + 1)
  key[0] = BUCKET
  key.set(name, 1)
  const at = find(e, CATALOG, key, key.length)
  if (at !== 0) return r32(e.mem!, at + 4 + key.length)
  if (e.inside || e.status !== OK) return 0
  using used = alloc(u8, TREES)
  using v = alloc(u8, 4)
  if (!markUsed(e, used)) return 0
  const tree = freeTree(used)
  if (tree === 0) return 0
  w32(v, 0, tree)
  return put(e, CATALOG, key, key.length, v, 4, 0n) === OK ? tree : 0
}

function refusedTable(status: i32): Table {
  const t = new Table()
  t.status = status
  return t
}
function progressKey(k: Uint8Array, tree: u32): u32 {
  k[0] = PROGRESS
  w32(k, 1, tree)
  return 5
}

/**
 * Opens the table with this name, and makes it when it is not there. `fields` and `indexes` have the records of a definition,
 * without trees. Look at `status` before using the table: OTHER_TABLE says that it does not fit, and then nothing has changed.
 * Indexes have the numbers of their order in `indexes`; one can be read once `indexIsReady` says so.
 */
export function openTable(e: Engine, name: Uint8Array, fields: Uint8Array, fieldCount: u32, indexes: Uint8Array, indexCount: u32): Table {
  return openChanged(e, name, fields, fieldCount, indexes, indexCount, fields, 0)
}
/** The same after `dropIn` and `renameIn` have changed the definition: `size` bytes of `changed`, or 0. All of it is one change, or none. */
export function openChanged(e: Engine, name: Uint8Array, fields: Uint8Array, fieldCount: u32, indexes: Uint8Array, indexCount: u32, changed: Uint8Array, size: u32): Table {
  if (e.status !== OK) return refusedTable(e.status)
  if (e.inside || name.length === 0 || name.length > 255 || !isDescription(fields, fieldCount, indexes, indexCount)) return refusedTable(BAD_ARGUMENT)
  using key = alloc(u8, name.length + 1)
  using had = alloc(u8, ROOM)
  using old = alloc(u8, ROOM)
  using now = alloc(u8, ROOM)
  using used = alloc(u8, TREES)
  key[0] = TABLE
  key.set(name, 1)
  const kn: u32 = name.length + 1, at = find(e, CATALOG, key, kn)
  if (e.status !== OK) return refusedTable(e.status)
  let hadSize: u32 = 0, oldFields: u32 = 0, versions: u32 = 0
  if (at !== 0) {
    hadSize = valueSize(e.mem!, at)
    if (hadSize > ROOM || !readValue(e, at, had)) return refusedTable(e.status === OK ? DAMAGED : e.status)
    if (had[0] !== VERSION) return refusedTable(OTHER_TABLE)
    if (size === 0) old.set(had)
    else old.set(changed.subarray(0, size))
    oldFields = r16(old, 2)
    versions = r16(old, 12)
  }
  if (!markUsed(e, used)) return refusedTable(e.status === OK ? DAMAGED : e.status)

  // The fields that are there, without the dropped ones, must be the first ones. Those behind them may be null or have a value.
  now[0] = VERSION
  w32(now, 4, at === 0 ? freeTree(used) : r32(old, 4))
  w32(now, 8, at === 0 ? freeTree(used) : r32(old, 8))
  now.set(old.subarray(HEAD, HEAD + 2 * versions), HEAD)
  using here = alloc(u8, MOST_FIELDS) // field of the program -> its number in the table
  const start: u32 = fieldsAt(old)
  let a: u32 = start, f: u32 = 0, given: u32 = 0, values: u32 = 0
  for (let i: u32 = 0; i < oldFields; i++) {
    if (old[a + 1] !== DROPPED) {
      if (given === fieldCount || !isSameField(old, a, fields, f)) return refusedTable(OTHER_TABLE)
      here[given++] = i
      f += fieldSize(fields, f)
    }
    if (old[a + 1] === WITH_VALUE) values += old[a + 3 + old[a + 2]]
    a += fieldSize(old, a)
  }
  const total: u32 = oldFields + fieldCount - given
  if (total > MOST_FIELDS) return refusedTable(TOO_LARGE)
  if (total !== oldFields) {
    w16(now, HEAD + 2 * versions, total)
    versions++
  }
  w16(now, 2, total)
  w16(now, 12, versions)
  const own = fieldsAt(now)
  now.set(old.subarray(start, a), own)
  now.set(fields.subarray(f), own + a - start)
  for (let i = oldFields; i < total; i++) {
    if (at !== 0 && fields[f + 1] === 0) return refusedTable(OTHER_TABLE)
    if (fields[f + 1] === WITH_VALUE) values += fields[f + 3 + fields[f + 2]]
    here[given++] = i
    f += fieldSize(fields, f)
  }
  if (values > MOST_VALUES) return refusedTable(TOO_LARGE)

  // First the indexes that the program wants, in its order: they always fit into ROOM. Then those that go.
  const first: u32 = indexesAt(old), count: u32 = old[1], empty = at === 0 || e.rows![r32(old, 4)] === 0n
  let to: u32 = indexesAt(now), x: u32 = 0, all = indexCount
  using kept = alloc(u8, 256)
  for (let i: u32 = 0; i < indexCount; i++) {
    const n = indexSize(indexes, x)
    now.set(indexes.subarray(x, x + n), to)
    for (let p: u32 = 0; p < indexes[x + 6]; p++) now[to + 8 + 2 * p] = here[indexes[x + 8 + 2 * p]]
    let o: u32 = first, found = false
    for (let j: u32 = 0; j < count && !found; j++) {
      if (old[o + 4] !== GOING && kept[j] === 0 && isSameIndex(old, o, now, to)) {
        found = true
        kept[j] = 1
        now.set(old.subarray(o, o + 5), to)
      }
      o += indexSize(old, o)
    }
    if (!found) {
      const tree = freeTree(used)
      if (tree === 0) return refusedTable(TOO_LARGE)
      w32(now, to, tree)
      now[to + 4] = empty ? READY : BUILDING
    }
    to += n
    x += n
  }
  let o: u32 = first
  for (let j: u32 = 0; j < count; j++) {
    const n = indexSize(old, o)
    if (kept[j] === 0) {
      if (all === 255 || to + n > ROOM) return refusedTable(TOO_LARGE)
      now.set(old.subarray(o, o + n), to)
      now[to + 4] = GOING
      to += n
      all++
    }
    o += n
  }
  now[1] = all
  if (r32(now, 4) === 0 || r32(now, 8) === 0) return refusedTable(TOO_LARGE)
  if (to !== hadSize || !same(now, 0, had, 0, to)) {
    const status = put(e, CATALOG, key, kn, now, to, 0n)
    if (status !== OK) return refusedTable(status)
  }
  const t = tableOf(e, key, now, to, indexCount)
  t.fields = alloc(u8, fieldCount)
  t.fields!.set(here.subarray(0, fieldCount))
  return t
}
/** The number that field `i` of the program has in the rows of the table. They are the same as long as none was dropped. */
export function fieldOf(t: Table, i: u32): u32 { return t.fields === null ? i : t.fields![i] }
/** How many fields a row has, with the dropped ones: a Writer puts null for these. */
export function fieldCount(t: Table): u32 { return t.layout!.count }

/** Reads the definition of a table into `d`; `size` 0 when it is not there or after an error. */
export function readDefinition(e: Engine, key: Uint8Array, d: Uint8Array): u32 {
  const at = find(e, CATALOG, key, key.length)
  if (at === 0 || e.status !== OK) return 0
  const size = valueSize(e.mem!, at)
  if (size > ROOM || !readValue(e, at, d) || d[0] !== VERSION) {
    if (e.status === OK) e.status = DAMAGED
    return 0
  }
  return size
}
/** The tree with the rows of the table that has this name; 0 when it is not there. */
export function treeOfTable(e: Engine, name: Uint8Array): u32 {
  if (e.status !== OK || name.length === 0 || name.length > 255) return 0
  using key = alloc(u8, name.length + 1)
  using d = alloc(u8, ROOM)
  key[0] = TABLE
  key.set(name, 1)
  return readDefinition(e, key, d) === 0 ? 0 : r32(d, 4)
}
/** Where the field with this name is in a definition; 0 when it is not there. */
export function fieldNamed(d: Uint8Array, name: Uint8Array): u32 {
  let at: u32 = fieldsAt(d)
  for (let f: u32 = 0; f < r16(d, 2); f++) {
    if (d[at + 1] !== DROPPED && d[at + 2] === name.length && same(d, at + 3, name, 0, name.length)) return at
    at += fieldSize(d, at)
  }
  return 0
}

/**
 * Gives a field another name; its values and indexes stay. NOT_FOUND when the table or the field is not there, EXISTS when
 * another one has the name. Not while the table is open, and not inside a transaction. It lasts once `commit` has returned OK.
 */
export function renameField(e: Engine, table: Uint8Array, from: Uint8Array, to: Uint8Array): i32 {
  if (e.status !== OK) return e.status
  if (e.inside || table.length === 0 || table.length > 255 || to.length === 0 || to.length > 255) return BAD_ARGUMENT
  using key = alloc(u8, table.length + 1)
  using d = alloc(u8, ROOM + 256)
  key[0] = TABLE
  key.set(table, 1)
  const size = readDefinition(e, key, d)
  if (size === 0) return e.status === OK ? NOT_FOUND : e.status
  const now = renameIn(d, size, from, to)
  if (now === size && same(from, 0, to, 0, to.length)) return OK // it has the name
  return now < 0 ? -now : put(e, CATALOG, key, key.length, d, now, 0n)
}
/** The same in a definition of `size` bytes, with room for the name. Returns its new size, or -status, and then nothing has changed. */
export function renameIn(d: Uint8Array, size: u32, from: Uint8Array, to: Uint8Array): i32 {
  const at = fieldNamed(d, from), other = fieldNamed(d, to)
  if (at === 0) return -NOT_FOUND
  if (other !== 0) return other === at ? size : -EXISTS
  const now: u32 = size - from.length + to.length
  if (now > ROOM) return -TOO_LARGE
  d.copyWithin(at + 3 + to.length, at + 3 + from.length, size)
  d[at + 2] = to.length
  d.set(to, at + 3)
  return now
}

/**
 * Takes a field out of a table, and with it the indexes it is in. Rows keep what they have in it until they change, but nobody
 * sees it, and its name is free. NOT_FOUND when the table or the field is not there. The id cannot go. As for `renameField`.
 */
export function dropField(e: Engine, table: Uint8Array, name: Uint8Array): i32 {
  if (e.status !== OK) return e.status
  if (e.inside || table.length === 0 || table.length > 255) return BAD_ARGUMENT
  using key = alloc(u8, table.length + 1)
  using d = alloc(u8, ROOM)
  key[0] = TABLE
  key.set(table, 1)
  const size = readDefinition(e, key, d)
  if (size === 0) return e.status === OK ? NOT_FOUND : e.status
  const now = dropIn(d, size, name)
  return now < 0 ? -now : put(e, CATALOG, key, key.length, d, now, 0n)
}
/** The same in a definition of `size` bytes. Returns its new size, or -status, and then nothing has changed. */
export function dropIn(d: Uint8Array, size: u32, name: Uint8Array): i32 {
  const at = fieldNamed(d, name)
  if (at === 0) return -NOT_FOUND
  if (at === fieldsAt(d)) return -BAD_ARGUMENT
  let number: u32 = 0
  for (let x: u32 = fieldsAt(d); x !== at; x += fieldSize(d, x)) number++
  let x: u32 = indexesAt(d)
  for (let i: u32 = 0; i < d[1]; i++) {
    for (let p: u32 = 0; p < d[x + 6]; p++) if (d[x + 8 + 2 * p] === number) d[x + 4] = GOING
    x += indexSize(d, x)
  }
  const n = fieldSize(d, at)
  d[at + 1] = DROPPED
  d[at + 2] = 0
  d.copyWithin(at + 3, at + n, size)
  return size - n + 3
}

/** Copies the values that fields have for older rows into the layout. */
function keepValues(l: Layout, d: Uint8Array, size: u32): void {
  l.values = alloc(u8, size)
  l.valueAt = alloc(u32, l.count)
  let at: u32 = fieldsAt(d), to: u32 = 0
  for (let f: u32 = 0; f < l.count; f++) {
    const next: u32 = at + fieldSize(d, at)
    if (d[at + 1] === WITH_VALUE) {
      const from: u32 = at + 3 + d[at + 2]
      l.values!.set(d.subarray(from, next), to)
      l.valueAt![f] = to + 1
      to += next - from
    }
    at = next
  }
}

function tableOf(e: Engine, key: Uint8Array, d: Uint8Array, size: u32, indexCount: u32): Table {
  const fields = r16(d, 2), versions = r16(d, 12)
  using kinds = alloc(u8, fields)
  using optional = alloc(u8, fields)
  let at: u32 = fieldsAt(d), values: u32 = 0
  for (let f: u32 = 0; f < fields; f++) {
    kinds[f] = d[at]
    optional[f] = d[at + 1] & 1
    if (d[at + 1] === WITH_VALUE) values += 1 + d[at + 3 + d[at + 2]]
    at += fieldSize(d, at)
  }
  const t = newTable(versions, kinds, optional, r32(d, 4), r32(d, 8))
  if (values !== 0) keepValues(t.layout!, d, values)
  let layout = t.layout!
  for (let v: u32 = versions - 1; v > 0; v--) {
    const then = newLayout(v, kinds.subarray(0, r16(d, HEAD + 2 * (v - 1))))
    layout.older = then
    layout = then
  }
  for (let i: u32 = 0; i < indexCount; i++) {
    const parts: u32 = d[at + 6]
    using on = alloc(u8, parts)
    using down = alloc(u8, parts)
    for (let p: u32 = 0; p < parts; p++) {
      on[p] = d[at + 8 + 2 * p]
      down[p] = d[at + 9 + 2 * p]
    }
    addIndex(t, r32(d, at), d[at + 5] === 1, on, down)
    if (d[at + 4] === BUILDING) {
      using k = alloc(u8, 8)
      const cell = find(e, CATALOG, k, progressKey(k, r32(d, at)))
      t.building![i] = 1
      t.from![i] = cell === 0 ? LOWEST : idAt(e.mem!, cell + 9)
    }
    at += indexSize(d, at)
  }
  t.definition = alloc(u8, size)
  t.definition!.set(d.subarray(0, size))
  t.definitionEnd = size
  t.name = alloc(u8, key.length)
  t.name!.set(key)
  t.status = e.status
  return t
}
export function tableStatus(t: Table): i32 { return t.status }
export function indexIsReady(t: Table, i: u32): boolean { return t.building![i] === 0 }
/** Today's layout, for reading and writing rows. */
export function layoutOfTable(t: Table): Layout { return t.layout! }
export function treeOfRows(t: Table): u32 { return t.tree }
export function treeOfTexts(t: Table): u32 { return t.outside }
export function treeOfIndex(t: Table, i: u32): u32 { return t.indexes![4 * i] }

/** Where the definition has the index of this tree; 0 when it is not there. */
function recordOf(t: Table, tree: u32): u32 {
  const d = t.definition!
  let at: u32 = indexesAt(d)
  for (let i: u32 = 0; i < d[1]; i++) {
    if (r32(d, at) === tree) return at
    at += indexSize(d, at)
  }
  return 0
}
function saveDefinition(e: Engine, t: Table): i32 { return put(e, CATALOG, t.name!, t.name!.length, t.definition!, t.definitionEnd, 0n) }

/** Inside a transaction: the building of index `i` ends with it, and the index is `state` then. */
function writeState(e: Engine, t: Table, i: u32, state: u32): i32 {
  const tree = t.indexes![4 * i]
  using k = alloc(u8, 8)
  t.definition![recordOf(t, tree) + 4] = state
  const status = saveDefinition(e, t)
  if (status !== OK) return status
  const gone = del(e, CATALOG, k, progressKey(k, tree), 0n)
  return gone === NOT_FOUND ? OK : gone // it was built in one step
}
/** The index cannot be built. */
function refuse(e: Engine, t: Table, i: u32): i32 {
  let status = begin(e, 0n)
  if (status !== OK) return status
  writeState(e, t, i, GOING)
  status = end(e)
  if (status === OK) giveUp(t, i)
  else t.definition![recordOf(t, t.indexes![4 * i]) + 4] = BUILDING
  return status
}

/** Puts the next rows into index `i`, at most `most`. */
function build(e: Engine, t: Table, i: u32, most: u32): i32 {
  const tree = t.indexes![4 * i], unique = t.indexes![4 * i + 1] === 1, c = t.cursor!, row = t.old!, key = t.key!, from = t.from![i]
  using k = alloc(u8, 16)
  using v = alloc(u8, 8)
  using on = alloc(u8, t.layout!.count) // the fields of this index
  for (let p = t.indexes![4 * i + 2]; p < t.indexes![4 * i + 3]; p++) on[t.parts![2 * p]] = 1
  let id = from, last = false, refused: i32 = OK
  let status = begin(e, 0n)
  for (let n: u32 = 0; n < most && status === OK && !last; n++) {
    seek(e, c, t.tree, k, keyI64(k, 0, id))
    const at = next(e, c)
    if (at === 0) {
      last = true
      break
    }
    id = entryId(e, at)
    if (copyRow(e, t, id, row) === 0) break
    if (keepsIndexed(t, row, on)) { // its text moves into the row
      status = bringIn(e, t, row, on)
      if (status === TOO_LARGE) refused = TOO_LARGE
      else if (status === OK) {
        status = rewriteRow(e, t)
        if (status === TOO_LARGE && most === 1) refused = TOO_LARGE // it is not the memory: the row has no room for the text
      }
      if (status !== OK || copyRow(e, t, id, row) === 0) break
    }
    const kn = indexKey(t, i, row, key)
    if (kn === 0) refused = TOO_LARGE
    else if (unique && !anyNull(t, i, row) && findEntry(e, t, tree, key, kn - 8) !== 0) refused = EXISTS
    if (refused !== OK) break
    status = put(e, tree, key, kn, key, 0, 0n)
    if (id === HIGHEST) last = true
    else id++
  }
  if (e.status !== OK) status = e.status
  if (refused !== OK) { // two rows with the same fields, or a text that no key can have
    undo(e)
    if (e.status !== OK) return e.status
    t.clash = tree
    status = refuse(e, t, i)
    return status === OK ? refused : status
  }
  // How far it is belongs to the same transaction as the entries: a crash between them would leave some that nobody keeps.
  if (status === OK && last) status = writeState(e, t, i, READY)
  else if (status === OK) {
    keyI64(v, 0, id)
    status = put(e, CATALOG, k, progressKey(k, tree), v, 8, 0n)
  }
  if (status !== OK) undo(e)
  else status = end(e)
  if (e.status !== OK) status = e.status
  if (status !== OK) {
    t.definition![recordOf(t, tree) + 4] = BUILDING
    return status
  }
  if (last) t.building![i] = 0
  else t.from![i] = id
  return OK
}

/** Takes out the next entries of an index that goes, at most `most`; at the end the index itself. */
function clear(e: Engine, t: Table, at: u32, most: u32): i32 {
  const d = t.definition!, tree = r32(d, at), c = t.cursor!, key = t.key!
  let status = begin(e, 0n)
  for (let n: u32 = 0; n < most && status === OK && e.rows![tree] !== 0n; n++) {
    seek(e, c, tree, key, 0)
    const cell = next(e, c)
    if (cell === 0) {
      status = e.status === OK ? DAMAGED : e.status
      break
    }
    const kn = r16(e.mem!, cell)
    key.set(e.mem!.subarray(cell + 4, cell + 4 + kn))
    status = del(e, tree, key, kn, 0n)
  }
  if (status !== OK) {
    undo(e)
    return e.status !== OK ? e.status : status
  }
  status = end(e)
  if (status !== OK || e.rows![tree] !== 0n) return status
  // The tree can be another index's now, so nothing about this one may stay.
  using k = alloc(u8, 8)
  const n = indexSize(d, at), had = find(e, CATALOG, k, progressKey(k, tree)) !== 0
  if (e.status !== OK) return e.status
  d.set(d.subarray(at + n, t.definitionEnd), at)
  d[1] = d[1] - 1
  t.definitionEnd -= n
  status = begin(e, 0n)
  if (status === OK && had) status = del(e, CATALOG, k, progressKey(k, tree), 0n)
  if (status === OK) status = saveDefinition(e, t)
  return status === OK ? end(e) : status
}

/** The tables of a database one after the other, for whoever does not know them: `t` is null at the end or after an error. */
export class Tables {
  t: Table | null = null
  name: Uint8Array | null = null // of the last one
  size: u32 = 0
}
export function nextTable(e: Engine, all: Tables): boolean {
  if (all.t !== null) freeTable(all.t!)
  all.t = null
  if (all.name === null) {
    all.name = alloc(u8, 257)
    all.name![0] = TABLE
    all.size = 1
  } else all.name![all.size++] = 0 // the smallest key behind the last one
  const c = newCursor(), m = e.mem!
  seek(e, c, CATALOG, all.name!, all.size)
  const at = next(e, c)
  freeCursor(c)
  if (at === 0 || e.status !== OK) return false
  const kn = r16(m, at)
  if (m[at + 4] !== TABLE || kn > 256) return false
  all.name!.set(m.subarray(at + 4, at + 4 + kn))
  all.size = kn
  using d = alloc(u8, ROOM)
  const size = valueSize(m, at)
  if (size > ROOM || !readValue(e, at, d) || d[0] !== VERSION) {
    if (e.status === OK) e.status = DAMAGED
    return false
  }
  // Without the indexes that go: one that was given up is still between the others.
  const count: u32 = d[1]
  let used: u32 = 0, x: u32 = indexesAt(d), to = x
  for (let i: u32 = 0; i < count; i++) {
    const n = indexSize(d, x)
    if (d[x + 4] !== GOING) {
      d.copyWithin(to, x, x + n)
      to += n
      used++
    }
    x += n
  }
  d[1] = used
  all.t = tableOf(e, all.name!.subarray(0, kn), d, to, used)
  return e.status === OK
}
// `Tables` and its fields are native: other code gets at them through these.
export function newTables(): Tables { return new Tables() }
export function tableAt(all: Tables): Table { return all.t! }
export function tableNameLength(all: Tables): u32 { return all.size - 1 }
export function copyTableName(all: Tables, out: Uint8Array): void { out.set(all.name!.subarray(1, all.size)) }
export function freeTables(all: Tables): void {
  if (all.t !== null) freeTable(all.t!)
  if (all.name !== null) free(all.name)
  free(all)
}

/**
 * One step of the work that a changed table has left: at most `most` rows of an index. MORE says to call it again, OK that
 * nothing is left. EXISTS or TOO_LARGE: the index `clashOf` cannot be built, because two rows have the same fields or a text is
 * too long for a key; it is given up, and the table goes on without it. Not inside a transaction.
 */
export function tidyTable(e: Engine, t: Table, most: u32): i32 {
  if (e.status !== OK) return e.status
  if (e.inside || most === 0 || t.definition === null) return BAD_ARGUMENT
  let going: u32 = 0
  t.clash = 0
  const d = t.definition!
  let at: u32 = indexesAt(d)
  for (let i: u32 = 0; i < d[1]; i++) {
    if (d[at + 4] === GOING) going = at
    at += indexSize(d, at)
  }
  let which = -1
  for (let i: u32 = 0; i < t.indexCount; i++) if (t.building![i] === 1) which = Number(i)
  if (going === 0 && which < 0) return OK
  let some = most
  while (true) {
    const status = going !== 0 ? clear(e, t, going, some) : build(e, t, which, some)
    if (status === OK) return MORE
    // A small memory cannot take that many at once; with a single row it is the row that is refused.
    if (status !== TOO_LARGE || e.status !== OK || some === 1 || t.clash === (which < 0 ? 0 : t.indexes![4 * which])) return status
    some = some >>> 1
  }
}
