"use native"
// The server's loop. Pages, lists and menus that everybody may see are answered here, from the socket to the socket without
// regular code. `run` returns for every other request. Answers that tell of changes wait for the sync that makes them safe;
// syncs run on a second thread, and all changes made meanwhile share the next one, as in ../../src/shared.ts.
import { alloc, free, i32, type i64, join, thread, type Thread, type u32, u32 as U32, type u64, u8 } from "@perryts/native"
import { close, errno, read, write } from "@perryts/native/c"
import { seenSeq } from "../../src/access.ts"
import { diskSync } from "../../src/disk.ts"
import { Engine, OK } from "../../src/engine.ts"
import { keyText } from "../../src/key.ts"
import { closeStore, commit, synced, writeGroup } from "../../src/store.ts"
import { listAnswer, menuAnswer, type Out, outEnd, outFull, pageAnswer, pageById, startOut, WRITTEN } from "../json.ts"
import type { Head } from "./http-parse.ts"
import { answer, endHttp, FRONT, type Http, newRoom, next, release, rest, WAKE } from "./http.ts"
import { closeSocket, interest, newPipe, READ, take, ticks } from "../../src/net.ts"

const KEY = 2048, MOST_ANSWER = 1 << 26, LONG: i64 = 1000000n

class Job {
  ask: i32 = -1
  told: i32 = -1
  log0: i32 = -1
  log1: i32 = -1
}
/** Syncs one log after the other until the pipe is closed. */
function work(j: Job): void {
  const b = alloc(u8, 1)
  while (true) {
    const got = read(j.ask, b, 1n)
    if (got === -1n && errno() === 4) continue
    if (got !== 1n) break
    b[0] = diskSync(b[0] === 0 ? j.log0 : j.log1) ? 1 : 0
    write(j.told, b, 1n)
  }
  free(b)
}

export class Lean {
  s: Http | null = null
  e: Engine | null = null
  o: Out | null = null
  words: Uint8Array | null = null
  starts: Uint32Array | null = null
  names: Uint8Array | null = null // of the types: length, then bytes
  key: Uint8Array | null = null
  byte: Uint8Array | null = null
  text: Uint8Array | null = null
  slow: boolean = false // for tests: regular code answers everything
  // the query of the request at hand: where each value starts and ends; 0 when it is not there
  locale: u32 = 0
  localeEnd: u32 = 0
  include: u32 = 0
  includeEnd: u32 = 0
  type: u32 = 0
  typeEnd: u32 = 0
  sort: u32 = 0
  sortEnd: u32 = 0
  status: u32 = 0
  statusEnd: u32 = 0
  limit: u32 = 0
  limitEnd: u32 = 0
  author: u32 = 0
  cursor: u32 = 0
  cursorEnd: u32 = 0
  // syncs
  thread: Thread | null = null
  ask: i32 = -1
  told: i32 = -1
  flight: boolean = false
  flightSeq: u64 = 0n // the last change it covers
  started: i64 = 0n
  expected: u32 = 0 // how many the next one is for, if all come back whom the last one kept waiting
  deadline: i64 = 0n // no longer than until then
  looked: boolean = false
}

export function newLean(s: Http, e: Engine, o: Out, words: Uint8Array, starts: Uint32Array, names: Uint8Array, slow: boolean): Lean | null {
  const a = new Lean(), j = new Job(), fds = alloc(i32, 2)
  a.s = s
  a.e = e
  a.o = o
  a.words = alloc(u8, words.length)
  a.words!.set(words)
  a.starts = alloc(U32, starts.length)
  a.starts!.set(starts)
  a.names = alloc(u8, names.length)
  a.names!.set(names)
  a.key = alloc(u8, KEY)
  a.byte = alloc(u8, 1)
  a.text = alloc(u8, 256)
  a.slow = slow
  j.log0 = e.logFile0
  j.log1 = e.logFile1
  if (!newPipe(fds, true)) return null
  j.ask = fds[0]
  a.ask = fds[1]
  if (!newPipe(fds, false)) return null
  a.told = fds[0]
  j.told = fds[1]
  if (!interest(s.poll!, a.told, 0, READ, WAKE)) return null
  e.shared = true
  a.thread = thread(work, j)
  return a
}

function same(a: Lean, b: Uint8Array, at: u32, end: u32, w: u32): boolean {
  const s = a.starts![w], n: u32 = a.starts![w + 1] - s, words = a.words!
  if (end - at !== n) return false
  for (let i: u32 = 0; i < n; i++) if (b[at + i] !== words[s + i]) return false
  return true
}
function starting(a: Lean, b: Uint8Array, at: u32, end: u32, w: u32): boolean {
  const n: u32 = a.starts![w + 1] - a.starts![w]
  return end - at > n && same(a, b, at, at + n, w)
}
/** The first value of each name counts. False when something is written with `%` or `+`. */
function readQuery(a: Lean, b: Uint8Array, at: u32, end: u32): boolean {
  a.locale = 0
  a.include = 0
  a.type = 0
  a.sort = 0
  a.status = 0
  a.limit = 0
  a.author = 0
  a.cursor = 0
  let p = at
  while (p < end) {
    let q = p, v: u32 = 0
    while (q < end && b[q] !== 38) {
      if (b[q] === 37 || b[q] === 43) return false
      if (b[q] === 61 && v === 0) v = q + 1
      q++
    }
    const n: u32 = v === 0 ? q : v - 1
    if (v === 0) v = q
    if (a.locale === 0 && same(a, b, p, n, 3)) {
      a.locale = v
      a.localeEnd = q
    } else if (a.include === 0 && same(a, b, p, n, 4)) {
      a.include = v
      a.includeEnd = q
    } else if (a.type === 0 && same(a, b, p, n, 5)) {
      a.type = v
      a.typeEnd = q
    } else if (a.sort === 0 && same(a, b, p, n, 6)) {
      a.sort = v
      a.sortEnd = q
    } else if (a.status === 0 && same(a, b, p, n, 7)) {
      a.status = v
      a.statusEnd = q
    } else if (a.limit === 0 && same(a, b, p, n, 8)) {
      a.limit = v
      a.limitEnd = q
    } else if (a.author === 0 && same(a, b, p, n, 9)) a.author = v
    else if (a.cursor === 0 && same(a, b, p, n, 10)) {
      a.cursor = v
      a.cursorEnd = q
    }
    p = q + 1
  }
  return true
}
function isType(a: Lean, b: Uint8Array, at: u32, end: u32): boolean {
  const names = a.names!, n: u32 = end - at
  let i: u32 = 0
  while (i < names.length) {
    const size = names[i]
    if (size === n) {
      let k: u32 = 0
      while (k < n && names[i + 1 + k] === b[at + k]) k++
      if (k === n) return true
    }
    i += 1 + size
  }
  return false
}
/** `include` is a list that has `relations`. */
function relations(a: Lean, b: Uint8Array): boolean {
  if (a.include === 0) return false
  let p = a.include
  while (p <= a.includeEnd) {
    let q = p
    while (q < a.includeEnd && b[q] !== 44) q++
    if (same(a, b, p, q, 11)) return true
    p = q + 1
  }
  return false
}
/** Adds a text to the key; 0 when it has no room, and then for all that follow. */
function add(a: Lean, at: u32, b: Uint8Array, from: u32, end: u32): u32 { return at === KEY ? KEY : more(keyText(a.key!, at, b.subarray(from, end), end - from)) }
function more(at: u32): u32 { return at === 0 ? KEY : at }
function addLocale(a: Lean, at: u32, b: Uint8Array): u32 {
  if (a.locale !== 0) return add(a, at, b, a.locale, a.localeEnd)
  return add(a, at, a.words!, a.starts![14], a.starts![15])
}

function larger(s: Http): void {
  const old = s.room!, n: u32 = old.b!.length * 2
  s.room = newRoom(n)
  free(old.b!)
  free(old)
}
function putWord(a: Lean, b: Uint8Array, at: u32, w: u32): u32 {
  const s = a.starts![w], n: u32 = a.starts![w + 1] - s
  b.set(a.words!.subarray(s, s + n), at)
  return at + n
}
function sixBits(x: u32): u32 { return x < 26 ? 65 + x : x < 52 ? 71 + x : x < 62 ? x - 4 : x === 62 ? 45 : 95 }
/** The end of a list: where the next one starts, as base64url of JSON. Returns how long the answer is, 0 without room. */
function pagination(a: Lean, o: Out): u32 {
  const b = o.b!, t = a.text!
  let n = o.n
  if (b.length - n < 512) return 0
  n = putWord(a, b, n, 16)
  if (!o.more) return putWord(a, b, putWord(a, b, n, 17), 18)
  let k = putWord(a, t, 0, 20)
  if (o.lastTime === 0) k = putWord(a, t, k, 17)
  else {
    t[k] = 34
    for (let i: u32 = 0; i < 19; i++) t[k + 1 + i] = b[o.lastTime + i]
    t[k + 11] = 32
    t[k + 20] = 34
    k += 21
  }
  k = putWord(a, t, k, 21)
  let digits: u32 = 1
  let x: i64 = o.lastId
  for (let y: i64 = x / 10n; y > 0n; y = y / 10n) digits++
  for (let i = digits; i > 0; i--) {
    t[k + i - 1] = 48 + Number(x % 10n)
    x = x / 10n
  }
  k += digits
  t[k] = 125
  k++
  b[n] = 34
  n++
  let i: u32 = 0
  while (i + 2 < k) {
    const v: u32 = (t[i] << 16) | (t[i + 1] << 8) | t[i + 2]
    b[n] = sixBits(v >>> 18)
    b[n + 1] = sixBits((v >>> 12) & 63)
    b[n + 2] = sixBits((v >>> 6) & 63)
    b[n + 3] = sixBits(v & 63)
    n += 4
    i += 3
  }
  if (k - i === 1) {
    b[n] = sixBits(t[i] >>> 2)
    b[n + 1] = sixBits((t[i] & 3) << 4)
    n += 2
  } else if (k - i === 2) {
    b[n] = sixBits(t[i] >>> 2)
    b[n + 1] = sixBits(((t[i] & 3) << 4) | (t[i + 1] >>> 4))
    b[n + 2] = sixBits((t[i + 1] & 15) << 2)
    n += 3
  }
  b[n] = 34
  return putWord(a, b, n + 1, 19)
}

const PAGE = 1, LIST = 2, MENU = 3
/** Answers a request if it is one of the usual ones; whatever is not plain goes to regular code, errors too. */
function readAnswer(a: Lean, i: u32): boolean {
  const s = a.s!, c = s.conns![i], h = c.head!, b = c.b!, e = a.e!, o = a.o!
  if (!same(a, b, h.method, h.methodEnd, 15) || e.status !== OK) return false
  const from = h.path, end = h.pathEnd
  for (let p = from; p < end; p++) if (b[p] === 37) return false
  let what: u32 = 0, kn: u32 = 0, limit: u32 = 20, locale: u32 = 0, localeSize: u32 = 0
  if (starting(a, b, from, end, 0)) {
    let cut: u32 = from + 24
    const slug0 = cut
    while (cut < end && b[cut] !== 47) cut++
    if (cut === end || !isType(a, b, slug0, cut)) return false
    for (let p: u32 = cut + 1; p < end; p++) if (b[p] === 47) return false
    if (!readQuery(a, b, h.query, h.queryEnd)) return false
    what = PAGE
    kn = addLocale(a, add(a, add(a, 0, b, slug0, cut), b, cut + 1, end), b)
  } else if (same(a, b, from, end, 1)) {
    if (!readQuery(a, b, h.query, h.queryEnd) || a.type === 0 || a.author !== 0 || !isType(a, b, a.type, a.typeEnd)) return false
    if ((a.sort !== 0 && !same(a, b, a.sort, a.sortEnd, 13)) || (a.status !== 0 && !same(a, b, a.status, a.statusEnd, 12)) || (a.cursor !== 0 && a.cursor !== a.cursorEnd)) return false
    if (a.limit !== 0) {
      if (a.limitEnd === a.limit || a.limitEnd - a.limit > 6) return false
      limit = 0
      for (let p = a.limit; p < a.limitEnd; p++) {
        if (b[p] < 48 || b[p] > 57) return false
        limit = limit * 10 + (b[p] - 48)
      }
      limit = limit < 1 ? 1 : limit > 100 ? 100 : limit
    }
    what = LIST
    kn = addLocale(a, add(a, add(a, 0, b, a.type, a.typeEnd), a.words!, a.starts![12], a.starts![13]), b)
  } else if (starting(a, b, from, end, 2)) {
    for (let p: u32 = from + 14; p < end; p++) if (b[p] === 47) return false
    if (!readQuery(a, b, h.query, h.queryEnd)) return false
    what = MENU
    kn = add(a, 0, b, from + 14, end)
    if (a.locale !== 0) {
      locale = a.locale
      localeSize = a.localeEnd - a.locale
    }
  } else return false
  if (kn >= KEY) return false
  while (true) {
    let n: u32 = 0
    startOut(o, s.room!.b!.subarray(FRONT))
    if (what === PAGE) {
      if (pageAnswer(o, a.key!, kn, relations(a, b)) !== WRITTEN && !outFull(o)) return false
      n = outEnd(o)
    } else if (what === LIST) {
      listAnswer(o, a.key!, kn, limit, 0n, relations(a, b))
      if (!outFull(o)) n = pagination(a, o)
    } else {
      const status = locale === 0 ? menuAnswer(o, a.key!, kn, a.words!.subarray(a.starts![14], a.starts![15]), 2) : menuAnswer(o, a.key!, kn, b.subarray(locale, locale + localeSize), localeSize)
      if (status !== WRITTEN && !outFull(o)) return false
      n = outEnd(o)
    }
    if (e.status !== OK) return false
    if (!outFull(o) && n !== 0) {
      answer(s, i, 10, n, seenSeq(e), e.durable)
      return true
    }
    if (s.room!.b!.length >= MOST_ANSWER) return false
    larger(s)
  }
}

/**
 * Answers the request that `run` gave with a list from its start, whose first `kn` bytes of the key are in `key`; by one author when
 * `author` is not 0. Whether the client may see it is for regular code to know. False when regular code has to make the answer.
 */
export function replyList(a: Lean, i: u32, key: Uint8Array, kn: u32, limit: u32, author: i64, include: boolean): boolean {
  const s = a.s!, e = a.e!, o = a.o!
  if (a.slow || kn > KEY) return false
  while (true) {
    startOut(o, s.room!.b!.subarray(FRONT))
    listAnswer(o, key, kn, limit, author, include)
    const n: u32 = outFull(o) ? 0 : pagination(a, o)
    if (e.status !== OK) return false
    if (n !== 0) {
      answer(s, i, 10, n, seenSeq(e), e.durable)
      return true
    }
    if (s.room!.b!.length >= MOST_ANSWER) return false
    larger(s)
  }
}

/** The same with one page, as it is after a save. */
export function replyPage(a: Lean, i: u32, id: i64): boolean {
  const s = a.s!, e = a.e!, o = a.o!
  if (a.slow) return false
  while (true) {
    startOut(o, s.room!.b!.subarray(FRONT))
    const what = pageById(o, id)
    if (e.status !== OK || (what !== WRITTEN && !outFull(o))) return false
    if (!outFull(o)) {
      answer(s, i, 10, outEnd(o), seenSeq(e), e.durable)
      return true
    }
    if (s.room!.b!.length >= MOST_ANSWER) return false
    larger(s)
  }
}

/** The connection whose request regular code has to answer with `reply`, or -1 when the program is asked to end. */
export function run(a: Lean): i32 {
  const s = a.s!, e = a.e!
  while (true) {
    const i = next(s)
    if (i >= 0) {
      e.seen = 0n
      if (!a.slow && readAnswer(a, i >>> 0)) continue
      e.seen = 0n
      return i
    }
    if (s.woken) {
      s.woken = false
      landed(a)
      continue
    }
    if (s.ended) return -1
    if (a.flight || s.held === 0) {
      rest(s, LONG)
      continue
    }
    // Those who have just been told often come back at once with their next change; the next sync waits a moment for them.
    const left = s.held >= a.expected ? 0n : a.deadline - ticks(s.poll!)
    if (left > 0n) {
      rest(s, left)
      continue
    }
    if (!a.looked) { // whoever has come in the meantime can still be part of it
      a.looked = true
      rest(s, 0n)
      continue
    }
    a.looked = false
    begin(a)
  }
}
function begin(a: Lean): void {
  const e = a.e!, status = writeGroup(e)
  if (!e.unsynced) { // an error, or a checkpoint, which has waited itself
    release(a.s!, e.durable, status === OK)
    return
  }
  a.flight = true
  a.flightSeq = e.seq
  a.started = ticks(a.s!.poll!)
  a.byte![0] = e.groupLog
  write(a.ask, a.byte!, 1n)
}
function landed(a: Lean): void {
  const s = a.s!
  if (take(a.told, a.byte!, 0, 1) !== 1) return
  const status = synced(a.e!, a.flightSeq, a.byte![0] === 1), now = ticks(s.poll!)
  a.flight = false
  a.expected = s.held
  const took: i64 = now - a.started
  a.deadline = now + took / 4n
  release(s, a.flightSeq, status === OK)
}

/** Copies a part of the request: 0 method, 1 path, 2 query, 3 body, 4 cookies. Returns its size, also when `out` has no room for it. */
export function part(a: Lean, i: u32, what: u32, out: Uint8Array): u32 {
  const c = a.s!.conns![i], h = c.head!, b = c.b!
  let from: u32 = h.method, end: u32 = h.methodEnd
  if (what === 4) return cookies(a, h, b, out)
  if (what === 1) {
    from = h.path
    end = h.pathEnd
  } else if (what === 2) {
    from = h.query
    end = h.queryEnd
  } else if (what === 3) {
    from = c.body
    end = c.bodyEnd
  }
  if (end - from <= out.length) out.set(b.subarray(from, end))
  return end - from
}
function cookies(a: Lean, h: Head, b: Uint8Array, out: Uint8Array): u32 {
  let i = h.lines, n: u32 = 0
  while (b[i] !== 13) {
    const name = i
    while (b[i] !== 58) i++
    const nameEnd = i
    i++
    const value = i
    while (b[i] !== 13) i++
    if (nameEnd - name === 6 && (b[name] | 32) === 99 && isCookie(a, b, name)) {
      if (n + (i - value) + 2 > out.length) return n
      if (n > 0) {
        out[n] = 59
        n++
      }
      out.set(b.subarray(value, i), n)
      n += i - value
    }
    i += 2
  }
  return n
}
function isCookie(a: Lean, b: Uint8Array, at: u32): boolean {
  const s = a.starts![22]
  for (let i: u32 = 0; i < 6; i++) if ((b[at + i] | 32) !== a.words![s + i]) return false
  return true
}
/** Answers the request that `run` gave, with the status of word `word`. */
export function reply(a: Lean, i: u32, word: u32, body: Uint8Array, n: u32): void {
  const s = a.s!
  while (s.room!.b!.length < n + FRONT) larger(s)
  s.room!.b!.set(body.subarray(0, n), FRONT)
  answer(s, i, word, n, seenSeq(a.e!), a.e!.durable)
}
/** Tells all who wait, and closes everything. */
export function finish(a: Lean): i32 {
  const e = a.e!, s = a.s!
  close(a.ask)
  join(a.thread!)
  if (a.flight) landed(a)
  const status = commit(e)
  release(s, e.durable, status === OK)
  endHttp(s)
  closeSocket(a.told)
  return closeStore(e)
}
