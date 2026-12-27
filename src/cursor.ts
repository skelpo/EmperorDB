"use native"
// Reading rows in the order of their keys. A change of the tree ends a cursor.
import { alloc, free, type i32, u32, type u64 } from "@perryts/native"
import { r16 } from "./bytes.ts"
import { CHANGED, Engine, MAX_DEPTH, NO_PAGE, OK } from "./engine.ts"
import { beginOperation, fix } from "./pool.ts"
import { cellAt, childPage, childSlot, FOUND, search } from "./tree.ts"

export class Cursor {
  path: Uint32Array | null = null // page numbers from the root, the leaf last
  slot: Uint32Array | null = null // the child taken in each, and the next row of the leaf
  tree: u32 = 0
  leaf: u32 = 0 // index of the leaf in both
  changes: u64 = 0n
  status: i32 = OK // why `next` gave 0; OK at the end of the rows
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

const EMPTY = -1 // the status of a cursor on a tree without rows

/** Goes to the first row of tree `t` whose key is not below `k`; `kn` 0 is the first row of all. */
export function seek(e: Engine, c: Cursor, t: u32, k: Uint8Array, kn: u32): void {
  beginOperation(e)
  const m = e.mem!, path = c.path!, slot = c.slot!, leaf: u32 = e.heights![t] - 1
  c.tree = t
  c.leaf = leaf
  c.changes = e.changes![t]
  c.status = OK
  let number = e.roots![t]
  if (number === NO_PAGE) {
    c.status = EMPTY
    return
  }
  for (let depth: u32 = 0; depth <= leaf; depth++) {
    const g = fix(e, number)
    if (g === 0) {
      c.status = e.status
      return
    }
    path[depth] = number
    if (depth === leaf) {
      const at = kn === 0 ? 0 : search(m, g, k, kn)
      slot[depth] = at >= FOUND ? at - FOUND : at
    } else {
      const i = kn === 0 ? 0 : childSlot(m, g, k, kn)
      slot[depth] = i
      number = childPage(m, g, i)
    }
  }
}

/** Where the cell of the next row starts in `mem`, until the next call of the engine. 0 at the end; see `status`. */
export function next(e: Engine, c: Cursor): u32 {
  if (c.status !== OK && c.status !== EMPTY) return 0
  if (c.changes !== e.changes![c.tree]) {
    c.status = CHANGED
    return 0
  }
  if (c.status === EMPTY) return 0
  const m = e.mem!, leaf = c.leaf
  while (true) {
    const g = fix(e, c.path![leaf])
    if (g === 0) break
    const at = c.slot![leaf]
    if (at < r16(m, g + 18)) {
      c.slot![leaf] = at + 1
      return cellAt(m, g, at)
    }
    if (!nextLeaf(e, c)) break
  }
  c.status = e.status
  return 0
}

function nextLeaf(e: Engine, c: Cursor): boolean {
  beginOperation(e)
  const m = e.mem!, path = c.path!, slot = c.slot!
  let depth = c.leaf
  while (depth > 0) {
    depth--
    let g = fix(e, path[depth])
    if (g === 0) return false
    if (slot[depth] + 1 >= r16(m, g + 18)) continue
    slot[depth] = slot[depth] + 1
    while (depth < c.leaf) {
      const number = childPage(m, g, slot[depth])
      depth++
      path[depth] = number
      slot[depth] = 0
      if (depth === c.leaf) return true
      g = fix(e, number)
      if (g === 0) return false
    }
  }
  return false
}

export function cursorStatus(c: Cursor): i32 { return c.status === EMPTY ? OK : c.status }
