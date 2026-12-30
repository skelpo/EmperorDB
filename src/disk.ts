"use native"
// The files of the system. The tests put disk.sim.ts in the place of this file.
import { type i32, type i64, type u32 } from "@perryts/native"
import { close, creat, F_FULLFSYNC, fcntl, fdatasync, O_RDONLY, O_RDWR, open, pread, pwrite } from "@perryts/native/c"

declare const __platform__: number // of Perry: 0 is macOS, 4 is Linux
declare function lseek(fd: i32, at: i64, from: i32): i64
declare function flock(fd: i32, how: i32): i32

/** Opens a file for reading and writing; -1 if that fails. A path ends with a 0 byte. */
export function diskOpen(path: Uint8Array): i32 {
  // O_CLOEXEC: a program that this one starts must not get the file, and with it the lock.
  return open(path, O_RDWR | (__platform__ === 0 ? 0x1000000 : 0x80000), 0)
}

/** Keeps every other open of this file from getting the lock, until the close or the end of the process. False when one has it. */
export function diskLock(fd: i32): boolean { return flock(fd, 6) === 0 } // LOCK_EX | LOCK_NB

/** Makes a file, or empties it. */
export function diskCreate(path: Uint8Array): i32 {
  const fd = creat(path, 0o644)
  if (fd < 0 || close(fd) !== 0) return -1
  return diskOpen(path)
}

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

/** The same for the names of the files in a folder. */
export function diskSyncFolder(path: Uint8Array): boolean {
  const fd = open(path, O_RDONLY, 0)
  if (fd < 0) return false
  const ok = diskSync(fd)
  return close(fd) === 0 && ok
}
