"use native"
// Keys whose bytes sort as the values do, so that a tree has its rows in the order of their fields. Each function
// writes one field at `at` and returns where the next one goes. FORMATS.md has the layout.
import { type i32, type i64, type u32, type u64 } from "@perryts/native"
import { be64 } from "./bytes.ts"

/** Before a field that may be null: it is, and nothing follows. */
export function keyNull(b: Uint8Array, at: u32): u32 { b[at] = 0; return at + 1 }
/** Or it is not, and its value follows. */
export function keyThere(b: Uint8Array, at: u32): u32 { b[at] = 1; return at + 1 }
export function keyBool(b: Uint8Array, at: u32, v: boolean): u32 { b[at] = v ? 1 : 0; return at + 1 }
export function keyI32(b: Uint8Array, at: u32, v: i32): u32 {
  const x: u32 = (v ^ 0x80000000) >>> 0 // negative numbers first
  b[at] = x >>> 24
  b[at + 1] = (x >>> 16) & 255
  b[at + 2] = (x >>> 8) & 255
  b[at + 3] = x & 255
  return at + 4
}
export function keyI64(b: Uint8Array, at: u32, v: i64): u32 {
  const x: u64 = BigInt.asUintN(64, v) ^ 0x8000000000000000n
  for (let i: u32 = 0; i < 8; i++) b[at + i] = Number((x >> BigInt(56 - 8 * i)) & 255n)
  return at + 8
}
/** The number that `keyI64` wrote at `at`. */
export function idAt(b: Uint8Array, at: u32): i64 { return BigInt.asIntN(64, be64(b, at) ^ 0x8000000000000000n) }

/** A text ends with 0 0, and a 0 in it is 0 255, so that a shorter text comes before those it begins. 0 when `b` has no room for it. */
export function keyText(b: Uint8Array, at: u32, v: Uint8Array, n: u32): u32 {
  const room = b.length
  let to = at
  for (let i: u32 = 0; i < n; i++) {
    const x = v[i]
    if (to + 2 > room) return 0
    b[to++] = x
    if (x === 0) b[to++] = 255
  }
  if (to + 2 > room) return 0
  b[to] = 0
  b[to + 1] = 0
  return to + 2
}

/** Makes the field between `from` and `to` sort the other way round. */
export function turnRound(b: Uint8Array, from: u32, to: u32): void {
  for (let i = from; i < to; i++) b[i] = 255 - b[i]
}
