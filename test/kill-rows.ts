"use native"
// What a child of kill.ts does with a table. Transaction n has 1 to 4 changes of rows, which follow from the seed and n
// alone, so the rows after any number of them can be worked out without a record of them. Change `j` of it has the number
// c = 4 * n + j, and a row keeps the number of the change it is from and of the one its body is from.
import { alloc, free, type i32, type i64, u32, u8 } from "@perryts/native"
import { rowCount } from "../src/access.ts"
import { tableProblem, treeProblem } from "../src/check.ts"
import { type Engine, EXISTS, NOT_FOUND, OK } from "../src/engine.ts"
import { keyText } from "../src/key.ts"
import { getI32, getI64, I32, I64, isNull, isOutside, newWriter, putI32, putI64, putNull, putOutside, putText, startRow, TEXT, textLength, textStart, type Writer } from "../src/row.ts"
import { begin, commit, end, undo } from "../src/store.ts"
import { addIndex, copyRow, copyText, deleteRow, entryId, findEntry, freeTable, insertRow, newTable, type Table, updateRow } from "../src/table.ts"
import { tell } from "./kill-work.ts"

const IDS = 200, OWN = 1000 // a slug from OWN on belongs to one row alone
const LONGEST = 40000 // bytes of a body
const ROWS = 1, TEXTS = 2, BY_SLUG = 3, BY_TIME = 4
const SLUG = 1, GROUP = 2, TIME = 3, CHANGE = 4, BODY_FROM = 5, TITLE = 6, BODY = 7, FIELDS = 8

function mix(seed: u32, n: u32): u32 {
  let x = (Math.imul(n, 0x9e3779b1) ^ seed) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0
  return (x ^ (x >>> 16)) >>> 0
}
function newRows(): Table {
  const kinds = alloc(u8, FIELDS), optional = alloc(u8, FIELDS), one = alloc(u8, 1), two = alloc(u8, 2), down = alloc(u8, 2)
  kinds[0] = I64
  kinds[SLUG] = TEXT
  kinds[GROUP] = I32
  kinds[TIME] = I64
  kinds[CHANGE] = I32
  kinds[BODY_FROM] = I32
  kinds[TITLE] = TEXT
  kinds[BODY] = TEXT
  optional[TIME] = 1
  optional[BODY] = 1
  const t = newTable(1, kinds, optional, ROWS, TEXTS)
  one[0] = SLUG
  addIndex(t, BY_SLUG, true, one, down)
  two[0] = GROUP
  two[1] = TIME
  down[1] = 1 // the newest first
  addIndex(t, BY_TIME, false, two, down)
  free(kinds)
  free(optional)
  free(one)
  free(two)
  free(down)
  return t
}

/** How many changes transaction `n` has. */
function changesOf(seed: u32, n: u32): u32 { return 1 + (mix(seed, n + 0x80000000) & 3) }
function idOf(seed: u32, c: u32): u32 { return mix(seed, c) % IDS }
function removes(seed: u32, c: u32): boolean { return (mix(seed, c) >>> 28) < 5 }
function keepsBody(seed: u32, c: u32): boolean { return (mix(seed, c) >>> 27 & 1) === 1 }
/** The first change of a transaction never clashes, so that each transaction has at least one change. */
function slugOf(seed: u32, c: u32): u32 { return (c & 3) === 0 ? OWN + idOf(seed, c) : mix(seed, c + 0x10000000) % 120 }
function putSlug(b: Uint8Array, s: u32): u32 {
  const n: u32 = 2 + s % 30
  b.fill(7, 0, n)
  b[n - 2] = s >>> 8
  b[n - 1] = s & 255
  return n
}
function groupOf(seed: u32, c: u32): i32 { return Number(mix(seed, c + 0x30000000) & 7) - 4 }
/** The time of a change, 0 for none. */
function timeOf(seed: u32, c: u32): u32 { return mix(seed, c + 0x40000000) % 50 }
function fillText(b: Uint8Array, n: u32, c: u32): void { for (let i: u32 = 0; i < n; i++) b[i] = (c + i * 7) & 255 }
function titleSize(seed: u32, c: u32): u32 {
  const r = mix(seed, c + 0x50000000)
  return (r & 15) === 0 ? 3000 + (r >>> 8) % 2000 : (r >>> 8) % 200
}
/** The size of a body, or LONGEST + 1 for none. Every other one is too long for the row. */
function bodySize(seed: u32, c: u32): u32 {
  const r = mix(seed, c + 0x60000000), k = r & 7
  return k === 0 ? LONGEST + 1 : k < 4 ? (r >>> 8) % 1000 : k < 7 ? 4000 + (r >>> 8) % 4000 : (r >>> 8) % LONGEST
}
function sameText(b: Uint8Array, from: u32, n: u32, c: u32): boolean {
  for (let i: u32 = 0; i < n; i++) if (b[from + i] !== ((c + i * 7) & 255)) return false
  return true
}

/** 0 if the table has exactly the rows after its last transaction, else the number of what is wrong. */
export function verifyRows(e: Engine, seed: u32): i32 {
  using last = alloc(u32, IDS) // id -> its last change, 0 when the row is not there
  using from = alloc(u32, IDS) // id -> the change its body is from
  using owner = alloc(u32, OWN + IDS) // slug -> the id that has it, and one more
  using row = alloc(u8, 4096)
  using text = alloc(u8, LONGEST)
  using slug = alloc(u8, 64)
  using key = alloc(u8, 128)
  const seq: u32 = Number(e.seq)
  let count: u32 = 0
  for (let n: u32 = 1; n <= seq; n++) for (let j: u32 = 0; j < changesOf(seed, n); j++) {
    const c: u32 = 4 * n + j, i = idOf(seed, c), had = last[i]
    if (had !== 0 && removes(seed, c)) {
      owner[slugOf(seed, had)] = 0
      last[i] = 0
      count--
      continue
    }
    const s = slugOf(seed, c)
    if (owner[s] !== 0 && owner[s] !== i + 1) continue // refused
    if (had !== 0) owner[slugOf(seed, had)] = 0
    else count++
    owner[s] = i + 1
    if (had === 0 || !keepsBody(seed, c)) from[i] = c
    last[i] = c
  }
  if (treeProblem(e) !== 0) return 1
  const t = newRows(), l = t.layout!
  let wrong: i32 = tableProblem(e, t) !== 0 ? 2 : rowCount(e, ROWS) !== BigInt(count) ? 3 : 0
  for (let i: u32 = 0; i < IDS && wrong === 0; i++) {
    const c = last[i], id = BigInt(i)
    if (copyRow(e, t, id, row) === 0) {
      if (c !== 0) wrong = 4
      continue
    }
    if (c === 0) { wrong = 5; break }
    const time = timeOf(seed, c), body = bodySize(seed, from[i]), sn = putSlug(slug, slugOf(seed, c)), title = titleSize(seed, c)
    if (getI64(l, row, 0, 0) !== id || getI32(l, row, 0, CHANGE) !== Number(c) || getI32(l, row, 0, BODY_FROM) !== Number(from[i])) wrong = 6
    else if (getI32(l, row, 0, GROUP) !== groupOf(seed, c)) wrong = 7
    else if (isNull(row, 0, TIME) !== (time === 0) || (time !== 0 && getI64(l, row, 0, TIME) !== BigInt(time))) wrong = 8
    else if (textLength(l, row, 0, SLUG) !== sn) wrong = 9
    else if (textLength(l, row, 0, TITLE) !== title || !copyText(e, t, id, TITLE, text) || !sameText(text, 0, title, c)) wrong = 10
    else if (isNull(row, 0, BODY) !== (body > LONGEST)) wrong = 11
    else if (body <= LONGEST && (textLength(l, row, 0, BODY) !== body || !copyText(e, t, id, BODY, text) || !sameText(text, 0, body, from[i]))) wrong = 12
    if (wrong !== 0) break
    const at = findEntry(e, t, BY_SLUG, key, keyText(key, 0, slug, sn))
    if (at === 0 || entryId(e, at) !== id) wrong = 13
  }
  freeTable(t)
  return wrong
}

class Work {
  t: Table | null = null
  w: Writer | null = null
  b: Uint8Array | null = null // the new row
  row: Uint8Array | null = null // the row as it is
  text: Uint8Array | null = null
}

/** Makes change `c`. A slug that another row has is refused, and that is no error. */
function make(e: Engine, k: Work, seed: u32, c: u32): i32 {
  const t = k.t!, w = k.w!, l = t.layout!, row = k.row!, text = k.text!, i = idOf(seed, c), id = BigInt(i)
  const had = copyRow(e, t, id, row) !== 0
  if (e.status !== OK) return e.status
  if (had && removes(seed, c)) return deleteRow(e, t, id, 0n)
  const keep = had && keepsBody(seed, c), from: u32 = keep ? Number(getI32(l, row, 0, BODY_FROM)) : c
  startRow(w, 0n)
  putI64(w, 0, id)
  putText(w, SLUG, text, putSlug(text, slugOf(seed, c)))
  putI32(w, GROUP, groupOf(seed, c))
  const time = timeOf(seed, c)
  if (time === 0) putNull(w, TIME)
  else putI64(w, TIME, BigInt(time))
  putI32(w, CHANGE, Number(c))
  putI32(w, BODY_FROM, Number(from))
  const title = titleSize(seed, c)
  fillText(text, title, c)
  putText(w, TITLE, text, title)
  const body = bodySize(seed, from)
  if (body > LONGEST) putNull(w, BODY)
  else if (keep && isOutside(l, row, 0, BODY)) putOutside(w, BODY, body)
  else {
    fillText(text, body, from)
    putText(w, BODY, text, body)
  }
  const status = had ? updateRow(e, t, k.b!, 0n) : insertRow(e, t, k.b!, 0n)
  return status === EXISTS ? OK : status
}

/** Changes rows until it is killed, and tells each confirmed sequence number. Returns only after an error. */
export function writeRowsForever(e: Engine, seed: u32): i32 {
  const k = new Work(), told = alloc(u8, 8)
  k.t = newRows()
  k.b = alloc(u8, 65536)
  k.w = newWriter(k.t!.layout!, k.b!)
  k.row = alloc(u8, 4096)
  k.text = alloc(u8, LONGEST)
  while (true) {
    const n: u32 = Number(e.seq) + 1, changes = changesOf(seed, n), back = (mix(seed, n + 0x20000000) & 7) === 0
    // One in eight is made twice, and the first time taken back. One change alone is a transaction by itself.
    for (let round: u32 = back ? 0 : 1; round < 2; round++) {
      const open = round === 0 || changes > 1
      let status: i32 = open ? begin(e, 0n) : OK
      if (status !== OK) return status
      for (let j: u32 = 0; j < changes; j++) {
        status = make(e, k, seed, 4 * n + j + (round === 0 ? 1000 : 0))
        if (status !== OK) return status
      }
      if (open) status = round === 0 ? undo(e) : end(e)
      if (status !== OK) return status
    }
    if (Number(e.seq) !== n) return -2
    if ((mix(seed, n + 0x70000000) & 7) === 0) {
      const status = commit(e)
      if (status !== OK) return status
      if (!tell(told, e.durable)) return -1
    }
  }
}
