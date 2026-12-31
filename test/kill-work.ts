"use native"
// What a child of kill.ts does. Transaction n has 1 to 4 changes, which follow from the seed and n
// alone, so the state after any number of them can be worked out without a record of them.
import { alloc, free, type i32, type i64, u32, type u64, u8 } from "@perryts/native"
import { copyValueOut, rowCount, valueLength } from "../src/access.ts"
import { treeProblem } from "../src/check.ts"
import { Engine, NOT_FOUND, OK } from "../src/engine.ts"
import { begin, commit, del, end, put, undo } from "../src/store.ts"
import { find } from "../src/tree.ts"

declare const __platform__: number // 3 is Windows
declare function write(fd: i32, b: Uint8Array, n: i64): i64
// `write` of the C library of Windows makes two bytes of a 10.
declare function GetStdHandle(which: i32): i64
declare function WriteFile(file: i64, b: Uint8Array, n: u32, put: Uint32Array, at: Uint8Array | null): i32

const KEYS = 500 // number i is in tree i % 3
const LONGEST = 330000 // bytes of a value

function mix(seed: u32, n: u32): u32 {
  let x = (Math.imul(n, 0x9e3779b1) ^ seed) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0
  return (x ^ (x >>> 16)) >>> 0
}
function keyOf(i: u32, k: Uint8Array): u32 {
  const n: u32 = 8 + i % 40
  k.fill(5, 0, n)
  k[n - 2] = i >>> 8
  k[n - 1] = i & 255
  return n
}
function valueOf(r: u32, n: u32, v: Uint8Array): u32 {
  // Some are long. The first one of a transaction can be so long that the log does not take it, and the pages have to.
  const size: u32 = (r >>> 5 & 63) === 0 ? 4097 + (r >>> 12) % 40000 : (n & 3) === 0 && (r >>> 5 & 63) === 1 ? 262145 + (r >>> 12) % 60000 : (r >>> 12) % 400
  for (let i: u32 = 0; i < size; i++) v[i] = (n + i) & 255
  return size
}

/** How many changes transaction `n` has. Change `j` of it has the number 4 * n + j. */
function changesOf(seed: u32, n: u32): u32 { return 1 + (mix(seed, n + 0x80000000) & 3) }

/** 0 if the database has exactly the state after its last change, else the number of what is wrong. */
export function verify(e: Engine, seed: u32): i32 {
  const last = alloc(u32, KEYS), k = alloc(u8, 64), v = alloc(u8, LONGEST), row = alloc(u8, LONGEST)
  const seq: u32 = Number(e.seq)
  using rows = alloc(u32, 3)
  for (let t: u32 = 1; t <= seq; t++) for (let j: u32 = 0; j < changesOf(seed, t); j++) {
    const n: u32 = 4 * t + j, r = mix(seed, n), i: u32 = r % KEYS
    const remove = (r >>> 28) < 6 && last[i] !== 0
    if (remove) rows[i % 3] = rows[i % 3] - 1
    else if (last[i] === 0) rows[i % 3] = rows[i % 3] + 1
    last[i] = remove ? 0 : n
  }
  let wrong: i32 = treeProblem(e) !== 0 ? 1 : 0
  for (let t: u32 = 0; t < 3; t++) if (rowCount(e, t) !== BigInt(rows[t])) wrong = 2
  for (let i: u32 = 0; i < KEYS && wrong === 0; i++) {
    const kn = keyOf(i, k), at = find(e, i % 3, k, kn)
    if ((at !== 0) !== (last[i] !== 0)) wrong = 3
    if (at === 0 || wrong !== 0) continue
    const vn = valueOf(mix(seed, last[i]), last[i], v)
    if (valueLength(e, at) !== vn) wrong = 4
    else if (!copyValueOut(e, at, row)) wrong = 6
    else for (let j: u32 = 0; j < vn; j++) if (row[j] !== v[j]) wrong = 5
  }
  free(last)
  free(k)
  free(v)
  free(row)
  return wrong
}

/** Tells the parent one number: 8 bytes, the lowest first. */
export function tell(b: Uint8Array, x: u64): boolean {
  for (let i: u32 = 0; i < 8; i++) b[i] = Number((x >> BigInt(i * 8)) & 255n)
  if (__platform__ === 3) {
    using put = alloc(u32, 1)
    return WriteFile(GetStdHandle(-11), b, 8, put, null) !== 0 && put[0] === 8
  }
  return write(1, b, 8n) === 8n
}

/** Makes changes until it is killed, and tells each confirmed sequence number. Returns only after an error. */
export function writeForever(e: Engine, seed: u32): i32 {
  const k = alloc(u8, 64), v = alloc(u8, LONGEST), b = alloc(u8, 8)
  while (true) {
    const n: u32 = Number(e.seq) + 1, back = (mix(seed, n + 0x20000000) & 7) === 0
    // One in eight is made twice, and the first time taken back.
    for (let round: u32 = back ? 0 : 1; round < 2; round++) {
      let status = begin(e, BigInt(n))
      if (status !== OK) return status
      for (let j: u32 = 0; j < changesOf(seed, n); j++) {
        const c: u32 = 4 * n + j + (round === 0 ? 1000 : 0), r = mix(seed, c), i: u32 = r % KEYS, kn = keyOf(i, k)
        status = NOT_FOUND
        if ((r >>> 28) < 6) status = del(e, i % 3, k, kn, 0n)
        if (status === NOT_FOUND) status = put(e, i % 3, k, kn, v, valueOf(r, c, v), 0n)
        if (status !== OK) return status
      }
      status = round === 0 ? undo(e) : end(e)
      if (status !== OK) return status
    }
    if ((mix(seed, n + 0x40000000) & 7) === 0) {
      const status = commit(e)
      if (status !== OK) return status
      if (!tell(b, e.durable)) return -1
    }
  }
}
