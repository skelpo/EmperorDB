"use native"
// What a child of kill.ts does with a table that changes. Every 40 transactions it is opened with other indexes, and now and
// then with one more field; `tidyTable` works in between. That takes numbers of its own, so a second table has the number n
// of the last transaction of rows, written in that same transaction. The rows, fields and indexes follow from the seed and n.
import { alloc, type i32, u32, u8 } from "@perryts/native"
import { rowCount } from "../src/access.ts"
import { openTable, tableStatus, tidyTable } from "../src/catalog.ts"
import { tableProblem, treeProblem } from "../src/check.ts"
import { type Engine, MORE, OK } from "../src/engine.ts"
import { getI32, getI64, I32, I64, isNull, newWriter, freeWriter, putI32, putI64, putNull, putText, startRow, TEXT, textLength } from "../src/row.ts"
import { begin, commit, end } from "../src/store.ts"
import { COPY_ROOM, copyRow, copyText, deleteRow, freeTable, insertRow, type Table, updateRow } from "../src/table.ts"
import { tell } from "./kill-work.ts"

const IDS = 150, FIRST = 5, MOST = 14 // fields
const EVERY = 40 // transactions between two descriptions

function mix(seed: u32, n: u32): u32 {
  let x = (Math.imul(n, 0x9e3779b1) ^ seed) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0
  return (x ^ (x >>> 16)) >>> 0
}
/** The fields that the table has while transaction `n` is made: never fewer than before. */
function fieldsOf(n: u32): u32 {
  const more: u32 = n / EVERY >>> 0
  return more < 4 * (MOST - FIRST) ? FIRST + (more >>> 2) : MOST
}
function kindOf(f: u32): u32 { return f === 0 ? I64 : f % 3 === 1 ? TEXT : f % 3 === 2 ? I32 : I64 }

/** Opens the table as transaction `n` wants it. Index 0 is always there and unique; three others come and go. */
function openAt(e: Engine, seed: u32, n: u32): Table {
  const count = fieldsOf(n), which = mix(seed, 0x90000000 + (n / EVERY >>> 0))
  using name = alloc(u8, 4)
  using fields = alloc(u8, 4 * count)
  using all = alloc(u8, 64)
  name.fill(114)
  for (let f: u32 = 0; f < count; f++) {
    fields[4 * f] = kindOf(f)
    fields[4 * f + 1] = f > 1 ? 1 : 0
    fields[4 * f + 2] = 1
    fields[4 * f + 3] = 65 + f
  }
  let at: u32 = 0, indexes: u32 = 0
  for (let i: u32 = 0; i < 4; i++) {
    if (i > 0 && ((which >>> i) & 1) === 0) continue
    if (i === 3 && count < 8) continue
    all.fill(0, at, at + 8)
    all[at + 5] = i === 0 ? 1 : 0
    all[at + 6] = i === 1 ? 2 : 1
    all[at + 7] = 1
    at += 8
    all[at] = i === 0 ? 1 : i === 1 ? 2 : i === 2 ? 4 : 7
    all[at + 1] = i === 1 ? 1 : 0
    at += 2
    if (i === 1) {
      all[at] = 3
      all[at + 1] = 0
      at += 2
    }
    all[at] = 97 + i
    at++
    indexes++
  }
  return openTable(e, name, fields, count, all.subarray(0, at), indexes)
}
/** The other table: one row, with the number of the last transaction. */
function openCounter(e: Engine): Table {
  using name = alloc(u8, 1)
  using fields = alloc(u8, 8)
  using none = alloc(u8, 1)
  name[0] = 110
  fields[0] = I64
  fields[2] = 1
  fields[3] = 97
  fields[4] = I64
  fields[6] = 1
  fields[7] = 98
  return openTable(e, name, fields, 2, none.subarray(0, 0), 0)
}
function lastOf(e: Engine, counter: Table, row: Uint8Array): u32 {
  return copyRow(e, counter, 0n, row) === 0 ? 0 : Number(getI64(counter.layout!, row, 0, 1))
}

function changesOf(seed: u32, n: u32): u32 { return 1 + (mix(seed, n + 0x80000000) & 3) }
function idOf(seed: u32, c: u32): u32 { return mix(seed, c) % IDS }
function removes(seed: u32, c: u32): boolean { return (mix(seed, c) >>> 28) < 4 }
/** What field `f` gets from change `c`: whether it is null, a number, or how long a text is. */
function partOf(seed: u32, c: u32, f: u32): u32 { return mix(seed ^ Math.imul(f + 1, 0x01000193), c + 0x10000000) }
function isNone(f: u32, r: u32): boolean { return f > 1 && (r & 7) === 0 }
function sizeOf(f: u32, r: u32): u32 { return f === 1 ? 8 + (r >>> 3) % 40 : (f === 10 || f === 13) && (r >>> 3 & 3) === 0 ? (r >>> 5) % 9000 : (r >>> 5) % 1000 }
function fillText(b: Uint8Array, n: u32, f: u32, c: u32): void {
  for (let i: u32 = 0; i < n; i++) b[i] = 1 + (c + f + i * 7) % 255
  if (f === 1) for (let i: u32 = 0; i < 8; i++) b[i] = 1 + (c >>> (4 * i) & 15) // no two changes have the same one
}

/** 0 if the table has exactly the rows after its last transaction, else the number of what is wrong. */
export function verifyChanged(e: Engine, seed: u32): i32 {
  using last = alloc(u32, IDS) // id -> its last change, 0 when the row is not there
  using row = alloc(u8, COPY_ROOM)
  using text = alloc(u8, 9000)
  using want = alloc(u8, 9000)
  if (treeProblem(e) !== 0) return 1
  const counter = openCounter(e)
  if (tableStatus(counter) !== OK) return 2
  const n = lastOf(e, counter, row), t = openAt(e, seed, n + 1) // as the next transaction wants it: its table may be there already
  if (tableStatus(t) !== OK) return 3
  let count: u32 = 0
  for (let k: u32 = 1; k <= n; k++) for (let j: u32 = 0; j < changesOf(seed, k); j++) {
    const c: u32 = 4 * k + j, i = idOf(seed, c)
    if (last[i] !== 0 && removes(seed, c)) {
      last[i] = 0
      count--
    } else {
      if (last[i] === 0) count++
      last[i] = c
    }
  }
  const l = t.layout!
  let wrong: i32 = tableProblem(e, t) !== 0 ? 4 : rowCount(e, t.tree) !== BigInt(count) ? 5 : 0
  for (let i: u32 = 0; i < IDS && wrong === 0; i++) {
    const c = last[i], id = BigInt(i), had = fieldsOf(c >>> 2)
    if ((copyRow(e, t, id, row) !== 0) !== (c !== 0)) wrong = 6
    if (c === 0) continue
    for (let f: u32 = 1; f < l.count && wrong === 0; f++) {
      const r = partOf(seed, c, f), none = f >= had || isNone(f, r)
      if (isNull(row, 0, f) !== none) wrong = 7
      if (none || wrong !== 0) continue
      const kind = kindOf(f)
      if (kind === I32) { if (getI32(l, row, 0, f) !== (r | 0)) wrong = 8 }
      else if (kind === I64) { if (getI64(l, row, 0, f) !== BigInt(r)) wrong = 9 }
      else {
        const size = sizeOf(f, r)
        fillText(want, size, f, c)
        if (textLength(l, row, 0, f) !== size || !copyText(e, t, id, f, text)) wrong = 10
        for (let x: u32 = 0; x < size && wrong === 0; x++) if (text[x] !== want[x]) wrong = 11
      }
    }
  }
  freeTable(t)
  freeTable(counter)
  return wrong
}

/** Changes rows and the table until it is killed, and tells each confirmed sequence number. Returns only after an error. */
export function changeForever(e: Engine, seed: u32): i32 {
  const b = alloc(u8, 65536), text = alloc(u8, 9000), row = alloc(u8, COPY_ROOM), told = alloc(u8, 8), counter = openCounter(e), cw = newWriter(counter.layout!, row)
  let n: u32 = lastOf(e, counter, row) + 1
  while (true) {
    const t = openAt(e, seed, n), l = t.layout!, w = newWriter(l, b)
    if (tableStatus(t) !== OK) return tableStatus(t)
    do {
      let status = begin(e, 0n)
      for (let j: u32 = 0; j < changesOf(seed, n) && status === OK; j++) {
        const c: u32 = 4 * n + j, i = idOf(seed, c), id = BigInt(i), had = copyRow(e, t, id, row) !== 0
        if (e.status !== OK) return e.status
        if (had && removes(seed, c)) {
          status = deleteRow(e, t, id, 0n)
          continue
        }
        startRow(w, 0n)
        putI64(w, 0, id)
        for (let f: u32 = 1; f < l.count; f++) {
          const r = partOf(seed, c, f), kind = kindOf(f)
          if (isNone(f, r)) putNull(w, f)
          else if (kind === I32) putI32(w, f, r | 0)
          else if (kind === I64) putI64(w, f, BigInt(r))
          else {
            const size = sizeOf(f, r)
            fillText(text, size, f, c)
            putText(w, f, text, size)
          }
        }
        status = had ? updateRow(e, t, b, 0n) : insertRow(e, t, b, 0n)
      }
      if (status !== OK) return status
      const first = copyRow(e, counter, 0n, row) === 0
      startRow(cw, 0n)
      putI64(cw, 0, 0n)
      putI64(cw, 1, BigInt(n))
      status = first ? insertRow(e, counter, row, 0n) : updateRow(e, counter, row, 0n)
      if (status === OK) status = end(e)
      if (status !== OK) return status
      const r = mix(seed, n + 0x70000000)
      if ((r & 3) === 0) {
        status = tidyTable(e, t, 1 + (r >>> 8) % 30)
        if (status !== OK && status !== MORE) return status
      }
      if ((r >>> 4 & 7) === 0) {
        status = commit(e)
        if (status !== OK) return status
        if (!tell(told, e.durable)) return -1
      }
      n++
    } while (n % EVERY !== 0)
    freeWriter(w)
    freeTable(t)
  }
}
