"use native"
// The header of the file `journal`; FORMATS.md has the layout.
import { crc32c, type u32, type u64 } from "@perryts/native"
import { r32, r64, w32, w64 } from "./bytes.ts"
import { PAGE } from "./page.ts"

const VERSION = 1
const MAGIC = 0x004c4e524a474e45n // ENGJRNL
const ENTRIES = 32

export function journalHeaderSize(count: u32): u32 { return (ENTRIES + 8 * count + PAGE - 1) & -PAGE }

export function initJournal(b: Uint8Array, count: u32, checkpoint: u64): void {
  b.fill(0, 0, journalHeaderSize(count))
  w32(b, 4, VERSION)
  w64(b, 8, MAGIC)
  w32(b, 16, count)
  w64(b, 24, checkpoint)
}

export function setEntry(b: Uint8Array, i: u32, number: u32, crc: u32): void {
  w32(b, ENTRIES + 8 * i, number)
  w32(b, ENTRIES + 8 * i + 4, crc)
}
export function entryPage(b: Uint8Array, i: u32): u32 { return r32(b, ENTRIES + 8 * i) }
export function entryCrc(b: Uint8Array, i: u32): u32 { return r32(b, ENTRIES + 8 * i + 4) }

export function sealJournal(b: Uint8Array, count: u32): void { w32(b, 0, crc32c(0, b, 4, journalHeaderSize(count))) }

/** The page count that the first page of a header claims, or 0 if it is no header. Nothing vouches for it yet. */
export function claimedCount(b: Uint8Array): u32 {
  return r32(b, 4) === VERSION && r64(b, 8) === MAGIC ? r32(b, 16) : 0
}
/** Whether all of the header is there; `b` holds `journalHeaderSize(count)` bytes. */
export function journalHeaderIsWhole(b: Uint8Array, count: u32): boolean {
  return claimedCount(b) === count && r32(b, 0) === crc32c(0, b, 4, journalHeaderSize(count))
}
