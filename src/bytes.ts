"use native"
// Numbers in bytes, little-endian; `be64` is for comparing keys.
import { type u32, type u64 } from "@perryts/native"

export function r16(b: Uint8Array, i: u32): u32 { return b[i] | (b[i + 1] << 8) }
export function r32(b: Uint8Array, i: u32): u32 {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0
}
export function r64(b: Uint8Array, i: u32): u64 { return BigInt(r32(b, i)) | (BigInt(r32(b, i + 4)) << 32n) }
export function be64(b: Uint8Array, i: u32): u64 {
  return (BigInt(b[i]) << 56n) | (BigInt(b[i + 1]) << 48n) | (BigInt(b[i + 2]) << 40n) | (BigInt(b[i + 3]) << 32n) |
    (BigInt(b[i + 4]) << 24n) | (BigInt(b[i + 5]) << 16n) | (BigInt(b[i + 6]) << 8n) | BigInt(b[i + 7])
}
export function w16(b: Uint8Array, i: u32, v: u32): void {
  b[i] = v & 255
  b[i + 1] = (v >>> 8) & 255
}
export function w32(b: Uint8Array, i: u32, v: u32): void {
  b[i] = v & 255
  b[i + 1] = (v >>> 8) & 255
  b[i + 2] = (v >>> 16) & 255
  b[i + 3] = v >>> 24
}
export function w64(b: Uint8Array, i: u32, v: u64): void {
  w32(b, i, Number(v & 0xffffffffn))
  w32(b, i + 4, Number(v >> 32n))
}
