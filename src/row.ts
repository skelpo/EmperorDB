"use native"
// A row as bytes; FORMATS.md has the layout. A field is read where it lies: `r` is where the row starts in `b`,
// `f` the number of the field.
import { alloc, free, type i32, type i64, u32, u8, type u64 } from "@perryts/native"
import { r32, r64, w16, w32, w64 } from "./bytes.ts"

export const BOOL = 1
export const I32 = 2
export const I64 = 3
export const TEXT = 4 // or any bytes
const HEADER = 12
const OUTSIDE = 0x80000000 // added to the end of a text that is stored outside of the row

/** Where the fields of one version of a table are. */
export class Layout {
  version: u32 = 0
  count: u32 = 0
  place: Uint32Array | null = null // field -> its bytes, or where its end is when it is a text
  before: Uint32Array | null = null // text -> where the end of the text before it is, 0 for the first
  texts: Uint8Array | null = null // field -> 1 for a text
  fixed: u32 = 0 // where the texts start
}

export function newLayout(version: u32, kinds: Uint8Array): Layout {
  const l = new Layout(), count = kinds.length
  l.version = version
  l.count = count
  l.place = alloc(u32, count)
  l.before = alloc(u32, count)
  l.texts = alloc(u8, count)
  let at: u32 = HEADER + ((count + 7) >>> 3), text: u32 = 0
  for (let f: u32 = 0; f < count; f++) {
    const kind = kinds[f]
    l.place![f] = at
    if (kind === TEXT) {
      l.texts![f] = 1
      l.before![f] = text
      text = at
    }
    at += kind === BOOL ? 1 : kind === I64 ? 8 : 4
  }
  l.fixed = at
  return l
}
export function freeLayout(l: Layout): void {
  free(l.place!)
  free(l.before!)
  free(l.texts!)
  free(l)
}

/** Makes rows in `b`, from byte 0 on. After `startRow` each field is put once, in the order of their numbers. */
export class Writer {
  layout: Layout | null = null
  b: Uint8Array | null = null
  end: u32 = 0
}
export function newWriter(l: Layout, b: Uint8Array): Writer {
  const w = new Writer()
  w.layout = l
  w.b = b
  return w
}
export function freeWriter(w: Writer): void { free(w) }

export function startRow(w: Writer, seq: u64): void {
  const l = w.layout!, b = w.b!
  b.fill(0, 0, l.fixed)
  w16(b, 0, l.version)
  w64(b, 4, seq)
  w.end = l.fixed
}
export function putNull(w: Writer, f: u32): void {
  const l = w.layout!, b = w.b!, i: u32 = HEADER + (f >>> 3)
  b[i] = b[i] | (1 << (f & 7))
  if (l.texts![f] === 1) w32(b, l.place![f], w.end)
}
export function putBool(w: Writer, f: u32, v: boolean): void { w.b![w.layout!.place![f]] = v ? 1 : 0 }
export function putI32(w: Writer, f: u32, v: i32): void { w32(w.b!, w.layout!.place![f], v >>> 0) }
export function putI64(w: Writer, f: u32, v: i64): void { w64(w.b!, w.layout!.place![f], BigInt.asUintN(64, v)) }
/** The first `n` bytes of `v`. The buffer has room for them. */
export function putText(w: Writer, f: u32, v: Uint8Array, n: u32): void {
  const b = w.b!
  b.set(v.subarray(0, n), w.end)
  w.end += n
  w32(b, w.layout!.place![f], w.end)
}
/** A text of `n` bytes that is stored outside: the row has only its length. */
export function putOutside(w: Writer, f: u32, n: u32): void {
  const b = w.b!
  w32(b, w.end, n)
  w.end += 4
  w32(b, w.layout!.place![f], (w.end | OUTSIDE) >>> 0)
}
/** How many bytes the row has. */
export function rowEnd(w: Writer): u32 { return w.end }

export function isNull(b: Uint8Array, r: u32, f: u32): boolean { return (b[r + HEADER + (f >>> 3)] & (1 << (f & 7))) !== 0 }
export function getBool(l: Layout, b: Uint8Array, r: u32, f: u32): boolean { return b[r + l.place![f]] !== 0 }
export function getI32(l: Layout, b: Uint8Array, r: u32, f: u32): i32 { return r32(b, r + l.place![f]) | 0 }
export function getI64(l: Layout, b: Uint8Array, r: u32, f: u32): i64 { return BigInt.asIntN(64, r64(b, r + l.place![f])) }

/** Where a text starts in `b`. */
export function textStart(l: Layout, b: Uint8Array, r: u32, f: u32): u32 {
  const before = l.before![f]
  return r + (before === 0 ? l.fixed : (r32(b, r + before) & ~OUTSIDE) >>> 0)
}
/** How many bytes a text has, in the row or outside. */
export function textLength(l: Layout, b: Uint8Array, r: u32, f: u32): u32 {
  const start = textStart(l, b, r, f), end = r32(b, r + l.place![f])
  return end >= OUTSIDE ? r32(b, start) : r + end - start
}
export function isOutside(l: Layout, b: Uint8Array, r: u32, f: u32): boolean { return r32(b, r + l.place![f]) >= OUTSIDE }
