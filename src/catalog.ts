"use native"
// The tables that the database knows. Tree 0 has the definition of each: a table is opened by its name, and what the
// program says about it must fit to what is there. A field can be added at the end, and an index can be added or
// left out; `tidyTable` does the work of that in steps. FORMATS.md has the layout.
import { alloc, free, type i32, type i64, type u32, u8 } from "@perryts/native"
import { r16, r32, r64, w16, w32, w64 } from "./bytes.ts"
import { freeCursor, newCursor, next, seek } from "./cursor.ts"
import { BAD_ARGUMENT, DAMAGED, type Engine, EXISTS, MORE, NO_PAGE, NOT_FOUND, OK, OTHER_TABLE, TOO_LARGE } from "./engine.ts"
import { idAt, keyI64 } from "./key.ts"
import { readValue, valueSize } from "./long.ts"
import { TREES } from "./page.ts"
import { I64, Layout, newLayout, TEXT } from "./row.ts"
import { begin, del, end, put, undo } from "./store.ts"
import { addIndex, anyNull, bringIn, copyRow, entryId, findEntry, freeTable, giveUp, indexKey, keepsIndexed, newTable, rewriteRow, Table } from "./table.ts"
import { find } from "./tree.ts"

const CATALOG = 0 // the tree of the definitions
const TABLE = 1 // the first byte of a key: then the name of the table
const PROGRESS = 2 // then the number of a tree: the lowest id that this index does not have yet
const VERSION = 1
const HEAD = 16
const MOST_FIELDS = 256
const MOST_INDEXES = 32
const ROOM = 1 << 17 // bytes of the longest definition
const READY = 0
const BUILDING = 1
const GOING = 2 // nobody uses it, and its entries are taken out
const LOWEST: i64 = -0x8000000000000000n
const HIGHEST: i64 = 0x7fffffffffffffffn

// A field in a definition: kind, 1 when it may be null, length of the name, name.
function fieldSize(b: Uint8Array, at: u32): u32 { return 3 + b[at + 2] }
// An index: tree (4), state, 1 when unique, number of its fields, length of the name; for each field its number and 1
// when it goes down; name. What a program says has 0 as tree and state.
function indexSize(b: Uint8Array, at: u32): u32 { return 8 + 2 * b[at + 6] + b[at + 7] }

function same(a: Uint8Array, i: u32, b: Uint8Array, j: u32, n: u32): boolean {
  for (let k: u32 = 0; k < n; k++) if (a[i + k] !== b[j + k]) return false
  return true
}
/** Where the fields of a definition start, behind the number of fields of each version. */
function fieldsAt(d: Uint8Array): u32 { return HEAD + 2 * r16(d, 12) }
function indexesAt(d: Uint8Array): u32 {
  let at: u32 = fieldsAt(d)
  for (let f: u32 = 0; f < r16(d, 2); f++) at += fieldSize(d, at)
  return at
}

/** Whether a program's description makes sense: whole records, an id, kinds that there are, indexes on fields that there are. */
function isDescription(f: Uint8Array, fields: u32, x: Uint8Array, indexes: u32): boolean {
  if (fields === 0 || fields > MOST_FIELDS || indexes > MOST_INDEXES) return false
  let at: u32 = 0
  for (let i: u32 = 0; i < fields; i++) {
    if (at + 3 > f.length || at + fieldSize(f, at) > f.length) return false
    if (f[at] === 0 || f[at] > TEXT || f[at + 1] > 1 || (i === 0 && (f[at] !== I64 || f[at + 1] !== 0))) return false
    at += fieldSize(f, at)
  }
  if (at !== f.length) return false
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
  if (e.status !== OK) return refusedTable(e.status)
  if (e.inside || name.length === 0 || name.length > 255 || !isDescription(fields, fieldCount, indexes, indexCount)) return refusedTable(BAD_ARGUMENT)
  using key = alloc(u8, name.length + 1)
  using old = alloc(u8, ROOM)
  using now = alloc(u8, ROOM)
  using used = alloc(u8, TREES)
  key[0] = TABLE
  key.set(name, 1)
  const kn: u32 = name.length + 1, at = find(e, CATALOG, key, kn)
  if (e.status !== OK) return refusedTable(e.status)
  let oldSize: u32 = 0, oldFields: u32 = 0, versions: u32 = 0
  if (at !== 0) {
    oldSize = valueSize(e.mem!, at)
    if (oldSize > ROOM || !readValue(e, at, old)) return refusedTable(e.status === OK ? DAMAGED : e.status)
    if (old[0] !== VERSION) return refusedTable(OTHER_TABLE)
    oldFields = r16(old, 2)
    versions = r16(old, 12)
  }
  if (!markUsed(e, used)) return refusedTable(e.status === OK ? DAMAGED : e.status)

  // The fields that are there must be the first ones, and those behind them may be null.
  if (fieldCount < oldFields) return refusedTable(OTHER_TABLE)
  let a: u32 = fieldsAt(old), f: u32 = 0
  for (let i: u32 = 0; i < fieldCount; i++) {
    const n = fieldSize(fields, f)
    if (i < oldFields) {
      if (fieldSize(old, a) !== n || !same(old, a, fields, f, n)) return refusedTable(OTHER_TABLE)
      a += n
    } else if (at !== 0 && fields[f + 1] === 0) return refusedTable(OTHER_TABLE)
    f += n
  }
  now[0] = VERSION
  w16(now, 2, fieldCount)
  w32(now, 4, at === 0 ? freeTree(used) : r32(old, 4))
  w32(now, 8, at === 0 ? freeTree(used) : r32(old, 8))
  now.set(old.subarray(HEAD, HEAD + 2 * versions), HEAD)
  if (fieldCount !== oldFields) {
    w16(now, HEAD + 2 * versions, fieldCount)
    versions++
  }
  w16(now, 12, versions)
  now.set(fields, fieldsAt(now))

  // First the indexes that the program wants, in its order: they always fit into ROOM. Then those that go.
  const first: u32 = indexesAt(old), count: u32 = old[1], empty = at === 0 || e.rows![r32(old, 4)] === 0n
  let to: u32 = indexesAt(now), x: u32 = 0, all = indexCount
  using kept = alloc(u8, 256)
  for (let i: u32 = 0; i < indexCount; i++) {
    const n = indexSize(indexes, x)
    now.set(indexes.subarray(x, x + n), to)
    let o: u32 = first, found = false
    for (let j: u32 = 0; j < count && !found; j++) {
      if (old[o + 4] !== GOING && indexSize(old, o) === n && same(old, o + 5, indexes, x + 5, n - 5)) {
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
  if (to !== oldSize || !same(now, 0, old, 0, to)) {
    const status = put(e, CATALOG, key, kn, now, to, 0n)
    if (status !== OK) return refusedTable(status)
  }
  return tableOf(e, key, now, to, indexCount)
}

function tableOf(e: Engine, key: Uint8Array, d: Uint8Array, size: u32, indexCount: u32): Table {
  const fields = r16(d, 2), versions = r16(d, 12)
  using kinds = alloc(u8, fields)
  using optional = alloc(u8, fields)
  let at: u32 = fieldsAt(d)
  for (let f: u32 = 0; f < fields; f++) {
    kinds[f] = d[at]
    optional[f] = d[at + 1]
    at += fieldSize(d, at)
  }
  const t = newTable(versions, kinds, optional, r32(d, 4), r32(d, 8))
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
