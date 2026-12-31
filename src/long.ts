"use native"
// Values that are too long for a cell. What fills whole pages has pages of its own, each naming the next. The rest goes into one
// or two pieces of an eighth, a quarter or half of a page, which it shares with the rests of other values; if that would take
// seven eighths, into a page of its own too. The cell has length (4), first page (4), last page (4), and for each piece its
// page * 8 + its slot (4), the larger piece first. FORMATS.md has the layout.
import { alloc, free, type i32, u32 } from "@perryts/native"
import { r16, r32, w32 } from "./bytes.ts"
import { Engine, NO_PAGE, OK } from "./engine.ts"
import { LONG, LONG_CELL, PAGE, PAGE_HEADER, SHARED, VALUE } from "./page.ts"
import { beginOperation, dropPage, fix, newPage, touch } from "./pool.ts"

export const IN_PAGE = PAGE - PAGE_HEADER // bytes of a value in one page
export const EIGHTH = IN_PAGE / 8

function eighths(vn: u32): u32 { return (vn % IN_PAGE + EIGHTH - 1) / EIGHTH >>> 0 }
/** The pages of its own that a value of `vn` bytes has. */
export function pagesOf(vn: u32): u32 { return (vn / IN_PAGE >>> 0) + (eighths(vn) > 6 ? 1 : 0) }
/** The sizes of its pieces, as bits: 4 for half a page, 2 for a quarter, 1 for an eighth. At most two are set. */
export function piecesOf(vn: u32): u32 {
  const n = eighths(vn)
  return n > 6 ? 0 : n
}
/** The bytes in the cell of a long value. */
export function longCell(vn: u32): u32 {
  const pieces = piecesOf(vn)
  return LONG_CELL + 4 * ((pieces & 1) + (pieces >>> 1 & 1) + (pieces >>> 2))
}
/** The mask of a shared page without a free slot. Its pieces have `1 << kind` eighths. */
export function allSlots(kind: u32): u32 { return (1 << (8 >>> kind)) - 1 }

/** How long the value of the cell at `c` is, wherever it lies. */
export function valueSize(m: Uint8Array, c: u32): u32 {
  const vn = r16(m, c + 2)
  return vn < LONG ? vn : r32(m, c + 4 + r16(m, c))
}

/** Copies the value of the cell at `c` to `out`, which has room for it. The cell is not valid any more afterwards. False after an error. */
export function readValue(e: Engine, c: u32, out: Uint8Array): boolean {
  const m = e.mem!, vn = r16(m, c + 2), v: u32 = c + 4 + r16(m, c)
  if (vn < LONG) {
    out.set(m.subarray(v, v + vn))
    return true
  }
  const size = r32(m, v), pieces = piecesOf(size), one: u32 = vn > LONG + LONG_CELL ? r32(m, v + 12) : 0, two: u32 = vn > LONG + LONG_CELL + 4 ? r32(m, v + 16) : 0
  let page = r32(m, v + 4), at: u32 = 0
  for (let left = pagesOf(size); left > 0; left--) {
    beginOperation(e) // one page at a time is enough
    const g = fix(e, page), n: u32 = size - at < IN_PAGE ? size - at : IN_PAGE
    if (g === 0) return false
    out.set(m.subarray(g + PAGE_HEADER, g + PAGE_HEADER + n), at)
    page = r32(m, g + 24)
    at += n
  }
  let piece = one
  for (let kind: i32 = 2; kind >= 0; kind--) {
    if ((pieces >>> kind & 1) === 0) continue
    beginOperation(e)
    const g = fix(e, piece >>> 3), room: u32 = EIGHTH << kind, n: u32 = size - at < room ? size - at : room
    if (g === 0) return false
    const from: u32 = g + PAGE_HEADER + (piece & 7) * room
    out.set(m.subarray(from, from + n), at)
    at += n
    piece = two
  }
  return true
}

/** Puts the shared page at `g` into the list of those with a free slot. It is changed already. */
function putIntoList(e: Engine, g: u32, kind: u32): boolean {
  const m = e.mem!, lists = e.withRoom!, next = lists[kind], number = r32(m, g + 4)
  if (next !== NO_PAGE) {
    const h = fix(e, next)
    if (h === 0) return false
    touch(e, h)
    w32(m, h + 28, number)
  }
  w32(m, g + 24, next)
  w32(m, g + 28, NO_PAGE)
  lists[kind] = number
  return true
}
/** And takes it out. */
function takeFromList(e: Engine, g: u32, kind: u32): boolean {
  const m = e.mem!, next = r32(m, g + 24), before = r32(m, g + 28)
  if (next !== NO_PAGE) {
    const h = fix(e, next)
    if (h === 0) return false
    touch(e, h)
    w32(m, h + 28, before)
  }
  if (before === NO_PAGE) e.withRoom![kind] = next
  else {
    const h = fix(e, before)
    if (h === 0) return false
    touch(e, h)
    w32(m, h + 24, next)
  }
  w32(m, g + 24, NO_PAGE)
  w32(m, g + 28, NO_PAGE)
  return true
}
/** Writes a piece of `1 << kind` eighths, in the first free slot of the first page that has one. Its page * 8 + its slot, 0 after an error. */
function writePiece(e: Engine, kind: u32, v: Uint8Array, at: u32, n: u32): u32 {
  const m = e.mem!, first = e.withRoom![kind]
  let g: u32 = 0
  if (first === NO_PAGE) {
    g = newPage(e, SHARED)
    if (g === 0) return 0
    m[g + 19] = kind
    if (!putIntoList(e, g, kind)) return 0
  } else {
    g = fix(e, first)
    if (g === 0) return 0
    touch(e, g)
  }
  let slot: u32 = 0
  while ((m[g + 18] >>> slot & 1) !== 0) slot++
  m[g + 18] = m[g + 18] | 1 << slot
  if (m[g + 18] === allSlots(kind) && !takeFromList(e, g, kind)) return 0
  const to: u32 = g + PAGE_HEADER + slot * (EIGHTH << kind)
  m.set(v.subarray(at, at + n), to)
  return r32(m, g + 4) * 8 + slot
}
/** The slot is free again, and the page too when it was the last one in use. */
function freePiece(e: Engine, piece: u32): boolean {
  beginOperation(e)
  const m = e.mem!, g = fix(e, piece >>> 3)
  if (g === 0) return false
  touch(e, g)
  const kind: u32 = m[g + 19], was: u32 = m[g + 18], left: u32 = was & ~(1 << (piece & 7))
  m[g + 18] = left
  if (left === 0) {
    if (!takeFromList(e, g, kind)) return false // each page has two slots or more, so it was in the list
    dropPage(e, g)
    return true
  }
  return was !== allSlots(kind) || putIntoList(e, g, kind)
}

/** Writes a value to its pages, and to `e.longOne` what its cell gets. False after an error. */
export function writeLong(e: Engine, v: Uint8Array, vn: u32): boolean {
  const m = e.mem!, long = e.longOne!, pieces = piecesOf(vn)
  let last: u32 = 0, at: u32 = 0
  w32(long, 0, vn)
  w32(long, 4, NO_PAGE)
  for (let left = pagesOf(vn); left > 0; left--) {
    const g = newPage(e, VALUE), n: u32 = vn - at < IN_PAGE ? vn - at : IN_PAGE
    if (g === 0) return false
    const number = r32(m, g + 4)
    if (last === 0) w32(long, 4, number)
    else w32(m, last + 24, number) // it is changed, so it is still in memory
    m.set(v.subarray(at, at + n), g + PAGE_HEADER)
    last = g
    at += n
  }
  w32(long, 8, last === 0 ? NO_PAGE : r32(m, last + 4))
  let to: u32 = LONG_CELL
  for (let kind: i32 = 2; kind >= 0; kind--) {
    if ((pieces >>> kind & 1) === 0) continue
    const room: u32 = EIGHTH << kind, n: u32 = vn - at < room ? vn - at : room, piece = writePiece(e, kind, v, at, n)
    if (piece === 0) return false
    w32(long, to, piece)
    to += 4
    at += n
  }
  return true
}

/** The cell at `c` goes, and is not needed by an undo until `freeOld`: remembers its pages, if it has any. */
export function leaveOld(e: Engine, c: u32): void {
  const m = e.mem!, vn = r16(m, c + 2)
  if (vn < LONG) return
  if (4 * e.oldCount === e.old!.length) {
    const small = e.old!, large = alloc(u32, 2 * small.length)
    large.set(small)
    free(small)
    e.old = large
  }
  const v: u32 = c + 4 + r16(m, c), old = e.old!, n: u32 = 4 * e.oldCount
  old[n] = r32(m, v + 4)
  old[n + 1] = r32(m, v + 8)
  old[n + 2] = vn > LONG + LONG_CELL ? r32(m, v + 12) : 0
  old[n + 3] = vn > LONG + LONG_CELL + 4 ? r32(m, v + 16) : 0
  // Of its own pages only the last one changes; for a piece its page, and two others of its list.
  e.oldPages = e.oldPages + (old[n] !== NO_PAGE ? 1 : 0) + (old[n + 2] !== 0 ? 3 : 0) + (old[n + 3] !== 0 ? 3 : 0)
  e.oldCount = e.oldCount + 1
}

/** Frees the pages and pieces of all values that were replaced or removed. The last of its own pages gets the free list as next. */
export function freeOld(e: Engine): i32 {
  const m = e.mem!, old = e.old!
  for (let i: u32 = 0; i < 4 * e.oldCount; i += 4) {
    if (old[i] !== NO_PAGE) {
      beginOperation(e)
      const g = fix(e, old[i + 1])
      if (g === 0) return e.status
      touch(e, g)
      w32(m, g + 24, e.freePage)
      e.freePage = old[i]
    }
    if (old[i + 2] !== 0 && !freePiece(e, old[i + 2])) return e.status
    if (old[i + 3] !== 0 && !freePiece(e, old[i + 3])) return e.status
  }
  e.oldCount = 0
  e.oldPages = 0
  return OK
}
