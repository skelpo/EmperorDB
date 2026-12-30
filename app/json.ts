"use native"
// The answers to reads, written as bytes straight from the pages: no strings and no objects in between.
import { alloc, i32, type i64, u32, u8 } from "@perryts/native"
import { cursorStatus, Cursor, newCursor, next, seek } from "../src/cursor.ts"
import { DAMAGED, Engine, OK } from "../src/engine.ts"
import { keyI64 } from "../src/key.ts"
import { readValue, valueSize } from "../src/long.ts"
import { getI32, getI64, isNull, isOutside, Layout, textLength, textStart } from "../src/row.ts"
import { copyRow, entryId, findEntry, startsWith, Table, textKey } from "../src/table.ts"
import { find } from "../src/tree.ts"

const QUOTE = 34, BACKSLASH = 92, SLASH = 47, COMMA = 44, OPEN = 91, CLOSE = 93, BEGIN = 123, END = 125, COLON = 58
export const NONE = 0, WRITTEN = 1, HIDDEN = 2

/** What an answer is made of. */
export class Out {
  e: Engine | null = null
  content: Table | null = null
  relations: Table | null = null
  menus: Table | null = null
  items: Table | null = null
  b: Uint8Array | null = null
  n: u32 = 0
  full: boolean = false // it had no room; the answer has to be made again in a larger buffer
  words: Uint8Array | null = null // the fixed parts, and where each starts
  starts: Uint32Array | null = null
  types: Int32Array | null = null // for each type: id, where its pattern starts in `patterns`, where `:slug` is, where it goes on, where it ends; no pattern: -1
  patterns: Uint8Array | null = null
  row: Uint8Array | null = null // the page
  other: Uint8Array | null = null // one that it relates to
  link: Uint8Array | null = null
  key: Uint8Array | null = null
  field: Uint8Array | null = null // of the relations being written
  rows: Uint8Array | null = null // of the menu
  at: Uint32Array | null = null // and where each starts
  cursor: Cursor | null = null
  more: boolean = false // a list goes on
  lastId: i64 = 0n // of a list
  lastTime: u32 = 0 // where the time of its last page is in `b`, or 0
}

const MOST_ITEMS = 1000
const ITEM_ROOM = 1 << 20

export function newOut(e: Engine, content: Table, relations: Table, menus: Table, items: Table, words: Uint8Array, starts: Uint32Array): Out {
  const o = new Out()
  o.e = e
  o.content = content
  o.relations = relations
  o.menus = menus
  o.items = items
  o.words = alloc(u8, words.length)
  o.words!.set(words)
  o.starts = alloc(u32, starts.length)
  o.starts!.set(starts)
  o.row = alloc(u8, 4096)
  o.other = alloc(u8, 4096)
  o.link = alloc(u8, 4096)
  o.key = alloc(u8, 16)
  o.field = alloc(u8, 4096)
  o.rows = alloc(u8, ITEM_ROOM)
  o.at = alloc(u32, MOST_ITEMS)
  o.cursor = newCursor()
  return o
}
/** Both are copied: regular memory may move or be gone when only a native file still has it. */
export function setTypes(o: Out, types: Int32Array, patterns: Uint8Array): void {
  o.types = alloc(i32, types.length)
  o.types!.set(types)
  o.patterns = alloc(u8, patterns.length)
  o.patterns!.set(patterns)
}
export function startOut(o: Out, b: Uint8Array): void {
  o.b = b
  o.n = 0
  o.full = false
}
export function outEnd(o: Out): u32 { return o.n }
export function outFull(o: Out): boolean { return o.full }
export function listMore(o: Out): boolean { return o.more }
export function listLast(o: Out): i64 { return o.lastId }
export function listTime(o: Out): u32 { return o.lastTime }

function indexTree(t: Table, i: u32): u32 { return t.indexes![4 * i] }
function room(o: Out, k: u32): boolean {
  // Once something had no room, nothing after it is written: `time` and others change bytes of what they believe is there.
  if (!o.full && k <= o.b!.length - o.n) return true
  o.full = true
  return false
}
function byte(o: Out, x: u32): void {
  if (!room(o, 1)) return
  o.b![o.n] = x
  o.n++
}
function raw(o: Out, from: Uint8Array, at: u32, n: u32): void {
  if (!room(o, n)) return
  o.b!.set(from.subarray(at, at + n), o.n)
  o.n += n
}
/** Fixed part `i`. */
export function word(o: Out, i: u32): void { raw(o, o.words!, o.starts![i], o.starts![i + 1] - o.starts![i]) }

function num(o: Out, v: i64): void {
  if (!room(o, 20)) return
  const b = o.b!
  let x = BigInt.asUintN(64, v < 0n ? -v : v), n = o.n, digits: u32 = 1
  if (v < 0n) b[n++] = 45
  for (let y = x / 10n; y > 0n; y = y / 10n) digits++
  for (let i = digits; i > 0; i--) {
    b[n + i - 1] = 48 + Number(x % 10n)
    x = x / 10n
  }
  o.n = n + digits
}

function hex(x: u32): u32 { return x < 10 ? 48 + x : 87 + x }
/** The inside of a text as JSON.stringify writes it. */
function escaped(o: Out, from: Uint8Array, at: u32, n: u32): void {
  if (!room(o, 6 * n)) return
  const b = o.b!
  let to = o.n
  for (let i: u32 = 0; i < n; i++) {
    const c = from[at + i]
    if (c >= 32 && c !== QUOTE && c !== BACKSLASH) {
      b[to++] = c
      continue
    }
    b[to] = BACKSLASH
    let short: u32 = 0
    if (c === QUOTE || c === BACKSLASH) short = c
    else if (c === 8) short = 98
    else if (c === 9) short = 116
    else if (c === 10) short = 110
    else if (c === 12) short = 102
    else if (c === 13) short = 114
    if (short !== 0) {
      b[to + 1] = short
      to += 2
      continue
    }
    b[to + 1] = 117
    b[to + 2] = 48
    b[to + 3] = 48
    b[to + 4] = hex(c >>> 4)
    b[to + 5] = hex(c & 15)
    to += 6
  }
  o.n = to
}
function quoted(o: Out, from: Uint8Array, at: u32, n: u32): void {
  byte(o, QUOTE)
  escaped(o, from, at, n)
  byte(o, QUOTE)
}
function text(o: Out, l: Layout, r: Uint8Array, f: u32): void {
  if (isNull(r, 0, f)) word(o, 0)
  else quoted(o, r, textStart(l, r, 0, f), textLength(l, r, 0, f))
}
/** `YYYY-MM-DD HH:MM:SS` as ISO time. */
function time(o: Out, l: Layout, r: Uint8Array, f: u32): void {
  if (isNull(r, 0, f)) {
    word(o, 0)
    return
  }
  const at = o.n
  quoted(o, r, textStart(l, r, 0, f), textLength(l, r, 0, f))
  if (!room(o, 1)) return
  o.b![at + 11] = 84
  o.b![o.n - 1] = 90
  byte(o, QUOTE)
}

/** A text of a row as it is stored: it is JSON that JSON.stringify gave. */
function stored(o: Out, t: Table, r: Uint8Array, f: u32): void {
  const e = o.e!, l = t.layout!, m = e.mem!
  if (!isOutside(l, r, 0, f)) {
    raw(o, r, textStart(l, r, 0, f), textLength(l, r, 0, f))
    return
  }
  const c = find(e, t.outside, o.key!, textKey(o.key!, getI64(l, r, 0, 0), f))
  if (c === 0) {
    if (e.status === OK) e.status = DAMAGED
    return
  }
  const size = valueSize(m, c)
  if (!room(o, size) || !readValue(e, c, o.b!.subarray(o.n))) return
  o.n += size
}

function urlByte(o: Out, from: u32, c: u32): void {
  if (c === SLASH && o.n > from && o.b![o.n - 1] === SLASH) return
  byte(o, c)
}
function url(o: Out, l: Layout, r: Uint8Array): void {
  const types = o.types!, id = getI32(l, r, 0, 1), p = o.patterns!
  let i: u32 = 0
  while (i < types.length && types[i] !== id) i += 5
  if (i >= types.length || types[i + 1] < 0) {
    word(o, 0)
    return
  }
  byte(o, QUOTE)
  const from = o.n, end = types[i + 4] >>> 0, slugAt = types[i + 2] >>> 0, on = types[i + 3] >>> 0
  const locale = textStart(l, r, 0, 4), ln = textLength(l, r, 0, 4)
  if (ln !== 2 || r[locale] !== 101 || r[locale + 1] !== 110) {
    byte(o, SLASH)
    for (let k: u32 = 0; k < ln; k++) urlByte(o, from, r[locale + k])
    urlByte(o, from, SLASH)
  }
  for (let k: u32 = types[i + 1] >>> 0; k < slugAt; k++) urlByte(o, from, p[k])
  if (on > slugAt) {
    const slug = textStart(l, r, 0, 3), sn = textLength(l, r, 0, 3)
    for (let k: u32 = 0; k < sn; k++) urlByte(o, from, r[slug + k])
  }
  for (let k = on; k < end; k++) urlByte(o, from, p[k])
  byte(o, QUOTE)
}

/** One page as JSON, without its last brace. */
function page(o: Out, r: Uint8Array): void {
  const t = o.content!, l = t.layout!
  word(o, 1)
  num(o, getI64(l, r, 0, 0))
  word(o, 2)
  text(o, l, r, 2)
  word(o, 3)
  text(o, l, r, 3)
  word(o, 4)
  text(o, l, r, 4)
  word(o, 5)
  num(o, getI64(l, r, 0, 5))
  word(o, 6)
  text(o, l, r, 6)
  word(o, 7)
  text(o, l, r, 7)
  word(o, 8)
  stored(o, t, r, 8)
  word(o, 9)
  stored(o, t, r, 9)
  word(o, 10)
  stored(o, t, r, 10)
  word(o, 11)
  if (isNull(r, 0, 11)) word(o, 0)
  else num(o, getI64(l, r, 0, 11))
  word(o, 12)
  o.lastTime = isNull(r, 0, 12) ? 0 : o.n + 1
  time(o, l, r, 12)
  word(o, 13)
  time(o, l, r, 13)
  word(o, 14)
  num(o, BigInt(getI32(l, r, 0, 14)))
  word(o, 15)
  num(o, BigInt(getI32(l, r, 0, 15)))
  word(o, 16)
  time(o, l, r, 16)
  word(o, 17)
  time(o, l, r, 17)
  word(o, 18)
  url(o, l, r)
}

function related(o: Out, from: i64): void {
  const e = o.e!, t = o.relations!, l = t.layout!, c = o.cursor!, k = t.key!, r = o.link!, field = o.field!, n = keyI64(k, 0, from)
  let fn: u32 = 0, any = false
  word(o, 19)
  seek(e, c, indexTree(t, 0), k, n)
  for (let at = next(e, c); at !== 0 && startsWith(e, at, k, n); at = next(e, c)) {
    if (copyRow(e, t, entryId(e, at), r) === 0 || copyRow(e, o.content!, getI64(l, r, 0, 3), o.other!) === 0) continue
    const f = textStart(l, r, 0, 2), size = textLength(l, r, 0, 2)
    let same = any && size === fn
    for (let i: u32 = 0; same && i < size; i++) if (field[i] !== r[f + i]) same = false
    if (same) byte(o, COMMA)
    else {
      if (any) {
        byte(o, CLOSE)
        byte(o, COMMA)
      }
      field.set(r.subarray(f, f + size))
      fn = size
      any = true
      quoted(o, r, f, size)
      byte(o, COLON)
      byte(o, OPEN)
    }
    page(o, o.other!)
    byte(o, END)
  }
  if (any) byte(o, CLOSE)
  byte(o, END)
}

function whole(o: Out, relations: boolean): void {
  page(o, o.row!)
  if (relations) related(o, getI64(o.content!.layout!, o.row!, 0, 0))
  byte(o, END)
}
/** `published`: the word 20. */
function isPublished(o: Out): boolean {
  const l = o.content!.layout!, r = o.row!, at = textStart(l, r, 0, 6), w = o.words!, s = o.starts![20], n = o.starts![21] - s
  if (textLength(l, r, 0, 6) !== n) return false
  for (let i: u32 = 0; i < n; i++) if (r[at + i] !== w[s + i]) return false
  return true
}

/** The answer with the page that has this key in the first index: NONE when there is none, HIDDEN when it is not published. */
export function pageAnswer(o: Out, key: Uint8Array, n: u32, relations: boolean): u32 {
  const e = o.e!, t = o.content!, at = findEntry(e, t, indexTree(t, 0), key, n)
  if (at === 0 || copyRow(e, t, entryId(e, at), o.row!) === 0) return NONE
  if (!isPublished(o)) return HIDDEN
  word(o, 21)
  whole(o, relations)
  byte(o, END)
  return WRITTEN
}

/** The answer with the page that has this id, whatever its status: NONE when there is none. */
export function pageById(o: Out, id: i64): u32 {
  if (copyRow(o.e!, o.content!, id, o.row!) === 0) return NONE
  word(o, 21)
  whole(o, false)
  byte(o, END)
  return WRITTEN
}

/** The pages of a list from its start, `{"data":[...]`; by one author when `author` is not 0. */
export function listAnswer(o: Out, key: Uint8Array, n: u32, limit: u32, author: i64, relations: boolean): void {
  const e = o.e!, t = o.content!, l = t.layout!, c = t.cursor!
  let count: u32 = 0, lastTime: u32 = 0
  o.more = false
  word(o, 21)
  byte(o, OPEN)
  seek(e, c, indexTree(t, 1), key, n)
  for (let at = next(e, c); at !== 0 && startsWith(e, at, key, n) && !o.full; at = next(e, c)) {
    if (copyRow(e, t, entryId(e, at), o.row!) === 0) {
      if (e.status === OK) e.status = DAMAGED
      return
    }
    if (author !== 0n && (isNull(o.row!, 0, 11) || getI64(l, o.row!, 0, 11) !== author)) continue
    if (count === limit) {
      o.more = true
      break
    }
    if (count > 0) byte(o, COMMA)
    count++
    page(o, o.row!)
    lastTime = o.lastTime
    o.lastId = getI64(l, o.row!, 0, 0)
    if (relations) related(o, o.lastId)
    byte(o, END)
  }
  o.lastTime = lastTime
  byte(o, CLOSE)
}

// ---- the menu
/** Where the text that starts after the quote at `at` ends. */
function textEnd(b: Uint8Array, at: u32, end: u32): u32 {
  let i: u32 = at + 1
  while (i < end && b[i] !== QUOTE) i += b[i] === BACKSLASH ? 2 : 1
  return i
}
function sameText(a: Uint8Array, at: u32, an: u32, b: Uint8Array, bn: u32): boolean {
  if (an !== bn) return false
  for (let i: u32 = 0; i < an; i++) if (a[at + i] !== b[i]) return false
  return true
}
/** The label in `locale`, else in English, of `{"de":"...",...}`: a JSON object of texts, copied as it is. */
function label(o: Out, r: Uint8Array, at: u32, n: u32, locale: Uint8Array, ln: u32): void {
  const end: u32 = at + n
  let i: u32 = at + 1, from: u32 = 0, to: u32 = 0
  while (i < end && r[i] === QUOTE) {
    const nameEnd = textEnd(r, i, end), v: u32 = nameEnd + 2, vEnd = textEnd(r, v, end), name: u32 = i + 1, size: u32 = nameEnd - name
    if (sameText(r, name, size, locale, ln)) {
      from = v + 1
      to = vEnd
      break
    }
    if (size === 2 && r[name] === 101 && r[name + 1] === 110) {
      from = v + 1
      to = vEnd
    }
    i = vEnd + 2
  }
  byte(o, QUOTE)
  raw(o, r, from, to - from)
  byte(o, QUOTE)
}
function children(o: Out, count: u32, root: boolean, parent: i64, locale: Uint8Array, ln: u32): void {
  const l = o.items!.layout!, rows = o.rows!
  let any = false
  byte(o, OPEN)
  for (let i: u32 = 0; i < count; i++) {
    const r = rows.subarray(o.at![i], o.at![i + 1]), none = isNull(r, 0, 2)
    if (none !== root || (!root && getI64(l, r, 0, 2) !== parent)) continue
    if (any) byte(o, COMMA)
    any = true
    const id = getI64(l, r, 0, 0)
    word(o, 1)
    num(o, id)
    word(o, 22)
    label(o, r, textStart(l, r, 0, 3), textLength(l, r, 0, 3), locale, ln)
    word(o, 23)
    text(o, l, r, 4)
    word(o, 24)
    if (isNull(r, 0, 5)) word(o, 0)
    else num(o, getI64(l, r, 0, 5))
    word(o, 25)
    text(o, l, r, 6)
    word(o, 26)
    num(o, BigInt(getI32(l, r, 0, 7)))
    word(o, 27)
    children(o, count, false, id, locale, ln)
    byte(o, END)
  }
  byte(o, CLOSE)
}
/** The answer with a menu: NONE when there is none, HIDDEN when it is too large for this way. */
export function menuAnswer(o: Out, key: Uint8Array, n: u32, locale: Uint8Array, ln: u32): u32 {
  const e = o.e!, t = o.menus!, l = t.layout!, items = o.items!, c = o.cursor!, k = o.key!, at = findEntry(e, t, indexTree(t, 0), key, n)
  if (at === 0 || copyRow(e, t, entryId(e, at), o.row!) === 0) return NONE
  const kn = keyI64(k, 0, getI64(l, o.row!, 0, 0)), rows = o.rows!
  let count: u32 = 0, end: u32 = 0
  seek(e, c, indexTree(items, 0), k, kn)
  for (let x = next(e, c); x !== 0 && startsWith(e, x, k, kn); x = next(e, c)) {
    if (count + 1 === MOST_ITEMS || end + 4096 > ITEM_ROOM) return HIDDEN
    o.at![count] = end
    end += copyRow(e, items, entryId(e, x), rows.subarray(end, end + 4096))
    count++
  }
  if (cursorStatus(c) !== OK) return NONE
  o.at![count] = end
  word(o, 28)
  text(o, l, o.row!, 1)
  word(o, 22)
  text(o, l, o.row!, 2)
  word(o, 29)
  children(o, count, true, 0n, locale, ln)
  byte(o, END)
  byte(o, END)
  return WRITTEN
}
