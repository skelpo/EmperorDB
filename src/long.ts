"use native"
// Values that are too long for a cell. They have pages of their own, each naming the next; the cell has 12 bytes:
// length (4), first page (4), last page (4). FORMATS.md has the layout.
import { type i32, type u32 } from "@perryts/native"
import { r16, r32, w32 } from "./bytes.ts"
import { Engine, OK } from "./engine.ts"
import { LONG, PAGE, PAGE_HEADER, VALUE } from "./page.ts"
import { beginOperation, fix, newPage, touch } from "./pool.ts"

export const IN_PAGE = PAGE - PAGE_HEADER // bytes of a value in one page

/** The pages that a value of `vn` bytes would have. */
export function pagesOf(vn: u32): u32 { return (vn + IN_PAGE - 1) / IN_PAGE >>> 0 }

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
  const size = r32(m, v)
  let page = r32(m, v + 4)
  for (let at: u32 = 0; at < size; at += IN_PAGE) {
    beginOperation(e) // one page at a time is enough
    const g = fix(e, page), n: u32 = size - at < IN_PAGE ? size - at : IN_PAGE
    if (g === 0) return false
    out.set(m.subarray(g + PAGE_HEADER, g + PAGE_HEADER + n), at)
    page = r32(m, g + 24)
  }
  return true
}

/** Writes a value to new pages, and to `e.long` what its cell gets. False after an error. */
export function writeLong(e: Engine, v: Uint8Array, vn: u32): boolean {
  const m = e.mem!, long = e.long!
  let last: u32 = 0
  w32(long, 0, vn)
  for (let at: u32 = 0; at < vn; at += IN_PAGE) {
    const g = newPage(e, VALUE), n: u32 = vn - at < IN_PAGE ? vn - at : IN_PAGE
    if (g === 0) return false
    const number = r32(m, g + 4)
    if (last === 0) w32(long, 4, number)
    else w32(m, last + 24, number) // it is changed, so it is still in memory
    m.set(v.subarray(at, at + n), g + PAGE_HEADER)
    last = g
  }
  w32(long, 8, r32(m, last + 4))
  return true
}

/** The cell at `c` goes, and is not needed by an undo until `freeOld`: remembers its pages, if it has any. */
export function leaveOld(e: Engine, c: u32): void {
  const m = e.mem!
  if (r16(m, c + 2) < LONG) return
  const v: u32 = c + 4 + r16(m, c), old = e.old!, n = e.oldCount
  old[2 * n] = r32(m, v + 4)
  old[2 * n + 1] = r32(m, v + 8)
  e.oldCount = n + 1
}

/** Frees the pages of all values that were replaced or removed. For each, one page changes: its last gets the free list as next. */
export function freeOld(e: Engine): i32 {
  const m = e.mem!, old = e.old!
  for (let i: u32 = 0; i < e.oldCount; i++) {
    beginOperation(e)
    const g = fix(e, old[2 * i + 1])
    if (g === 0) return e.status
    w32(m, g + 24, e.freePage)
    touch(e, g)
    e.freePage = old[2 * i]
  }
  e.oldCount = 0
  return OK
}
