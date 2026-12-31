"use native"
// The B+ trees. `t` is the number of one, below TREES. A key is in a leaf; an inner page has the smallest key below
// each child, with an empty key for the first. `g` is where a page is in `mem`.
import { type i32, type u32 } from "@perryts/native"
import { be64, r16, r32, w16, w32 } from "./bytes.ts"
import { Engine, NO_PAGE, NOT_FOUND, OK } from "./engine.ts"
import { leaveOld, longCell, writeLong } from "./long.ts"
import { addCell, INNER, LEAF, LONG, LONG_CELL, PAGE, PAGE_HEADER, SIZE } from "./page.ts"
import { beginOperation, dropPage, fix, fixed, newPage, touch, see } from "./pool.ts"
import { MAX_INLINE } from "./record.ts"

export const FOUND = 0x10000 // added to a slot by `search` when its key is equal
const SPARSE = (PAGE - PAGE_HEADER) / 4 // a page with less than this in use looks for a neighbour

// `>>> 0` keeps the places in 32 bits. Without it LLVM makes them ready for a long loop, which costs a short one more
// than it saves: about 1 % of a read.
export function compare(a: Uint8Array, ai: u32, an: u32, b: Uint8Array, bi: u32, bn: u32): i32 {
  const n: u32 = an < bn ? an : bn
  let i: u32 = 0
  while (i + 8 <= n) {
    const x = be64(a, (ai + i) >>> 0), y = be64(b, (bi + i) >>> 0)
    if (x !== y) return x < y ? -1 : 1
    i += 8
  }
  while (i < n) {
    const x = a[(ai + i) >>> 0], y = b[(bi + i) >>> 0]
    if (x !== y) return x - y
    i++
  }
  return an - bn
}

/** Where cell `i` of the page at `g` starts in `m`. */
export function cellAt(m: Uint8Array, g: u32, i: u32): u32 { return g + r16(m, g + PAGE_HEADER + 2 * i) }
export function cellSize(m: Uint8Array, c: u32): u32 { return 4 + r16(m, c) + (r16(m, c + 2) & SIZE) }

/** The first slot whose key is not below `k`, with FOUND added when it is `k`. */
export function search(m: Uint8Array, g: u32, k: Uint8Array, kn: u32): u32 {
  let lo: u32 = 0, hi: u32 = r16(m, g + 18)
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, c = cellAt(m, g, mid)
    const d = compare(m, c + 4, r16(m, c), k, 0, kn)
    if (d < 0) lo = mid + 1
    else if (d > 0) hi = mid
    else return mid + FOUND
  }
  return lo
}

/** The child of an inner page that has `k`, if any has. */
export function childSlot(m: Uint8Array, g: u32, k: Uint8Array, kn: u32): u32 {
  const at = search(m, g, k, kn)
  return at >= FOUND ? at - FOUND : at - 1
}
export function childPage(m: Uint8Array, g: u32, i: u32): u32 {
  const c = cellAt(m, g, i)
  return r32(m, c + 4 + r16(m, c))
}

/** The leaf for `k`, or 0 after an error. */
function leafFor(e: Engine, t: u32, k: Uint8Array, kn: u32): u32 {
  const m = e.mem!
  let g = fix(e, e.roots![t])
  for (let depth = e.heights![t]; depth > 1; depth--) {
    if (g === 0) return 0
    g = fix(e, childPage(m, g, childSlot(m, g, k, kn)))
  }
  return g
}

/** The same, and `path` and `slot` say how it was reached. */
function descend(e: Engine, t: u32, k: Uint8Array, kn: u32): u32 {
  const m = e.mem!, path = e.path!, slot = e.slot!, last: u32 = e.heights![t] - 1
  let number = e.roots![t], g = fix(e, number)
  for (let depth: u32 = 0; depth < last; depth++) {
    if (g === 0) return 0
    const i = childSlot(m, g, k, kn)
    path[depth] = number
    slot[depth] = i
    number = childPage(m, g, i)
    g = fix(e, number)
  }
  path[last] = number
  return g
}

/** Where the cell of `k` in tree `t` starts in `mem`, until the next call; 0 when there is none or after an error. */
export function find(e: Engine, t: u32, k: Uint8Array, kn: u32): u32 {
  if (e.roots![t] === NO_PAGE) {
    see(e, e.emptied![t])
    return 0
  }
  beginOperation(e)
  const g = leafFor(e, t, k, kn)
  if (g === 0) return 0
  const at = search(e.mem!, g, k, kn)
  return at >= FOUND ? cellAt(e.mem!, g, at - FOUND) : 0
}

export function freeBytes(m: Uint8Array, g: u32): u32 {
  return r16(m, g + 20) - (PAGE_HEADER + 2 * r16(m, g + 18)) + r16(m, g + 22)
}

/** Takes a cell out; its bytes are free after the next `compact`. */
function removeCell(m: Uint8Array, g: u32, at: u32): void {
  const n = r16(m, g + 18), slot: u32 = g + PAGE_HEADER + 2 * at
  w16(m, g + 22, r16(m, g + 22) + cellSize(m, cellAt(m, g, at)))
  m.copyWithin(slot, slot + 2, g + PAGE_HEADER + 2 * n)
  w16(m, g + 18, n - 1)
}

/** Starts the slots and cells of a page over; the header keeps the rest. */
function clearCells(m: Uint8Array, g: u32): void {
  m.fill(0, g + PAGE_HEADER, g + PAGE)
  w16(m, g + 18, 0)
  w16(m, g + 20, PAGE)
  w16(m, g + 22, 0)
}

function copyCell(m: Uint8Array, g: u32, at: u32, from: Uint8Array, c: u32): void {
  const kn = r16(from, c)
  addCell(m, g, at, from, c + 4, kn, from, c + 4 + kn, r16(from, c + 2))
}

/** Moves the cells together, in the order of the slots. */
function compact(e: Engine, g: u32): void {
  const m = e.mem!, tmp = e.tmp!, n = r16(m, g + 18)
  tmp.set(m.subarray(g, g + PAGE))
  clearCells(m, g)
  for (let i: u32 = 0; i < n; i++) copyCell(m, g, i, tmp, cellAt(tmp, 0, i))
}

/** Puts a cell into a page, if it fits. */
function insertCell(e: Engine, g: u32, at: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): boolean {
  const m = e.mem!, need: u32 = 6 + kn + (vn & SIZE)
  if (freeBytes(m, g) < need) return false
  if (r16(m, g + 20) < PAGE_HEADER + 2 * r16(m, g + 18) + need) compact(e, g)
  addCell(m, g, at, k, 0, kn, v, 0, vn)
  return true
}

/**
 * Splits the full page at `g` around a new cell for slot `at`. The new page
 * gets the right half; its first key goes to `sep` and its length is returned,
 * 0 after an error. `child` gets its number.
 */
function split(e: Engine, g: u32, at: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32, sep: Uint8Array, end: boolean): u32 {
  const m = e.mem!, tmp = e.tmp!, type = m[g + 16], n = r16(m, g + 18)
  const h = newPage(e, type)
  if (h === 0) return 0
  tmp.set(m.subarray(g, g + PAGE))
  const total: u32 = PAGE - PAGE_HEADER - freeBytes(tmp, 0) + 6 + kn + (vn & SIZE)
  clearCells(m, g)
  // The left page takes cells until it has half of the bytes, or all but the new one at the `end` of the tree: keys that only
  // grow leave full pages behind. The new cell is number `at` of n + 1.
  let used: u32 = 0, sn: u32 = 0, to = g, first: u32 = 0
  for (let i: u32 = 0; i <= n; i++) {
    const c = i === at ? 0 : cellAt(tmp, 0, i < at ? i : i - 1)
    if (to === g && (end ? i === n : 2 * used >= total)) {
      to = h
      first = i
      sn = c === 0 ? kn : r16(tmp, c)
      if (c === 0) sep.set(k.subarray(0, kn))
      else sep.set(tmp.subarray(c + 4, c + 4 + sn))
      if (type === INNER) { // the key moves up, the child stays
        if (c === 0) addCell(m, h, 0, k, 0, 0, v, 0, vn)
        else addCell(m, h, 0, tmp, 0, 0, tmp, c + 4 + sn, 4)
        continue
      }
    }
    if (c === 0) {
      addCell(m, to, i - first, k, 0, kn, v, 0, vn)
      used += 6 + kn + (vn & SIZE)
    } else {
      copyCell(m, to, i - first, tmp, c)
      used += 2 + cellSize(tmp, c)
    }
  }
  w32(e.child!, 0, r32(m, h + 4))
  return sn
}

/** Whether the leaf that `descend` has found is the last one. */
function isLast(e: Engine, t: u32): boolean {
  for (let depth: u32 = 0; depth + 1 < e.heights![t]; depth++) if (e.slot![depth] + 1 !== r16(e.mem!, fixed(e, e.path![depth]) + 18)) return false
  return true
}
/** Keeps for undo.ts what a key had: the cell at `c`, or nothing when that is 0. */
function saveOld(e: Engine, t: u32, k: Uint8Array, kn: u32, c: u32): void {
  const m = e.mem!, b = e.undo!, from = e.undoEnd, vn: u32 = c === 0 ? 0 : r16(m, c + 2), size = vn & SIZE, at: u32 = from + kn + size
  b.set(k.subarray(0, kn), from)
  if (size > 0) b.set(m.subarray(c + 4 + kn, c + 4 + kn + size), from + kn)
  w16(b, at, kn)
  w16(b, at + 2, vn)
  w32(b, at + 4, 2 * t + (c === 0 ? 0 : 1))
  e.undoEnd = at + 8
}

/** Gives a tree without rows its first page. */
function plant(e: Engine, t: u32): boolean {
  const g = newPage(e, LEAF)
  if (g === 0) return false
  e.roots![t] = r32(e.mem!, g + 4)
  e.heights![t] = 1
  return true
}

/** Puts a key, or replaces its value. The arguments are valid and `seq` is the number of this change. `freeOld` comes after it. */
export function insert(e: Engine, t: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): i32 {
  if (vn <= MAX_INLINE) return putCell(e, t, k, kn, v, vn)
  return writeLong(e, v, vn) ? putCell(e, t, k, kn, e.longOne!, LONG + longCell(vn)) : e.status
}

/** The same with what the cell gets: a value, or with LONG in `vn` where it is. */
export function putCell(e: Engine, t: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): i32 {
  beginOperation(e)
  if (e.roots![t] === NO_PAGE && !plant(e, t)) return e.status
  const m = e.mem!, path = e.path!, slot = e.slot!
  let g = descend(e, t, k, kn)
  if (g === 0) return e.status
  touch(e, g)
  e.changes![t] = e.changes![t] + 1n
  let at = search(m, g, k, kn)
  if (e.saving) saveOld(e, t, k, kn, at >= FOUND ? cellAt(m, g, at - FOUND) : 0)
  if (at >= FOUND) {
    at -= FOUND
    const c = cellAt(m, g, at)
    leaveOld(e, c)
    if (r16(m, c + 2) === vn) {
      m.set(v.subarray(0, vn & SIZE), c + 4 + kn)
      return OK
    }
    removeCell(m, g, at)
  } else e.rows![t] = e.rows![t] + 1n
  if (insertCell(e, g, at, k, kn, v, vn)) return OK

  let sep = e.upper!, before = e.lower!
  const end = at === r16(m, g + 18) && isLast(e, t) // then it is so on every level
  let sn = split(e, g, at, k, kn, v, vn, sep, end)
  if (sn === 0) return e.status
  for (let depth: u32 = e.heights![t] - 1; depth > 0; ) {
    depth--
    g = fix(e, path[depth])
    if (g === 0) return e.status
    touch(e, g)
    if (insertCell(e, g, slot[depth] + 1, sep, sn, e.child!, 4)) return OK
    const swap = sep
    sep = before
    before = swap
    sn = split(e, g, slot[depth] + 1, before, sn, e.child!, 4, sep, end)
    if (sn === 0) return e.status
  }
  const old = e.roots![t], right = r32(e.child!, 0), r = newPage(e, INNER)
  if (r === 0) return e.status
  w32(e.child!, 0, old)
  addCell(m, r, 0, sep, 0, 0, e.child!, 0, 4)
  w32(e.child!, 0, right)
  addCell(m, r, 1, sep, 0, sn, e.child!, 0, 4)
  e.roots![t] = r32(m, r + 4)
  e.heights![t] = e.heights![t] + 1
  return OK
}

/** Moves all cells of the page at `h` to the end of its left neighbour at `g`, if they fit. */
function merge(e: Engine, g: u32, h: u32, parent: u32, right: u32): boolean {
  const m = e.mem!, n = r16(m, g + 18), count = r16(m, h + 18)
  // The first key of an inner page is empty; the parent has it.
  const s = cellAt(m, parent, right), sn: u32 = m[h + 16] === INNER ? r16(m, s) : 0
  const need: u32 = PAGE - PAGE_HEADER - freeBytes(m, h) + sn
  if (freeBytes(m, g) < need) return false
  touch(e, g)
  if (r16(m, g + 20) < PAGE_HEADER + 2 * n + need) compact(e, g)
  for (let i: u32 = 0; i < count; i++) {
    const c = cellAt(m, h, i)
    if (i === 0 && sn > 0) addCell(m, g, n, m, s + 4, sn, m, c + 4, 4)
    else copyCell(m, g, n + i, m, c)
  }
  return true
}

/** Takes a key out of a tree. `freeOld` comes after it. */
export function remove(e: Engine, t: u32, k: Uint8Array, kn: u32): i32 {
  if (e.roots![t] === NO_PAGE) {
    see(e, e.emptied![t])
    return NOT_FOUND
  }
  beginOperation(e)
  const m = e.mem!, path = e.path!, slot = e.slot!
  let g = descend(e, t, k, kn)
  if (g === 0) return e.status
  let at = search(m, g, k, kn)
  if (at < FOUND) return NOT_FOUND
  if (e.saving) saveOld(e, t, k, kn, cellAt(m, g, at - FOUND))
  leaveOld(e, cellAt(m, g, at - FOUND))
  touch(e, g)
  e.changes![t] = e.changes![t] + 1n
  e.rows![t] = e.rows![t] - 1n
  removeCell(m, g, at - FOUND)

  for (let depth: u32 = e.heights![t] - 1; depth > 0; ) {
    if (PAGE - PAGE_HEADER - freeBytes(m, g) >= SPARSE) return OK
    depth--
    const parent = fix(e, path[depth])
    if (parent === 0) return e.status
    const n = r16(m, parent + 18), i = slot[depth]
    if (n < 2) return OK
    // The right neighbour goes into this page, or this page into the left one.
    const right: u32 = i + 1 < n ? i + 1 : i
    const other = fix(e, childPage(m, parent, right === i ? i - 1 : right))
    if (other === 0) return e.status
    const from = right === i ? g : other
    if (!merge(e, right === i ? other : g, from, parent, right)) return OK
    dropPage(e, from)
    touch(e, parent)
    removeCell(m, parent, right)
    g = parent
  }
  // An inner root with one child is not needed.
  while (e.heights![t] > 1) {
    g = fix(e, e.roots![t])
    if (g === 0) return e.status
    if (r16(m, g + 18) > 1) return OK
    e.roots![t] = childPage(m, g, 0)
    e.heights![t] = e.heights![t] - 1
    dropPage(e, g)
  }
  if (e.rows![t] === 0n) { // nor a leaf without rows
    g = fix(e, e.roots![t])
    if (g === 0) return e.status
    e.roots![t] = NO_PAGE
    e.heights![t] = 0
    e.emptied![t] = e.seq
    dropPage(e, g)
  }
  return OK
}
