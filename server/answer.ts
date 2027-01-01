"use native"
// One message of a client becomes one answer; PROTOCOL.md has both. Nothing here waits, knows of sockets or trusts a byte of
// what came: whatever a message says, the functions of the library check it, and this file only looks that it does not end too early.
import { alloc, free, type i32, type i64, type u32, type u64, u8 } from "@perryts/native"
import { r16, r32, r64, w16, w32, w64 } from "../src/bytes.ts"
import { BAD_ARGUMENT, CHANGED, EXISTS, MORE, NOT_FOUND, OK, OTHER_TABLE, READ_ONLY, TOO_LARGE } from "../src/engine.ts"
import { seenSeq } from "../src/access.ts"
import { closeView, enterView, hasPlace, leaveView, openView, quartersUsed } from "../src/view.ts"
import { MAX_KEY } from "../src/record.ts"
import { BOOL, I32, I64, TEXT } from "../src/row.ts"
import { letPause, PAUSED, emperor_get_row, emperor_group_by, emperor_group_having, emperor_group_order, emperor_group_rows, emperor_group_total, emperor_group_value, emperor_match_bool, emperor_match_i32, emperor_match_i64, emperor_match_null, emperor_match_text, emperor_query_count, emperor_query_limit, emperor_query_order, emperor_where_or, emperor_where_until } from "../lib/emperordb.ts"
import { emperor_begin, emperor_bucket, emperor_db, emperor_delete, emperor_delete_row, emperor_end, emperor_get, emperor_get_bool, emperor_get_i32, emperor_get_i64, emperor_get_text, emperor_insert, emperor_is_null, emperor_put, emperor_query, emperor_query_free, emperor_query_new, emperor_query_next, emperor_read, emperor_row, emperor_row_clear, emperor_row_free, emperor_row_id, emperor_row_new, emperor_scan_free, emperor_scan_key, emperor_scan_new, emperor_scan_next, emperor_scan_value, emperor_set_bool, emperor_set_i32, emperor_set_i64, emperor_set_null, emperor_set_text, emperor_status, emperor_table, emperor_table_close, emperor_table_mistake, emperor_table_open, emperor_table_rows, emperor_table_status, emperor_table_tidy, emperor_undo, emperor_update, emperor_where_bool, emperor_where_from, emperor_where_i32, emperor_where_i64, emperor_where_null, emperor_where_text } from "../lib/emperordb.ts"

export const PING = 1, TABLE = 2, INSERT = 3, UPDATE = 4, DELETE = 5, GET = 6, QUERY = 7, COUNT = 8
export const BUCKET = 9, PUT = 10, REMOVE = 11, VALUE = 12, SCAN = 13, TRANSACTION = 14, BACKUP = 15, ADD = 16, LIMIT = 17, FIND = 18
// What a client may do. `NOT_ALLOWED` is a status that only the server has.
export const READING = 1, WRITING = 2, MANAGING = 3, NOT_ALLOWED = 13
const FULL: u32 = 8 << 20 // an answer with more than this says that there is more
const MOST_TABLES = 500
const HAS_PAUSED = -1 // no status of an answer; MORE is one, when an index is not ready

/** A table that is open for all clients. When its description changes it gets another number, so that nobody uses old field numbers. */
class Open {
  number: u32 = 0
  t: emperor_table | null = null
  row: emperor_row | null = null
  name: Uint8Array | null = null
  text: Uint8Array | null = null // the description
  building: boolean = false
  next: Open | null = null
}
/** A query that goes on in steps, so that the others do not have to wait for all of it. */
export class Long {
  owner: u32 = 0 // the connection that waits for it
  next: Long | null = null
  o: Open | null = null
  q: emperor_query | null = null // null when it has to begin from the start
  b: Uint8Array | null = null // the message
  out: Uint8Array | null = null // its answer so far
  n: u32 = 0
  view: i32 = -1 // the state of the data that it reads, see src/view.ts
  seen: u64 = 0n
  atOnce: boolean = false // its state was lost to too many changes once; now it gets to its end before anybody changes more
  // what the message wants
  find: boolean = false
  mode: u32 = 0
  fields: u32 = 0 // where they are in the message, and how many
  count: u32 = 0
  totals: u32 = 0
  most: i64 = 0n
  head: u32 = 0
  rows: u32 = 0
}
export class Service {
  db: emperor_db | null = null
  first: Open | null = null
  tables: u32 = 0
  last: u32 = 0 // number given
  work: u32 = 0 // after so much of it a query makes way for others; 0 is never
  current: Long | null = null // the query of this message
  paused: Long | null = null // it has made way just now
  longs: Long | null = null // all that did, the next one first
  right: u32 = MANAGING // of the client whose message it is
  // the message
  b: Uint8Array | null = null
  at: u32 = 0
  end: u32 = 0
  ok: boolean = true // it did not end too early
  mistake: i32 = -1 // where a description is wrong
  // the answer
  out: Uint8Array | null = null
  n: u32 = 0
}

export function newService(db: emperor_db): Service {
  const s = new Service()
  s.db = db
  s.out = alloc(u8, 65536)
  s.current = new Long()
  return s
}
export function freeService(s: Service): void {
  while (s.longs !== null) dropLong(s, s.longs!)
  free(s.current!)
  while (s.first !== null) {
    const o = s.first!
    s.first = o.next
    closeOne(o)
  }
  free(s.out!)
  free(s)
}
function closeOne(o: Open): void {
  emperor_row_free(o.row!)
  emperor_table_close(o.t!)
  free(o.name!)
  free(o.text!)
  free(o)
}

// Reading a message. After its end everything is 0, and `ok` says so.

function has(s: Service, n: u32): boolean {
  if (s.ok && n <= s.end - s.at) return true
  s.ok = false
  s.at = s.end
  return false
}
function get8(s: Service): u32 {
  if (!has(s, 1)) return 0
  return s.b![s.at++]
}
function get16(s: Service): u32 {
  if (!has(s, 2)) return 0
  s.at += 2
  return r16(s.b!, s.at - 2)
}
function get32(s: Service): u32 {
  if (!has(s, 4)) return 0
  s.at += 4
  return r32(s.b!, s.at - 4)
}
function get64(s: Service): i64 {
  if (!has(s, 8)) return 0n
  s.at += 8
  return BigInt.asIntN(64, r64(s.b!, s.at - 8))
}
/** Steps over `n` bytes, and returns where they start. */
function skip(s: Service, n: u32): u32 {
  if (!has(s, n)) return s.at
  s.at += n
  return s.at - n
}
/** Whether all of the message was read, and nothing is left. */
function whole(s: Service): boolean { return s.ok && s.at === s.end }

// Writing an answer.

function room(s: Service, n: u32): void {
  if (s.n + n <= s.out!.length) return
  const b = alloc(u8, 2 * (s.n + n))
  b.set(s.out!.subarray(0, s.n))
  free(s.out!)
  s.out = b
}
function put8(s: Service, v: u32): void {
  room(s, 1)
  s.out![s.n++] = v
}
function put16(s: Service, v: u32): void {
  room(s, 2)
  w16(s.out!, s.n, v)
  s.n += 2
}
function put32(s: Service, v: u32): void {
  room(s, 4)
  w32(s.out!, s.n, v)
  s.n += 4
}
function put64(s: Service, v: i64): void {
  room(s, 8)
  w64(s.out!, s.n, BigInt.asUintN(64, v))
  s.n += 8
}

function openOf(s: Service, number: u32): Open | null {
  let o = s.first
  while (o !== null && o!.number !== number) o = o!.next
  return o
}
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i: u32 = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
function copyOf(b: Uint8Array): Uint8Array {
  const c = alloc(u8, b.length)
  c.set(b)
  return c
}

/** Opens a table for all, or changes it when the description is another one than before. */
function table(s: Service): i32 {
  const n = get16(s), nameAt = skip(s, n), size = get32(s), textAt = skip(s, size)
  s.mistake = -1
  if (!whole(s)) return BAD_ARGUMENT
  const name = s.b!.subarray(nameAt, nameAt + n), text = s.b!.subarray(textAt, textAt + size)
  let o = s.first, before: Open | null = null
  while (o !== null && !same(o!.name!, name)) {
    before = o
    o = o!.next
  }
  if (o !== null && same(o!.text!, text)) return described(s, o!)
  // Changing it or closing it for the others is not for every client. The engine says whether opening it would change anything.
  const limited = s.right < MANAGING
  if (o !== null && limited) return OTHER_TABLE
  if (o === null && s.tables === MOST_TABLES) return TOO_LARGE
  if (o !== null) { // two descriptions of one table cannot be open at the same time
    for (let l = s.longs; l !== null; l = l!.next) if (l!.o === o) fromStart(s, l!) // then they hear that it is another one
    emperor_row_free(o!.row!)
    emperor_table_close(o!.t!)
  }
  if (limited) s.db!.e!.readOnly = true
  const t = emperor_table_open(s.db!, name, text), status = emperor_table_status(t)
  if (limited) s.db!.e!.readOnly = false
  s.mistake = emperor_table_mistake(t)
  if (status !== OK) {
    emperor_table_close(t)
    if (o === null) return limited && status === READ_ONLY ? NOT_ALLOWED : status
    // Nothing has changed, so the others go on with the one from before.
    o!.t = emperor_table_open(s.db!, o!.name!, o!.text!)
    o!.row = emperor_row_new(o!.t!)
    return status
  }
  if (o === null) {
    o = new Open()
    o!.name = copyOf(name)
    o!.next = s.first
    s.first = o
    s.tables++
  } else free(o!.text!)
  o!.text = copyOf(text)
  o!.t = t
  o!.row = emperor_row_new(t)
  o!.number = ++s.last
  o!.building = true
  return described(s, o!)
}
function described(s: Service, o: Open): i32 {
  const d = o.t!.d!
  put32(s, o.number)
  put16(s, d.count)
  for (let i: u32 = 0; i < d.count; i++) {
    const at: u32 = 256 * i, n: u32 = d.names![at]
    put16(s, n)
    room(s, n)
    s.out!.set(d.names!.subarray(at + 1, at + 1 + n), s.n)
    s.n += n
    put8(s, d.kinds![i])
  }
  return OK
}
/** Builds new indexes a little. True as long as there is more to do; for whenever nobody asks for anything. */
export function tidyService(s: Service, most: u32): boolean {
  let o = s.first
  while (o !== null) {
    if (o!.building) {
      o!.building = emperor_table_tidy(o!.t!, most) === MORE
      return true
    }
    o = o!.next
  }
  return false
}

/** Sets the fields of a row from the message. */
function readRow(s: Service, r: emperor_row): i32 {
  emperor_row_clear(r)
  const n = get16(s)
  let status = OK
  for (let i: u32 = 0; i < n && s.ok; i++) {
    const f = get16(s), kind = get8(s)
    let one = BAD_ARGUMENT
    if (kind === 0) one = emperor_set_null(r, f)
    else if (kind === BOOL) one = emperor_set_bool(r, f, get8(s) !== 0)
    else if (kind === I32) one = emperor_set_i32(r, f, get32(s) | 0)
    else if (kind === I64) one = emperor_set_i64(r, f, get64(s))
    else if (kind === TEXT) {
      const size = get32(s), at = skip(s, size)
      if (s.ok) one = emperor_set_text(r, f, s.b!.subarray(at, at + size))
    } else s.ok = false // nobody knows how long it is
    if (status === OK) status = one
  }
  return s.ok ? status : BAD_ARGUMENT
}
/** All fields of the row that was read, in the order of the description. */
function writeRow(s: Service, r: emperor_row): i32 {
  const n = r.table!.d!.count
  for (let f: u32 = 0; f < n; f++) {
    const status = writeField(s, r, f)
    if (status !== OK) return status
  }
  return OK
}
function failure(s: Service): i32 {
  const status = emperor_status(s.db!)
  return status === OK ? BAD_ARGUMENT : status
}

// Changes: on their own, and inside of a transaction

function change(s: Service, what: u32): i32 {
  if (what === PUT || what === REMOVE) {
    const bucket = get32(s), kn = get16(s), k = skip(s, kn)
    if (what === REMOVE) return s.ok ? emperor_delete(s.db!, bucket, s.b!.subarray(k, k + kn)) : BAD_ARGUMENT
    const vn = get32(s), v = skip(s, vn)
    return s.ok ? emperor_put(s.db!, bucket, s.b!.subarray(k, k + kn), s.b!.subarray(v, v + vn)) : BAD_ARGUMENT
  }
  if (what !== INSERT && what !== UPDATE && what !== DELETE && what !== ADD) {
    s.ok = false
    return BAD_ARGUMENT
  }
  const o = openOf(s, get32(s)), id: i64 = what === INSERT ? 0n : get64(s)
  if (o === null) {
    s.ok = false // the fields cannot be read without the table
    return OTHER_TABLE
  }
  if (what === DELETE) return s.ok ? emperor_delete_row(o!.t!, id) : BAD_ARGUMENT
  if (what === ADD) return add(s, o!.row!, id)
  const r = o!.row!, status = readRow(s, r)
  if (status !== OK) return status
  if (what === UPDATE) {
    emperor_set_i64(r, 0, id)
    return emperor_update(r)
  }
  const done = emperor_insert(r)
  if (done === OK) put64(s, emperor_row_id(r))
  return done
}
/** Adds to numbers of a row, so that nobody has to read it first. */
function add(s: Service, r: emperor_row, id: i64): i32 {
  let status = s.ok ? emperor_read(r, id) : BAD_ARGUMENT
  const n = get16(s)
  for (let i: u32 = 0; i < n && s.ok && status === OK; i++) {
    const f = get16(s), kind = get8(s)
    if ((kind !== I32 && kind !== I64) || f === 0 || emperor_is_null(r, f) || r.set![f] !== 0) return BAD_ARGUMENT // no field twice: what is read is the row before all this
    const more: i64 = kind === I32 ? BigInt(get32(s) | 0) : get64(s), was: i64 = kind === I32 ? BigInt(emperor_get_i32(r, f)) : emperor_get_i64(r, f)
    const sum: i64 = BigInt.asIntN(64, was + more)
    if ((more > 0n && sum < was) || (more < 0n && sum > was) || (kind === I32 && (sum > 2147483647n || sum < -2147483648n))) return TOO_LARGE
    status = kind === I32 ? emperor_set_i32(r, f, Number(sum)) : emperor_set_i64(r, f, sum)
  }
  return !s.ok ? BAD_ARGUMENT : status === OK ? emperor_update(r) : status
}
/** Whether a row still has what the message says, or is still not there. */
function holds(s: Service): i32 {
  const o = openOf(s, get32(s)), id = get64(s), there = get8(s)
  if (o === null || !s.ok || there > 1) {
    s.ok = false
    return o === null ? OTHER_TABLE : BAD_ARGUMENT
  }
  const status = emperor_read(o!.row!, id)
  if (status !== OK && status !== NOT_FOUND) return status
  if (there === 0) return status === NOT_FOUND ? OK : EXISTS
  const n = get16(s), start = s.n
  let good = status === OK
  // The value of the row is written behind the answer in the same way as in the message, compared, and forgotten.
  for (let i: u32 = 0; i < n && s.ok; i++) {
    const f = get16(s), from = s.at, kind = get8(s), size: u32 = kind === 0 ? 0 : kind === BOOL ? 1 : kind === I32 ? 4 : kind === I64 ? 8 : kind === TEXT ? get32(s) : 0
    if (kind > TEXT) s.ok = false
    skip(s, size)
    if (!s.ok || !good) continue
    if (f >= o!.t!.d!.count) return BAD_ARGUMENT
    const wrote = writeField(s, o!.row!, f)
    if (wrote !== OK) return wrote
    good = same(s.out!.subarray(start, s.n), s.b!.subarray(from, s.at))
    s.n = start
  }
  return !s.ok ? BAD_ARGUMENT : good ? OK : NOT_FOUND
}
function writeField(s: Service, r: emperor_row, f: u32): i32 {
  const kind: u32 = r.table!.d!.kinds![f]
  if (emperor_is_null(r, f)) {
    put8(s, 0)
    return OK
  }
  put8(s, kind)
  if (kind === BOOL) put8(s, emperor_get_bool(r, f) ? 1 : 0)
  else if (kind === I32) put32(s, emperor_get_i32(r, f) >>> 0)
  else if (kind === I64) put64(s, emperor_get_i64(r, f))
  else {
    const at = s.n
    put32(s, 0)
    let n = emperor_get_text(r, f, s.out!.subarray(s.n))
    if (n > 0 && (n >>> 0) > s.out!.length - s.n) {
      room(s, n >>> 0)
      n = emperor_get_text(r, f, s.out!.subarray(s.n))
    }
    if (n < 0) return failure(s)
    w32(s.out!, at, n >>> 0)
    s.n += n >>> 0
  }
  return OK
}

/** The conditions, then the changes. All of them are made or none; then the answer has the number and the status of the one that failed. */
function transaction(s: Service, start: u32): i32 {
  const conditions = get16(s), changes = get16(s)
  let status = OK, i: u32 = 0
  for (; i < conditions && status === OK; i++) status = holds(s)
  if (status === OK) {
    status = emperor_begin(s.db!)
    if (status !== OK) return status
    for (i = 0; i < changes && status === OK; i++) status = change(s, get8(s))
    if (status === OK && !whole(s)) status = BAD_ARGUMENT
    if (status === OK) return emperor_end(s.db!)
    const undone = emperor_undo(s.db!)
    if (undone !== OK) status = undone
    i += conditions
  }
  s.n = start
  put16(s, i - 1)
  return status
}

// Reading

function get(s: Service): i32 {
  const o = openOf(s, get32(s)), id = get64(s)
  if (!whole(s)) return BAD_ARGUMENT
  if (o === null) return OTHER_TABLE
  const status = emperor_read(o!.row!, id)
  return status === OK ? writeRow(s, o!.row!) : status
}
function where(s: Service, q: emperor_query): i32 {
  const kind = get8(s)
  if (kind === 0) return emperor_where_null(q)
  if (kind === BOOL) { const v = get8(s); return v > 1 ? BAD_ARGUMENT : emperor_where_bool(q, v !== 0) }
  if (kind === I32) return emperor_where_i32(q, get32(s) | 0)
  if (kind === I64) return emperor_where_i64(q, get64(s))
  const n = get32(s), at = skip(s, n)
  if (kind !== TEXT || !s.ok) {
    s.ok = false
    return BAD_ARGUMENT
  }
  return emperor_where_text(q, s.b!.subarray(at, at + n))
}
/** One condition outside the index. Consecutive conditions with the same group number are alternatives. */
function match(s: Service, q: emperor_query): i32 {
  const group = get32(s), f = get16(s), op = get8(s)
  if (op === 9 || op === 10) return emperor_match_null(q, group, f, op === 9)
  if (op < 1 || op > 8) return BAD_ARGUMENT
  const kind = get8(s)
  if (kind === BOOL) {
    const v = get8(s)
    return v > 1 ? BAD_ARGUMENT : emperor_match_bool(q, group, f, op, v !== 0)
  }
  if (kind === I32) return emperor_match_i32(q, group, f, op, get32(s) | 0)
  if (kind === I64) return emperor_match_i64(q, group, f, op, get64(s))
  const n = get32(s), at = skip(s, n)
  if (!s.ok || kind !== TEXT) return BAD_ARGUMENT
  return emperor_match_text(q, group, f, op, s.b!.subarray(at, at + n))
}

/** Each way into an index has an equal prefix and optional inclusive ends in index order. */
function conditions(s: Service, q: emperor_query): i32 {
  const ways = get32(s)
  if (ways === 0 || ways > 65535) return BAD_ARGUMENT
  let status = OK
  for (let i: u32 = 0; i < ways; i++) {
    if (i > 0) status = emperor_where_or(q)
    const equal = get16(s)
    for (let j: u32 = 0; j < equal && status === OK && s.ok; j++) status = where(s, q)
    const ends = get8(s)
    if (!s.ok || ends > 3) return BAD_ARGUMENT
    if (status === OK && (ends & 1) !== 0) {
      status = where(s, q)
      if (status === OK) status = emperor_where_until(q)
    }
    if (status === OK && (ends & 2) !== 0) {
      status = where(s, q)
      if (status === OK) status = emperor_where_from(q)
    }
    if (!s.ok || status !== OK) return s.ok ? status : BAD_ARGUMENT
  }
  const checks = get32(s)
  if (checks > 1 << 20) return TOO_LARGE
  for (let i: u32 = 0; i < checks; i++) {
    status = match(s, q)
    if (!s.ok || status !== OK) return s.ok ? status : BAD_ARGUMENT
  }
  return s.ok ? OK : BAD_ARGUMENT
}

/** Project directly into the answer in the packed format of emperor_get_row. An empty projection gives just the row count. */
function project(s: Service, r: emperor_row, fields: Uint8Array): i32 {
  if (fields.length === 0) return OK
  let n = emperor_get_row(r, fields, s.out!.subarray(s.n))
  if (n > 0 && (n >>> 0) > s.out!.length - s.n) {
    room(s, n >>> 0)
    n = emperor_get_row(r, fields, s.out!.subarray(s.n))
  }
  if (n < 0) return failure(s)
  s.n += n >>> 0
  return OK
}

/** What the totals of a group must be, and the order by them. */
function chosen(s: Service, q: emperor_query): boolean {
  const conditions = get16(s)
  for (let i: u32 = 0; i < conditions; i++) {
    const total = get32(s), what = get8(s), less: i32 = get32(s) | 0, op = get8(s), v = get64(s)
    if (!s.ok || emperor_group_having(q, total, what, less, op, v) !== OK) return false
  }
  const parts = get16(s)
  for (let i: u32 = 0; i < parts; i++) {
    const total = get32(s), what = get8(s), less: i32 = get32(s) | 0, down = get8(s)
    if (!s.ok || down > 1 || emperor_group_order(q, total, what, less, down === 1) !== OK) return false
  }
  return s.ok
}
/** Reads what is wanted. After OK, `goFind` gives the rows. */
function prepareFind(s: Service, l: Long): i32 {
  const q = l.q!, r = l.o!.row!, mode = l.mode
  if (q.status !== OK) return q.status
  let status = conditions(s, q)
  if (status !== OK) return status
  if (mode === 1) {
    return whole(s) ? OK : BAD_ARGUMENT
  }
  const n = get16(s), at = skip(s, n)
  if (!s.ok) return BAD_ARGUMENT
  const order = s.b!.subarray(at, at + n)
  let totals: u32 = 0
  if (mode >= 2) {
    status = emperor_group_by(q, order, get64(s))
    if (status !== OK) return status
    totals = get16(s)
    for (let i: u32 = 0; i < totals; i++) {
      if (emperor_group_total(q, get16(s)) !== (i | 0) || !s.ok) return BAD_ARGUMENT
    }
    if (mode === 3 && !chosen(s, q)) return BAD_ARGUMENT
  } else if (n > 0) {
    status = emperor_query_order(q, order)
    if (status !== OK) return status
  }
  const offset = get64(s), most = get64(s), count = get16(s), start = skip(s, count)
  if (!whole(s)) return BAD_ARGUMENT
  // No repeated fields: a single large value must fit in the answer only once.
  const fields = s.b!.subarray(start, start + count)
  using seen = alloc(u8, 256)
  seen.fill(0)
  for (let i: u32 = 0; i < count; i++) {
    const f: u32 = fields[i]
    if (f >= r.table!.d!.count || seen[f] !== 0) return BAD_ARGUMENT
    seen[f] = 1
  }
  status = emperor_query_limit(q, offset, most)
  if (status !== OK) return status
  l.fields = start
  l.count = count
  l.totals = totals
  l.most = most
  l.head = s.n
  put32(s, 0)
  put8(s, 0)
  return OK
}
/** Gives the rows, or MORE when it has to go on later. */
function goFind(s: Service, l: Long): i32 {
  const q = l.q!, r = l.o!.row!, mode = l.mode, totals = l.totals, head = l.head
  if (mode === 1) {
    const n = emperor_query_count(q)
    if (n === PAUSED) return MORE
    if (n < 0n) return q.status === OK ? failure(s) : q.status
    put64(s, n)
    return OK
  }
  const fields = s.b!.subarray(l.fields, l.fields + l.count)
  let rows = l.rows, status = OK
  while (s.n - head < FULL && rows < 65536) {
    status = emperor_query_next(q, r)
    if (status === NOT_FOUND) break
    l.rows = rows
    if (status !== OK) return status
    status = project(s, r, fields)
    if (status !== OK) return status
    if (mode >= 2) {
      put64(s, emperor_group_rows(q))
      for (let i: u32 = 0; i < totals; i++) {
        for (let j: u32 = 0; j < 4; j++) put64(s, emperor_group_value(q, i, j))
      }
    }
    rows++
  }
  w32(s.out!, head, rows)
  if (status === OK && BigInt(rows) !== l.most) s.out![head + 4] = 1
  return OK
}

function find(s: Service): i32 {
  const o = openOf(s, get32(s)), mode = get8(s), n = get16(s), index = skip(s, n)
  if (!s.ok || mode > 3) return BAD_ARGUMENT
  if (o === null) return OTHER_TABLE
  const l = s.current!
  l.find = true
  l.mode = mode
  return started(s, l, o!, s.b!.subarray(index, index + n))
}

/** Up to so many rows; when there may be more, the answer ends with the place where to go on. */
function query(s: Service): i32 {
  const o = openOf(s, get32(s)), n = get16(s), index = skip(s, n)
  if (!s.ok) return BAD_ARGUMENT
  if (o === null) return OTHER_TABLE
  const l = s.current!
  l.find = false
  return started(s, l, o!, s.b!.subarray(index, index + n))
}
function started(s: Service, l: Long, o: Open, index: Uint8Array): i32 {
  l.o = o
  l.rows = 0
  l.fields = s.at
  l.head = s.n
  l.q = emperor_query_new(o.t!, index)
  let status = l.find ? prepareFind(s, l) : prepareRows(s, l) // the place of its answer is behind what these write
  if (status === OK) {
    letPause(s.db!, s.work)
    status = l.find ? goFind(s, l) : goRows(s, l)
    letPause(s.db!, 0)
    if (status === MORE) return HAS_PAUSED
  }
  emperor_query_free(l.q!)
  l.q = null
  return status
}
function prepareRows(s: Service, l: Long): i32 {
  const q = l.q!
  if (q.status !== OK) return q.status
  const values = get8(s)
  for (let i: u32 = 0; i < values; i++) {
    const status = where(s, q)
    if (status !== OK || !s.ok) return BAD_ARGUMENT
  }
  if (get8(s) !== 0 && emperor_where_from(q) !== OK) return BAD_ARGUMENT
  const most = get32(s), n = get16(s), from = skip(s, n)
  if (!whole(s) || n > MAX_KEY || most === 0) return BAD_ARGUMENT
  if (n > 0) { // behind the row that the client had last; the library does the same when a table changes during a query
    q.last!.set(s.b!.subarray(from, from + n))
    q.lastEnd = n
    q.started = true
    q.c!.status = CHANGED
  }
  l.most = BigInt(most)
  put32(s, 0)
  return OK
}
function goRows(s: Service, l: Long): i32 {
  const q = l.q!, r = l.o!.row!, most = Number(l.most), start = l.head
  let count = l.rows, status = OK
  while (count < most && s.n < FULL) {
    status = emperor_query_next(q, r)
    l.rows = count
    if (status !== OK) break
    status = writeRow(s, r)
    if (status !== OK) return status
    count++
  }
  if (status !== OK && status !== NOT_FOUND) return status
  w32(s.out!, start, count)
  const more: u32 = status === OK ? q.lastEnd : 0
  put16(s, more)
  room(s, more)
  s.out!.set(q.last!.subarray(0, more), s.n)
  s.n += more
  return OK
}
function value(s: Service): i32 {
  const bucket = get32(s), n = get16(s), k = skip(s, n)
  if (!whole(s)) return BAD_ARGUMENT
  let size = emperor_get(s.db!, bucket, s.b!.subarray(k, k + n), s.out!.subarray(s.n))
  if (size > 0 && (size >>> 0) > s.out!.length - s.n) {
    room(s, size >>> 0)
    size = emperor_get(s.db!, bucket, s.b!.subarray(k, k + n), s.out!.subarray(s.n))
  }
  if (size === -1) return NOT_FOUND
  if (size < 0) return failure(s)
  s.n += size >>> 0
  return OK
}
/** Up to so many keys with their values, from a key on, or behind it. */
function scan(s: Service): i32 {
  const bucket = get32(s), n = get16(s), k = skip(s, n), behind = get8(s), most = get32(s), start = s.n
  if (!whole(s) || n > MAX_KEY || most === 0 || behind > 1) return BAD_ARGUMENT
  const c = emperor_scan_new(s.db!, bucket, s.b!.subarray(k, k + n))
  if (behind === 1) {
    c.started = true
    c.has = true
    c.c!.status = CHANGED
  }
  let count: u32 = 0, status = OK
  put32(s, 0)
  while (count < most && s.n < FULL) {
    status = emperor_scan_next(c)
    if (status !== OK) break
    put16(s, c.lastEnd)
    room(s, c.lastEnd + 4 + c.size)
    s.n += emperor_scan_key(c, s.out!.subarray(s.n)) >>> 0
    put32(s, c.size)
    const size = emperor_scan_value(c, s.out!.subarray(s.n))
    if (size < 0) {
      status = failure(s)
      break
    }
    s.n += size >>> 0
    count++
  }
  emperor_scan_free(c)
  if (status !== OK && status !== NOT_FOUND) return status
  w32(s.out!, start, count)
  put8(s, status === OK ? 1 : 0)
  return OK
}

function act(s: Service, what: u32, start: u32): i32 {
  if (!allowed(s.right, what)) return NOT_ALLOWED
  if (what === LIMIT) return limit(s)
  if (emperor_status(s.db!) !== OK) return emperor_status(s.db!)
  if (what === GET) return get(s)
  if (what === QUERY) return query(s)
  if (what === FIND) return find(s)
  if (what === VALUE) return value(s)
  if (what === SCAN) return scan(s)
  if (what === TRANSACTION) return transaction(s, start)
  if (what === TABLE) return table(s)
  if (what === PING) return whole(s) ? OK : BAD_ARGUMENT
  if (what === COUNT) {
    const o = openOf(s, get32(s))
    if (!whole(s)) return BAD_ARGUMENT
    if (o === null) return OTHER_TABLE
    put64(s, BigInt.asIntN(64, emperor_table_rows(o!.t!)))
    return OK
  }
  if (what === BUCKET) {
    const n = get16(s), at = skip(s, n)
    if (!whole(s)) return BAD_ARGUMENT
    const limited = s.right < MANAGING
    if (limited) s.db!.e!.readOnly = true
    const bucket = emperor_bucket(s.db!, s.b!.subarray(at, at + n))
    if (limited) s.db!.e!.readOnly = false
    if (bucket === 0) return limited && n > 0 && emperor_status(s.db!) === OK ? NOT_ALLOWED : failure(s)
    put32(s, bucket)
    return OK
  }
  // A change on its own is a transaction of one, so that a message with something behind the change leaves nothing.
  let status = emperor_begin(s.db!)
  if (status !== OK) return status
  status = change(s, what)
  if (status === OK && !whole(s)) status = BAD_ARGUMENT
  if (status === OK) return emperor_end(s.db!)
  const undone = emperor_undo(s.db!)
  return undone === OK ? status : undone
}
/** What is not named here needs all rights, so that nobody gets something new by accident. */
export function allowed(right: u32, what: u32): boolean {
  if (what === PING || what === LIMIT || what === TABLE || what === GET || what === QUERY || what === FIND || what === COUNT || what === BUCKET || what === VALUE || what === SCAN) return right >= READING
  if (what === INSERT || what === UPDATE || what === DELETE || what === ADD || what === PUT || what === REMOVE || what === TRANSACTION) return right >= WRITING
  return right >= MANAGING
}
/** From now on this client may do less. It never gets back what it gave up. */
function limit(s: Service): i32 {
  const right = get8(s)
  if (!whole(s) || right < READING || right > MANAGING) return BAD_ARGUMENT
  if (right > s.right) return NOT_ALLOWED
  s.right = right
  return OK
}
/**
 * Answers the message in `b[at..end]`: number, what to do, and the rest. The answer is added to `out`, with its length in front.
 * False when it is no message at all.
 */
export function answer(s: Service, b: Uint8Array, at: u32, end: u32): boolean {
  if (end - at < 5) return false
  s.b = b
  s.at = at + 5
  s.end = end
  s.ok = true
  const start = s.n
  put32(s, 0)
  put32(s, r32(b, at))
  put8(s, 0)
  const what: u32 = b[at + 4], status = act(s, what, s.n)
  if (status === HAS_PAUSED) {
    pause(s, b, at, end, start)
    return true
  }
  if (status !== OK && what !== TRANSACTION) {
    s.n = start + 9
    if (what === TABLE) put32(s, s.mistake >>> 0)
  }
  s.out![start + 8] = status >>> 0
  w32(s.out!, start, s.n - start - 4)
  return true
}
// Queries that go on in steps. What was read before the first pause is the state of now: nobody changes anything until then.

/** Puts the query of this message aside. What there is of its answer goes with it. */
function pause(s: Service, b: Uint8Array, at: u32, end: u32, start: u32): void {
  const l = s.current!, e = s.db!.e!
  s.current = new Long()
  l.b = copyOf(b.subarray(at, end))
  l.fields -= at
  l.head -= start
  l.n = s.n - start
  l.seen = seenSeq(e)
  l.view = openView(e)
  if (l.view < 0) fromStart(s, l) // too many: it waits until one of them is done
  else {
    l.out = alloc(u8, 2 * l.n + 65536)
    l.out!.set(s.out!.subarray(start, s.n))
  }
  s.n = start
  s.paused = l
  append(s, l)
}
function append(s: Service, l: Long): void {
  l.next = null
  if (s.longs === null) {
    s.longs = l
    return
  }
  let last = s.longs!
  while (last.next !== null) last = last.next!
  last.next = l
}
function unlink(s: Service, l: Long): void {
  if (s.longs === l) {
    s.longs = l.next
    return
  }
  let before = s.longs!
  while (before.next !== l) before = before.next!
  before.next = l.next
}
/** Lets go of all that the query has done. */
function fromStart(s: Service, l: Long): void {
  if (l.view >= 0) closeView(s.db!.e!, l.view >>> 0)
  l.view = -1
  if (l.q !== null) emperor_query_free(l.q!)
  l.q = null
  if (l.out !== null) free(l.out!)
  l.out = null
}
/** Ends it without an answer. */
export function dropLong(s: Service, l: Long): void {
  unlink(s, l)
  fromStart(s, l)
  if (l.b !== null) free(l.b!)
  free(l)
}
/**
 * The next of them goes on a little; there is one. Gives the connection it belongs to when the query is over: its answer is in `out`
 * then, or it had to begin again and is in `paused`. Otherwise -1.
 */
export function goOnWithLong(s: Service): i32 {
  const e = s.db!.e!
  let l = s.longs!
  while (l.q === null && !l.atOnce && !hasPlace(e) && l.next !== null) l = l.next! // those that have a place come before
  unlink(s, l)
  const owner: i32 = l.owner | 0
  s.n = 0
  if (l.q === null) {
    const b = l.b!, atOnce = l.atOnce, work = s.work
    free(l)
    e.seen = 0n
    if (atOnce) s.work = 0
    answer(s, b, 0, b.length)
    s.work = work
    free(b)
    return owner
  }
  if (!enterView(e, l.view >>> 0)) {
    fromStart(s, l)
    l.atOnce = true
    append(s, l)
    return -1
  }
  const out = s.out!, used = quartersUsed(e)
  e.seen = l.seen
  s.out = l.out
  s.n = l.n
  s.b = l.b
  letPause(s.db!, used < 2 ? s.work : used === 2 ? 8 * s.work : 64 * s.work) // it hurries before its state is lost
  const status = l.find ? goFind(s, l) : goRows(s, l)
  letPause(s.db!, 0)
  leaveView(e, l.view >>> 0)
  l.out = s.out
  l.n = s.n
  l.seen = seenSeq(e)
  s.out = out
  s.n = 0
  if (status === MORE) {
    append(s, l)
    return -1
  }
  const n: u32 = status === OK ? l.n : 9
  l.out![8] = status >>> 0
  w32(l.out!, 0, n - 4)
  room(s, n)
  s.out!.set(l.out!.subarray(0, n))
  s.n = n
  fromStart(s, l)
  free(l.b!)
  free(l)
  return owner
}

/** An answer that has only a status, for what is not done here. */
export function onlyStatus(s: Service, number: u32, status: i32): void {
  put32(s, 5)
  put32(s, number)
  put8(s, status >>> 0)
}
/** The next answers start from nothing; a large one does not keep its memory. */
export function emptyOut(s: Service): void {
  s.n = 0
  if (s.out!.length <= 1 << 20) return
  free(s.out!)
  s.out = alloc(u8, 65536)
}

// What regular files see of a service, for tests: its fields are for native files only.
/** Forgets the answers so far. */
export function clearAnswers(s: Service): void { s.n = 0 }
/** The size of the answers so far. */
export function answerSize(s: Service): u32 { return s.n }
export function copyAnswer(s: Service, out: Uint8Array): void { out.set(s.out!.subarray(0, s.n)) }
/** Whether nothing behind the end of the last message was read. */
export function readInside(s: Service): boolean { return s.at <= s.end }
/** The number of the table that was opened last, 0 without one. */
export function newestTable(s: Service): u32 { return s.first === null ? 0 : s.first!.number }
/** Queries make way after so much work. */
export function setWork(s: Service, work: u32): void { s.work = work }
/** Whether the last message was a query that has made way; its answer belongs to this owner. */
export function wasPaused(s: Service, owner: u32): boolean {
  if (s.paused === null) return false
  s.paused!.owner = owner
  s.paused = null
  return true
}
export function hasLongs(s: Service): boolean { return s.longs !== null }
/** The query of this owner is not wanted any more. */
export function giveUp(s: Service, owner: u32): void {
  let l = s.longs
  while (l !== null && l!.owner !== owner) l = l!.next
  if (l !== null) dropLong(s, l!)
}
/** How many queries have lost their state and will go to their end at once. */
export function atOnceCount(s: Service): u32 {
  let n: u32 = 0
  for (let l = s.longs; l !== null; l = l!.next) if (l!.atOnce) n++
  return n
}
