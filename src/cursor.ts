"use native"
// Reading rows in the order of their keys. A change of the tree ends a cursor.
import { alloc, free, type i32, u32, type u64 } from "@perryts/native"
import { r16 } from "./bytes.ts"
import { CHANGED, Engine, MAX_DEPTH, NO_PAGE, OK } from "./engine.ts"
import { beginOperation, fix, fixed, see } from "./pool.ts"
import { cellAt, childPage, childSlot, FOUND, search } from "./tree.ts"

const EMPTY = -1 // the status of a cursor on a tree without rows

export class Cursor {
  path: Uint32Array | null = null // the inner pages from the root to the leaf
  slot: Uint32Array | null = null // the child taken in each
  inner: u32 = 0 // how many
  page: u32 = NO_PAGE // the leaf, or NO_PAGE when the cursor has stopped
  row: u32 = 0 // the next one in it
  tree: u32 = 0
  changes: u64 = 0n
  status: i32 = EMPTY // why `next` gave 0; OK at the end of the rows
}

export function newCursor(): Cursor {
  const c = new Cursor()
  c.path = alloc(u32, MAX_DEPTH)
  c.slot = alloc(u32, MAX_DEPTH)
  return c
}
export function freeCursor(c: Cursor): void {
  free(c.path!)
  free(c.slot!)
  free(c)
}

/** Goes to the first row of tree `t` whose key is not below `k`; `kn` 0 is the first row of all. */
export function seek(e: Engine, c: Cursor, t: u32, k: Uint8Array, kn: u32): void {
  beginOperation(e)
  const m = e.mem!, height = e.heights![t]
  c.tree = t
  c.changes = e.changes![t]
  let number = e.roots![t]
  if (number === NO_PAGE) {
    see(e, e.emptied![t])
    stop(c, EMPTY)
    return
  }
  c.status = OK
  c.inner = height - 1
  for (let depth: u32 = 0; depth < height - 1; depth++) {
    const g = fix(e, number)
    if (g === 0) {
      stop(c, e.status)
      return
    }
    const i = kn === 0 ? 0 : childSlot(m, g, k, kn)
    c.path![depth] = number
    c.slot![depth] = i
    number = childPage(m, g, i)
  }
  const g = fix(e, number)
  if (g === 0) {
    stop(c, e.status)
    return
  }
  const at = kn === 0 ? 0 : search(m, g, k, kn)
  c.page = number
  c.row = at >= FOUND ? at - FOUND : at
}
function stop(c: Cursor, status: i32): void {
  c.status = status
  c.page = NO_PAGE
}

/** Where the cell of the next row starts in `mem`, until the next call of the engine. 0 at the end; see `status`. */
export function next(e: Engine, c: Cursor): u32 {
  // The usual case alone, so that it is small enough to become part of a loop. A page that is not in memory, and
  // NO_PAGE, is at 0, where there are never any rows.
  if (c.changes === e.changes![c.tree]) {
    const g = fixed(e, c.page), at = c.row
    if (at < r16(e.mem!, g + 18)) {
      c.row = at + 1
      return cellAt(e.mem!, g, at)
    }
  }
  return nextOfAny(e, c)
}

/** `next` in every case: a row, the end, another leaf, a page to be read, a cursor that has stopped. */
function nextOfAny(e: Engine, c: Cursor): u32 {
  if (c.status !== OK && c.status !== EMPTY) return 0
  if (c.changes !== e.changes![c.tree]) {
    stop(c, CHANGED)
    return 0
  }
  if (c.status === EMPTY) return 0
  do {
    const g = fix(e, c.page), at = c.row
    if (g === 0) break
    if (at < r16(e.mem!, g + 18)) {
      c.row = at + 1
      return cellAt(e.mem!, g, at)
    }
  } while (nextLeaf(e, c))
  if (e.status !== OK) stop(c, e.status)
  return 0
}

function nextLeaf(e: Engine, c: Cursor): boolean {
  beginOperation(e)
  const m = e.mem!, path = c.path!, slot = c.slot!
  let depth = c.inner
  while (depth > 0) {
    depth--
    let g = fix(e, path[depth])
    if (g === 0) return false
    if (slot[depth] + 1 >= r16(m, g + 18)) continue
    slot[depth] = slot[depth] + 1
    let number = childPage(m, g, slot[depth])
    while (++depth < c.inner) {
      g = fix(e, number)
      if (g === 0) return false
      path[depth] = number
      slot[depth] = 0
      number = childPage(m, g, 0)
    }
    c.page = number
    c.row = 0
    return true
  }
  return false
}

export function cursorStatus(c: Cursor): i32 { return c.status === EMPTY ? OK : c.status }
