"use native"
// The folder of a database and its four files.
import { alloc, free, type i32, type u32, u8 } from "@perryts/native"
import { diskClose, diskCreate, diskExists, diskMakeFolder, diskOpen, diskOpenFolder, diskOpenForReading, diskRename, diskSyncFolder, IS_WINDOWS } from "./disk.ts"
import { DAMAGED, IO_ERROR, NOT_FOUND, OK } from "./engine.ts"

export const PAGES = 0
export const JOURNAL = 1
export const LOG_0 = 2
export const LOG_1 = 3
const PAGES_NEW = 4 // the pages of a database that is being made

/** `folder` and the name of a file, with a 0 byte. */
function pathOf(folder: Uint8Array, file: u32): Uint8Array {
  const n = folder.length, p = alloc(u8, n + 11)
  p.set(folder)
  p[n] = 47
  if (file === PAGES || file === PAGES_NEW) {
    p[n + 1] = 112; p[n + 2] = 97; p[n + 3] = 103; p[n + 4] = 101; p[n + 5] = 115
    if (file === PAGES_NEW) { p[n + 6] = 45; p[n + 7] = 110; p[n + 8] = 101; p[n + 9] = 119 }
  }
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

/** Writes the folder that a folder is in, and a 0 byte: what comes before the last name, or this one. `path` has 2 bytes more than `folder`. */
export function folderAbove(folder: Uint8Array, path: Uint8Array): void {
  let n: u32 = folder.length
  while (n > 1 && folder[n - 1] === 47) n--
  while (n > 0 && folder[n - 1] !== 47) n--
  while (n > 1 && folder[n - 1] === 47) n--
  path.set(folder.subarray(0, n))
  if (n === 0) path[n++] = 46
  path[n] = 0
}
/** Makes the folder of a database, if it is not there, and brings its name to the disk. False after an error. */
export function makeFolder(folder: Uint8Array): boolean {
  const path = alloc(u8, folder.length + 1), above = alloc(u8, folder.length + 4)
  path.set(folder)
  if (IS_WINDOWS) { // which finds the folder above in a path with `\`, `C:` or a server itself
    above.set(folder)
    above[folder.length] = 47; above[folder.length + 1] = 46; above[folder.length + 2] = 46
  } else folderAbove(folder, above)
  const made = diskMakeFolder(path), safe = diskSyncFolder(above)
  free(path)
  free(above)
  return safe || !made // whoever may not look into it can still use a folder that was there before
}
/** Opens a folder, to lock it. */
export function openFolder(folder: Uint8Array): i32 {
  const path = alloc(u8, folder.length + 1)
  path.set(folder)
  const fd = diskOpenFolder(path)
  free(path)
  return fd
}

function has(folder: Uint8Array, file: u32): i32 {
  const path = pathOf(folder, file), is = diskExists(path)
  free(path)
  return is
}
/**
 * What is in a folder. OK: a database, or what is left of a damaged one. NOT_FOUND: none, or one whose making has not ended.
 * DAMAGED: files of a database, but not its pages. IO_ERROR: nobody can say. Something may be made only where it is NOT_FOUND.
 *
 * It goes by the names alone. Whoever makes a database or a copy first makes `pages-new`, and gives it the name `pages` when
 * all four files are whole and safe. So a file `pages` that makes no sense was damaged later.
 */
export function whatIs(folder: Uint8Array): i32 {
  for (let again: u32 = 0; again < 2; again++) {
    const pages = has(folder, PAGES)
    if (pages !== 0) return pages === 1 ? OK : IO_ERROR
    const making = has(folder, PAGES_NEW)
    if (making !== 0) return making === 1 ? NOT_FOUND : IO_ERROR
    let others = false
    for (let file: u32 = JOURNAL; file <= LOG_1; file++) {
      const is = has(folder, file)
      if (is < 0) return IO_ERROR
      if (is === 1) others = true
    }
    if (!others) return NOT_FOUND
    // Perhaps the pages got their name after the first look.
  }
  return DAMAGED
}
/** Makes `pages-new`, before any other file and safely, so that whatever a crash leaves is known as not whole. */
export function beginMaking(folder: Uint8Array): i32 {
  const fd = openFile(folder, PAGES_NEW, true)
  if (fd < 0 || syncFolder(folder)) return fd
  diskClose(fd)
  return -1
}
/** All files are whole and synced: from here on this is a database. */
export function endMaking(folder: Uint8Array): boolean {
  if (!syncFolder(folder)) return false // the names of the others first
  const from = pathOf(folder, PAGES_NEW), to = pathOf(folder, PAGES), ok = diskRename(from, to)
  free(from)
  free(to)
  return ok && syncFolder(folder)
}
