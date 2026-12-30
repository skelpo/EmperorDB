"use native"
// A table described in text, the same for every language:
//
//   id i64, slug text, title text was name, note text null, lang text = 'en', views i32 = 0;
//   unique slug; index lang, views desc; drop subtitle
//
// First the fields, the id first; then in any order the indexes, and the fields that go. `null`: it may be null. `= value`: rows that
// are there already get this one, and so does a new row that says nothing about it. `was name`: the field had this name before.
// The order of the fields does not matter. Everything is checked before anything is changed.
import { alloc, free, type i32, type i64, type u32, u8 } from "@perryts/native"
import { w32, w64 } from "./bytes.ts"
import { DROPPED, dropField, fieldNamed, fieldOf, fieldsAt, fieldSize, openTable, readDefinition, renameField, ROOM } from "./catalog.ts"
import { BAD_ARGUMENT, type Engine, OK, OTHER_TABLE } from "./engine.ts"
import { BOOL, I32, I64, TEXT } from "./row.ts"
import { Table } from "./table.ts"

const MOST = 256 // fields, and names after `drop`
const NAME = 256 // bytes for one name: its length, then up to 255
const NOTHING = 0x7fffffff

export class Description {
  text: Uint8Array | null = null
  at: u32 = 0
  names: Uint8Array | null = null // NAME bytes for each field
  olds: Uint8Array | null = null // the names after `was`
  drops: Uint8Array | null = null
  kinds: Uint8Array | null = null
  flags: Uint8Array | null = null
  values: Uint8Array | null = null // NAME bytes for each field, as for a name
  count: u32 = 0
  dropCount: u32 = 0
  indexes: Uint8Array | null = null // records of the catalog, with the numbers of the fields in the text
  indexEnd: u32 = 0
  indexCount: u32 = 0
  place: Uint8Array | null = null // field in the text -> its number in the rows
  ok: boolean = true
}

function skip(p: Description): void {
  while (p.at < p.text!.length && (p.text![p.at] === 32 || (p.text![p.at] >= 9 && p.text![p.at] <= 13))) p.at++
}
/** Takes this character, if it is the next one. */
function take(p: Description, c: u32): boolean {
  skip(p)
  if (p.at >= p.text!.length || p.text![p.at] !== c) return false
  p.at++
  return true
}
function inName(c: u32): boolean { return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c >= 128 }
/** How many bytes the next word has. */
function word(p: Description): u32 {
  skip(p)
  let end = p.at
  while (end < p.text!.length && inName(p.text![end])) end++
  return end - p.at
}
/** Takes this word, given as its letters from the lowest byte on, if it is the next one. */
function takeWord(p: Description, letters: i64, n: u32): boolean {
  if (word(p) !== n) return false
  for (let i: u32 = 0; i < n; i++) if (BigInt(p.text![p.at + i]) !== ((letters >> BigInt(8 * i)) & 255n)) return false
  p.at += n
  return true
}
// The words in the text, their first letter in the lowest byte
const NULL = 0x6c6c756en
const WAS = 0x736177n
const DESC = 0x63736564n
const DROP = 0x706f7264n
const INDEX = 0x7865646e69n
const UNIQUE = 0x657571696e75n
const TRUE = 0x65757274n
const FALSE = 0x65736c6166n
const T_BOOL = 0x6c6f6f62n
const T_I32 = 0x323369n
const T_I64 = 0x343669n
const T_TEXT = 0x74786574n
const T_BYTES = 0x7365747962n

function takeName(p: Description, out: Uint8Array, i: u32): boolean {
  const n = word(p), c: u32 = n === 0 ? 48 : p.text![p.at]
  if (n === 0 || n > 255 || (c >= 48 && c <= 57)) return false
  out[NAME * i] = n
  out.set(p.text!.subarray(p.at, p.at + n), NAME * i + 1)
  p.at += n
  return true
}
function sameName(a: Uint8Array, i: u32, b: Uint8Array, j: u32): boolean {
  for (let k: u32 = 0; k <= a[NAME * i]; k++) if (a[NAME * i + k] !== b[NAME * j + k]) return false
  return true
}
/** Which of the first `count` names this is; NOTHING when it is none. */
function numberOf(all: Uint8Array, count: u32, b: Uint8Array, j: u32): u32 {
  for (let i: u32 = 0; i < count; i++) if (sameName(b, j, all, i)) return i
  return NOTHING
}

function takeNumber(p: Description, out: Uint8Array, kind: u32): boolean {
  const minus = take(p, 45), n = word(p)
  if (n === 0 || n > 19) return false
  let v: i64 = 0n
  for (let i: u32 = 0; i < n; i++) {
    const c: u32 = p.text![p.at + i]
    if (c < 48 || c > 57) return false
    const digit: i64 = BigInt(c - 48)
    if (v > (0x7fffffffffffffffn - digit) / 10n) return false
    v = v * 10n + digit
  }
  p.at += n
  if (minus) v = -v
  if (kind === I32) {
    if (v < -2147483648n || v > 2147483647n) return false
    out[0] = 4
    w32(out, 1, Number(v & 0xffffffffn))
  } else {
    out[0] = 8
    w64(out, 1, BigInt.asUintN(64, v))
  }
  return true
}
/** A value after `=`: a number, true or false, or a text between ' with '' for one inside. */
function takeValue(p: Description, out: Uint8Array, kind: u32): boolean {
  if (kind === I32 || kind === I64) return takeNumber(p, out, kind)
  if (kind === BOOL) {
    out[0] = 1
    out[1] = takeWord(p, TRUE, 4) ? 1 : 0
    return out[1] === 1 || takeWord(p, FALSE, 5)
  }
  if (!take(p, 39)) return false
  let n: u32 = 0
  while (p.at < p.text!.length) {
    const c: u32 = p.text![p.at++]
    if (c === 39) {
      if (p.at >= p.text!.length || p.text![p.at] !== 39) {
        out[0] = n
        return true
      }
      p.at++
    }
    if (n === 255) return false
    out[++n] = c
  }
  return false
}

function takeField(p: Description): boolean {
  const i = p.count
  if (i === MOST || !takeName(p, p.names!, i) || numberOf(p.names!, i, p.names!, i) !== NOTHING) return false
  const kind = takeWord(p, T_TEXT, 4) || takeWord(p, T_BYTES, 5) ? TEXT : takeWord(p, T_I64, 3) ? I64 : takeWord(p, T_I32, 3) ? I32 : takeWord(p, T_BOOL, 4) ? BOOL : 0
  if (kind === 0 || (i === 0 && kind !== I64)) return false
  p.kinds![i] = kind
  while (true) {
    if (takeWord(p, NULL, 4)) {
      if (p.flags![i] !== 0) return false
      p.flags![i] = 1
    } else if (take(p, 61)) {
      if (p.flags![i] !== 0 || !takeValue(p, p.values!.subarray(NAME * i, NAME * i + NAME), kind)) return false
      p.flags![i] = 4
    } else if (takeWord(p, WAS, 3)) {
      if (p.olds![NAME * i] !== 0 || !takeName(p, p.olds!, i)) return false
    } else break
  }
  p.count++
  return i !== 0 || p.flags![0] === 0
}
/** The fields of an index, as in the text: the record gets their numbers. */
export function takeParts(p: Description, x: Uint8Array, at: u32): u32 {
  using name = alloc(u8, NAME)
  let n: u32 = 0
  do {
    if (n === 255 || !takeName(p, name, 0)) return 0
    const f = numberOf(p.names!, p.count, name, 0)
    if (f === NOTHING) return 0
    x[at + 2 * n] = f
    x[at + 2 * n + 1] = takeWord(p, DESC, 4) ? 1 : 0
    n++
  } while (take(p, 44))
  return n
}
function takeIndex(p: Description, unique: boolean): boolean {
  const x = p.indexes!, at = p.indexEnd
  if (p.indexCount === 32) return false
  x[at + 5] = unique ? 1 : 0
  const n = takeParts(p, x, at + 8)
  if (n === 0) return false
  x[at + 6] = n
  x[at + 7] = 1 // its name is its number: nobody sees it
  x[at + 8 + 2 * n] = 65 + p.indexCount
  p.indexEnd = at + 9 + 2 * n
  p.indexCount++
  return true
}
function takeDrops(p: Description): boolean {
  do {
    const i = p.dropCount
    if (i === MOST || !takeName(p, p.drops!, i) || numberOf(p.names!, p.count, p.drops!, i) !== NOTHING) return false
    p.dropCount++
  } while (take(p, 44))
  return true
}

/** Reads a description. If `ok` is false, `at` is where in the text it does not make sense. */
export function readDescription(text: Uint8Array): Description {
  const p = new Description()
  p.text = alloc(u8, text.length)
  p.text!.set(text)
  p.names = alloc(u8, NAME * MOST)
  p.olds = alloc(u8, NAME * MOST)
  p.drops = alloc(u8, NAME * MOST)
  p.values = alloc(u8, NAME * MOST)
  p.kinds = alloc(u8, MOST)
  p.flags = alloc(u8, MOST)
  p.place = alloc(u8, MOST)
  p.indexes = alloc(u8, 32 * (9 + 2 * 255))
  do if (!takeField(p)) return wrong(p)
  while (take(p, 44))
  while (take(p, 59)) {
    skip(p)
    if (p.at === p.text!.length) break // one at the end does no harm
    const good = takeWord(p, UNIQUE, 6) ? takeIndex(p, true) : takeWord(p, INDEX, 5) ? takeIndex(p, false) : takeWord(p, DROP, 4) && takeDrops(p)
    if (!good) return wrong(p)
  }
  skip(p)
  return p.at === p.text!.length ? p : wrong(p)
}
function wrong(p: Description): Description {
  p.ok = false
  return p
}
export function freeDescription(p: Description): void {
  free(p.text!)
  free(p.names!)
  free(p.olds!)
  free(p.drops!)
  free(p.values!)
  free(p.kinds!)
  free(p.flags!)
  free(p.place!)
  free(p.indexes!)
  free(p)
}
function nameAt(b: Uint8Array, i: u32): Uint8Array { return b.subarray(NAME * i + 1, NAME * i + 1 + b[NAME * i]) }

/** Whether every field that the table has now is in the text: under its name, under `was`, or as one that goes. */
function fits(p: Description, d: Uint8Array): boolean {
  using name = alloc(u8, NAME)
  using had = alloc(u8, MOST) // fields of the text that the table has already
  let at: u32 = fieldsAt(d)
  for (let f: u32 = 0; f < (d[2] | (d[3] << 8)); f++, at += fieldSize(d, at)) {
    if (d[at + 1] === DROPPED) continue
    name.fill(0)
    name.set(d.subarray(at + 2, at + 3 + d[at + 2]))
    let i = numberOf(p.names!, p.count, name, 0)
    if (i === NOTHING) i = numberOf(p.olds!, p.count, name, 0)
    if (i === NOTHING) {
      if (f === 0 || numberOf(p.drops!, p.dropCount, name, 0) === NOTHING) return false
      continue
    }
    if (had[i] === 1 || (i === 0) !== (f === 0) || p.kinds![i] !== d[at] || (p.flags![i] === 1) !== (d[at + 1] === 1)) return false
    had[i] = 1
  }
  for (let i: u32 = 0; i < p.count; i++) if (had[i] === 0 && p.flags![i] === 0) return false // new, required, without a value
  return true
}

function refused(status: i32): Table {
  const t = new Table()
  t.status = status
  return t
}
/**
 * Opens the table that a text describes, as `openTable` does, after its fields have got the new names and those that go are gone.
 * `place` has the number in the rows for each field of the text then. OTHER_TABLE: it does not fit, and nothing has changed.
 */
export function openDescribed(e: Engine, name: Uint8Array, p: Description): Table {
  if (e.status !== OK) return refused(e.status)
  if (!p.ok || e.inside || name.length === 0 || name.length > 255) return refused(BAD_ARGUMENT)
  using key = alloc(u8, name.length + 1)
  using d = alloc(u8, ROOM)
  using order = alloc(u8, MOST) // position for `openTable` -> field in the text
  using turn = alloc(u8, MOST) // and back
  using fields = alloc(u8, MOST * (4 + 2 * NAME))
  key[0] = 1
  key.set(name, 1)
  let size = readDefinition(e, key, d), n: u32 = 0
  if (e.status !== OK) return refused(e.status)
  using placed = alloc(u8, MOST)
  if (size !== 0) {
    if (!fits(p, d)) return refused(OTHER_TABLE)
    for (let i: u32 = 0; i < p.dropCount; i++) if (fieldNamed(d, nameAt(p.drops!, i)) !== 0) {
      const status = dropField(e, name, nameAt(p.drops!, i))
      if (status !== OK) return refused(status)
    }
    for (let i: u32 = 0; i < p.count; i++) if (p.olds![NAME * i] !== 0 && fieldNamed(d, nameAt(p.names!, i)) === 0 && fieldNamed(d, nameAt(p.olds!, i)) !== 0) {
      const status = renameField(e, name, nameAt(p.olds!, i), nameAt(p.names!, i))
      if (status !== OK) return refused(status)
    }
    size = readDefinition(e, key, d)
    if (size === 0) return refused(e.status)
    // First the fields that are there, in their order, then the new ones.
    using is = alloc(u8, NAME)
    let at: u32 = fieldsAt(d)
    for (let f: u32 = 0; f < (d[2] | (d[3] << 8)); f++, at += fieldSize(d, at)) {
      if (d[at + 1] === DROPPED) continue
      is.fill(0)
      is.set(d.subarray(at + 2, at + 3 + d[at + 2]))
      const i = numberOf(p.names!, p.count, is, 0)
      if (i === NOTHING) return refused(OTHER_TABLE)
      order[n++] = i
      placed[i] = 1
    }
  }
  for (let i: u32 = 0; i < p.count; i++) if (placed[i] === 0) order[n++] = i
  let to: u32 = 0
  for (let k: u32 = 0; k < n; k++) {
    const i: u32 = order[k], length: u32 = p.names![NAME * i]
    turn[i] = k
    fields[to] = p.kinds![i]
    fields[to + 1] = p.flags![i]
    fields.set(p.names!.subarray(NAME * i, NAME * i + 1 + length), to + 2)
    to += 3 + length
    if (p.flags![i] !== 4) continue
    const v: u32 = p.values![NAME * i]
    fields.set(p.values!.subarray(NAME * i, NAME * i + 1 + v), to)
    to += 1 + v
  }
  using indexes = alloc(u8, p.indexEnd + 1)
  indexes.set(p.indexes!.subarray(0, p.indexEnd))
  for (let i: u32 = 0, x: u32 = 0; i < p.indexCount; i++, x += 9 + 2 * indexes[x + 6]) {
    for (let j: u32 = 0; j < indexes[x + 6]; j++) indexes[x + 8 + 2 * j] = turn[indexes[x + 8 + 2 * j]]
  }
  const t = openTable(e, name, fields.subarray(0, to), n, indexes.subarray(0, p.indexEnd), p.indexCount)
  if (t.status === OK) for (let i: u32 = 0; i < p.count; i++) p.place![i] = fieldOf(t, turn[i])
  return t
}
