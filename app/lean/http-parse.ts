"use native"
// HTTP/1.1 requests from bytes. Strict where a proxy in front could read a request in another way than we do: a request that
// is not clearly one thing is refused. No function of the system is used here, so this file also runs in Node.js.
import { alloc, type u32, u32 as U32, u8 } from "@perryts/native"

export const MORE = 0, WHOLE = 1 // anything larger is the status of the refusal
const BAD = 400, TOO_LARGE = 413, EXPECTATION = 417, MANY_HEADERS = 431, NOT_KNOWN = 501, VERSION = 505
export const MOST_HEAD = 16384 // bytes, as in Node.js
const MOST_LINES = 100, MOST_CHUNK_LINE = 256, MOST_TRAILER = 4096
const CR = 13, LF = 10, SPACE = 32, TAB = 9
const TOKEN = 1, VALUE = 2, TARGET = 4

/** What a request says. All places are in the buffer it was read from. */
export class Head {
  words: Uint8Array | null = null // the names that matter, see `WORDS` in words.ts
  starts: Uint32Array | null = null
  kinds: Uint8Array | null = null // for each byte: where it may be
  method: u32 = 0
  methodEnd: u32 = 0
  path: u32 = 0
  pathEnd: u32 = 0
  query: u32 = 0
  queryEnd: u32 = 0
  lines: u32 = 0 // where the header lines start
  end: u32 = 0 // and where the body does
  length: u32 = 0
  chunked: boolean = false
  keep: boolean = false
  old: boolean = false // HTTP/1.0
  expects: boolean = false // the client waits for "100 Continue" before it sends the body
}
/** Takes a body in chunks apart, and moves its bytes together. */
export class Chunks {
  at: u32 = 0 // read up to here
  to: u32 = 0 // the body ends here so far
  left: u32 = 0 // of the chunk
  part: u32 = 0
  trailer: u32 = 0
}

/** The tables are copied: regular memory is gone when only a native file still has it. */
export function newHead(words: Uint8Array, starts: Uint32Array): Head {
  const h = new Head()
  h.words = alloc(u8, words.length)
  h.words!.set(words)
  h.starts = alloc(U32, starts.length)
  h.starts!.set(starts)
  h.kinds = alloc(u8, 256)
  const k = h.kinds!
  for (let c: u32 = 0; c < 256; c++) {
    let x: u32 = 0
    if ((c >= 32 && c !== 127) || c === TAB) x = VALUE
    if (c > 32 && c < 127) x = x | TARGET
    // letters, digits and !#$%&'*+-.^_`|~
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 94 && c <= 122) || c === 33 || (c >= 35 && c <= 39) || c === 42 || c === 43 || c === 45 || c === 46 || c === 124 || c === 126) x = x | TOKEN
    k[c] = x
  }
  return h
}

/** Another one with the same tables. */
export function headLike(h: Head): Head {
  const x = new Head()
  x.words = h.words
  x.starts = h.starts
  x.kinds = h.kinds
  return x
}

/** Where the head that starts at `from` ends, 0 when its end is not there. The bytes before `seen` have been looked at. */
export function headEnd(b: Uint8Array, from: u32, seen: u32, n: u32): u32 {
  for (let i: u32 = seen > from + 3 ? seen : from + 3; i < n; i++) {
    if (b[i] === LF && b[i - 1] === CR && b[i - 2] === LF && b[i - 3] === CR) return i + 1
  }
  return 0
}

function lower(c: u32): u32 { return c >= 65 && c <= 90 ? c + 32 : c }
/** Whether the bytes are word `w`, in any case. */
export function isWord(h: Head, b: Uint8Array, at: u32, end: u32, w: u32): boolean {
  const s = h.starts![w], words = h.words!, n: u32 = end - at
  if (h.starts![w + 1] - s !== n) return false
  for (let i: u32 = 0; i < n; i++) if (lower(b[at + i]) !== words[s + i]) return false
  return true
}

/** Reads the head in `b[at..end]`, which `headEnd` has found. */
export function readHead(h: Head, b: Uint8Array, at: u32, end: u32): u32 {
  const k = h.kinds!
  let i = at
  h.method = i
  while ((k[b[i]] & TOKEN) !== 0) i++
  if (i === at || b[i] !== SPACE) return BAD
  h.methodEnd = i
  i++
  const target = i
  h.pathEnd = 0
  while ((k[b[i]] & TARGET) !== 0) {
    if (b[i] === 63 && h.pathEnd === 0) h.pathEnd = i
    if (b[i] === 35) return BAD // a fragment stays with the client
    i++
  }
  if (i === target || b[i] !== SPACE) return BAD
  h.path = target
  h.queryEnd = i
  if (h.pathEnd === 0) {
    h.pathEnd = i
    h.query = i
  } else h.query = h.pathEnd + 1
  if (b[target] !== 47) {
    const s = absolute(h, b, target, i)
    if (s !== WHOLE) return s
  }
  // HTTP/1.x
  i++
  if (end - i < 10 || !isWord(h, b, i, i + 5, 0) || b[i] !== 72 || b[i + 1] !== 84 || b[i + 2] !== 84 || b[i + 3] !== 80 || b[i + 6] !== 46 || b[i + 8] !== CR || b[i + 9] !== LF) return BAD
  if (b[i + 5] !== 49) return b[i + 5] >= 48 && b[i + 5] <= 57 ? VERSION : BAD
  const minor: u32 = b[i + 7]
  if (minor !== 48 && minor !== 49) return minor > 49 && minor <= 57 ? VERSION : BAD
  h.keep = minor === 49
  h.old = minor === 48
  h.chunked = false
  h.expects = false
  h.length = 0
  i += 10
  h.lines = i
  h.end = end
  let count: u32 = 0, hosts: u32 = 0, lengths: u32 = 0, close = false, stay = false
  while (b[i] !== CR) {
    if (++count > MOST_LINES) return MANY_HEADERS
    const name = i
    while ((k[b[i]] & TOKEN) !== 0) i++
    if (i === name || b[i] !== 58) return BAD
    const size: u32 = i - name
    i++
    while (b[i] === SPACE || b[i] === TAB) i++
    const value = i
    while ((k[b[i]] & VALUE) !== 0) i++
    if (b[i] !== CR || b[i + 1] !== LF) return BAD
    let last = i
    while (last > value && (b[last - 1] === SPACE || b[last - 1] === TAB)) last--
    i += 2
    if (size === 4) {
      if (isWord(h, b, name, name + size, 1) && ++hosts > 1) return BAD
    } else if (size === 10) {
      if (isWord(h, b, name, name + size, 2)) {
        // a list
        let p = value
        while (p < last) {
          let q = p
          while (q < last && b[q] !== 44) q++
          let e = q
          while (p < e && (b[p] === SPACE || b[p] === TAB)) p++
          while (e > p && (b[e - 1] === SPACE || b[e - 1] === TAB)) e--
          if (isWord(h, b, p, e, 3)) close = true
          else if (isWord(h, b, p, e, 4)) stay = true
          p = q + 1
        }
      }
    } else if (size === 14) {
      if (isWord(h, b, name, name + size, 5)) {
        if (++lengths > 1 || value === last) return BAD
        for (let p = value; p < last; p++) if (b[p] < 48 || b[p] > 57) return BAD
        if (last - value > 9) return TOO_LARGE
        let x: u32 = 0
        for (let p = value; p < last; p++) x = x * 10 + (b[p] - 48)
        h.length = x
      }
    } else if (size === 17) {
      if (isWord(h, b, name, name + size, 6)) {
        if (h.chunked || minor === 48) return BAD
        if (b[i - 3] === TAB) return BAD // Node.js does not take a tab here
        if (!isWord(h, b, value, last, 7)) return NOT_KNOWN
        h.chunked = true
      }
    } else if (size === 6) {
      if (isWord(h, b, name, name + size, 8)) {
        if (!isWord(h, b, value, last, 9)) return EXPECTATION
        h.expects = minor === 49
      }
    }
  }
  if (i + 2 !== end) return BAD
  if (h.chunked && lengths > 0) return BAD
  if (minor === 49 && hosts === 0) return BAD
  if (close) h.keep = false
  else if (stay) h.keep = true
  return WHOLE
}
/** `http://host/path` instead of `/path`: a server has to take it. The path is then where the host ends. */
function absolute(h: Head, b: Uint8Array, target: u32, end: u32): u32 {
  if (end - target === 1 && b[target] === 42) return WHOLE // OPTIONS *
  if (end - target < 8 || !isWord(h, b, target, target + 7, 10)) return BAD
  let i: u32 = target + 7
  while (i < end && b[i] !== 47 && b[i] !== 63) i++
  if (i === target + 7) return BAD
  h.path = i
  if (h.pathEnd < i) h.pathEnd = i
  return WHOLE
}

export function startChunks(c: Chunks, at: u32): void {
  c.at = at
  c.to = at
  c.left = 0
  c.part = 0
  c.trailer = 0
}
function hexOf(c: u32): u32 {
  if (c >= 48 && c <= 57) return c - 48
  const l = c | 32
  return l >= 97 && l <= 102 ? l - 87 : 16
}
/** Goes on with a body whose bytes are in `b` up to `n`: WHOLE when it ends at `c.to`, and the next request starts at `c.at`. */
export function readChunks(h: Head, c: Chunks, b: Uint8Array, n: u32, start: u32, most: u32): u32 {
  while (true) {
    if (c.part === 1) { // bytes of a chunk
      const k: u32 = n - c.at < c.left ? n - c.at : c.left
      if (k > 0 && c.to !== c.at) b.copyWithin(c.to, c.at, c.at + k)
      c.to += k
      c.at += k
      c.left -= k
      if (c.left > 0) return MORE
      c.part = 2
    }
    if (c.part === 2) {
      if (n - c.at < 2) return n - c.at === 1 && b[c.at] !== CR ? BAD : MORE
      if (b[c.at] !== CR || b[c.at + 1] !== LF) return BAD
      c.at += 2
      c.part = 0
    }
    // a line: the size of the next chunk, or one after the last chunk
    let i = c.at
    const longest: u32 = c.part === 0 ? MOST_CHUNK_LINE : MOST_TRAILER
    while (i < n && (h.kinds![b[i]] & VALUE) !== 0) i++
    if (i - c.at > longest) return c.part === 0 ? BAD : MANY_HEADERS
    if (i < n && b[i] !== CR) return BAD
    if (n - i < 2) return MORE
    if (b[i + 1] !== LF) return BAD
    if (c.part === 3) {
      const empty = i === c.at
      if (!empty) { // like a header line
        let p = c.at
        while ((h.kinds![b[p]] & TOKEN) !== 0) p++
        if (p === c.at || b[p] !== 58) return BAD
        // what says where a message ends has no place here
        if (isWord(h, b, c.at, p, 1) || isWord(h, b, c.at, p, 2) || isWord(h, b, c.at, p, 5) || isWord(h, b, c.at, p, 6)) return BAD
      }
      c.trailer += i + 2 - c.at
      if (c.trailer > MOST_TRAILER) return MANY_HEADERS
      c.at = i + 2
      if (empty) return WHOLE
      continue
    }
    let p = c.at, x: u32 = 0
    while (p < i && hexOf(b[p]) < 16) {
      if (p - c.at >= 7) return TOO_LARGE
      x = x * 16 + hexOf(b[p])
      p++
    }
    if (p === c.at || (p < i && b[p] !== 59)) return BAD
    for (; p < i; p++) { // `;name=value`; quotes are refused
      if ((h.kinds![b[p]] & TOKEN) === 0 && ((b[p] !== 59 && b[p] !== 61) || (h.kinds![b[p + 1]] & TOKEN) === 0)) return BAD
    }
    c.at = i + 2
    if (x === 0) {
      c.part = 3
      continue
    }
    if (c.to - start + x > most) return TOO_LARGE
    c.left = x
    c.part = 1
  }
}
