"use native"
// The files of the system. The tests put disk.sim.ts in the place of this file.
import { alloc, free, i32, type i64, join, type Thread, thread, type u32 } from "@perryts/native"
import { close, creat, errno, F_FULLFSYNC, fcntl, fdatasync, fsync, ftruncate, O_RDONLY, O_RDWR, open, pread, pwrite, rename } from "@perryts/native/c"

declare const __platform__: number // of Perry: 0 is macOS, 4 is Linux
declare function lseek(fd: i32, at: i64, from: i32): i64
declare function flock(fd: i32, how: i32): i32
declare function mkdir(path: Uint8Array, mode: u32): i32
declare function access(path: Uint8Array, how: i32): i32

/** Opens a file for reading and writing; -1 if that fails. A path ends with a 0 byte. */
export function diskOpen(path: Uint8Array): i32 {
  // O_CLOEXEC: a program that this one starts must not get the file, and with it the lock.
  return open(path, O_RDWR | (__platform__ === 0 ? 0x1000000 : 0x80000), 0)
}

export function diskOpenForReading(path: Uint8Array): i32 {
  return open(path, O_RDONLY | (__platform__ === 0 ? 0x1000000 : 0x80000), 0)
}

/** Keeps every other open of this file from getting the lock, until the close or the end of the process; a `shared` one only
 * those that want it alone. False when another has it. */
export function diskLock(fd: i32, shared: boolean): boolean { return flock(fd, shared ? 5 : 6) === 0 } // LOCK_NB with LOCK_SH or LOCK_EX

/** Makes a file, or empties it. */
export function diskCreate(path: Uint8Array): i32 {
  const fd = creat(path, 0o644)
  if (fd < 0 || close(fd) !== 0) return -1
  return diskOpen(path)
}

/** Makes a folder. False when it was there already, and when that failed: this shows when a file is made in it. */
export function diskMakeFolder(path: Uint8Array): boolean { return mkdir(path, 0o755) === 0 }

/** 1 when there is a file with this name, 0 when there is none for sure, and -1 when nobody can say. */
export function diskExists(path: Uint8Array): i32 {
  if (access(path, 0) === 0) return 1
  const why = errno()
  return why === 2 || why === 20 ? 0 : -1 // ENOENT and ENOTDIR
}

/** Gives a file another name in its folder, at once or not at all. It lasts after a sync of the folder. */
export function diskRename(from: Uint8Array, to: Uint8Array): boolean { return rename(from, to) === 0 }

/** Leaves nothing in a file. */
export function diskEmpty(fd: i32): boolean { return ftruncate(fd, 0n) === 0 }

export function diskClose(fd: i32): void { close(fd) }

/** The size in bytes, -1 after an error. */
export function diskSize(fd: i32): i64 { return lseek(fd, 0n, 2) }

/** Reads up to `n` bytes to `b[from]`; fewer only at the end of the file, -1 after an error. */
export function diskRead(fd: i32, b: Uint8Array, from: u32, n: u32, at: i64): i32 {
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
  const fd = open(path, O_RDONLY, 0)
  if (fd < 0) return false
  // `fdatasync` may leave out what is only a new name.
  const ok = __platform__ === 0 ? fcntl(fd, F_FULLFSYNC, 0) !== -1 : fsync(fd) === 0
  return close(fd) === 0 && ok
}
