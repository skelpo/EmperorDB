"use native"
// A disk in memory that can lose its power. It takes the place of src/disk.ts.
//
// A write is certain to last only after a sync of its file. When the power goes,
// each 512-byte sector of each write since then is kept or lost on its own, in any
// order, and sometimes torn at any byte. Rarely a write that was under way ruins the whole 4 KB
// blocks it touches. A new name lasts after a sync of the folder, and a new folder after one of the folder it is in.
import { alloc, free, i32, type i64, u32, u8 } from "@perryts/native"

const ROOM = 12 << 20 // bytes a file can have
const LARGE_ROOM = 40 << 20 // and `pages`, `journal` and `pages-new` of the first folder
const HEAP = 48 << 20 // bytes of writes that no sync has covered
const SECTOR = 512
const BLOCK = 4096
const MOST_WRITES = 1 << 14
const DONE = 99

class File {
  now: Uint8Array | null = null // what a read gives
  safe: Uint8Array | null = null // what the disk has for sure
  size: u32 = 0
  safeSize: u32 = 0
  exists: boolean = false
  named: boolean = false // the name lasts
  emptied: boolean = false // since the last sync
  lock: i32 = 0 // who has it open and locked
  readers: Int32Array | null = null // who has it locked together with others
  renamed: boolean = false // it has this name since the last sync of the folder
}
class Disk {
  f0: File | null = null
  f1: File | null = null
  f2: File | null = null
  f3: File | null = null
  f4: File | null = null // and those of a second folder, whose name begins with b
  f5: File | null = null
  f6: File | null = null
  f7: File | null = null
  f8: File | null = null // `pages-new` of the first folder
  f9: File | null = null // and of the second one
  f10: File | null = null // the folders themselves
  f11: File | null = null
  heap: Uint8Array | null = null // the bytes of the writes
  heapEnd: u32 = 0
  file: Uint32Array | null = null // of each write; DONE when a sync has covered it
  at: Uint32Array | null = null
  length: Uint32Array | null = null
  from: Uint32Array | null = null // in `heap`
  writes: u32 = 0
  calls: u32 = 0
  cutAt: u32 = 0 // the call at which the power goes; 0 is never
  failAt: u32 = 0 // the call that fails
  opened: i32 = 0 // a file opened again has another number: 16 for each time, and its own
  reads: u32 = 0
  readFailsAt: u32 = 0
  full: boolean = false // files can grow by `left` bytes
  left: u32 = 0
  off: boolean = false
  random: u32 = 1
}
let disk: Disk | null = null

function theFile(i: u32): File { return i === 0 ? disk!.f0! : i === 1 ? disk!.f1! : i === 2 ? disk!.f2! : i === 3 ? disk!.f3! : i === 4 ? disk!.f4! : i === 5 ? disk!.f5! : i === 6 ? disk!.f6! : i === 7 ? disk!.f7! : i === 8 ? disk!.f8! : i === 9 ? disk!.f9! : i === 10 ? disk!.f10! : disk!.f11! }
const FILES = 10
const ALL = 12 // with the folders
function newFile(room: u32): File {
  const f = new File()
  f.now = alloc(u8, room)
  f.safe = alloc(u8, room)
  f.readers = alloc(i32, 4)
  return f
}
function random(n: u32): u32 {
  const d = disk!
  let x = d.random
  x = (x ^ (x << 13)) >>> 0
  x = (x ^ (x >>> 17)) >>> 0
  x = (x ^ (x << 5)) >>> 0
  d.random = x
  return x % n
}

/** As in disk.ts. */
export function diskMakeFolder(path: Uint8Array): boolean {
  const f = theFile(fileOf(path))
  if (f.exists || called() !== 0) return false
  f.exists = true
  f.named = false
  return true
}
/** The folders are not there yet. */
export function simNoFolders(): void {
  for (let i: u32 = FILES; i < ALL; i++) {
    theFile(i).exists = false
    theFile(i).named = false
  }
}

/** An empty disk. */
export function simReset(seed: u32): void {
  if (disk === null) {
    const d = new Disk()
    d.f0 = newFile(LARGE_ROOM)
    d.f1 = newFile(LARGE_ROOM)
    d.f2 = newFile(ROOM)
    d.f3 = newFile(ROOM)
    d.f4 = newFile(ROOM)
    d.f5 = newFile(ROOM)
    d.f6 = newFile(ROOM)
    d.f7 = newFile(ROOM)
    d.f8 = newFile(LARGE_ROOM)
    d.f9 = newFile(ROOM)
    d.f10 = newFile(1)
    d.f11 = newFile(1)
    d.heap = alloc(u8, HEAP)
    d.file = alloc(u32, MOST_WRITES)
    d.at = alloc(u32, MOST_WRITES)
    d.length = alloc(u32, MOST_WRITES)
    d.from = alloc(u32, MOST_WRITES)
    disk = d
  }
  const d = disk!
  for (let i: u32 = 0; i < ALL; i++) {
    const f = theFile(i)
    f.size = 0
    f.safeSize = 0
    f.exists = i >= FILES
    f.named = i >= FILES
    f.emptied = false
    f.renamed = false
    f.lock = 0
    f.readers!.fill(0)
  }
  d.writes = 0
  d.heapEnd = 0
  d.readFailsAt = 0
  d.full = false
  d.calls = 0
  d.cutAt = 0
  d.failAt = 0
  d.off = false
  d.random = (Math.imul(seed, 0x9e3779b1) | 1) >>> 0
}
/** Counts calls from 0 again: the power goes at call `cut`, and call `fail` fails. 0 is never. */
export function simPlan(cut: u32, fail: u32): void {
  disk!.calls = 0
  disk!.cutAt = cut
  disk!.failAt = fail
}
/** Counts reads from 0 again: read `fail` fails; 0 is never. */
export function simPlanReads(fail: u32): void {
  disk!.reads = 0
  disk!.readFailsAt = fail
}
/** The files together can grow by `left` bytes more, until `simRoom`. */
export function simFull(left: u32): void {
  disk!.full = true
  disk!.left = left
}
export function simRoom(): void { disk!.full = false }
export function simCalls(): u32 { return disk!.calls }
let bytes: u32 = 0
/** How many bytes were written since the last call of this. */
export function simBytes(): u32 {
  const n = bytes
  bytes = 0
  return n
}
/** For tests of damage: changes one byte of a file for good. */
export function simDamage(file: u32, at: u32, mask: u32): void {
  const f = theFile(file)
  f.now![at] = f.now![at] ^ mask
  f.safe![at] = f.safe![at] ^ mask
}
/** A file that somebody has removed for good. */
export function simForget(file: u32): void {
  const f = theFile(file), d = disk!
  f.exists = false
  f.named = false
  f.emptied = false
  f.renamed = false
  f.size = 0
  f.safeSize = 0
  for (let w: u32 = 0; w < d.writes; w++) if (d.file![w] === file) d.file![w] = DONE
}
export function simExists(file: u32): boolean { return theFile(file).exists }
export function simSize(file: u32): u32 { return theFile(file).size }
export function simByte(file: u32, at: u32): u32 { return theFile(file).now![at] }

function store(b: Uint8Array, size: u32, from: Uint8Array, start: u32, n: u32, at: u32): u32 {
  if (at > size) b.fill(0, size, at)
  b.set(from.subarray(start, start + n), at)
  return at + n > size ? at + n : size
}

/** The power is back. What no sync covered is there in part. */
export function simCrash(): void {
  const d = disk!, heap = d.heap!, writes = d.writes
  // How much is kept differs from crash to crash: nothing, most, or anything in between.
  const mood = random(4), keep: u32 = mood === 0 ? 0 : mood === 1 ? 15 : 1 + random(15)
  for (let i: u32 = 0; i < FILES; i++) {
    const f = theFile(i)
    if (f.emptied && random(2) === 0) f.safeSize = 0
    f.emptied = false
  }
  // Any order: swap each write with a later one.
  for (let i: u32 = 0; i < writes; i++) {
    const j: u32 = random(2) === 0 ? i : i + random(writes - i)
    swap(d.file!, i, j)
    swap(d.at!, i, j)
    swap(d.length!, i, j)
    swap(d.from!, i, j)
  }
  for (let i: u32 = 0; i < writes; i++) {
    const at = d.at![i], n = d.length![i], from = d.from![i]
    if (d.file![i] === DONE) continue
    const f = theFile(d.file![i]), safe = f.safe!
    if (random(12) === 0) { // it was under way, and its blocks are ruined
      const a: u32 = at & -BLOCK, z: u32 = (at + n + BLOCK - 1) & -BLOCK
      for (let k = a; k < z && k < f.safeSize; k++) safe[k] = random(256)
      continue
    }
    for (let k: u32 = 0; k < n; ) {
      const left: u32 = SECTOR - ((at + k) & (SECTOR - 1)), part: u32 = left < n - k ? left : n - k
      if (random(16) < keep) {
        const whole = random(16) !== 0
        f.safeSize = store(safe, f.safeSize, heap, from + k, whole ? part : random(part + 1), at + k)
      }
      k += part
    }
  }
  for (let i: u32 = 0; i < FILES; i++) {
    const f = theFile(i)
    if (!f.renamed) continue
    f.named = true // the file has one of its two names
    if (random(2) === 0) move(i, i === 0 ? 8 : 9)
    f.renamed = false
  }
  for (let i: u32 = FILES; i < ALL; i++) { // a folder that is lost takes its files with it
    const f = theFile(i), from: u32 = i === FILES ? 0 : 4
    if (f.exists && !f.named && random(2) === 0) {
      f.exists = false
      for (let j: u32 = 0; j < FILES; j++) if ((j >= from && j < from + 4) || j === i - 2) {
        theFile(j).exists = false
        theFile(j).safeSize = 0
      }
    }
    f.named = f.exists
    f.lock = 0
  }
  for (let i: u32 = 0; i < FILES; i++) {
    const f = theFile(i)
    if (f.exists && !f.named && random(2) === 0) {
      f.exists = false
      f.safeSize = 0
    }
    f.named = f.exists
    f.lock = 0
    f.readers!.fill(0)
    f.size = f.safeSize
    f.now!.set(f.safe!.subarray(0, f.size))
  }
  d.writes = 0
  d.heapEnd = 0
  d.off = false
  d.cutAt = 0
  d.failAt = 0
  d.readFailsAt = 0
}
function swap(a: Uint32Array, i: u32, j: u32): void {
  const x = a[i]
  a[i] = a[j]
  a[j] = x
}

/** Counts a call that changes the disk: 0 it works, 1 it fails, 2 there is no power. */
function called(): u32 {
  const d = disk!
  if (d.off) return 2
  d.calls++
  if (d.calls === d.cutAt) {
    d.off = true
    return 2
  }
  return d.calls === d.failAt ? 1 : 0
}

function fileOf(path: Uint8Array): u32 {
  // The last letter of pages, pages-new, journal, log-0 and log-1. A path may be longer than its name, and without a / it is a folder.
  let n: u32 = 0
  while (n < path.length && path[n] !== 0) n++
  const last = path[n - 1], second = path[0] === 98
  let slash = false
  for (let i: u32 = 0; i < n; i++) if (path[i] === 47) slash = true
  if (!slash) return second ? 11 : 10
  if (last === 119) return second ? 9 : 8
  return (second ? 4 : 0) + (last === 115 ? 0 : last === 108 ? 1 : last === 48 ? 2 : 3)
}

function newNumber(file: u32): i32 {
  disk!.opened += 16
  return disk!.opened + file
}
export function diskOpen(path: Uint8Array): i32 {
  const i = fileOf(path)
  return !disk!.off && theFile(i).exists ? newNumber(i) : -1
}
export function diskCreate(path: Uint8Array): i32 {
  const i = fileOf(path), f = theFile(i)
  if (!theFile(i === 9 || (i >= 4 && i < 8) ? 11 : 10).exists || called() !== 0) return -1
  if (f.exists) f.emptied = true
  f.exists = true
  f.size = 0
  const d = disk!
  for (let w: u32 = 0; w < d.writes; w++) if (d.file![w] === i) d.file![w] = DONE
  return newNumber(i)
}
/** Leaves nothing in a file. Whether that lasts is certain after a sync. */
export function diskEmpty(fd: i32): boolean {
  const i: u32 = fd & 15, f = theFile(i), d = disk!
  if (called() !== 0) return false
  f.emptied = true
  f.size = 0
  for (let w: u32 = 0; w < d.writes; w++) if (d.file![w] === i) d.file![w] = DONE
  return true
}
export function diskClose(fd: i32): void {
  for (let k: u32 = 0; k < ALL; k++) { // it may have another name by now
    const f = theFile(k)
    if (f.lock === fd) f.lock = 0
    for (let i: u32 = 0; i < 4; i++) if (f.readers![i] === fd) f.readers![i] = 0
  }
}
/** As `diskOpen`: that nothing is written through it is seen in `simCalls`. */
export function diskOpenForReading(path: Uint8Array): i32 { return diskOpen(path) }
export function diskOpenFolder(path: Uint8Array): i32 { return diskOpen(path) }
export const IS_WINDOWS = false // its paths are the same on every system
export function diskLock(fd: i32, shared: boolean): boolean {
  const f = theFile(fd & 15), readers = f.readers!
  if (f.lock !== 0) return false
  for (let i: u32 = 0; i < 4; i++) {
    if (readers[i] === 0 && !shared) continue
    if (!shared) return false
    if (readers[i] !== 0) continue
    readers[i] = fd
    return true
  }
  if (shared) return false
  f.lock = fd
  return true
}
export function diskSize(fd: i32): i64 { return disk!.off ? -1n : BigInt(theFile(fd & 15).size) }

export function diskRead(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): i32 {
  const d = disk!
  if (d.off) return -1
  d.reads++
  if (d.reads === d.readFailsAt) return -1
  const f = theFile(fd & 15), start: u32 = Number(at)
  if (start >= f.size) return 0
  const got: u32 = f.size - start < n ? f.size - start : n
  b.set(f.now!.subarray(start, start + got), from)
  return got
}
export function diskWrite(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): boolean {
  const how = called(), d = disk!, start: u32 = Number(at)
  bytes += n
  if (how === 2 && d.calls !== d.cutAt) return false
  // A write that fails, or that the power cut meets, may have done any part of its work.
  const f = theFile(fd & 15)
  let part: u32 = how === 1 ? random(n) : n, fits = true
  if (d.full && start + part > f.size) {
    const more: u32 = start + part - f.size
    if (more > d.left) { // what still fits is written
      fits = false
      part = more - d.left < part ? part - (more - d.left) : 0
    }
    d.left = fits ? d.left - more : 0
  }
  if (start + n > f.now!.length || d.heapEnd + n > HEAP || d.writes === MOST_WRITES) return false
  d.heap!.set(b.subarray(from, from + part), d.heapEnd)
  d.file![d.writes] = fd & 15
  d.at![d.writes] = start
  d.length![d.writes] = part
  d.from![d.writes] = d.heapEnd
  d.writes++
  d.heapEnd += part
  f.size = store(f.now!, f.size, b, from, part, start)
  return how === 0 && fits
}
export function diskSync(fd: i32): boolean {
  const how = called(), d = disk!, f = theFile(fd & 15)
  if (how === 2) return false
  let left: u32 = 0
  if (how === 0 && f.emptied) {
    f.safeSize = 0
    f.emptied = false
  }
  for (let i: u32 = 0; i < d.writes; i++) {
    if (d.file![i] === DONE) continue
    if (d.file![i] !== (fd & 15)) {
      left++
      continue
    }
    // After a sync that failed, the system forgets what it did not write.
    if (how === 0 || random(2) === 0) f.safeSize = store(f.safe!, f.safeSize, d.heap!, d.from![i], d.length![i], d.at![i])
    d.file![i] = DONE
  }
  if (left === 0) {
    d.writes = 0
    d.heapEnd = 0
  }
  return how === 0
}
/** As in disk.ts. What it covers is safe only at its end. */
export class SyncJob { fd: i32 = -1 }
let slow = false
/** Whether a sync that was started often says that it is not done yet. */
export function simSyncIsSlow(is: boolean): void { slow = is }
export function diskSyncStart(fd: i32): SyncJob {
  const job = new SyncJob()
  job.fd = fd
  return job
}
export function diskSyncIsDone(job: SyncJob): boolean { return !slow || random(3) === 0 }
export function diskSyncEnd(job: SyncJob): boolean {
  const ok = diskSync(job.fd)
  free(job)
  return ok
}
export function diskSyncFolder(path: Uint8Array): boolean {
  if (called() !== 0) return false
  if (path[0] === 46) { // the one that both are in
    for (let i: u32 = FILES; i < ALL; i++) theFile(i).named = theFile(i).exists
    return true
  }
  const first: u32 = path[0] === 98 ? 4 : 0
  if (!theFile(first === 4 ? 11 : 10).exists) return false
  for (let i: u32 = first; i < first + 4; i++) nameIsSafe(theFile(i))
  nameIsSafe(theFile(first === 4 ? 9 : 8))
  return true
}
function nameIsSafe(f: File): void {
  f.named = f.exists
  f.renamed = false
}

let unsure = false
/** Whether nobody can say if a file is there, as without the right to look. */
export function simUnsure(is: boolean): void { unsure = is }
export function diskExists(path: Uint8Array): i32 { return disk!.off || unsure ? -1 : theFile(fileOf(path)).exists ? 1 : 0 }

/** The file `from` with all its bytes, writes and locks becomes `to`. */
function move(from: u32, to: u32): void {
  const d = disk!, f = theFile(from), t = theFile(to), now = t.now, safe = t.safe
  t.now = f.now
  t.safe = f.safe
  t.size = f.size
  t.safeSize = f.safeSize
  t.emptied = f.emptied
  t.lock = f.lock
  t.exists = true
  t.named = f.named
  f.now = now
  f.safe = safe
  f.size = 0
  f.safeSize = 0
  f.emptied = false
  f.lock = 0
  f.exists = false
  f.named = false
  for (let w: u32 = 0; w < d.writes; w++) {
    if (d.file![w] === to) d.file![w] = DONE
    else if (d.file![w] === from) d.file![w] = to
  }
}
/** Only `pages-new` gets another name, `pages`. */
export function diskRename(from: Uint8Array, to: Uint8Array): boolean {
  const i = fileOf(from), k = fileOf(to)
  if (!theFile(i).exists || called() !== 0) return false
  move(i, k)
  theFile(k).renamed = true
  return true
}
