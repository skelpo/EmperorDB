"use native"
// What a transaction changed, so that it can be taken back. In memory only: the
// files never have a part of a transaction. One entry is the key, the old value,
// then key length (2), value length (2), 2 * tree, + 1 if there was a row (4); read from the end.
// Of a long value only the cell is kept: its pages stay as they are until the transaction ends.
import { type i32, type u32 } from "@perryts/native"
import { r16, r32, r64, w64 } from "./bytes.ts"
import { Engine, GROUP, OK } from "./engine.ts"
import { freeOld } from "./long.ts"
import { PAGE, SIZE } from "./page.ts"
import { MAX_INLINE } from "./record.ts"
import { putCell, remove } from "./tree.ts"

const ENTRY = 8

/** Whether the old value of a key of `kn` bytes fits, however large it is. */
export function undoHasRoom(e: Engine, kn: u32): boolean { return e.undoEnd + kn + MAX_INLINE + ENTRY <= GROUP }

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
