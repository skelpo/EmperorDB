"use native"
// A small HTTP/1.1 server on one thread: `next` gives the next whole request, `answer` sends the answer to it. No streams, no
// events and no callbacks. An answer can wait until what it tells is safe on the disk.
import { alloc, free, i32, type i64, type Structs, type u32, u32 as U32, type u64, u8 } from "@perryts/native"
import { Chunks, type Head, headEnd, headLike, MORE, MOST_HEAD, readChunks, readHead, startChunks, WHOLE } from "./http-parse.ts"
import { acceptOne, closeSocket, endWriting, give, HERE, interest, LAST, listenOn, newPoll, type Poll, READ, seconds, take, ticks, wait, watchEnd, WRITE } from "../../src/net.ts"

const MOST = 1024, MOST_BODY = 1 << 20, FIRST = 32768 // connections, bytes of a body, bytes of a new buffer
export const FRONT = 512 // room for the head before each answer
const FREE = 0, HEAD = 1, BODY = 2, ASKED = 3, HELD = 4, SENDING = 5, LEAVING = 6
const LISTENER: u64 = 0xffffffff00000001n, END: u64 = 0xffffffff00000002n
export const WAKE: u64 = 0xffffffff00000003n
const SECOND: i64 = 1000000n, IDLE: i64 = 60000000n, SLOW: i64 = 30000000n, LINGER: i64 = 2000000n
const SPARES = 64, LARGE = 1 << 20

/** Memory for one answer. */
export class Room {
  b: Uint8Array | null = null
  next: Room | null = null
}
export class Conn {
  fd: i32 = -1
  phase: u32 = 0
  generation: u32 = 0
  waits: u32 = 0 // READ, WRITE
  b: Uint8Array | null = null // what has come, up to `n`; the request at hand starts at `at`, and the one after it at `after`
  n: u32 = 0
  at: u32 = 0
  seen: u32 = 0
  after: u32 = 0
  body: u32 = 0
  bodyEnd: u32 = 0
  head: Head | null = null
  chunks: Chunks | null = null
  keep: boolean = false
  again: boolean = false // it is in the queue
  more: boolean = false // the system may have more of it, and does not say so again
  out: Room | null = null
  from: u32 = 0
  to: u32 = 0
  need: u64 = 0n // the last change that the answer tells of
  deadline: i64 = 0n
  extra: u32 = 0 // bytes thrown away while leaving
}
export class Http {
  poll: Poll | null = null
  listener: i32 = -1
  accepting: boolean = false
  conns: Structs<Conn> | null = null
  free: Uint32Array | null = null
  freeCount: u32 = 0
  events: u32 = 0
  event: u32 = 0
  queue: Uint32Array | null = null // connections that have more than the request just answered
  queueAt: u32 = 0
  queueEnd: u32 = 0
  room: Room | null = null // for the answer being made
  spare: Room | null = null
  spares: u32 = 0
  words: Uint8Array | null = null
  starts: Uint32Array | null = null
  date: Uint8Array | null = null
  small: Uint8Array | null = null
  one: Int32Array | null = null
  now: i64 = 0n
  second: i64 = 0n // when the date changes
  held: u32 = 0
  woken: boolean = false
  ended: boolean = false
}

function put(s: Http, b: Uint8Array, at: u32, w: u32): u32 {
  const from = s.starts![w], n: u32 = s.starts![w + 1] - from, words = s.words!
  for (let i: u32 = 0; i < n; i++) b[at + i] = words[from + i]
  return at + n
}
function putNumber(b: Uint8Array, at: u32, x: u32, least: u32): u32 {
  let digits: u32 = 1
  for (let y = (x / 10) >>> 0; y > 0; y = (y / 10) >>> 0) digits++
  if (digits < least) digits = least
  let v = x
  for (let i = digits; i > 0; i--) {
    b[at + i - 1] = 48 + v % 10
    v = (v / 10) >>> 0
  }
  return at + digits
}
/** `Wed, 30 Dec 2026 12:00:00 GMT`, once a second. */
function writeDate(s: Http, now: i64): void {
  const d = s.date!, w = s.words!, days: i64 = now / 86400n, time = Number(now % 86400n) >>> 0, day = Number(days) >>> 0
  // The days since 1 March of the year 0, in groups of 400 years.
  const z: u32 = day + 719468, era: u32 = (z / 146097) >>> 0, doe: u32 = z - era * 146097
  const yoe: u32 = ((doe - ((doe / 1460) >>> 0) + ((doe / 36524) >>> 0) - ((doe / 146096) >>> 0)) / 365) >>> 0
  const doy: u32 = doe - (365 * yoe + (yoe >>> 2) - ((yoe / 100) >>> 0)), mp: u32 = ((5 * doy + 2) / 153) >>> 0
  const month: u32 = mp < 10 ? mp + 2 : mp - 10, year: u32 = yoe + era * 400 + (month < 2 ? 1 : 0)
  const names: u32 = s.starts![6] + 3 * ((day + 4) % 7), months: u32 = s.starts![7] + 3 * month
  for (let i: u32 = 0; i < 3; i++) {
    d[i] = w[names + i]
    d[8 + i] = w[months + i]
  }
  d[3] = 44
  d[4] = 32
  putNumber(d, 5, doy - (((153 * mp + 2) / 5) >>> 0) + 1, 2)
  d[7] = 32
  d[11] = 32
  putNumber(d, 12, year, 4)
  d[16] = 32
  putNumber(d, 17, (time / 3600) >>> 0, 2)
  d[19] = 58
  putNumber(d, 20, ((time / 60) >>> 0) % 60, 2)
  d[22] = 58
  putNumber(d, 23, time % 60, 2)
  put(s, d, 25, 8)
}
export function newRoom(n: u32): Room {
  const r = new Room()
  r.b = alloc(u8, n)
  return r
}
function takeRoom(s: Http): Room {
  const r = s.spare
  if (r === null) return newRoom(1 << 18)
  s.spare = r.next
  s.spares--
  r.next = null
  return r
}
function giveRoom(s: Http, r: Room): void {
  if (s.spares >= SPARES || r.b!.length > LARGE) {
    free(r.b!)
    free(r)
    return
  }
  r.next = s.spare
  s.spare = r
  s.spares++
}

/** Null when the port is not free. */
export function newHttp(port: u32, words: Uint8Array, starts: Uint32Array, head: Head): Http | null {
  const listener = listenOn(port, HERE)
  if (listener < 0) return null
  const s = new Http()
  s.poll = newPoll()
  s.listener = listener
  s.words = alloc(u8, words.length)
  s.words!.set(words)
  s.starts = alloc(U32, starts.length)
  s.starts!.set(starts)
  s.date = alloc(u8, 32)
  s.small = alloc(u8, FRONT)
  s.one = alloc(i32, 1)
  s.free = alloc(U32, MOST)
  s.queue = alloc(U32, 2 * MOST) // so that a full one does not look empty
  s.room = newRoom(1 << 18)
  s.conns = alloc(Conn, MOST)
  for (let i: u32 = 0; i < MOST; i++) {
    const c = s.conns![i]
    c.fd = -1
    c.head = headLike(head)
    c.chunks = new Chunks()
    s.free![i] = MOST - 1 - i
  }
  s.freeCount = MOST
  s.now = ticks(s.poll!)
  if (!watchEnd(s.poll!, END)) return null
  s.accepting = interest(s.poll!, listener, 0, READ, LISTENER)
  tick(s)
  return s
}

function want(s: Http, i: u32, what: u32): void {
  const c = s.conns![i]
  if (c.waits === what) return
  if (interest(s.poll!, c.fd, c.waits, what, (BigInt(c.generation) << 32n) | BigInt(i))) c.waits = what
}
function drop(s: Http, i: u32): void {
  const c = s.conns![i]
  if (c.phase === FREE) return
  if (c.phase === HELD) s.held--
  closeSocket(c.fd) // and with it all interest in it
  c.fd = -1
  c.phase = FREE
  c.waits = 0
  c.generation = (c.generation + 1) & 0x7fffffff
  if (c.out !== null) {
    giveRoom(s, c.out!)
    c.out = null
  }
  if (c.b !== null && c.b!.length > FIRST) {
    free(c.b!)
    c.b = null
  }
  s.free![s.freeCount] = i
  s.freeCount++
  if (!s.accepting) s.second = 0n // others wait for this place: `rest` calls `tick` at once
}
function acceptAll(s: Http): void {
  while (s.freeCount > 0) {
    const fd = acceptOne(s.listener, s.one!)
    if (fd === -1) return
    if (fd < 0) break
    s.freeCount--
    const i = s.free![s.freeCount], c = s.conns![i]
    c.fd = fd
    c.phase = HEAD
    c.waits = 0
    if (c.b === null) c.b = alloc(u8, FIRST)
    c.n = 0
    c.at = 0
    c.seen = 0
    c.more = false
    c.extra = 0
    c.deadline = s.now + SLOW
    want(s, i, READ)
    if (c.waits === 0) drop(s, i)
  }
  // No room for more: they wait in the system until `tick` looks again.
  if (interest(s.poll!, s.listener, READ, 0, LISTENER)) s.accepting = false
}

/** Room for bytes behind `n`, so that the buffer has at least `size`. */
function grow(c: Conn, size: u32): void {
  const old = c.b!
  if (old.length >= size) return
  let k: u32 = old.length
  while (k < size) k = k * 2
  const b = alloc(u8, k)
  b.set(old.subarray(0, c.n))
  c.b = b
  free(old)
}
/** Goes on with what has come. True when the request is whole. */
function advance(s: Http, i: u32): boolean {
  const c = s.conns![i], h = c.head!
  let b = c.b!
  if (c.phase === HEAD) {
    while (c.n - c.at >= 2 && b[c.at] === 13 && b[c.at + 1] === 10) c.at += 2
    if (c.at === c.n) {
      c.at = 0
      c.n = 0
      c.seen = 0
      return false
    }
    const end = headEnd(b, c.at, c.seen > c.at ? c.seen : c.at, c.n)
    if (end === 0) {
      if (c.n - c.at > MOST_HEAD) return refuse(s, i, 20)
      if (c.seen <= c.at) c.deadline = s.now + SLOW // the first bytes of it
      c.seen = c.n
      if (c.at > 0 && c.b!.length - c.n < MOST_HEAD) {
        b.copyWithin(0, c.at, c.n)
        c.n -= c.at
        c.seen -= c.at
        c.at = 0
      }
      return false
    }
    if (end - c.at > MOST_HEAD) return refuse(s, i, 20)
    const status = readHead(h, b, c.at, end)
    if (status !== WHOLE) return refuse(s, i, status === 413 ? 17 : status === 417 ? 18 : status === 431 ? 20 : status === 501 ? 22 : status === 505 ? 24 : 11)
    if (h.length > MOST_BODY) return refuse(s, i, 17)
    c.body = end
    c.keep = h.keep
    if (!h.chunked && c.n - end >= h.length) {
      c.bodyEnd = end + h.length
      c.after = c.bodyEnd
      c.phase = ASKED
      return true
    }
    if (h.expects && c.n === end) {
      const k = put(s, s.small!, 0, 5)
      if (give(c.fd, s.small!, 0, k) !== i32(k)) {
        drop(s, i)
        return false
      }
    }
    startChunks(c.chunks!, end)
    c.phase = BODY
    c.deadline = s.now + IDLE
    if (!h.chunked) grow(c, end + h.length)
    b = c.b!
  }
  if (h.chunked) {
    const k = c.chunks!, status = readChunks(h, k, b, c.n, c.body, MOST_BODY)
    if (status === MORE) {
      if (c.n === b.length) {
        // The room between the body so far and what comes is free.
        b.copyWithin(k.to, k.at, c.n)
        c.n -= k.at - k.to
        k.at = k.to
        if (b.length - c.n < FIRST / 2) grow(c, b.length + 1)
      }
      return false
    }
    if (status !== WHOLE) return refuse(s, i, status === 413 ? 17 : status === 431 ? 20 : 11)
    c.bodyEnd = k.to
    c.after = k.at
  } else {
    if (c.n - c.body < h.length) return false
    c.bodyEnd = c.body + h.length
    c.after = c.bodyEnd
  }
  c.phase = ASKED
  return true
}
function refuse(s: Http, i: u32, word: u32): boolean {
  const c = s.conns![i]
  c.keep = false
  c.head!.method = c.at // not HEAD: the answer has no body anyway
  c.head!.methodEnd = c.at
  answer(s, i, word, 0, 0n, 0n)
  return false
}

function again(s: Http, i: u32): void {
  const c = s.conns![i]
  if (c.again) return
  c.again = true
  s.queue![s.queueEnd] = i
  s.queueEnd = (s.queueEnd + 1) & (2 * MOST - 1)
}
/** Takes what has come. True when the request is whole. */
function taken(s: Http, i: u32): boolean {
  const c = s.conns![i], b = c.b!, room: u32 = b.length - c.n, got = take(c.fd, b, c.n, room)
  if (got === -1) {
    c.more = false
    return false
  }
  if (got <= 0) { // gone, with nothing that would still have to be answered
    drop(s, i)
    return false
  }
  c.n += got
  if (got === i32(room)) c.more = true
  if (advance(s, i)) return true
  if (c.more && (c.phase === HEAD || c.phase === BODY)) again(s, i)
  return false
}

/** The connection whose request is whole, or -1 when nobody has one at hand. */
export function next(s: Http): i32 {
  while (s.queueAt !== s.queueEnd) {
    const i = s.queue![s.queueAt], c = s.conns![i]
    s.queueAt = (s.queueAt + 1) & (2 * MOST - 1)
    c.again = false
    if (c.phase === HEAD && c.n > c.at && advance(s, i)) return i32(i)
    if (c.more && (c.phase === HEAD || c.phase === BODY) && taken(s, i)) return i32(i)
  }
  while (s.event < s.events) {
    const who = s.poll!.who![s.event], what = s.poll!.what![s.event]
    s.event++
    if (who === LISTENER) {
      acceptAll(s)
      continue
    }
    if (who === WAKE) {
      s.woken = true
      continue
    }
    if (who === END) {
      s.ended = true
      continue
    }
    const i: u32 = Number(who & 0xffffffffn), c = s.conns![i]
    if (c.phase === FREE || BigInt(c.generation) !== who >> 32n) continue // closed in the meantime
    if ((what & WRITE) !== 0 && c.phase === SENDING) {
      send(s, i)
      if (BigInt(c.generation) !== who >> 32n) continue
    }
    if ((what & READ) === 0) continue
    if (c.phase === HEAD || c.phase === BODY) {
      if ((what & LAST) !== 0) c.more = true
      if (taken(s, i)) return i32(i)
    } else if (c.phase === LEAVING) {
      const got = take(c.fd, c.b!, 0, c.b!.length)
      if (got > 0) c.extra += got
      if (got === 0 || got === -2 || c.extra > MOST_BODY || (what & LAST) !== 0) drop(s, i)
    } else want(s, i, c.waits & WRITE) // the next request waits until this one is answered
  }
  return -1
}

/**
 * Sends the answer whose body is in `s.room` from FRONT, `n` bytes, with the status of word `word`. If it tells of change `need`
 * and only those up to `safe` cannot be lost, it waits for `release`.
 */
export function answer(s: Http, i: u32, word: u32, n: u32, need: u64, safe: u64): void {
  const c = s.conns![i], h = c.head!, r = s.room!, b = r.b!, t = s.small!
  let k = put(s, t, 0, 0)
  k = put(s, t, k, word)
  k = put(s, t, k, 1)
  k = putNumber(t, k, n, 1)
  k = put(s, t, k, 2)
  const d = s.date!
  for (let j: u32 = 0; j < 29; j++) t[k + j] = d[j]
  k += 29
  if (!c.keep) k = put(s, t, k, 3)
  else if (h.old) k = put(s, t, k, 9)
  k = put(s, t, k, 4)
  b.set(t.subarray(0, k), FRONT - k)
  const m = c.b!, at = h.method, isHead = h.methodEnd - at === 4 && m[at] === 72 && m[at + 1] === 69 && m[at + 2] === 65 && m[at + 3] === 68
  c.from = FRONT - k
  c.to = FRONT + (isHead ? 0 : n)
  c.need = need
  if (need > safe) {
    keepRoom(s, c)
    c.phase = HELD
    s.held++
    return
  }
  c.phase = SENDING
  send(s, i)
}
function keepRoom(s: Http, c: Conn): void {
  c.out = s.room
  s.room = takeRoom(s)
}
function send(s: Http, i: u32): void {
  const c = s.conns![i], b = c.out === null ? s.room!.b! : c.out!.b!
  while (c.from < c.to) {
    const k = give(c.fd, b, c.from, c.to - c.from)
    if (k === -2 || k === 0) {
      drop(s, i)
      return
    }
    if (k === -1) {
      if (c.out === null) keepRoom(s, c)
      c.deadline = s.now + IDLE
      want(s, i, WRITE)
      return
    }
    c.from += k
  }
  if (c.out !== null) {
    giveRoom(s, c.out!)
    c.out = null
  }
  if (!c.keep) {
    // Closing at once could take the answer away from a client that is still sending.
    endWriting(c.fd)
    c.phase = LEAVING
    c.deadline = s.now + LINGER
    want(s, i, READ)
    return
  }
  c.phase = HEAD
  c.deadline = s.now + IDLE
  want(s, i, READ)
  if (c.after === c.n) {
    c.at = 0
    c.n = 0
    c.seen = 0
    if (c.more) again(s, i)
    return
  }
  c.at = c.after
  c.seen = c.at
  again(s, i)
}
/** Sends the answers that waited for the changes up to `safe`; without `ok` nobody may be told, and all get status 500. */
export function release(s: Http, safe: u64, ok: boolean): void {
  if (s.held === 0) return
  for (let i: u32 = 0; i < MOST && s.held > 0; i++) {
    const c = s.conns![i]
    if (c.phase !== HELD || (ok && c.need > safe)) continue
    s.held--
    c.phase = SENDING
    if (!ok) {
      giveRoom(s, c.out!)
      c.out = null
      c.keep = false
      answer(s, i, 21, 0, 0n, 0n)
    } else send(s, i)
  }
}
function tick(s: Http): void {
  s.second = s.now + SECOND
  writeDate(s, seconds(s.poll!))
  for (let i: u32 = 0; i < MOST; i++) {
    const c = s.conns![i]
    if (c.phase !== FREE && c.phase !== HELD && c.phase !== ASKED && c.deadline < s.now) drop(s, i)
  }
  if (!s.accepting && s.freeCount > 0) s.accepting = interest(s.poll!, s.listener, 0, READ, LISTENER)
}
/** Waits until something happens, at most `us` microseconds. Only when `next` has given -1. */
export function rest(s: Http, us: i64): void {
  const most = us < SECOND ? us : SECOND
  s.events = wait(s.poll!, s.queueAt !== s.queueEnd ? 0n : most < 0n ? 0n : most)
  s.event = 0
  s.now = ticks(s.poll!)
  if (s.now >= s.second) tick(s)
}
export function endHttp(s: Http): void {
  for (let i: u32 = 0; i < MOST; i++) drop(s, i)
  closeSocket(s.listener)
}
