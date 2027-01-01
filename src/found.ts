"use native"
// The rows that a query has found, when they are wanted in another order than an index has, or in groups with their totals.
// Of a row only a key is kept, whose bytes sort as its fields do (key.ts), and its id.
import { alloc, free, i64, type i32, u32, u8 } from "@perryts/native"
import type { Engine } from "./engine.ts"
import { bringText, type Filter, holdsFor, OTHER } from "./filter.ts"
import { keyBool, keyI32, keyI64, keyNull, keyText, keyThere, turnRound } from "./key.ts"
import { mustPause, spend } from "./pool.ts"
import { BOOL, getBool, getI32, getI64, I32, I64, isNull, TEXT } from "./row.ts"
import type { Table } from "./table.ts"

const MOST_FIELDS = 32
const ROOM = MOST_FIELDS * (2 * 256 + 3) + 9 // for one key at first; long texts get more
const MOST_BYTES = 1 << 30
const MANY_BYTES = 1 << 24 // from here on, rows behind the wanted ones go sooner
export const SLOTS = 4 // of a total: sum, lowest, highest, and how many were not null
export const SUM = 0
export const LOWEST = 1
export const HIGHEST = 2
export const NUMBER = 3
export const ROWS = 4 // of no field: how many rows the group has
const MOST_TERMS = 8
const TERM = 4 // total, which value of it, 1 more than the total whose sum is taken off, and the operation or 1 for down

export class Found {
  fields: Uint8Array | null = null // field, then 1 if it goes down
  fieldCount: u32 = 0
  per: i64 = 0n // an i64 is divided by it: so all times of a day are one
  key: Uint8Array | null = null
  keys: Uint8Array | null = null
  keyEnd: u32 = 0
  from: Uint32Array | null = null // where the key of each starts; it ends where the next one starts
  ids: BigInt64Array | null = null
  count: u32 = 0
  order: Uint32Array | null = null
  most: u32 = 0 // only the first ones are wanted, 0 for all
  next: u32 = 0
  // Groups
  slots: Uint32Array | null = null // hash -> 1 more than a group
  rows: BigInt64Array | null = null
  wanted: Uint32Array | null = null // fields with totals
  wantedCount: u32 = 0
  totals: BigInt64Array | null = null
  having: Uint32Array | null = null // what the totals of a group must be
  than: BigInt64Array | null = null
  havingCount: u32 = 0
  by: Uint32Array | null = null // the order of the groups, if it is not that of their fields
  byCount: u32 = 0
  // Sorting and choosing in steps
  run: u32 = 0 // how long the sorted runs are, 0 when nothing is being sorted
  start: u32 = 0 // of the two that are put together
  left: u32 = 0 // the next of each, and where it goes
  right: u32 = 0
  to: u32 = 0
  spare: Uint32Array | null = null
  looked: u32 = 0 // groups that were looked at, and how many of them fit
  fitting: u32 = 0
  tooMuch: boolean = false // a sum that no i64 can have, or more keys than there is room for
}
export function newFound(): Found {
  const x = new Found()
  x.fields = alloc(u8, 2 * MOST_FIELDS)
  x.key = alloc(u8, ROOM)
  x.wanted = alloc(u32, MOST_FIELDS)
  x.having = alloc(u32, MOST_TERMS * TERM)
  x.than = alloc(i64, MOST_TERMS)
  x.by = alloc(u32, MOST_TERMS * TERM)
  return x
}
export function freeFound(x: Found): void {
  forget(x)
  free(x.fields!)
  free(x.key!)
  free(x.wanted!)
  free(x.having!)
  free(x.than!)
  free(x.by!)
  free(x)
}
/** Lets go of all rows and groups. */
export function forget(x: Found): void {
  if (x.keys !== null) free(x.keys!)
  if (x.from !== null) free(x.from!)
  if (x.ids !== null) free(x.ids!)
  if (x.order !== null) free(x.order!)
  if (x.slots !== null) free(x.slots!)
  if (x.rows !== null) free(x.rows!)
  if (x.totals !== null) free(x.totals!)
  if (x.spare !== null) free(x.spare!)
  x.spare = null
  x.run = 0
  x.looked = 0
  x.fitting = 0
  x.keys = null
  x.from = null
  x.ids = null
  x.order = null
  x.slots = null
  x.rows = null
  x.totals = null
  x.count = 0
  x.keyEnd = 0
  x.next = 0
  x.tooMuch = false
}
export function addField(x: Found, field: u32, down: boolean): boolean {
  if (x.fieldCount === MOST_FIELDS) return false
  x.fields![2 * x.fieldCount] = field
  x.fields![2 * x.fieldCount + 1] = down ? 1 : 0
  x.fieldCount++
  return true
}
/** The number of the total, or -1. */
export function addTotal(x: Found, field: u32): i32 {
  if (x.wantedCount === MOST_FIELDS) return -1
  x.wanted![x.wantedCount] = field
  x.wantedCount++
  return x.wantedCount - 1
}

/** Down to the next whole number, also below 0. */
export function divided(v: i64, by: i64): i64 {
  const q: i64 = v / by
  return v % by < 0n ? q - 1n : q
}

/** Writes the key of the row in `b` to `x.key`, with all of its texts; how many bytes it has. */
function keyOf(e: Engine, t: Table, x: Found, texts: Filter, id: i64, b: Uint8Array): u32 {
  const l = t.layout!
  let at: u32 = 0, k = x.key!
  for (let i: u32 = 0; i < x.fieldCount; i++) {
    const f: u32 = x.fields![2 * i], kind: u32 = t.kinds![f], start = at
    if (isNull(b, 0, f)) at = keyNull(k, at)
    else {
      at = keyThere(k, at)
      if (kind === BOOL) at = keyBool(k, at, getBool(l, b, 0, f))
      else if (kind === I32) at = keyI32(k, at, getI32(l, b, 0, f))
      else if (kind === I64) at = keyI64(k, at, x.per > 1n ? divided(getI64(l, b, 0, f), x.per) : getI64(l, b, 0, f))
      else {
        const n = bringText(e, t, texts, id, b, f)
        if (at + 2 * n + ROOM > k.length) {
          const large = alloc(u8, 2 * (at + 2 * n + ROOM))
          large.set(k.subarray(0, at))
          free(k)
          x.key = large
          k = large
        }
        at = keyText(k, at, texts.text!, n)
      }
    }
    if (x.fields![2 * i + 1] === 1) turnRound(k, start, at)
  }
  return at
}

/** Room for one more key of `n` bytes. */
function makeRoom(x: Found, n: u32): boolean {
  if (x.keys === null) {
    x.keys = alloc(u8, 4096)
    x.from = alloc(u32, 65)
    x.ids = alloc(i64, 64)
  }
  if (x.keyEnd + n > x.keys!.length) {
    if (x.keys!.length >= MOST_BYTES) return false
    const small = x.keys!, large = alloc(u8, 2 * small.length + n)
    large.set(small.subarray(0, x.keyEnd))
    free(small)
    x.keys = large
  }
  if (x.count === x.ids!.length) {
    const from = x.from!, ids = x.ids!, more: u32 = 2 * x.count, wide = alloc(u32, more + 1), many = alloc(i64, more)
    wide.set(from)
    many.set(ids)
    free(from)
    free(ids)
    x.from = wide
    x.ids = many
  }
  return true
}
function add(x: Found, id: i64, n: u32): void {
  x.keys!.set(x.key!.subarray(0, n), x.keyEnd)
  x.from![x.count] = x.keyEnd
  x.ids![x.count] = id
  x.keyEnd += n
  x.count++
  x.from![x.count] = x.keyEnd
}

/** One more row for the order. Rows that are the same in it are in the order of their ids. */
export function addRow(e: Engine, t: Table, x: Found, texts: Filter, id: i64, b: Uint8Array): void {
  let n = keyOf(e, t, x, texts, id, b)
  n = keyI64(x.key!, n, id)
  if (!makeRoom(x, n)) { x.tooMuch = true; return }
  add(x, id, n)
}
/** Whether so many rows are there that those behind the first `most` should go. */
export function isFull(x: Found): boolean {
  return x.most > 0 && ((x.count >= 1024 && x.count >= 4 * x.most) || (x.keyEnd >= MANY_BYTES && x.count >= 2 * x.most))
}
/** Lets go of the rows behind the first `most`. False when it has to go on later. */
export function keepFirst(e: Engine, x: Found): boolean {
  if (!sortAll(e, x)) return false
  const keys = x.keys!, from = x.from!, ids = x.ids!, order = x.order!, most = x.most
  let size: u32 = 0
  for (let i: u32 = 0; i < most; i++) size += from[order[i] + 1] - from[order[i]]
  const keysNow = alloc(u8, (size < MANY_BYTES ? 4 * size : size) + 4096), fromNow = alloc(u32, ids.length + 1), idsNow = alloc(i64, ids.length)
  let at: u32 = 0
  for (let i: u32 = 0; i < most; i++) {
    const one = order[i], start = from[one], end = from[one + 1]
    keysNow.set(keys.subarray(start, end), at)
    fromNow[i] = at
    idsNow[i] = ids[one]
    at += end - start
  }
  fromNow[most] = at
  free(keys)
  free(from)
  free(ids)
  free(order)
  x.order = null
  x.keys = keysNow
  x.from = fromNow
  x.ids = idsNow
  x.keyEnd = at
  x.count = most
  return true
}

function before(x: Found, a: u32, b: u32): boolean {
  const k = x.keys!, from = x.from!, aEnd = from[a + 1], bEnd = from[b + 1]
  let i = from[a], j = from[b]
  while (i < aEnd && j < bEnd) {
    if (k[i] !== k[j]) return k[i] < k[j]
    i++
    j++
  }
  return aEnd - from[a] < bEnd - from[b]
}
/** Brings `order` into the order of the keys: runs of 1, 2, 4 and so on are put together. False when it has to go on later. */
export function sortAll(e: Engine, x: Found): boolean {
  if (x.run > 0) return sort(e, x, false)
  const count = x.count
  if (x.order !== null) free(x.order!)
  const all = alloc(u32, count > 0 ? count : 1)
  for (let i: u32 = 0; i < count; i++) all[i] = i
  x.order = all
  return sort(e, x, false)
}
const SORTED = 2 // that many cost as much as one row that is looked at
/** Sorts `order` by the keys, or by the totals. Those that are the same stay as they are. False when it has to go on later. */
function sort(e: Engine, x: Found, totals: boolean): boolean {
  const count = x.count
  if (x.run === 0) {
    x.spare = alloc(u32, x.order!.length)
    x.run = 1
    startRuns(x, 0)
  }
  let a: Uint32Array = x.order!, b: Uint32Array = x.spare!, done: u32 = 0
  while (x.run < count) {
    const start = x.start, middle: u32 = start + x.run < count ? start + x.run : count, end: u32 = start + 2 * x.run < count ? start + 2 * x.run : count, from = x.to
    const stop: u32 = e.left > 0 && end - from > SORTED * e.left ? from + SORTED * e.left : end
    let i = x.left, j = x.right
    for (let to = from; to < stop; to++) {
      if (j === end || (i < middle && !(totals ? isAhead(x, a[j], a[i]) : before(x, a[j], a[i])))) b[to] = a[i++]
      else b[to] = a[j++]
    }
    if (stop < end) {
      x.left = i
      x.right = j
      x.to = stop
    } else if (end < count) startRuns(x, end)
    else {
      const c = a
      a = b
      b = c
      x.order = a
      x.spare = b
      x.run *= 2
      startRuns(x, 0)
    }
    if (e.left === 0) continue
    done += stop - from
    if (done < SORTED) continue
    spend(e, done / SORTED >>> 0)
    done = 0
    if (e.left === 1 && x.run < count) return false
  }
  free(b)
  x.spare = null
  x.run = 0
  return true
}
function startRuns(x: Found, start: u32): void {
  x.start = start
  x.left = start
  x.right = start + x.run < x.count ? start + x.run : x.count
  x.to = start
}

/** Of a group: whether there is no such value, because the field is null in all of its rows. */
function isNothing(x: Found, g: u32, terms: Uint32Array, at: u32): boolean {
  const what = terms[at + 1]
  return (what === LOWEST || what === HIGHEST) && totalOf(x, g, terms[at], NUMBER) === 0n
}
function termOf(x: Found, g: u32, terms: Uint32Array, at: u32): i64 {
  if (terms[at + 1] === ROWS) return x.rows![g]
  const v = totalOf(x, g, terms[at], terms[at + 1])
  if (terms[at + 2] === 0) return v
  const less = totalOf(x, g, terms[at + 2] - 1, SUM), rest: i64 = BigInt.asIntN(64, v - less)
  if ((less > 0n && rest > v) || (less < 0n && rest < v)) x.tooMuch = true
  return rest
}
function isAhead(x: Found, a: u32, b: u32): boolean {
  const by = x.by!
  for (let i: u32 = 0; i < x.byCount; i++) {
    const at: u32 = TERM * i, down = by[at + 3] === 1, noA = isNothing(x, a, by, at), noB = isNothing(x, b, by, at)
    if (noA && noB) continue
    if (noA || noB) return noA !== down // nothing comes first, as a null does
    const v = termOf(x, a, by, at), w = termOf(x, b, by, at)
    if (v !== w) return v < w !== down
  }
  return false
}
/** One more condition on a total, or part of the order; false when there are too many. */
export function addHaving(x: Found, total: u32, what: u32, less: u32, op: u32, v: i64): boolean {
  if (x.havingCount === MOST_TERMS) return false
  x.than![x.havingCount] = v
  addTerm(x.having!, x.havingCount, total, what, less, op)
  x.havingCount++
  return true
}
export function addBy(x: Found, total: u32, what: u32, less: u32, down: boolean): boolean {
  if (x.byCount === MOST_TERMS) return false
  addTerm(x.by!, x.byCount, total, what, less, down ? 1 : 0)
  x.byCount++
  return true
}
function addTerm(terms: Uint32Array, n: u32, total: u32, what: u32, less: u32, last: u32): void {
  terms[TERM * n] = total
  terms[TERM * n + 1] = what
  terms[TERM * n + 2] = less
  terms[TERM * n + 3] = last
}
/** Leaves only the groups whose totals are as they must be. `order` has them by their fields. False when it has to go on later. */
export function chooseGroups(e: Engine, x: Found): boolean {
  if (x.havingCount === 0) return true
  const order = x.order!, having = x.having!
  for (; x.looked < x.count; x.looked++) {
    if (mustPause(e)) return false
    const g = order[x.looked]
    let fits = true
    for (let j: u32 = 0; j < x.havingCount && fits; j++) {
      const at: u32 = TERM * j, op = having[at + 3], than = x.than![j]
      if (isNothing(x, g, having, at)) fits = op === OTHER // null is another value than any
      else {
        const v = termOf(x, g, having, at)
        fits = holdsFor(op, v < than ? -1 : v > than ? 1 : 0)
      }
    }
    if (fits) order[x.fitting++] = g
  }
  x.count = x.fitting
  return true
}
/** Brings the groups into the order by their totals. False when it has to go on later. */
export function sortGroups(e: Engine, x: Found): boolean { return x.byCount === 0 || sort(e, x, true) }

/** One more row for the groups. */
export function addToGroup(e: Engine, t: Table, x: Found, texts: Filter, id: i64, b: Uint8Array): void {
  const n = keyOf(e, t, x, texts, id, b), g = groupOf(x, id, n)
  if (x.tooMuch) return
  x.rows![g] = x.rows![g] + 1n
  const l = t.layout!, totals = x.totals!
  for (let i: u32 = 0; i < x.wantedCount; i++) {
    const f = x.wanted![i], kind: u32 = t.kinds![f], at: u32 = SLOTS * (g * x.wantedCount + i)
    if (isNull(b, 0, f)) continue
    const v: i64 = kind === BOOL ? (getBool(l, b, 0, f) ? 1n : 0n) : kind === I32 ? BigInt(getI32(l, b, 0, f)) : getI64(l, b, 0, f)
    const was = totals[at + SUM], sum: i64 = BigInt.asIntN(64, was + v)
    if ((v > 0n && sum < was) || (v < 0n && sum > was)) x.tooMuch = true
    totals[at + SUM] = sum
    if (totals[at + NUMBER] === 0n || v < totals[at + LOWEST]) totals[at + LOWEST] = v
    if (totals[at + NUMBER] === 0n || v > totals[at + HIGHEST]) totals[at + HIGHEST] = v
    totals[at + NUMBER] = totals[at + NUMBER] + 1n
  }
}
function hashOf(k: Uint8Array, from: u32, to: u32): u32 {
  let h: u32 = 2166136261
  for (let i = from; i < to; i++) h = Math.imul(h ^ k[i], 16777619) >>> 0
  return (h ^ h >>> 15) >>> 0
}
/** The group with the key in `x.key`, a new one if there is none. */
function groupOf(x: Found, id: i64, n: u32): u32 {
  if (x.slots === null) {
    x.slots = alloc(u32, 256)
    x.rows = alloc(i64, 64)
    x.totals = alloc(i64, 64 * SLOTS * (x.wantedCount + 1))
  }
  const key = x.key!
  let mask: u32 = x.slots!.length - 1, at: u32 = hashOf(key, 0, n) & mask
  while (x.slots![at] !== 0) {
    const g: u32 = x.slots![at] - 1, from = x.from![g]
    if (x.from![g + 1] - from === n) {
      let i: u32 = 0
      while (i < n && x.keys![from + i] === key[i]) i++
      if (i === n) return g
    }
    at = (at + 1) & mask
  }
  if (!makeRoom(x, n)) { x.tooMuch = true; return 0 }
  add(x, id, n)
  x.slots![at] = x.count
  if (x.count === x.rows!.length) {
    const rows = x.rows!, totals = x.totals!, manyRows = alloc(i64, 2 * rows.length), manyTotals = alloc(i64, 2 * totals.length)
    manyRows.set(rows)
    manyTotals.set(totals)
    free(rows)
    free(totals)
    x.rows = manyRows
    x.totals = manyTotals
  }
  if (2 * x.count > x.slots!.length) {
    const slots = alloc(u32, 2 * x.slots!.length)
    mask = slots.length - 1
    for (let g: u32 = 0; g < x.count; g++) {
      let to: u32 = hashOf(x.keys!, x.from![g], x.from![g + 1]) & mask
      while (slots[to] !== 0) to = (to + 1) & mask
      slots[to] = g + 1
    }
    free(x.slots!)
    x.slots = slots
  }
  return x.count - 1
}
export function totalOf(x: Found, g: u32, total: u32, what: u32): i64 { return x.totals![SLOTS * (g * x.wantedCount + total) + what] }
