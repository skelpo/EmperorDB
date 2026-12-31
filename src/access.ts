"use native"
// What regular files see of an engine: its fields are for native files only.
import { readValue, valueSize } from "./long.ts"
import { type i32, type u32, type u64 } from "@perryts/native"
import { cellSize } from "./tree.ts"
import { Engine } from "./engine.ts"
import { PAGE } from "./page.ts"

/** Copies the cell at `at` of `mem`: key length (2), value length (2), key, value. Returns its size. */
export function copyCellOut(e: Engine, at: u32, out: Uint8Array): u32 {
  const m = e.mem!, size = cellSize(m, at)
  out.set(m.subarray(at, at + size))
  return size
}
/** How long the value of the cell at `at` is, wherever it lies. */
export function valueLength(e: Engine, at: u32): u32 { return valueSize(e.mem!, at) }
/** Copies the value of the cell at `at`, which is not valid any more afterwards. False after an error. */
export function copyValueOut(e: Engine, at: u32, out: Uint8Array): boolean { return readValue(e, at, out) }
/** Copies page `number`, which is in memory. */
export function copyPageOut(e: Engine, number: u32, out: Uint8Array): void {
  const g: u32 = e.table![number] * PAGE
  out.set(e.mem!.subarray(g, g + PAGE))
}
export function rowCount(e: Engine, t: u32): u64 { return e.rows![t] }
export function pageCount(e: Engine): u32 { return e.pages }
export function treeHeight(e: Engine, t: u32): u32 { return e.heights![t] }
export function setSeq(e: Engine, seq: u64): void { e.seq = seq }
/** For tests: how many operations there have been, to come to the end of the counter. */
export function setOperation(e: Engine, n: u32): void { e.operation = n }
export function lastSeq(e: Engine): u64 { return e.seq }
export function durableSeq(e: Engine): u64 { return e.durable }
export function isReadOnly(e: Engine): boolean { return e.readOnly }
export function storeStatus(e: Engine): i32 { return e.status }
export function checkpointCount(e: Engine): u32 { return e.checkpoints }
/** Whether the log has a group that no sync covers yet, and which of the two logs that is. */
export function isUnsynced(e: Engine): boolean { return e.unsynced }
export function currentLog(e: Engine): u32 { return e.groupLog }
/** Whether a checkpoint has begun that goes on in steps. */
export function checkpointIsOpen(e: Engine): boolean { return e.phase !== 0 }
export function savedEarly(e: Engine): u32 { return e.savedEarly }
/** From now on others write the groups with `writeGroup` and sync them. */
export function letOthersSync(e: Engine): void { e.shared = true }
/** For tests: a checkpoint waits for its syncs, so that its steps are always at the same places. */
export function waitForSyncs(e: Engine): void { e.waits = true }
/** From here on `seenSeq` is the last change that whoever uses the engine may have seen or made. */
export function startSeeing(e: Engine, from: u64): void { e.seen = from }
/** Pages remember changes that a transaction then took back; nobody has to wait for one of those. */
export function seenSeq(e: Engine): u64 { return e.seen > e.seq ? e.seq : e.seen }
