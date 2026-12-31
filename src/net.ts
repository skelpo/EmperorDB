"use native"
// Sockets, and waiting for many of them at once: kqueue on macOS, epoll on Linux. Functions of the system, called directly.
import { alloc, i32, i64, type u32, u32 as U32, u64, u8 } from "@perryts/native"
import { close, errno, fcntl, read, unlink, write } from "@perryts/native/c"

declare const __platform__: number // of Perry: 0 is macOS, 4 is Linux
declare function socket(domain: i32, type: i32, protocol: i32): i32
declare function setsockopt(fd: i32, level: i32, name: i32, value: Int32Array, n: u32): i32
declare function bind(fd: i32, address: Uint8Array, n: u32): i32
declare function listen(fd: i32, waiting: i32): i32
declare function accept(fd: i32, address: u64, n: u64): i32
declare function shutdown(fd: i32, how: i32): i32
declare function pipe(fds: Int32Array): i32
declare function signal(n: i32, what: u64): u64
declare function clock_gettime(clock: i32, time: BigInt64Array): i32
declare function kqueue(): i32
declare function kevent(q: i32, changes: BigUint64Array, n: i32, events: BigUint64Array, room: i32, time: BigInt64Array): i32
declare function epoll_create1(flags: i32): i32
declare function epoll_ctl(q: i32, what: i32, fd: i32, event: Uint32Array): i32
declare function epoll_wait(q: i32, events: Uint32Array, room: i32, ms: i32): i32
declare function sigprocmask(how: i32, set: BigUint64Array, old: u64): i32
declare function signalfd(fd: i32, set: BigUint64Array, flags: i32): i32
declare function chmod(path: Uint8Array, mode: u32): i32
declare function getrlimit(what: i32, limit: BigUint64Array): i32
declare function setrlimit(what: i32, limit: BigUint64Array): i32

const MAC = __platform__ === 0
const ROOM = 256, SIGINT = 2, SIGPIPE = 13, SIGTERM = 15
export const READ = 1, WRITE = 2, LAST = 4 // the other side sends no more

/** The sockets that are waited for. `who[i]` and `what[i]` are the events of the last `wait`. */
export class Poll {
  q: i32 = -1
  events: BigUint64Array | null = null
  small: Uint32Array | null = null
  change: BigUint64Array | null = null
  changeSmall: Uint32Array | null = null
  time: BigInt64Array | null = null
  who: BigUint64Array | null = null
  what: Uint32Array | null = null
  stride: u32 = 3 // of epoll_event in words: packed on x86-64, not on ARM
  stopper: i32 = -1
}

function unblock(fd: i32): boolean { return fcntl(fd, 4, (MAC ? 4 : 2048) | 2) !== -1 && fcntl(fd, 2, 1) !== -1 }

export function newPoll(): Poll {
  const p = new Poll()
  p.time = alloc(i64, 2)
  p.who = alloc(u64, ROOM)
  p.what = alloc(U32, ROOM)
  if (MAC) {
    p.events = alloc(u64, 4 * ROOM)
    p.change = alloc(u64, 4)
    p.q = kqueue()
    return p
  }
  p.small = alloc(U32, 4 * ROOM)
  p.changeSmall = alloc(U32, 4)
  p.q = epoll_create1(0x80000)
  // How far events are apart: an event is asked for whose words are known.
  const fds = alloc(i32, 2), one = alloc(u8, 1)
  if (pipe(fds) === 0) {
    const c = p.changeSmall!
    write(fds[1], one, 1n)
    c[0] = 1
    c[1] = 7
    c[2] = 7
    c[3] = 9
    epoll_ctl(p.q, 1, fds[0], c)
    if (epoll_wait(p.q, p.small!, 1, 0) === 1 && p.small![2] === 9) p.stride = 4
    close(fds[0])
    close(fds[1])
  }
  return p
}

function changeOne(p: Poll, fd: i32, filter: u64, flags: u64, who: u64): boolean {
  const c = p.change!
  c[0] = BigInt(fd >>> 0)
  c[1] = filter | (flags << 16n)
  c[2] = 0n
  c[3] = who
  p.time![0] = 0n
  p.time![1] = 0n
  return kevent(p.q, c, 1, p.events!, 0, p.time!) !== -1
}
/** On macOS READ comes once for all that has arrived (EV_CLEAR): whoever takes less has to come back on its own.
 * Changes what is waited for on `fd` from `was` to `want`, both of READ and WRITE. `who` comes back with each event. */
export function interest(p: Poll, fd: i32, was: u32, want: u32, who: u64): boolean {
  if (MAC) {
    let ok = true
    if (((was ^ want) & READ) !== 0) ok = changeOne(p, fd, 0xffffn, (want & READ) !== 0 ? 0x21n : 2n, who)
    if (((was ^ want) & WRITE) !== 0) ok = changeOne(p, fd, 0xfffen, (want & WRITE) !== 0 ? 1n : 2n, who) && ok
    return ok
  }
  const c = p.changeSmall!, at: u32 = p.stride - 2
  c[0] = ((want & READ) !== 0 ? 1 : 0) | ((want & WRITE) !== 0 ? 4 : 0)
  c[at] = Number(who & 0xffffffffn)
  c[at + 1] = Number(who >> 32n)
  return epoll_ctl(p.q, 3, fd, c) === 0 || (was === 0 && epoll_ctl(p.q, 1, fd, c) === 0)
}
/** `who` gets an event when the process is asked to end. */
export function watchEnd(p: Poll, who: u64): boolean {
  signal(SIGPIPE, 1n)
  if (MAC) {
    signal(SIGTERM, 1n)
    signal(SIGINT, 1n)
    return changeOne(p, SIGTERM, 0xfffan, 1n, who) && changeOne(p, SIGINT, 0xfffan, 1n, who)
  }
  const set = alloc(u64, 16)
  set.fill(0n)
  set[0] = (1n << 14n) | (1n << 1n)
  if (sigprocmask(0, set, 0n) !== 0) return false
  p.stopper = signalfd(-1, set, 0x80800)
  return p.stopper >= 0 && interest(p, p.stopper, 0, READ, who)
}
/** Waits up to `us` microseconds, and returns how many events there are. */
export function wait(p: Poll, us: i64): u32 {
  const who = p.who!, what = p.what!
  if (MAC) {
    p.time![0] = us / 1000000n
    p.time![1] = (us % 1000000n) * 1000n
    const e = p.events!, n = kevent(p.q, p.change!, 0, e, ROOM, p.time!)
    if (n <= 0) return 0
    for (let i: i32 = 0; i < n; i++) {
      who[i] = e[4 * i + 3]
      const x = e[4 * i + 1]
      what[i] = (x & 0xffffn) === 0xfffen ? WRITE : ((x >> 16n) & 0x8000n) !== 0n ? READ | LAST : READ
    }
    return n >>> 0
  }
  const up: i64 = us + 999n, ms: i64 = up / 1000n, e = p.small!, n = epoll_wait(p.q, e, ROOM, Number(ms)), s = p.stride
  if (n <= 0) return 0
  for (let i: i32 = 0; i < n; i++) {
    const at: u32 = (i >>> 0) * s
    who[i] = BigInt(e[at + s - 2]) | (BigInt(e[at + s - 1]) << 32n)
    const bits = e[at]
    // An error or the end of the other side shows itself at the next read or write.
    what[i] = ((bits & 25) !== 0 ? READ : 0) | ((bits & 28) !== 0 ? WRITE : 0)
  }
  return n >>> 0
}

export const HERE: u32 = 0x7f000001 // 127.0.0.1: only programs on this machine
/** Waits for connections to an address; -1 if it is not free or not of this machine. */
export function listenOn(port: u32, address: u32): i32 {
  const fd = socket(2, 1, 0)
  if (fd < 0) return -1
  const one = alloc(i32, 1), a = alloc(u8, 16)
  one[0] = 1
  a.fill(0)
  if (MAC) a[0] = 16
  a[MAC ? 1 : 0] = 2
  a[2] = port >>> 8
  a[3] = port & 255
  a[4] = address >>> 24
  a[5] = (address >>> 16) & 255
  a[6] = (address >>> 8) & 255
  a[7] = address & 255
  setsockopt(fd, MAC ? 0xffff : 1, MAC ? 4 : 2, one, 4)
  if (bind(fd, a, 16) === 0 && listen(fd, 1024) === 0 && unblock(fd)) return fd
  close(fd)
  return -1
}
export const MOST_PATH = 103 // bytes that the system takes for the place of a socket
/**
 * Waits for connections of programs on this machine that may use this file: only those of the same user. Whatever was at this
 * place is gone, so the caller must know that nobody else is using it.
 */
export function listenAt(path: Uint8Array): i32 {
  if (path.length === 0 || path.length > MOST_PATH) return -1
  const fd = socket(1, 1, 0)
  if (fd < 0) return -1
  using a = alloc(u8, 110)
  using name = alloc(u8, path.length + 1)
  a.fill(0)
  if (MAC) a[0] = path.length + 3
  a[MAC ? 1 : 0] = 1
  a.set(path, 2)
  name.fill(0)
  name.set(path)
  unlink(name)
  // Nobody can connect before `listen`, and by then the file is only for this user.
  if (bind(fd, a, path.length + 3) === 0 && chmod(name, 0x180) === 0 && listen(fd, 1024) === 0 && unblock(fd)) return fd
  close(fd)
  return -1
}
/** Lets the program have so many files and connections open, if the system allows it: macOS gives 256 at first. */
export function allowFiles(n: u64): void {
  using limit = alloc(u64, 2)
  if (getrlimit(MAC ? 8 : 7, limit) !== 0 || limit[0] >= n) return
  limit[0] = limit[1] < n ? limit[1] : n
  setrlimit(MAC ? 8 : 7, limit)
}
/** The next connection; -1 when there is none now, -2 when the system has no room for one. */
export function acceptOne(listener: i32, one: Int32Array): i32 {
  while (true) {
    const fd = accept(listener, 0n, 0n)
    if (fd >= 0) {
      one[0] = 1
      setsockopt(fd, 6, 1, one, 4)
      if (unblock(fd)) return fd
      close(fd)
      continue
    }
    const why = errno()
    if (why === 4 || why === 53 || why === 103) continue // EINTR, ECONNABORTED
    return why === 35 || why === 11 ? -1 : -2
  }
}
/** How many bytes came; 0 at the end, -1 when there are none now, -2 after an error. */
export function take(fd: i32, b: Uint8Array, at: u32, n: u32): i32 {
  while (true) {
    const got = read(fd, b.subarray(at), BigInt(n))
    if (got >= 0n) return Number(got)
    const why = errno()
    if (why === 4) continue
    return why === (MAC ? 35 : 11) ? -1 : -2
  }
}
/** How many bytes the system took; -1 when none now, -2 after an error. */
export function give(fd: i32, b: Uint8Array, at: u32, n: u32): i32 {
  while (true) {
    const put = write(fd, b.subarray(at), BigInt(n))
    if (put >= 0n) return Number(put)
    const why = errno()
    if (why === 4) continue
    return why === (MAC ? 35 : 11) ? -1 : -2
  }
}
export function endWriting(fd: i32): void { shutdown(fd, 1) }
/** The system finds out by itself when the other side has gone without a word. */
export function keepAlive(fd: i32, one: Int32Array): void {
  one[0] = 1
  setsockopt(fd, MAC ? 0xffff : 1, MAC ? 8 : 9, one, 4)
}
export function closeSocket(fd: i32): void { close(fd) }
/** A pipe: fds[0] is read without waiting, fds[1] written. */
export function newPipe(fds: Int32Array, waits: boolean): boolean { return pipe(fds) === 0 && (waits || unblock(fds[0])) }

/** Microseconds of a clock that never goes back. */
export function ticks(p: Poll): i64 {
  clock_gettime(MAC ? 6 : 1, p.time!)
  return p.time![0] * 1000000n + p.time![1] / 1000n
}
/** Seconds since 1970. */
export function seconds(p: Poll): i64 {
  clock_gettime(0, p.time!)
  return p.time![0]
}
