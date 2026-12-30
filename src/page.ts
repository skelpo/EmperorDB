"use native"
// Pages of the file `pages`; FORMATS.md has the layout. `g` is where a page starts in `b`.
import { crc32c, type u32, type u64 } from "@perryts/native"
import { r16, r32, r64, w16, w32, w64 } from "./bytes.ts"

export const PAGE = 16384
export const PAGE_HEADER = 32
export const META = 1
export const LEAF = 2
export const INNER = 3
export const FREE = 4
export const VALUE = 5 // a part of a long value
export const SHARED = 6 // pieces of long values; long.ts
export const LONG = 0x8000 // added to the value length of a cell when the value has pages of its own
export const LONG_CELL = 12 // what the cell has then, and 4 for each piece
export const SIZE = 0x7fff // the bytes of the value in the cell itself
export const TREES = 1000 // as many as the meta page has room for
export const TREE_LIST = 64 // where they start in it: root (4), height (4), rows (8) each
export const WITH_ROOM = TREE_LIST + 16 * TREES // behind them: the first shared page with a free slot (4), for each of the three sizes
const VERSION = 2
const MAGIC = 0x5345474150474e45n // ENGPAGES

/** Makes an empty page. All bytes that no field uses are 0. */
export function initPage(b: Uint8Array, g: u32, number: u32, type: u32): void {
  b.fill(0, g, g + PAGE)
  w32(b, g + 4, number)
  b[g + 16] = type
  b[g + 17] = VERSION
  w16(b, g + 20, PAGE)
}

export function pageCrc(b: Uint8Array, g: u32): u32 { return crc32c(0, b, g + 4, g + PAGE) }

/** Writes the checksum; the last thing before a page goes to a file. */
export function sealPage(b: Uint8Array, g: u32): void { w32(b, g, pageCrc(b, g)) }

/** Whether these bytes are page `number`, whole. */
export function pageIsWhole(b: Uint8Array, g: u32, number: u32): boolean {
  return r32(b, g) === pageCrc(b, g) && r32(b, g + 4) === number && b[g + 17] === VERSION
}

/** Adds a cell at the end of the free space and puts it in slot `at`. The caller knows that it fits. `vn` is as in the cell, with LONG. */
export function addCell(b: Uint8Array, g: u32, at: u32, k: Uint8Array, ki: u32, kn: u32, v: Uint8Array, vi: u32, vn: u32): void {
  const size = vn & SIZE, n = r16(b, g + 18), cell: u32 = r16(b, g + 20) - (4 + kn + size), c: u32 = g + cell, slot: u32 = g + PAGE_HEADER + 2 * at
  w16(b, c, kn)
  w16(b, c + 2, vn)
  b.set(k.subarray(ki, ki + kn), c + 4)
  b.set(v.subarray(vi, vi + size), c + 4 + kn)
  b.copyWithin(slot + 2, slot, g + PAGE_HEADER + 2 * n)
  w16(b, slot, cell)
  w16(b, g + 18, n + 1)
  w16(b, g + 20, cell)
}

/** Makes the meta page, with no rows in any tree. */
export function writeMeta(b: Uint8Array, g: u32, checkpoint: u64, generation: u64, pages: u32, free: u32): void {
  initPage(b, g, 0, META)
  w64(b, g + 8, checkpoint)
  w64(b, g + 32, MAGIC)
  w64(b, g + 40, checkpoint)
  w64(b, g + 48, generation)
  w32(b, g + 56, pages)
  w32(b, g + 60, free)
}
export function setTree(b: Uint8Array, g: u32, t: u32, root: u32, height: u32, rows: u64): void {
  const at: u32 = g + TREE_LIST + 16 * t
  w32(b, at, root)
  w32(b, at + 4, height)
  w64(b, at + 8, rows)
}

export function setWithRoom(b: Uint8Array, g: u32, kind: u32, page: u32): void { w32(b, g + WITH_ROOM + 4 * kind, page) }

export function pagesOfMeta(b: Uint8Array): u32 { return r32(b, 56) }
export function metaIsWhole(b: Uint8Array, g: u32): boolean {
  return pageIsWhole(b, g, 0) && b[g + 16] === META && r64(b, g + 32) === MAGIC
}
