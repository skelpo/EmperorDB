"use native"
// The work of the benchmarks and of the comparison of files; rust/src/work.rs does the same.
import { alloc, crc32c, free, type i32, type u32, type u64, u8 } from "@perryts/native"
import { r16, w16, w64 } from "./bytes.ts"
import { Cursor, next, seek } from "./cursor.ts"
import { Engine, NOT_FOUND, OK, TOO_LARGE } from "./engine.ts"
import { PAGE } from "./page.ts"
import { beginOperation, fix } from "./pool.ts"
import { begin, commit, del, end, put, undo } from "./store.ts"
import { find, insert, remove } from "./tree.ts"

const FACTOR = 6364136223846793005n
const STEP = 1442695040888963407n

export function rowKey(i: u64, k: Uint8Array): void {
  let h: u64 = BigInt.asUintN(64, (i ^ (i >> 31n)) * 0x9e3779b97f4a7c15n)
  h = BigInt.asUintN(64, (h ^ (h >> 29n)) * 0xbf58476d1ce4e5b9n)
  w64(k, 0, h ^ (h >> 32n))
  w64(k, 8, i)
}

/** `n` rows with keys of 16 and values of 100 bytes in random order. */
export function fillRows(e: Engine, n: u32): i32 {
  const k = alloc(u8, 16), v = alloc(u8, 100)
  v.fill(7)
  for (let i: u32 = 0; i < n; i++) {
    rowKey(BigInt(i), k)
    e.seq++
    const status = insert(e, 0, k, 16, v, 100)
    if (status !== OK) return status
  }
  free(k)
  free(v)
  return OK
}

/** Reads `count` random rows of `n`; the sum of one byte of each. */
export function readRows(e: Engine, n: u32, count: u32, seed: u32): u32 {
  const k = alloc(u8, 16), many: u64 = BigInt(n)
  let x: u64 = BigInt(seed), sum: u32 = 0
  for (let i: u32 = 0; i < count; i++) {
    x = BigInt.asUintN(64, x * FACTOR + STEP)
    rowKey((x >> 20n) % many, k)
    const c = find(e, 0, k, 16)
    if (c === 0) return 0
    sum = (sum + e.mem![c + 20]) >>> 0
  }
  free(k)
  return sum
}

export function scanRows(e: Engine, c: Cursor): u32 {
  const m = e.mem!
  using none = alloc(u8, 1)
  seek(e, c, 0, none, 0)
  let sum: u32 = 0
  while (true) {
    const r = next(e, c)
    if (r === 0) return sum
    sum = (sum + m[r + 4 + r16(m, r)]) >>> 0
  }
}

/** `steps` changes with keys and values of many sizes, more removed than added in every second part. */
export function mixedWork(e: Engine, steps: u32, seed: u32): i32 {
  const k = alloc(u8, 1024), v = alloc(u8, 4096)
  let x: u64 = BigInt(seed)
  for (let i: u32 = 0; i < steps; i++) {
    x = BigInt.asUintN(64, x * FACTOR + STEP)
    const r: u32 = Number(x >> 33n)
    const kn: u32 = (r & 15) === 0 ? 700 + (r >>> 4) % 325 : 2 + (r >>> 4) % 60
    k.fill(5, 0, kn)
    w16(k, kn - 2, (r >>> 12) % 3000)
    const vn: u32 = (r & 0xf0000) === 0 ? 3000 + (r >>> 20) % 1097 : (r >>> 20) % 300
    const grow: u32 = (((i / 2000) >>> 0) & 1) === 0 ? 12 : 5
    e.seq++
    if (((r >>> 8) & 15) < grow) {
      v.fill(i & 255, 0, vn)
      const status = insert(e, 0, k, kn, v, vn)
      if (status !== OK) return status
    } else {
      const status = remove(e, 0, k, kn)
      if (status !== OK && status !== NOT_FOUND) return status
    }
  }
  free(k)
  free(v)
  return OK
}

/** The same on files: in three trees, with commits and with transactions, some of them taken back, and with some long values. */
export function mixedStore(e: Engine, steps: u32, seed: u32): i32 {
  const k = alloc(u8, 1024), v = alloc(u8, 70000)
  let x: u64 = BigInt(seed)
  for (let i: u32 = 0; i < steps; i++) {
    x = BigInt.asUintN(64, x * FACTOR + STEP)
    const r: u32 = Number(x >> 33n), t: u32 = (r >>> 4) % 3
    const kn: u32 = (r & 15) === 0 ? 700 + (r >>> 4) % 325 : 2 + (r >>> 4) % 60
    k.fill(5, 0, kn)
    w16(k, kn - 2, (r >>> 12) % 3000)
    const vn: u32 = (r & 0xf0000) !== 0 ? (r >>> 20) % 300 : (r >>> 20 & 3) === 0 ? 4097 + (r >>> 4) % 60000 : 3000 + (r >>> 20) % 1097
    const grow: u32 = (((i / 2000) >>> 0) & 1) === 0 ? 12 : 5
    if (((r >>> 8) & 15) < grow) {
      v.fill(i & 255, 0, vn)
      const status = put(e, t, k, kn, v, vn, BigInt(i))
      if (status !== OK && status !== TOO_LARGE) return status
    } else {
      const status = del(e, t, k, kn, BigInt(i))
      if (status !== OK && status !== NOT_FOUND && status !== TOO_LARGE) return status
    }
    // One in 16 steps starts a transaction; it ends or is taken back after about 8 steps.
    const turn = (r >>> 15) & 15
    if (e.inside ? turn < 2 : turn === 2) {
      const status = !e.inside ? begin(e, BigInt(i)) : turn === 0 ? undo(e) : end(e)
      if (status !== OK && status !== TOO_LARGE) return status
    }
    if (!e.inside && (r >>> 26 === 0 || (i & 31) === 31)) {
      const status = commit(e)
      if (status !== OK) return status
    }
  }
  free(k)
  free(v)
  const status = e.inside ? end(e) : OK
  return status === TOO_LARGE ? OK : status
}

/** Puts the rows `first` to `first + n`, with a commit after `group` of them. */
export function writeRows(e: Engine, first: u32, n: u32, group: u32): i32 {
  const k = alloc(u8, 16), v = alloc(u8, 100)
  v.fill(7)
  let left = group
  for (let i: u32 = first; i < first + n; i++) {
    rowKey(BigInt(i), k)
    const status = put(e, 0, k, 16, v, 100, BigInt(i))
    if (status !== OK) return status
    if (--left === 0) {
      const status = commit(e)
      if (status !== OK) return status
      left = group
    }
  }
  free(k)
  free(v)
  return commit(e)
}

/** One number for all bytes of all pages but their checksums, which are only right in the files. */
export function digest(e: Engine): u32 {
  let crc: u32 = 0
  for (let p: u32 = 1; p < e.pages; p++) {
    beginOperation(e)
    const g = fix(e, p)
    if (g === 0) return 0
    crc = crc32c(crc, e.mem!, g + 4, g + PAGE)
  }
  return crc
}
