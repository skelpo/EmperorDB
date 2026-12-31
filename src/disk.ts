"use native"
// The files of the system. The tests put disk.sim.ts in the place of this file.
import { alloc, free, i32, i64, join, type Thread, thread, u16, type u32, type u64, u8 } from "@perryts/native"
import { close, creat, errno, F_FULLFSYNC, fcntl, fdatasync, fsync, ftruncate, O_RDONLY, O_RDWR, open, pread, pwrite, rename } from "@perryts/native/c"

declare const __platform__: number // of Perry: 0 is macOS, 3 is Windows, 4 is Linux
/** Windows: the functions below use its own calls, since those of its C library cannot read at a place, share a file or lock one. */
export const IS_WINDOWS = __platform__ === 3
declare function lseek(fd: i32, at: i64, from: i32): i64
declare function flock(fd: i32, how: i32): i32
declare function mkdir(path: Uint8Array, mode: u32): i32
declare function access(path: Uint8Array, how: i32): i32

// Windows. A handle has 32 bits that count, so it goes as an i32 like a file of the other systems, and -1 is none here too.
declare function CreateFileW(path: Uint16Array, access: u32, share: u32, security: i64, how: u32, flags: u32, like: i64): i64
declare function CloseHandle(file: i64): i32
declare function ReadFile(file: i64, b: Uint8Array, n: u32, got: Uint8Array | null, at: Place): i32
declare function WriteFile(file: i64, b: Uint8Array, n: u32, put: Uint8Array | null, at: Place): i32
declare function FlushFileBuffers(file: i64): i32
declare function LockFileEx(file: i64, how: u32, zero: u32, bytes: u32, high: u32, at: Place): i32
declare function GetFileSizeEx(file: i64, size: BigInt64Array): i32
declare function SetFileInformationByHandle(file: i64, what: i32, value: BigInt64Array, size: u32): i32
declare function CreateDirectoryW(path: Uint16Array, security: i64): i32
declare function GetFileAttributesW(path: Uint16Array): u32
declare function MoveFileExW(from: Uint16Array, to: Uint16Array, how: u32): i32
declare function GetFullPathNameW(path: Uint16Array, room: u32, full: Uint16Array | null, name: Uint8Array | null): u32
declare function MultiByteToWideChar(code: u32, how: u32, from: Uint8Array, n: i32, to: Uint16Array, room: i32): i32
declare function GetLastError(): u32
declare function Sleep(ms: u32): void

const READ: u32 = 0x80000000, WRITE: u32 = 0x40000000, ADD: u32 = 4, DELETE: u32 = 0x10000
const EVERYONE: u32 = 7 // others may read, write and rename it meanwhile, as on the other systems
const OPEN: u32 = 3, OPEN_OR_MAKE: u32 = 4, MAKE_EMPTY: u32 = 2
const NOT_THERE: u32 = 2, NO_FOLDER: u32 = 3, REFUSED: u32 = 5, SHARED: u32 = 32, AT_END: u32 = 38
const PATIENCE: u32 = 100 // how often a call is made again, 10 ms apart, when something like a virus scanner has the file open

/** OVERLAPPED: where a call reads, writes or locks, and how many bytes it did. */
class Place {
  status: u64 = 0n
  bytes: u64 = 0n
  at: i64 = 0n
  event: u64 = 0n
}

/** A path as Windows wants it: whole, in UTF-16, and with the mark that lets it have more than 260 characters if it is long. */
function wide(path: Uint8Array): Uint16Array {
  let n: u32 = 0
  while (path[n] !== 0) n++
  const given = alloc(u16, n + 2)
  if (MultiByteToWideChar(65001, 8, path, n + 1, given, n + 1) === 0) { // no UTF-8
    given[0] = 63 // `?`, a name that no file can have
    given[1] = 0
    return given
  }
  const room = GetFullPathNameW(given, 0, null, null), full = alloc(u16, room + 1)
  const size = GetFullPathNameW(given, room, full, null)
  if (size === 0 || size >= room) {
    free(full)
    return given
  }
  free(given)
  const onServer = full[0] === 92 && full[1] === 92
  if (size < 240 || (onServer && (full[2] === 63 || full[2] === 46))) return full // a short one, or one that has a mark
  const long = alloc(u16, size + 8)
  long[0] = 92; long[1] = 92; long[2] = 63; long[3] = 92
  if (onServer) { long[4] = 85; long[5] = 78; long[6] = 67 } // \\?\UNC\server
  long.set(full.subarray(onServer ? 1 : 0, size + 1), onServer ? 7 : 4)
  free(full)
  return long
}
function openWide(path: Uint8Array, access: u32, how: u32, flags: u32): i32 {
  const p = wide(path)
  let file = CreateFileW(p, access, EVERYONE, 0n, how, flags, 0n)
  for (let again: u32 = 0; again < PATIENCE && file === -1n && GetLastError() === SHARED; again++) {
    Sleep(10)
    file = CreateFileW(p, access, EVERYONE, 0n, how, flags, 0n)
  }
  free(p)
  return Number(BigInt.asIntN(32, file))
}
function lockWide(fd: i32, shared: boolean): boolean {
  // Nobody can read what is locked here, so it is a byte far behind the end of every file.
  const place = new Place()
  place.at = 1n << 62n
  const ok = LockFileEx(BigInt(fd), shared ? 1 : 3, 0, 1, 0, place) !== 0
  free(place)
  return ok
}
function renameWide(from: Uint8Array, to: Uint8Array): boolean {
  const a = wide(from), b = wide(to)
  let ok = MoveFileExW(a, b, 9) !== 0 // in place of another, and through to the disk
  for (let again: u32 = 0; again < PATIENCE && !ok; again++) {
    const why = GetLastError()
    if (why !== SHARED && why !== REFUSED) break
    Sleep(10)
    ok = MoveFileExW(a, b, 9) !== 0
  }
  free(a)
  free(b)
  return ok
}
function existsWide(path: Uint8Array): i32 {
  const p = wide(path), is = GetFileAttributesW(p), why = is === 0xffffffff ? GetLastError() : 0
  free(p)
  return is !== 0xffffffff ? 1 : why === NOT_THERE || why === NO_FOLDER ? 0 : -1
}
function makeFolderWide(path: Uint8Array): boolean {
  const p = wide(path), ok = CreateDirectoryW(p, 0n) !== 0
  free(p)
  return ok
}
function sizeWide(fd: i32): i64 {
  const size = alloc(i64, 1), ok = GetFileSizeEx(BigInt(fd), size) !== 0, n = size[0]
  free(size)
  return ok ? n : -1n
}
function emptyWide(fd: i32): boolean {
  const size = alloc(i64, 1), ok = SetFileInformationByHandle(BigInt(fd), 6, size, 8) !== 0 // FileEndOfFileInfo
  free(size)
  return ok
}
function readWide(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): i32 {
  const place = new Place()
  let done: u32 = 0, ok = true
  while (done < n) {
    place.at = at + BigInt(done)
    if (ReadFile(BigInt(fd), b.subarray(from + done), n - done, null, place) === 0) {
      ok = GetLastError() === AT_END
      break
    }
    const got: u32 = Number(place.bytes)
    if (got === 0) break
    done += got
  }
  free(place)
  return ok ? done : -1
}
function writeWide(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): boolean {
  const place = new Place()
  let done: u32 = 0
  while (done < n) {
    place.at = at + BigInt(done)
    if (WriteFile(BigInt(fd), b.subarray(from + done), n - done, null, place) === 0) break
    const put: u32 = Number(place.bytes)
    if (put === 0) break
    done += put
  }
  free(place)
  return done === n
}
/**
 * Windows has no lock for a folder, so there a file `making` in it stands for the lock. It is open for one alone and goes away with
 * the close, also when the program is killed. 0, which is no file, says that another has it.
 */
function openMaking(folder: Uint8Array): i32 {
  let n: u32 = 0
  while (folder[n] !== 0) n++
  const path = alloc(u8, n + 8)
  path.set(folder.subarray(0, n))
  path[n] = 47; path[n + 1] = 109; path[n + 2] = 97; path[n + 3] = 107; path[n + 4] = 105; path[n + 5] = 110; path[n + 6] = 103
  const p = wide(path)
  let file: i64 = -1n, why: u32 = 0
  for (let again: u32 = 0; again < PATIENCE; again++) {
    file = CreateFileW(p, (READ | WRITE | DELETE) >>> 0, 0, 0n, OPEN_OR_MAKE, 0x04000100, 0n) // DELETE_ON_CLOSE, TEMPORARY
    if (file !== -1n) break
    why = GetLastError()
    if (why !== REFUSED) break
    Sleep(10) // REFUSED is also said of a file that is just going away
  }
  free(p)
  free(path)
  return file !== -1n ? Number(BigInt.asIntN(32, file)) : why === SHARED ? 0 : -1
}

/** Opens a file for reading and writing; -1 if that fails. A path ends with a 0 byte. */
export function diskOpen(path: Uint8Array): i32 {
  if (IS_WINDOWS) return openWide(path, (READ | WRITE) >>> 0, OPEN, 0x80)
  // O_CLOEXEC: a program that this one starts must not get the file, and with it the lock.
  return open(path, O_RDWR | (__platform__ === 0 ? 0x1000000 : 0x80000), 0)
}

export function diskOpenForReading(path: Uint8Array): i32 {
  if (IS_WINDOWS) return openWide(path, READ, OPEN, 0x80)
  return open(path, O_RDONLY | (__platform__ === 0 ? 0x1000000 : 0x80000), 0)
}

/** Opens a folder, only to lock it. */
export function diskOpenFolder(path: Uint8Array): i32 { return IS_WINDOWS ? openMaking(path) : diskOpenForReading(path) }

/** Keeps every other open of this file from getting the lock, until the close or the end of the process; a `shared` one only
 * those that want it alone. False when another has it. */
export function diskLock(fd: i32, shared: boolean): boolean {
  if (IS_WINDOWS) return fd !== 0 && lockWide(fd, shared)
  return flock(fd, shared ? 5 : 6) === 0 // LOCK_NB with LOCK_SH or LOCK_EX
}

/** Makes a file, or empties it. */
export function diskCreate(path: Uint8Array): i32 {
  if (IS_WINDOWS) return openWide(path, (READ | WRITE) >>> 0, MAKE_EMPTY, 0x80)
  const fd = creat(path, 0o644)
  if (fd < 0 || close(fd) !== 0) return -1
  return diskOpen(path)
}

/** Makes a folder. False when it was there already, and when that failed: this shows when a file is made in it. */
export function diskMakeFolder(path: Uint8Array): boolean { return IS_WINDOWS ? makeFolderWide(path) : mkdir(path, 0o755) === 0 }

/** 1 when there is a file with this name, 0 when there is none for sure, and -1 when nobody can say. */
export function diskExists(path: Uint8Array): i32 {
  if (IS_WINDOWS) return existsWide(path)
  if (access(path, 0) === 0) return 1
  const why = errno()
  return why === 2 || why === 20 ? 0 : -1 // ENOENT and ENOTDIR
}

/** Gives a file another name in its folder, at once or not at all. It lasts after a sync of the folder. */
export function diskRename(from: Uint8Array, to: Uint8Array): boolean { return IS_WINDOWS ? renameWide(from, to) : rename(from, to) === 0 }

/** Leaves nothing in a file. */
export function diskEmpty(fd: i32): boolean { return IS_WINDOWS ? emptyWide(fd) : ftruncate(fd, 0n) === 0 }

export function diskClose(fd: i32): void {
  if (!IS_WINDOWS) close(fd)
  else if (fd !== 0) CloseHandle(BigInt(fd))
}

/** The size in bytes, -1 after an error. */
export function diskSize(fd: i32): i64 { return IS_WINDOWS ? sizeWide(fd) : lseek(fd, 0n, 2) }

/** Reads up to `n` bytes to `b[from]`; fewer only at the end of the file, -1 after an error. */
export function diskRead(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): i32 {
  if (IS_WINDOWS) return readWide(fd, b, from, n, at)
  let done: u32 = 0
  while (done < n) {
    const got = pread(fd, b.subarray(from + done), BigInt(n - done), at + BigInt(done))
    if (got < 0n) return -1
    if (got === 0n) break
    done += Number(got)
  }
  return done
}

export function diskWrite(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): boolean {
  if (IS_WINDOWS) return writeWide(fd, b, from, n, at)
  let done: u32 = 0
  while (done < n) {
    const put = pwrite(fd, b.subarray(from + done), BigInt(n - done), at + BigInt(done))
    if (put <= 0n) return false
    done += Number(put)
  }
  return true
}

/** Returns when the disk has everything written to the file so far, or false. */
export function diskSync(fd: i32): boolean {
  if (IS_WINDOWS) return FlushFileBuffers(BigInt(fd)) !== 0
  // On macOS only this waits for the disk itself.
  return __platform__ === 0 ? fcntl(fd, F_FULLFSYNC, 0) !== -1 : fdatasync(fd) === 0
}

/** A sync on a thread of its own. */
export class SyncJob {
  fd: i32 = -1
  ok: boolean = false
  done: Int32Array | null = null
  thread: Thread | null = null
}
function runSync(job: SyncJob): void {
  job.ok = diskSync(job.fd)
  Atomics.store(job.done!, 0, 1)
}
/** Starts a sync. It covers what was written before; nobody may write to the file until `diskSyncEnd`. */
export function diskSyncStart(fd: i32): SyncJob {
  const job = new SyncJob()
  job.fd = fd
  job.done = alloc(i32, 1)
  job.thread = thread(runSync, job)
  return job
}
export function diskSyncIsDone(job: SyncJob): boolean { return Atomics.load(job.done!, 0) !== 0 }
/** Waits for it, and returns what `diskSync` would have. */
export function diskSyncEnd(job: SyncJob): boolean {
  join(job.thread!)
  const ok = job.ok
  free(job.done!)
  free(job)
  return ok
}

/** The same for the names of the files in a folder. */
export function diskSyncFolder(path: Uint8Array): boolean {
  if (IS_WINDOWS) {
    // Of the rights that a sync takes, this is the one that whoever could make a folder in there has: C:\ lets nobody make a file.
    const folder = openWide(path, ADD, OPEN, 0x02000000) // FILE_FLAG_BACKUP_SEMANTICS: a folder
    if (folder < 0) return false
    const safe = diskSync(folder)
    diskClose(folder)
    return safe
  }
  const fd = open(path, O_RDONLY, 0)
  if (fd < 0) return false
  // `fdatasync` may leave out what is only a new name.
  const ok = __platform__ === 0 ? fcntl(fd, F_FULLFSYNC, 0) !== -1 : fsync(fd) === 0
  return close(fd) === 0 && ok
}
