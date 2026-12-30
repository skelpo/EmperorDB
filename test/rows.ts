// Rows against the file of golden.py and against random ones; keys: their bytes must sort as the values do.
import { readFileSync } from "node:fs"
import { BOOL, getBool, getI32, getI64, I32, I64, isNull, isOutside, type Layout, newLayout, newWriter, putBool, putI32, putI64, putNull, putOutside, putText, readFields, rowEnd, startRow, TEXT, textLength, textStart, upgradeRow } from "../src/row.ts"
import { idAt, keyBool, keyI32, keyI64, keyNull, keyText, keyThere, turnRound } from "../src/key.ts"
import { compare } from "../src/tree.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) }
}
let x = 4711
const random = (n: number): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) % n }
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)

{ // the reference file: all kinds, nulls, an empty text, one stored outside
  const l = newLayout(3, new Uint8Array([I64, TEXT, BOOL, TEXT, I32, TEXT, TEXT, I64, BOOL, TEXT, I32])), b = new Uint8Array(400).fill(0xee), w = newWriter(l, b)
  startRow(w, 0x0102030405060708n)
  putI64(w, 0, -2n); putText(w, 1, bytes("title"), 5); putBool(w, 2, true); putNull(w, 3); putI32(w, 4, -5); putText(w, 5, bytes(""), 0)
  putOutside(w, 6, 20000); putNull(w, 7); putBool(w, 8, false); putText(w, 9, bytes("grün"), 5); putNull(w, 10)
  const want = new Uint8Array(readFileSync("test/golden/row")), n = rowEnd(w)
  let i = 0
  while (i < n && i < want.length && b[i] === want[i]) i++
  check(n === want.length && i === n, `the row differs at byte ${i}, ${n} bytes, not ${want.length}`)
  check(b[n] === 0xee, "nothing is written behind it")
}

type Value = null | boolean | number | bigint | Uint8Array | { outside: number }
function randomText(most: number): Uint8Array { const t = new Uint8Array(random(most)); for (let i = 0; i < t.length; i++) t[i] = random(3) === 0 ? random(2) * 255 : random(256); return t }
const i64 = (): bigint => random(4) === 0 ? [0n, -1n, 1n, -(2n ** 63n), 2n ** 63n - 1n, 256n, -256n][random(7)] : BigInt.asIntN(64, (BigInt(random(0xffffffff)) << 32n) | BigInt(random(0xffffffff))) >> BigInt(random(60))
const i32 = (): number => random(4) === 0 ? [0, -1, 1, -2147483648, 2147483647, 256, -256][random(7)] : (random(0xffffffff) | 0) >> random(30)
function sameText(b: Uint8Array, at: number, n: number, t: Uint8Array): boolean {
  if (n !== t.length) return false
  for (let i = 0; i < n; i++) if (b[at + i] !== t[i]) return false
  return true
}
for (let round = 0; round < 400; round++) { // rows of any fields, at any place, read in any order
  const count = 1 + random(random(5) === 0 ? 60 : 12), kinds = new Uint8Array(count)
  for (let f = 0; f < count; f++) kinds[f] = 1 + random(4)
  const l: Layout = newLayout(round, kinds), b = new Uint8Array(20000), w = newWriter(l, b)
  for (let again = 0; again < 3; again++) { // the same buffer again: nothing of the row before may show
    const values: Value[] = []
    startRow(w, BigInt(round))
    for (let f = 0; f < count; f++) {
      const kind = kinds[f]
      if (random(4) === 0) { values.push(null); putNull(w, f) }
      else if (kind === BOOL) { const v = random(2) === 1; values.push(v); putBool(w, f, v) }
      else if (kind === I32) { const v = i32(); values.push(v); putI32(w, f, v) }
      else if (kind === I64) { const v = i64(); values.push(v); putI64(w, f, v) }
      else if (random(6) === 0) { const n = 4097 + random(200000); values.push({ outside: n }); putOutside(w, f, n) }
      else { const v = randomText(random(8) === 0 ? 300 : 20); values.push(v); putText(w, f, v, v.length) }
    }
    const n = rowEnd(w), r = random(500), m = new Uint8Array(r + n)
    m.set(b.subarray(0, n), r)
    const all = new Int32Array(3 * count + 1).fill(77) // all fields in one call; what was there before may not show
    readFields(l, m, r, all)
    for (let f = 0; f < count; f++) {
      const v = values[f], what = all[3 * f], x = all[3 * f + 1], y = all[3 * f + 2], name = `round ${round} field ${f} of all`
      if (v === null) check(what === 0 && x === 0 && y === 0, name + " null")
      else if (v instanceof Uint8Array) check(what === 1 && sameText(m, x, y, v), name + " text")
      else if (typeof v === "object") check(what === 2 && x === 0 && y === v.outside, name + " outside")
      else if (typeof v === "bigint") check(what === 1 && ((BigInt(y) << 32n) | BigInt(x >>> 0)) === v, name + " i64")
      else check(what === 1 && x === Number(v) && y === 0, name + " number")
    }
    check(all[3 * count] === 77, `round ${round}: nothing is written behind the fields`)
    for (let i = 0; i < 2 * count; i++) {
      const f = random(count), v = values[f], kind = kinds[f], name = `round ${round} field ${f}`
      check(isNull(m, r, f) === (v === null), name + " null")
      if (v === null) { if (kind === TEXT) check(textLength(l, m, r, f) === 0 && !isOutside(l, m, r, f), name + ": no text in a null"); continue }
      if (kind === BOOL) check(getBool(l, m, r, f) === v, name + " bool")
      else if (kind === I32) check(getI32(l, m, r, f) === v, name + " i32")
      else if (kind === I64) check(getI64(l, m, r, f) === v, name + " i64")
      else if (v instanceof Uint8Array) check(!isOutside(l, m, r, f) && sameText(m, textStart(l, m, r, f), textLength(l, m, r, f), v), name + " text")
      else check(isOutside(l, m, r, f) && textLength(l, m, r, f) === (v as { outside: number }).outside, name + " outside")
    }
  }
}

let grown = 0
for (let round = 0; round < 1500; round++) { // a row of an older version with fewer fields becomes, byte for byte, the row that today's version writes
  const count = 1 + random(random(5) === 0 ? 256 : 20), had = 1 + random(count), kinds = new Uint8Array(count)
  for (let f = 0; f < count; f++) kinds[f] = 1 + random(4)
  const from = newLayout(round, kinds.slice(0, had)), to = newLayout(round + 1, kinds)
  const old = new Uint8Array(9000).fill(0xee), want = new Uint8Array(9000), u = newWriter(from, old), w = newWriter(to, want)
  startRow(u, BigInt(round) << 33n); startRow(w, BigInt(round) << 33n)
  for (let f = 0; f < count; f++) {
    const kind = kinds[f], none = f >= had || random(4) === 0, v = i64(), t = randomText(random(8) === 0 ? 200 : 9), n = random(9000)
    for (const x of f < had ? [u, w] : [w]) {
      if (none) putNull(x, f)
      else if (kind === BOOL) putBool(x, f, (v & 1n) === 1n)
      else if (kind === I32) putI32(x, f, Number(BigInt.asIntN(32, v)))
      else if (kind === I64) putI64(x, f, v)
      else if (n % 6 === 0) putOutside(x, f, n)
      else putText(x, f, t, t.length)
    }
  }
  const r = random(300), n = rowEnd(u), m = new Uint8Array(r + n + 5).fill(0xdd), out = new Uint8Array(9000).fill(0xcc)
  m.set(old.subarray(0, n), r)
  const size = upgradeRow(from, to, m, r, n, out)
  let i = 0
  while (i < size && out[i] === want[i]) i++
  check(size === rowEnd(w) && i === size, `round ${round}: ${had} of ${count} fields, ${size} bytes, not ${rowEnd(w)}, the first other one is ${i}`)
  check(out[size] === 0xcc, `round ${round}: nothing is written behind the row`)
  if (count > had) grown++
}
check(grown > 800, "too few rows got fields")

// Keys. A field is a kind, whether it may be null, and whether it goes down.
const order = (a: Value, b: Value): number => {
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1 // null comes first
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
    return a.length - b.length
  }
  return a === b ? 0 : (a as number) < (b as number) ? -1 : 1
}
for (let round = 0; round < 300; round++) {
  const count = 1 + random(4), kinds: number[] = [], nulls: boolean[] = [], down: boolean[] = []
  for (let f = 0; f < count; f++) { kinds.push(1 + random(4)); nulls.push(random(2) === 0); down.push(random(3) === 0) }
  const some: { values: Value[]; key: Uint8Array; n: number }[] = []
  for (let i = 0; i < 12; i++) {
    const values: Value[] = [], key = new Uint8Array(1024)
    let at = 0
    for (let f = 0; f < count; f++) {
      const from = at, kind = kinds[f], near = i > 0 && random(2) === 0 ? some[i - 1].values[f] : undefined // often equal to the one before
      let v: Value = near !== undefined ? near : nulls[f] && random(4) === 0 ? null : kind === BOOL ? random(2) === 1 : kind === I32 ? i32() : kind === I64 ? i64() : randomText(6)
      if (v instanceof Uint8Array && random(3) === 0) { const longer = new Uint8Array(v.length + 1); longer.set(v); longer[v.length] = random(2) * random(256); v = longer } // one begins with the other
      values.push(v)
      if (nulls[f]) at = v === null ? keyNull(key, at) : keyThere(key, at)
      if (v !== null) at = kind === BOOL ? keyBool(key, at, v as boolean) : kind === I32 ? keyI32(key, at, v as number) : kind === I64 ? keyI64(key, at, v as bigint) : keyText(key, at, v as Uint8Array, (v as Uint8Array).length)
      if (down[f]) turnRound(key, from, at)
    }
    some.push({ values, key, n: at })
  }
  for (const a of some) for (const b of some) {
    let want = 0
    for (let f = 0; f < count && want === 0; f++) want = down[f] ? order(b.values[f], a.values[f]) : order(a.values[f], b.values[f])
    check(Math.sign(compare(a.key, 0, a.n, b.key, 0, b.n)) === Math.sign(want), `round ${round}: the keys do not sort as their values`)
  }
}
for (let i = 0; i < 500; i++) { const v = i64(), key = new Uint8Array(20); check(keyI64(key, 7, v) === 15 && idAt(key, 7) === v, "an id is read back: " + v) }
{ // the bytes that FORMATS.md says
  const b = new Uint8Array(64)
  let at = keyText(b, keyThere(b, 0), new Uint8Array([97, 0, 98]), 3)
  at = keyBool(b, keyI64(b, keyI32(b, at, -2), 258n), true)
  const from = at
  at = keyNull(b, at)
  turnRound(b, from, at)
  check(b.subarray(0, at).join() === "1,97,0,255,98,0,0,127,255,255,254,128,0,0,0,0,0,1,2,1,255", "a key of all kinds: " + b.subarray(0, at).join())
}
{ // the room of a key
  const b = new Uint8Array(1026).fill(9), zeros = new Uint8Array(600)
  check(keyText(b.subarray(0, 1024), 0, new Uint8Array(1022).fill(1), 1022) === 1024, "a text that just fits")
  check(keyText(b.subarray(0, 1024), 0, new Uint8Array(1023).fill(1), 1023) === 0, "a text that is too long")
  check(keyText(b.subarray(0, 1024), 0, zeros, 511) === 1024, "zeros take two bytes")
  check(keyText(b.subarray(0, 1024), 0, zeros, 512) === 0 && keyText(b.subarray(0, 1024), 1020, zeros, 3) === 0, "and may not fit")
  check(b[1024] === 9, "nothing is written behind the room")
}
console.log(`rows: ${checks} checks, ${failed} failed`)
if (failed > 0) process.exit(1)
