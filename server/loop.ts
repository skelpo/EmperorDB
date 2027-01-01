"use native"
// The server's loop: many connections on one thread. Whole messages are answered at once, but an answer leaves only when
// everything it tells of is safe on the disk. Syncs run on a second thread, and all changes made meanwhile share the next one.
import { alloc, free, i32, type i64, join, type Structs, thread, type Thread, type u32, u32 as U32, type u64, u8 } from "@perryts/native"
import { close, errno, read, write } from "@perryts/native/c"
import { r32 } from "../src/bytes.ts"
import { seenSeq } from "../src/access.ts"
import { beginBackup, stepBackup } from "../src/backup.ts"
import { diskSync } from "../src/disk.ts"
import { BAD_ARGUMENT, type Engine, IN_USE, IO_ERROR, MORE, OK } from "../src/engine.ts"
import { makeFolder } from "../src/folder.ts"
import { acceptOne, allowFiles, closeSocket, give, interest, listenAt, newPipe, newPoll, type Poll, READ, take, ticks, wait, watchEnd, WRITE } from "../src/net.ts"
import { commit, synced, writeGroup } from "../src/store.ts"
import { allowed, answer, BACKUP, dropLong, emptyOut, goOnWithLong, type Long, MANAGING, onlyStatus, type Service, tidyService } from "./answer.ts"

const MOST = 1024, FIRST: u32 = 32768 // connections, bytes of a new buffer
const MOST_MESSAGE: u32 = 128 << 20 // what follows its length
const TURN: u32 = 65536, MANY: u32 = 256 // bytes of answers and messages after which the next connection has its turn
const WAITING: u32 = 1 << 20 // a client that does not take its answers gets no more of them
// Rows that a query looks at before others have their turn: when there are others, and when there are none. A row takes some 30 ns, so
// whoever comes waits for less than a millisecond in both cases.
const WORK: u32 = 2000, WORK_ALONE: u32 = 20000
const FREE = 0, IN = 1
const LISTENER: u64 = 0xffffffff00000001n, END: u64 = 0xffffffff00000002n, WAKE: u64 = 0xffffffff00000003n
const SECOND: i64 = 1000000n

export class Conn {
  fd: i32 = -1
  phase: u32 = 0
  generation: u32 = 0
  waits: u32 = 0 // READ, WRITE
  b: Uint8Array | null = null // what has come: from `at` to `n`
  n: u32 = 0
  at: u32 = 0
  more: boolean = false // the system may have more of it, and does not say so again
  last: boolean = false // the other side sends no more
  again: boolean = false // it is in the queue
  backing: boolean = false // it waits for its backup, and so does all that came after
  long: Long | null = null // it waits for this query, and so does all that came after
  out: Uint8Array | null = null // answers: up to `from` they are sent, up to `safe` they may be, up to `end` they are written
  from: u32 = 0
  safe: u32 = 0
  end: u32 = 0
  covered: u32 = 0 // up to here they are safe when the sync under way has ended
  need: u64 = 0n // the last change that the answers behind `safe` tell of
  right: u32 = 0 // what it may do
}
class Job {
  ask: i32 = -1
  told: i32 = -1
  log0: i32 = -1
  log1: i32 = -1
}
export class Loop {
  poll: Poll | null = null
  service: Service | null = null
  e: Engine | null = null
  listener: i32 = -1
  accepting: boolean = false
  conns: Structs<Conn> | null = null
  free: Uint32Array | null = null
  freeCount: u32 = 0
  events: u32 = 0
  event: u32 = 0
  queue: Uint32Array | null = null
  queueAt: u32 = 0
  queueEnd: u32 = 0
  one: Int32Array | null = null
  byte: Uint8Array | null = null
  greeting: Uint8Array | null = null // what the server says first
  now: i64 = 0n
  second: i64 = 0n
  held: u32 = 0 // connections with answers that are not safe yet
  ended: boolean = false
  woken: boolean = false
  // syncs
  thread: Thread | null = null
  ask: i32 = -1
  told: i32 = -1
  flight: boolean = false
  flightSeq: u64 = 0n
  started: i64 = 0n
  expected: u32 = 0
  deadline: i64 = 0n
  looked: boolean = false
  since: i64 = 0n // when the last sync has ended
  answered: u32 = 0 // how many were told then
  back: i64 = -1n // how long it took until all were back whom it had kept waiting; -1: they are not yet
  patient: boolean = true // the next sync waits for them
  most: u32 = 0 // of `held` since the last sync
  grown: i64 = 0n // when it became more
  quiet: i64 = 0n // when nobody has come for so long, nobody will
  // the backup under way
  backups: Uint8Array | null = null // the folder they go to, with a `/`; empty when there are none
  busy: boolean = false // others were answered since the last step of a query
  backing: boolean = false
  backer: u32 = 0
  backerGeneration: u32 = 0
  backupNumber: u32 = 0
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

/** Null when there can be no socket at `path`. With `parent` it also ends when nobody holds the other end of the standard input any more. */
export function newLoop(service: Service, path: Uint8Array, greeting: Uint8Array, backups: Uint8Array, parent: boolean): Loop | null {
  allowFiles(BigInt(MOST + 64))
  const listener = listenAt(path)
  if (listener < 0) return null
  const s = new Loop(), e = service.db!.e!, j = new Job(), fds = alloc(i32, 2)
  s.service = service
  service.work = WORK
  s.e = e
  s.listener = listener
  s.poll = newPoll()
  s.greeting = alloc(u8, greeting.length)
  s.greeting!.set(greeting)
  s.backups = alloc(u8, backups.length)
  s.backups!.set(backups)
  s.one = alloc(i32, 1)
  s.byte = alloc(u8, 1)
  s.free = alloc(U32, MOST)
  s.queue = alloc(U32, 2 * MOST)
  s.conns = alloc(Conn, MOST)
  for (let i: u32 = 0; i < MOST; i++) {
    s.conns![i].fd = -1
    s.free![i] = MOST - 1 - i
  }
  s.freeCount = MOST
  s.now = ticks(s.poll!)
  s.second = s.now + SECOND
  j.log0 = e.logFile0
  j.log1 = e.logFile1
  if (!newPipe(fds, true)) return null
  j.ask = fds[0]
  s.ask = fds[1]
  if (!newPipe(fds, false)) return null
  s.told = fds[0]
  j.told = fds[1]
  free(fds)
  if (!interest(s.poll!, s.told, 0, READ, WAKE) || !watchEnd(s.poll!, END)) return null
  if (parent && !interest(s.poll!, 0, 0, READ, END)) return null
  s.accepting = interest(s.poll!, listener, 0, READ, LISTENER)
  e.shared = true
  s.thread = thread(work, j)
  return s
}

// Connections

function want(s: Loop, i: u32, what: u32): void {
  const c = s.conns![i]
  if (c.waits !== what && interest(s.poll!, c.fd, c.waits, what, (BigInt(c.generation) << 32n) | BigInt(i))) c.waits = what
}
function enqueue(s: Loop, i: u32): void {
  const c = s.conns![i]
  if (c.again) return
  c.again = true
  s.queue![s.queueEnd] = i
  s.queueEnd = (s.queueEnd + 1) % (2 * MOST)
}
function drop(s: Loop, i: u32): void {
  const c = s.conns![i]
  if (c.phase === FREE) return
  if (c.safe < c.end) s.held--
  if (c.long !== null) dropLong(s.service!, c.long!)
  c.long = null
  closeSocket(c.fd) // and with it all interest in it
  c.fd = -1
  c.phase = FREE
  c.waits = 0
  c.generation = (c.generation + 1) & 0x7fffffff
  free(c.b!)
  c.b = null
  if (c.out !== null) free(c.out!)
  c.out = null
  s.free![s.freeCount] = i
  s.freeCount++
  if (!s.accepting) s.second = 0n // others wait for this place
}
function acceptAll(s: Loop): void {
  while (s.freeCount > 0) {
    const fd = acceptOne(s.listener, s.one!)
    if (fd === -1) return
    if (fd < 0) break
    s.freeCount--
    const i = s.free![s.freeCount], c = s.conns![i]
    c.fd = fd
    c.phase = IN
    c.right = MANAGING
    c.waits = 0
    c.b = alloc(u8, FIRST)
    c.n = 0
    c.at = 0
    c.more = false
    c.last = false
    c.backing = false
    c.from = 0
    c.safe = 0
    c.end = 0
    c.covered = 0
    c.need = 0n
    want(s, i, READ)
    if (c.waits === 0 || !say(s, i, s.greeting!, s.greeting!.length)) drop(s, i)
  }
  // No room for more: they wait in the system until `tick` looks again.
  if (interest(s.poll!, s.listener, READ, 0, LISTENER)) s.accepting = false
}

/** Adds bytes that are safe to the answers, and sends them. False when the connection has failed. */
function say(s: Loop, i: u32, b: Uint8Array, n: u32): boolean {
  append(s, i, b, 0, n)
  s.conns![i].safe = s.conns![i].end
  return send(s, i)
}
function append(s: Loop, i: u32, b: Uint8Array, at: u32, n: u32): void {
  const c = s.conns![i]
  if (c.out === null) c.out = alloc(u8, n > FIRST ? n : FIRST)
  if (c.out!.length - c.end < n) {
    const old = c.out!, size: u32 = c.end - c.from
    let room: u32 = old.length
    while (room < 2 * (size + n)) room = room * 2
    const b2 = alloc(u8, room)
    b2.set(old.subarray(c.from, c.end))
    free(old)
    c.out = b2
    c.safe -= c.from
    c.end -= c.from
    c.covered = c.covered > c.from ? c.covered - c.from : 0
    c.from = 0
  }
  c.out!.set(b.subarray(at, at + n), c.end)
  c.end += n
}
/** Sends what may be sent. False when the connection has failed. */
function send(s: Loop, i: u32): boolean {
  const c = s.conns![i]
  while (c.from < c.safe) {
    const n = give(c.fd, c.out!, c.from, c.safe - c.from)
    if (n === -1) {
      want(s, i, c.last ? WRITE : READ | WRITE)
      return true
    }
    if (n < 0) return false
    c.from += n >>> 0
  }
  want(s, i, c.last ? 0 : READ)
  if (c.from === c.end) {
    c.from = 0
    c.safe = 0
    c.end = 0
    c.covered = 0
    if (c.out !== null && c.out!.length > FIRST) {
      free(c.out!)
      c.out = null
    }
  }
  return true
}

/** Takes what has come. False when the connection has failed. */
function receive(s: Loop, i: u32): boolean {
  const c = s.conns![i]
  if (c.at === c.n) {
    c.at = 0
    c.n = 0
    if (c.b!.length > FIRST) {
      free(c.b!)
      c.b = alloc(u8, FIRST)
    }
  } else if (c.at > 0 && c.n === c.b!.length) {
    c.b!.copyWithin(0, c.at, c.n)
    c.n -= c.at
    c.at = 0
  }
  if (c.n - c.at >= 4) { // room for all of the message
    const size: u32 = r32(c.b!, c.at)
    if (size <= MOST_MESSAGE && size + 4 > c.b!.length) {
      // Memory comes with the bytes: who only says that much will come gets little.
      const have: u32 = c.n - c.at, room: u32 = c.n < c.b!.length ? c.b!.length : 4 * c.b!.length < size + 4 ? 4 * c.b!.length : size + 4
      if (room > c.b!.length) {
        const b = alloc(u8, room)
        b.set(c.b!.subarray(c.at, c.n))
        free(c.b!)
        c.b = b
        c.at = 0
        c.n = have
      }
    }
  }
  if (c.n === c.b!.length) return true
  const got = take(c.fd, c.b!, c.n, c.b!.length - c.n)
  if (got === -2) return false
  if (got === 0) c.last = true
  if (got <= 0) c.more = false
  else c.n += got >>> 0
  return true
}
/** Whether a whole message has come. */
function whole(c: Conn): boolean { return c.n - c.at >= 4 && c.n - c.at - 4 >= r32(c.b!, c.at) }

/** One turn of a connection: takes what has come, answers it, and sends what may be sent. */
function turn(s: Loop, i: u32): void {
  const c = s.conns![i], service = s.service!, e = s.e!
  if (c.phase === FREE) return
  if (c.backing) {
    want(s, i, 0)
    return
  }
  if (c.long !== null) { // only to see whether the client is still there: nobody works on for one who has gone
    while (c.more && (c.n < c.b!.length || c.at > 0)) if (!receive(s, i) || c.last) {
      drop(s, i)
      return
    }
    return
  }
  if (c.end - c.from > WAITING) { // it comes back when some of them have gone
    want(s, i, c.from < c.safe ? WRITE : 0)
    return
  }
  if (c.more && !receive(s, i)) {
    drop(s, i)
    return
  }
  e.seen = 0n
  service.right = c.right
  emptyOut(service)
  let count: u32 = 0
  while (whole(c) && service.n < TURN && count < MANY && !c.backing && c.long === null) {
    const at = c.at + 4, end = at + r32(c.b!, c.at)
    if (end - at < 5 || end - at > MOST_MESSAGE) break
    if (c.b![at + 4] === BACKUP && allowed(service.right, BACKUP)) startBackup(s, i, at, end)
    else answer(service, c.b!, at, end)
    takePaused(s, i)
    c.at = end
    count++
  }
  c.right = service.right
  const bad = c.n - c.at >= 4 && (r32(c.b!, c.at) < 5 || r32(c.b!, c.at) > MOST_MESSAGE)
  if (count > 0) s.busy = true
  if (service.n > 0) addAnswers(s, i)
  if (!send(s, i)) {
    drop(s, i)
    return
  }
  if (bad) { // what follows is no message either: it ends when the answers are gone
    c.last = true
    c.more = false
    c.at = c.n
  }
  if (c.long !== null) return
  if (!c.backing && (c.more || whole(c))) enqueue(s, i)
  else leave(s, i)
}
/** What the service has written is for this client, as soon as all that it tells of is safe. */
function addAnswers(s: Loop, i: u32): void {
  const c = s.conns![i], e = s.e!, seen = seenSeq(e), was = c.safe < c.end
  append(s, i, s.service!.out!, 0, s.service!.n)
  if (!was && seen <= e.durable) {
    c.safe = c.end
    return
  }
  if (!was) {
    s.held++
    if (s.held === s.expected && s.back < 0n) s.back = ticks(s.poll!) - s.since
  }
  if (seen > c.need) c.need = seen
}
function takePaused(s: Loop, i: u32): void {
  const service = s.service!
  if (service.paused === null) return
  s.conns![i].long = service.paused
  service.paused!.owner = i
  service.paused = null
}
/** One of the queries that have made way for others has its turn. */
function goOnWithQuery(s: Loop): void {
  const service = s.service!
  emptyOut(service)
  service.work = s.busy ? WORK : WORK_ALONE
  s.busy = false
  const who = goOnWithLong(service)
  service.work = WORK
  if (who < 0) return
  const i: u32 = who >>> 0, c = s.conns![i]
  c.long = null
  takePaused(s, i)
  if (c.long !== null) return
  addAnswers(s, i)
  if (!send(s, i)) drop(s, i)
  else enqueue(s, i)
}
/** Closes a connection that will ask nothing more and has all its answers. */
function leave(s: Loop, i: u32): void {
  const c = s.conns![i]
  if (c.last && c.from === c.end && !c.backing && c.long === null && !c.again && !whole(c)) drop(s, i)
}

// Backups go on between the requests, one at a time.

function startBackup(s: Loop, i: u32, at: u32, end: u32): void {
  const c = s.conns![i], b = c.b!, number = r32(b, at), n: u32 = end - at < 7 ? 0 : b[at + 5] | (b[at + 6] << 8), from: u32 = at + 7, folder = s.backups!
  let status = folder.length === 0 || n === 0 || n > 200 || from + n !== end || b[from] === 46 ? BAD_ARGUMENT : OK
  for (let k: u32 = 0; k < n && status === OK; k++) {
    const x = b[from + k]
    if (!((x >= 97 && x <= 122) || (x >= 65 && x <= 90) || (x >= 48 && x <= 57) || x === 45 || x === 46 || x === 95)) status = BAD_ARGUMENT
  }
  if (status === OK && s.backing) status = IN_USE
  if (status === OK) {
    using path = alloc(u8, folder.length + n)
    path.set(folder)
    path.set(b.subarray(from, from + n), folder.length)
    status = makeFolder(path) ? beginBackup(s.e!, path) : IO_ERROR
  }
  if (status !== OK) {
    onlyStatus(s.service!, number, status)
    return
  }
  s.backing = true
  s.backer = i
  s.backerGeneration = c.generation
  s.backupNumber = number
  c.backing = true
}
function goOnWithBackup(s: Loop): void {
  const status = stepBackup(s.e!, false)
  if (status === MORE) return
  s.backing = false
  const i = s.backer, c = s.conns![i]
  if (c.phase !== IN || c.generation !== s.backerGeneration) return // the client has gone; the copy is there
  c.backing = false
  emptyOut(s.service!)
  onlyStatus(s.service!, s.backupNumber, status)
  const was = c.safe < c.end
  append(s, i, s.service!.out!, 0, s.service!.n)
  if (!was) c.safe = c.end
  if (!send(s, i)) drop(s, i)
  else enqueue(s, i)
}

// Waiting and syncs

function rest(s: Loop, us: i64): void {
  const p = s.poll!
  s.events = wait(p, us)
  s.now = ticks(p)
  for (s.event = 0; s.event < s.events; s.event++) {
    const who = p.who![s.event], what = p.what![s.event]
    if (who === WAKE) s.woken = true
    else if (who === END) s.ended = true
    else if (who === LISTENER) acceptAll(s)
    else {
      const i: u32 = Number(who & 0xffffffffn), c = s.conns![i]
      if (c.phase === FREE || c.generation !== (Number(who >> 32n) >>> 0)) continue
      if ((what & WRITE) !== 0 && !send(s, i)) {
        drop(s, i)
        continue
      }
      if ((what & READ) !== 0 && !c.last) c.more = true
      enqueue(s, i)
    }
  }
  if (s.now >= s.second) tick(s)
}
/** A few times a second: room for new connections. */
function tick(s: Loop): void {
  s.second = s.now + SECOND / 4n
  if (!s.accepting && s.freeCount > 0) s.accepting = interest(s.poll!, s.listener, 0, READ, LISTENER)
}
/** Tells whose answers have become safe. After an error nobody is told that something was saved. */
function release(s: Loop, ok: boolean): void {
  const durable = s.e!.durable, all = durable === s.e!.seq
  for (let i: u32 = 0; i < MOST && s.held > 0; i++) {
    const c = s.conns![i]
    if (c.phase !== IN || c.safe === c.end) continue
    if (!ok) {
      drop(s, i)
      continue
    }
    if (all || c.need <= durable) c.safe = c.end
    else if (c.covered > c.safe) c.safe = c.covered
    c.covered = 0
    if (c.safe === c.end) s.held--
    if (!send(s, i)) drop(s, i)
    else enqueue(s, i)
  }
}
function begin(s: Loop): void {
  const e = s.e!, status = writeGroup(e)
  if (!e.unsynced) { // an error, or a checkpoint, which has waited itself
    release(s, status === OK)
    return
  }
  for (let i: u32 = 0; i < MOST; i++) if (s.conns![i].phase === IN) s.conns![i].covered = s.conns![i].end
  s.flight = true
  s.flightSeq = e.seq
  s.started = ticks(s.poll!)
  s.byte![0] = e.groupLog
  write(s.ask, s.byte!, 1n)
}
function landed(s: Loop): void {
  if (take(s.told, s.byte!, 0, 1) !== 1) return
  const status = synced(s.e!, s.flightSeq, s.byte![0] === 1), now = ticks(s.poll!)
  s.flight = false
  s.expected = s.held
  const took: i64 = now - s.started
  s.deadline = now + took
  s.quiet = took / 4n
  // It pays when all are back in less time than a sync takes. Many who come through the gate need longer, and then it is better to take
  // turns. When they do, only some of them came back, and all would need longer by as much as they are more.
  s.patient = s.back >= 0n && Number(s.back) * s.expected < Number(took) * s.answered
  s.since = now
  s.back = -1n
  s.grown = now
  s.most = 0
  release(s, status === OK)
  s.answered = s.expected - s.held
}

/**
 * How long the next sync still waits for those who have just been told: they often come back at once with their next change. Without
 * them they would have to wait for all of it and then for their own, so half of the clients would always wait for the other half.
 */
function patience(s: Loop): i64 {
  const now = ticks(s.poll!)
  if (s.held > s.most) {
    s.most = s.held
    s.grown = now
  }
  const until: i64 = s.grown + s.quiet
  return (until < s.deadline ? until : s.deadline) - now
}
/** Works until the program is asked to end or the database has failed. */
export function run(s: Loop): void {
  const e = s.e!
  while (true) {
    // Everyone in the queue has one turn. Then the others are looked at too, however much one of them sends.
    if (s.queueAt !== s.queueEnd) {
      const end = s.queueEnd
      while (s.queueAt !== end) {
        const i = s.queue![s.queueAt]
        s.queueAt = (s.queueAt + 1) % (2 * MOST)
        s.conns![i].again = false
        turn(s, i)
      }
      rest(s, 0n)
    }
    if (s.woken) {
      s.woken = false
      landed(s)
    }
    if (s.ended || e.status !== OK) return
    if (s.backing) goOnWithBackup(s)
    if (s.service!.longs !== null) goOnWithQuery(s)
    if (!s.flight && e.seq > e.durable) {
      const left = s.patient && s.held < s.expected ? patience(s) : 0n
      if (left > 0n) {
        if (s.queueAt === s.queueEnd) rest(s, s.service!.longs === null ? left : 0n)
        continue
      }
      if (s.queueAt === s.queueEnd) {
        if (!s.looked) { // whoever has come in the meantime can still be part of it
          s.looked = true
          rest(s, 0n)
          continue
        }
      }
      s.looked = false
      begin(s)
    }
    if (s.held > 0 && e.seq === e.durable) release(s, true) // a checkpoint has made it safe
    if (s.queueAt !== s.queueEnd) continue
    rest(s, 0n) // building an index goes on only when nobody asks for anything
    if (s.service!.longs !== null) continue
    if (s.queueAt === s.queueEnd && !s.woken && !s.ended && !tidyService(s.service!, 50)) rest(s, s.backing ? 1000n : SECOND / 4n)
  }
}
/** Saves everything, tells all who wait, and closes the connections. The database is still open after it. */
export function finish(s: Loop): i32 {
  const e = s.e!
  close(s.ask)
  join(s.thread!)
  if (s.flight) landed(s)
  const status = commit(e)
  release(s, status === OK)
  for (let i: u32 = 0; i < MOST; i++) drop(s, i)
  closeSocket(s.listener)
  closeSocket(s.told)
  return status
}
