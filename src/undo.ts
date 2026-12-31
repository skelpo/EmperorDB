"use native"
// What a transaction changed, so that it can be taken back. In memory only: the
// files never have a part of a transaction. One entry is the key, the old value,
// then key length (2), value length (2), 2 * tree, + 1 if there was a row (4); read from the end.
// Of a long value only the cell is kept: its pages stay as they are until the transaction ends.
import { alloc, free, type i32, u32, u8 } from "@perryts/native"
import { r16, r32, r64, w64 } from "./bytes.ts"
import { Engine, FIRST_OLD, GROUP, OK } from "./engine.ts"
import { freeOld } from "./long.ts"
import { PAGE, SIZE } from "./page.ts"
import { MAX_INLINE } from "./record.ts"
import { putCell, remove } from "./tree.ts"

const ENTRY = 8

const MOST_UNDO = 1 << 30

/** Makes room for the old value of one more key of `kn` bytes, however large it is. False when a transaction has far too many. */
export function undoHasRoom(e: Engine, kn: u32): boolean {
  if (e.undoEnd + kn + MAX_INLINE + ENTRY > e.undo!.length) {
    if (e.undo!.length >= MOST_UNDO) return false
    const small = e.undo!, large = alloc(u8, 2 * small.length)
    large.set(small.subarray(0, e.undoEnd))
    free(small)
    e.undo = large
  }
  return true
}

/** After a large transaction its room is given back. */
export function shrinkUndo(e: Engine): void {
  if (e.undo!.length > GROUP) {
    free(e.undo!)
    e.undo = alloc(u8, GROUP)
  }
  if (e.old!.length > 4 * FIRST_OLD) {
    free(e.old!)
    e.old = alloc(u32, 4 * FIRST_OLD)
  }
}

/** Puts back what was there before the transaction, the last change first. `seq` is again the number before it. */
export function takeBack(e: Engine): i32 {
  const b = e.undo!
  e.oldCount = 0 // these come back; what goes now is what the transaction wrote
  while (e.undoEnd > 0) {
    const at: u32 = e.undoEnd - ENTRY, kn = r16(b, at), vn = r16(b, at + 2), v: u32 = at - (vn & SIZE), k: u32 = v - kn
    e.undoEnd = k
    const had = r32(b, at + 4), t = had >>> 1
    const status = (had & 1) === 1
      ? putCell(e, t, b.subarray(k, v), kn, b.subarray(v, at), vn)
      : remove(e, t, b.subarray(k, v), kn)
    if (status !== OK) return status
  }
  const freed = freeOld(e)
  if (freed !== OK) return freed
  // Pages that a split made or changed still have its number, which the next
  // transaction gets. They must not look as if they had that one already.
  const mem = e.mem!, dirty = e.dirty!
  for (let frame: u32 = 1; frame < e.taken; frame++) {
    if (dirty[frame] !== 0 && r64(mem, frame * PAGE + 8) > e.seq) w64(mem, frame * PAGE + 8, e.seq)
  }
  return OK
}
