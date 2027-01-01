"use native"
// The state of the trees at one moment, for a query that goes on in steps while others change them. Before the first change of a page
// its old bytes are copied for every view that is open. To read, a view puts its copies and its roots where the engine looks for
// them, and takes them out again before anybody else has a turn: so the code that reads knows nothing of views.
import { alloc, type i32, u32, u64, u8 } from "@perryts/native"
import { type Engine, MOST_VIEWS, NO_PAGE, View, Views } from "./engine.ts"
import { PAGE, TREES } from "./page.ts"
import { findFrame } from "./pool.ts"

const ROOM_TO_READ = 24 // frames

/** Keeps the state of now; -1 when there are too many views already. Not for the inside of a transaction. */
export function openView(e: Engine): i32 {
  if (e.views === null) {
    const w = new Views(), most: u32 = e.frames / 4 >>> 0
    w.all = alloc(View, MOST_VIEWS)
    w.has = alloc(u8, e.capacity)
    w.kept = alloc(u8, e.frames)
    w.page = alloc(u32, most)
    w.frame = alloc(u32, most)
    w.views = alloc(u32, most)
    w.was = alloc(u32, most)
    e.views = w
  }
  const w = e.views!
  let i: u32 = 0
  while (i < MOST_VIEWS && (w.open & (1 << i)) !== 0) i++
  if (i === MOST_VIEWS) return -1
  const v = w.all![i]
  if (v.roots === null) {
    v.roots = alloc(u32, TREES)
    v.heights = alloc(u32, TREES)
    v.rows = alloc(u64, TREES)
    v.changes = alloc(u64, TREES)
    v.emptied = alloc(u64, TREES)
  }
  v.lost = false
  v.pages = e.pages
  v.roots!.set(e.roots!)
  v.heights!.set(e.heights!)
  v.rows!.set(e.rows!)
  v.changes!.set(e.changes!)
  v.emptied!.set(e.emptied!)
  w.open = w.open | (1 << i)
  return i
}
export function closeView(e: Engine, i: u32): void {
  drop(e.views!, i)
  e.views!.open = e.views!.open & ~(1 << i)
}
/** Whether one more view can be opened. */
export function hasPlace(e: Engine): boolean { return e.views === null || e.views!.open !== (1 << MOST_VIEWS) - 1 }
/** How much of the room for copies is used, in quarters. */
export function quartersUsed(e: Engine): u32 { return e.views === null ? 0 : 4 * e.views!.count / e.views!.page!.length >>> 0 }
export function isLost(e: Engine, i: u32): boolean { return e.views!.all![i].lost }
/** For tests: how many copies there are. */
export function copyCount(e: Engine): u32 { return e.views === null ? 0 : e.views!.count }
/** For tests: how many frames cannot be used again; outside of a visit one for each copy. */
export function keptCount(e: Engine): u32 {
  let n: u32 = 0
  if (e.views !== null) for (let frame: u32 = 0; frame < e.frames; frame++) n += e.views!.kept![frame]
  return n
}

/** The copies that only this view needs go. */
function drop(w: Views, i: u32): void {
  const bit: u32 = 1 << i
  let to: u32 = 0
  for (let c: u32 = 0; c < w.count; c++) {
    const page = w.page![c], left: u32 = w.views![c] & ~bit
    w.has![page] = w.has![page] & ~bit
    if (left === 0) {
      w.kept![w.frame![c]] = 0
      continue
    }
    w.page![to] = page
    w.frame![to] = w.frame![c]
    w.views![to] = left
    to++
  }
  w.count = to
}
/** Lets go of all copies: whoever needs them has to begin again. */
export function loseViews(e: Engine): void {
  const w = e.views!
  for (let i: u32 = 0; i < MOST_VIEWS; i++) {
    if ((w.open & (1 << i)) === 0) continue
    w.all![i].lost = true
    drop(w, i)
  }
}

/** Before a change of the page in `frame`: copies it for all views that do not have it yet. */
export function keepForViews(e: Engine, frame: u32): void {
  const w = e.views!, page = e.owner![frame]
  let need: u32 = 0
  for (let i: u32 = 0; i < MOST_VIEWS; i++) {
    const bit: u32 = 1 << i, v = w.all![i]
    if ((w.open & bit) !== 0 && !v.lost && page < v.pages && (w.has![page] & bit) === 0) need = need | bit
  }
  if (need === 0) return
  const to = w.count === w.page!.length ? 0 : findFrame(e)
  if (to === 0) {
    loseViews(e)
    return
  }
  e.owner![to] = NO_PAGE
  e.stamp![to] = 0
  e.dirty![to] = 0
  e.mem!.copyWithin(to * PAGE, frame * PAGE, frame * PAGE + PAGE)
  w.kept![to] = 1
  w.page![w.count] = page
  w.frame![w.count] = to
  w.views![w.count] = need
  w.count++
  w.has![page] = w.has![page] | need
}
/** From here to `leaveView` the engine reads the state of the view, and nothing may change. False when the view is lost. */
export function enterView(e: Engine, i: u32): boolean {
  const w = e.views!
  if (e.dirtyCount + 2 * w.count + ROOM_TO_READ > e.frames) loseViews(e) // what may not be dropped would leave too little to read with
  if (w.all![i].lost) return false
  for (let c: u32 = 0; c < w.count; c++) {
    if ((w.views![c] & (1 << i)) === 0) continue
    const frame = e.table![w.page![c]]
    w.was![c] = frame
    if (frame !== 0) w.kept![frame] = 1 // it would take the copy out of `table`
    e.table![w.page![c]] = w.frame![c]
  }
  w.inside = true
  swap(e, w.all![i])
  return true
}
export function leaveView(e: Engine, i: u32): void {
  const w = e.views!
  for (let c: u32 = 0; c < w.count; c++) {
    if ((w.views![c] & (1 << i)) === 0) continue
    const frame = w.was![c]
    if (frame !== 0) w.kept![frame] = 0
    e.table![w.page![c]] = frame
  }
  w.inside = false
  swap(e, w.all![i])
}
function swap(e: Engine, v: View): void {
  const roots = e.roots, heights = e.heights, rows = e.rows, changes = e.changes, emptied = e.emptied
  e.roots = v.roots
  e.heights = v.heights
  e.rows = v.rows
  e.changes = v.changes
  e.emptied = v.emptied
  v.roots = roots
  v.heights = heights
  v.rows = rows
  v.changes = changes
  v.emptied = emptied
}
