"use native"
// The folder of a database and its four files.
import { alloc, free, type i32, type u32, u8 } from "@perryts/native"
import { r64 } from "./bytes.ts"
import { diskClose, diskCreate, diskOpen, diskOpenForReading, diskRead, diskSyncFolder } from "./disk.ts"
import { metaIsWhole, PAGE } from "./page.ts"
import { BLOCK, logHeaderIsWhole } from "./record.ts"

export const PAGES = 0
export const JOURNAL = 1
export const LOG_0 = 2
export const LOG_1 = 3

/** `folder` and the name of a file, with a 0 byte. */
function pathOf(folder: Uint8Array, file: u32): Uint8Array {
  const n = folder.length, p = alloc(u8, n + 9)
  p.set(folder)
  p[n] = 47
  if (file === PAGES) { p[n + 1] = 112; p[n + 2] = 97; p[n + 3] = 103; p[n + 4] = 101; p[n + 5] = 115 }
  else if (file === JOURNAL) { p[n + 1] = 106; p[n + 2] = 111; p[n + 3] = 117; p[n + 4] = 114; p[n + 5] = 110; p[n + 6] = 97; p[n + 7] = 108 }
  else { p[n + 1] = 108; p[n + 2] = 111; p[n + 3] = 103; p[n + 4] = 45; p[n + 5] = 46 + file } // log-0, log-1
  return p
}
export function openOld(folder: Uint8Array, file: u32, readOnly: boolean): i32 {
  const path = pathOf(folder, file), fd = readOnly ? diskOpenForReading(path) : diskOpen(path)
  free(path)
  return fd
}
export function openFile(folder: Uint8Array, file: u32, create: boolean): i32 {
  const path = pathOf(folder, file), fd = create ? diskCreate(path) : diskOpen(path)
  free(path)
  return fd
}
export function syncFolder(folder: Uint8Array): boolean {
  const path = alloc(u8, folder.length + 1)
  path.set(folder)
  const ok = diskSyncFolder(path)
  free(path)
  return ok
}

/** Whether a database is there, also a damaged one: nothing may be made over it. */
export function isUsed(folder: Uint8Array): boolean {
  using b = alloc(u8, PAGE)
  const old = openFile(folder, PAGES, false)
  if (old >= 0) {
    const whole = diskRead(old, b, 0, PAGE, 0n) === PAGE && metaIsWhole(b, 0)
    diskClose(old)
    if (whole) return true
  }
  // A crash in a checkpoint can tear the meta page; then the journal has it. Only an open writes a journal.
  const journalThere = openFile(folder, JOURNAL, false)
  if (journalThere >= 0) {
    const used = diskRead(journalThere, b, 0, PAGE, 0n) !== 0
    diskClose(journalThere)
    if (used) return true
  }
  // A close empties the journal. If the meta page is damaged after that, a log still says that there was a database:
  // `create` makes generation 1, and every open a higher one.
  for (let file: u32 = LOG_0; file <= LOG_1; file++) {
    const log = openFile(folder, file, false)
    if (log < 0) continue
    const opened = diskRead(log, b, 0, BLOCK, 0n) === BLOCK && logHeaderIsWhole(b) && r64(b, 16) > 1n
    diskClose(log)
    if (opened) return true
  }
  return false
}
