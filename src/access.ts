"use native"
// What regular files see of an engine: its fields are for native files only.
import { type i32, type u32, type u64 } from "@perryts/native"
import { cellSize } from "./tree.ts"
import { Engine } from "./engine.ts"

/** Copies the cell at `at` of `mem`: key length (2), value length (2), key, value. Returns its size. */
export function copyCellOut(e: Engine, at: u32, out: Uint8Array): u32 {
  const m = e.mem!, size = cellSize(m, at)
  out.set(m.subarray(at, at + size))
  return size
}
export function rowCount(e: Engine, t: u32): u64 { return e.rows![t] }
export function pageCount(e: Engine): u32 { return e.pages }
export function treeHeight(e: Engine, t: u32): u32 { return e.heights![t] }
export function setSeq(e: Engine, seq: u64): void { e.seq = seq }
export function lastSeq(e: Engine): u64 { return e.seq }
export function durableSeq(e: Engine): u64 { return e.durable }
export function storeStatus(e: Engine): i32 { return e.status }
export function checkpointCount(e: Engine): u32 { return e.checkpoints }
