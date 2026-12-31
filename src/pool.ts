"use native"
// Pages in memory. A page is found through `table`; the clock drops unchanged
// pages when all frames are taken. Changed pages stay until a checkpoint has ended.
import { alloc, free, u32, type u64 } from "@perryts/native"
import { r32, r64, w32, w64 } from "./bytes.ts"
import { loadPage } from "./file.ts"
import { Engine, NO_PAGE, OK, TOO_SMALL } from "./engine.ts"
import { keepFrozen } from "./checkpoint.ts"
import { FREE, initPage, PAGE } from "./page.ts"

/** Starts an operation: the pages it uses from here on stay in memory until the next one starts. */
export function beginOperation(e: Engine): void {
  e.operation = (e.operation + 1) >>> 0
  if (e.operation === 0) e.operation = 1
}

/** Where page `number` is in `mem`, or 0 when it is not there. Nothing reads the stamp of frame 0, which has no page. */
export function fixed(e: Engine, number: u32): u32 {
  const frame = e.table![number]
  e.stamp![frame] = e.operation
  return frame * PAGE
}

/** Where page `number` is in `mem`, or 0 after an error, which is then in `status`. */
export function fix(e: Engine, number: u32): u32 {
  let g = fixed(e, number)
  if (g === 0) g = load(e, number)
  if (g !== 0) see(e, r64(e.mem!, g + 8))
  return g
}

/** Who uses the engine now has seen change `seq`. */
export function see(e: Engine, seq: u64): void { if (seq > e.seen) e.seen = seq }

function load(e: Engine, number: u32): u32 {
  const frame = takeFrame(e)
  if (frame === 0) return 0
  const status = loadPage(e, number, frame * PAGE)
  if (status !== OK) {
    e.status = status
    return 0
  }
  settle(e, number, frame)
  return frame * PAGE
}

function settle(e: Engine, number: u32, frame: u32): void {
  e.table![number] = frame
  e.owner![frame] = number
  e.stamp![frame] = e.operation
  e.dirty![frame] = 0
}

/** A frame without a page. The clock passes a page once before it drops it, and never one of this operation. */
function takeFrame(e: Engine): u32 {
  if (e.taken < e.frames) return e.taken++
  const stamp = e.stamp!, dirty = e.dirty!
  for (let left: u32 = 2 * e.frames; left > 0; left--) {
    const frame = e.hand
    e.hand = frame + 1 === e.frames ? 1 : frame + 1
    if (dirty[frame] !== 0 || stamp[frame] === e.operation) continue
    if (stamp[frame] !== 0) {
      stamp[frame] = 0
      continue
    }
    e.table![e.owner![frame]] = 0
    return frame
  }
  e.status = TOO_SMALL
  return 0
}

/** Before the first change of the page at `g` in an operation. */
export function touch(e: Engine, g: u32): void {
  const dirty = e.dirty!, frame = g / PAGE >>> 0
  if ((dirty[frame] & 1) === 0) {
    if (dirty[frame] === 0) e.dirtyCount++
    if (e.phase !== 0) keepFrozen(e, frame)
    dirty[frame] = dirty[frame] | 1
  }
  w64(e.mem!, g + 8, e.seq)
  see(e, e.seq)
}

/** Makes an empty page of a type, from the free list or at the end of the file. 0 after an error. */
export function newPage(e: Engine, type: u32): u32 {
  const mem = e.mem!
  let number = e.freePage, g: u32 = 0
  if (number !== NO_PAGE) {
    g = fix(e, number)
    if (g === 0) return 0
    e.freePage = r32(mem, g + 24)
  } else {
    number = e.pages
    if (number === e.capacity) growTable(e, 2 * number)
    const frame = takeFrame(e)
    if (frame === 0) return 0
    settle(e, number, frame)
    e.pages++
    g = frame * PAGE
  }
  touch(e, g)
  initPage(mem, g, number, type)
  w64(mem, g + 8, e.seq)
  return g
}

export function dropPage(e: Engine, g: u32): void {
  const mem = e.mem!, number = r32(mem, g + 4)
  e.dropped++
  touch(e, g)
  initPage(mem, g, number, FREE)
  w64(mem, g + 8, e.seq)
  w32(mem, g + 24, e.freePage)
  e.freePage = number
}

export function growTable(e: Engine, capacity: u32): void {
  const old = e.table!, table = alloc(u32, capacity)
  table.set(old)
  free(old)
  e.table = table
  e.capacity = capacity
}
