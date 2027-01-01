"use native"
// Conditions on the rows of a query. The engine checks them itself, so a row that does not fit costs no call from outside.
import { alloc, free, i64, type i32, u32, u8 } from "@perryts/native"
import type { Engine } from "./engine.ts"
import { BOOL, getBool, getI32, getI64, I32, isNull, isOutside, TEXT, textLength, textStart } from "./row.ts"
import { spend } from "./pool.ts"
import { copyText, type Table } from "./table.ts"

export const EQUAL = 1
export const OTHER = 2 // null is another value than any
export const LESS = 3
export const AT_MOST = 4
export const MORE_THAN = 5
export const AT_LEAST = 6
export const HAS = 7 // the text has this one in it; capital and small letters are the same
export const STARTS = 8 // or begins with it
export const IS_NULL = 9
export const NOT_NULL = 10

const PARTS = 5 // of a condition: its group, field, operation, and where its text is and how long

/** All groups must hold, and of a group at least one condition. Those of a group follow each other. */
export class Filter {
  count: u32 = 0
  parts: Uint32Array | null = null
  numbers: BigInt64Array | null = null
  texts: Uint8Array | null = null
  textEnd: u32 = 0
  text: Uint8Array | null = null // the one of the row that is looked at
}
export function newFilter(): Filter {
  const x = new Filter()
  x.parts = alloc(u32, 8 * PARTS)
  x.numbers = alloc(i64, 8)
  x.texts = alloc(u8, 256)
  x.text = alloc(u8, 4096)
  return x
}
export function freeFilter(x: Filter): void {
  free(x.parts!)
  free(x.numbers!)
  free(x.texts!)
  free(x.text!)
  free(x)
}

/** Whether a field of this kind can be asked this. */
export function canAsk(kind: u32, op: u32): boolean {
  if (op === IS_NULL || op === NOT_NULL) return true
  if (op === HAS || op === STARTS) return kind === TEXT
  return op >= EQUAL && op <= AT_LEAST
}
export function addCondition(x: Filter, group: u32, field: u32, op: u32, number: i64, text: Uint8Array): void {
  const n = x.count, size = text.length
  if (n === x.numbers!.length) {
    const parts = alloc(u32, 2 * n * PARTS), numbers = alloc(i64, 2 * n)
    parts.set(x.parts!)
    numbers.set(x.numbers!)
    free(x.parts!)
    free(x.numbers!)
    x.parts = parts
    x.numbers = numbers
  }
  if (x.textEnd + size > x.texts!.length) {
    const texts = alloc(u8, 2 * (x.textEnd + size))
    texts.set(x.texts!.subarray(0, x.textEnd))
    free(x.texts!)
    x.texts = texts
  }
  const p = x.parts!, at: u32 = PARTS * n
  p[at] = group
  p[at + 1] = field
  p[at + 2] = op
  p[at + 3] = x.textEnd
  p[at + 4] = size
  x.numbers![n] = number
  x.texts!.set(text, x.textEnd)
  if (op === HAS || op === STARTS) makeSmall(x.texts!, x.textEnd, x.textEnd + size)
  x.textEnd += size
  x.count = n + 1
}

/** Makes capital letters small: Latin, Greek and Cyrillic ones, whose small one has as many bytes. */
export function makeSmall(b: Uint8Array, from: u32, to: u32): void {
  for (let i: u32 = from; i < to; i++) {
    const x: u32 = b[i]
    if (x < 128) {
      if (x >= 65 && x <= 90) b[i] = x + 32
      continue
    }
    if (x < 0xc3 || x > 0xd3 || i + 1 >= to || (b[i + 1] & 0xc0) !== 0x80) continue
    const code: u32 = (x & 31) << 6 | (b[i + 1] & 63)
    let small = code
    if (code >= 0xc0 && code <= 0xde) small = code === 0xd7 ? code : code + 32
    else if ((code >= 0x100 && code <= 0x12f) || (code >= 0x132 && code <= 0x137) || (code >= 0x14a && code <= 0x177)) small = code | 1
    else if ((code >= 0x139 && code <= 0x148) || (code >= 0x179 && code <= 0x17e)) small = (code & 1) === 1 ? code + 1 : code
    else if (code >= 0x391 && code <= 0x3ab && code !== 0x3a2) small = code + 32
    else if (code >= 0x410 && code <= 0x42f) small = code + 32
    else if (code >= 0x400 && code <= 0x40f) small = code + 80
    else if (code >= 0x460 && code <= 0x481) small = code | 1
    i++
    if (small === code) continue
    b[i - 1] = 0xc0 | small >>> 6
    b[i] = 0x80 | small & 63
  }
}

/** Copies a text of the row in `b`, in today's layout, to `x.text`, and returns how many bytes it has. After an error it is empty. */
export function bringText(e: Engine, t: Table, x: Filter, id: i64, b: Uint8Array, f: u32): u32 {
  const l = t.layout!, n = textLength(l, b, 0, f)
  if (n > x.text!.length) {
    free(x.text!)
    x.text = alloc(u8, 2 * n)
  }
  if (n >= 256) spend(e, n >>> 5) // so many rows with short values could be looked at meanwhile
  if (isOutside(l, b, 0, f)) return copyText(e, t, id, f, x.text!) ? n : 0
  const from = textStart(l, b, 0, f)
  x.text!.set(b.subarray(from, from + n))
  return n
}

/** Whether the row in `b`, in today's layout, fits. After an error, which the engine has, it does not. */
export function passes(e: Engine, t: Table, x: Filter, id: i64, b: Uint8Array): boolean {
  const p = x.parts!, count = x.count
  let i: u32 = 0
  while (i < count) {
    const group = p[PARTS * i]
    let holds = false
    for (; i < count && p[PARTS * i] === group; i++) if (!holds) holds = one(e, t, x, i, id, b)
    if (!holds) return false
  }
  return e.status === 0
}
function one(e: Engine, t: Table, x: Filter, i: u32, id: i64, b: Uint8Array): boolean {
  const p = x.parts!, f = p[PARTS * i + 1], op = p[PARTS * i + 2], l = t.layout!, kind: u32 = t.kinds![f]
  if (isNull(b, 0, f)) return op === IS_NULL || op === OTHER
  if (op === IS_NULL || op === NOT_NULL) return op === NOT_NULL
  if (kind !== TEXT) {
    const v: i64 = kind === BOOL ? (getBool(l, b, 0, f) ? 1n : 0n) : kind === I32 ? BigInt(getI32(l, b, 0, f)) : getI64(l, b, 0, f), than = x.numbers![i]
    return holdsFor(op, v < than ? -1 : v > than ? 1 : 0)
  }
  const from = p[PARTS * i + 3], size = p[PARTS * i + 4], want = x.texts!
  if (op === EQUAL && textLength(l, b, 0, f) !== size) return false
  const n = bringText(e, t, x, id, b, f), text = x.text!
  if (op === HAS || op === STARTS) {
    if (n < size) return false
    makeSmall(text, 0, n)
    const last: u32 = op === STARTS ? 0 : n - size
    for (let at: u32 = 0; at <= last; at++) {
      let j: u32 = 0
      while (j < size && text[at + j] === want[from + j]) j++
      if (j === size) return true
    }
    return false
  }
  const both: u32 = n < size ? n : size
  let j: u32 = 0
  while (j < both && text[j] === want[from + j]) j++
  return holdsFor(op, j < both ? (text[j] < want[from + j] ? -1 : 1) : n < size ? -1 : n > size ? 1 : 0)
}
export function holdsFor(op: u32, order: i32): boolean {
  if (op === EQUAL) return order === 0
  if (op === OTHER) return order !== 0
  if (op === LESS) return order < 0
  if (op === AT_MOST) return order <= 0
  if (op === MORE_THAN) return order > 0
  return order >= 0
}
