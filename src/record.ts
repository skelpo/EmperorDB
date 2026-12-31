"use native"
// The log's file header and records; FORMATS.md has the layout.
import { alloc, crc32c, u8, type u32, type u64 } from "@perryts/native"
import { r16, r32, r64, w16, w32, w64 } from "./bytes.ts"
import { TREES } from "./page.ts"

export const BLOCK = 4096
export const RECORD_HEADER = 48
export const CHANGE_HEADER = 12
export const MAX_TRANSACTION = 1 << 19 // bytes of payload; a larger transaction does not go into the log, see `end` in store.ts
export const PUT = 1
export const DELETE = 2
export const FIRST_OF_GROUP = 1
export const MAX_KEY = 1024
export const MAX_INLINE = 4096 // the longest value in a cell
export const MAX_VALUE = 1 << 24
export const MAX_LOGGED = 1 << 18 // a transaction with a longer value does not go into the log either
const VERSION = 1
const TRANSACTION = 1
const MAGIC = 0x0000474f4c474e45n // ENGLOG

export function writeLogHeader(b: Uint8Array, generation: u64, first: u64): void {
  b.fill(0, 0, BLOCK)
  w32(b, 4, VERSION)
  w64(b, 8, MAGIC)
  w64(b, 16, generation)
  w64(b, 24, first)
  w32(b, 0, crc32c(0, b, 4, BLOCK))
}

export function logHeaderIsWhole(b: Uint8Array): boolean {
  return r32(b, 0) === crc32c(0, b, 4, BLOCK) && r32(b, 4) === VERSION && r64(b, 8) === MAGIC
}

/** What the checksums of a generation's records start from. */
export function generationSeed(generation: u64): u32 {
  using bytes = alloc(u8, 8)
  w64(bytes, 0, generation)
  return crc32c(0, bytes, 0, 8)
}

function recordCrc(b: Uint8Array, at: u32, end: u32, seed: u32): u32 {
  return crc32c(crc32c(seed, b, at, at + 12), b, at + 16, end)
}

/** Writes one change of a transaction at `at` and returns where it ends. */
export function addChange(b: Uint8Array, at: u32, t: u32, op: u32, k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): u32 {
  w32(b, at, t)
  b[at + 4] = op
  b[at + 5] = 0
  w16(b, at + 6, kn)
  w32(b, at + 8, vn)
  b.set(k.subarray(0, kn), at + CHANGE_HEADER)
  b.set(v.subarray(0, vn), at + CHANGE_HEADER + kn)
  return at + CHANGE_HEADER + kn + vn
}

/** Writes the header at `at`, when all changes are between it and `end`. */
export function finishRecord(b: Uint8Array, at: u32, end: u32, seed: u32, flags: u32, seq: u64, time: u64): void {
  b[at] = VERSION
  b[at + 1] = TRANSACTION
  w16(b, at + 2, flags)
  w32(b, at + 4, end - at - RECORD_HEADER)
  w32(b, at + 8, 0)
  w64(b, at + 16, seq)
  w64(b, at + 24, 0n)
  w64(b, at + 32, time)
  w64(b, at + 40, 0n)
  w32(b, at + 12, recordCrc(b, at, end, seed))
}

/** Writes a transaction of one change at `at` and returns where it ends. */
export function writeRecord(b: Uint8Array, at: u32, seed: u32, flags: u32, seq: u64, time: u64, t: u32, op: u32,
  k: Uint8Array, kn: u32, v: Uint8Array, vn: u32): u32 {
  const end = addChange(b, at + RECORD_HEADER, t, op, k, kn, v, vn)
  finishRecord(b, at, end, seed, flags, seq, time)
  return end
}

/** The length that the header at `at` claims, but not more than a record can have. Its first 8 bytes are there. */
export function claimedLength(b: Uint8Array, at: u32): u32 {
  const length = r32(b, at + 4)
  return RECORD_HEADER + (length < MAX_TRANSACTION ? length : MAX_TRANSACTION)
}

/** Where the change at `at` ends, or 0 if it is none before `limit`. */
export function changeEnd(b: Uint8Array, at: u32, limit: u32): u32 {
  if (at + CHANGE_HEADER > limit) return 0
  const op = b[at + 4], kn = r16(b, at + 6), vn = r32(b, at + 8)
  if (r32(b, at) >= TREES || kn === 0 || kn > MAX_KEY || vn > MAX_LOGGED || (op !== PUT && (op !== DELETE || vn !== 0))) return 0
  const end: u32 = at + CHANGE_HEADER + kn + vn
  return end <= limit ? end : 0
}

/** Where the record at `at` ends, or 0 if there is no whole record of this generation before `limit`. */
export function recordEnd(b: Uint8Array, at: u32, limit: u32, seed: u32): u32 {
  if (at + RECORD_HEADER > limit || b[at] !== VERSION || b[at + 1] !== TRANSACTION) return 0
  const length = r32(b, at + 4)
  if (length === 0 || length > MAX_TRANSACTION) return 0
  const end: u32 = at + RECORD_HEADER + length
  if (end > limit || r32(b, at + 12) !== recordCrc(b, at, end, seed)) return 0
  let c: u32 = at + RECORD_HEADER
  while (c !== 0 && c < end) c = changeEnd(b, c, end)
  return c
}

/** Fills the rest of the last block with zeros and returns where the next group starts. */
export function padGroup(b: Uint8Array, end: u32): u32 {
  const next: u32 = (end + BLOCK - 1) & -BLOCK
  b.fill(0, end, next)
  return next
}
