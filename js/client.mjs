// The client of the EmperorDB server, for Node.js, Bun and Deno: the calls of the embedded database, each with `await`.
//
//   const db = await connect("data")                      // a server on this machine, or connect("emperordb://…") over the network
//   const posts = await db.table("posts", "id i64, slug text, views i32 = 0; unique slug; index views desc")
//   const id = await posts.insert({ slug: "hello" })      // from here on it survives a power failure
//   await posts.first("slug", ["hello"])                  // { id: 1n, slug: "hello", views: 0 }
//   for await (const post of posts.where("views desc")) …
//
// Requests made at the same time go out together on one connection: `Promise.all` is as fast as many connections.

import { connect as dial } from "node:net"
import { connect as dialTls } from "node:tls"
import { identity, keyIn, keyOf } from "./keys.mjs"
import { blankOf, bytes, EmperorError, kindsOf, MORE, must, mustFit, NOT_FOUND, OK, textOf } from "./values.mjs"
import { amount, choiceOf, explain, projectRows, relationOf, selectionOf, conditionsOf, indexesOf, IS_NULL, knows, NO_PARTS, NOT_NULL, partsOf, planOf, summedOf, totalsOf, valueOf, waysOf } from "./find.mjs"
import { OP, Reader, Writer } from "./wire.mjs"
export { EmperorError }

const GREETING = 8, MOST = 128 << 20, OTHER_TABLE = 10, NOT_ALLOWED = 13, BAD = 2

/** The connection was lost. A change that was under way may have been made or not. */
export class ConnectionError extends Error { constructor(why, cause) { super(`EmperorDB: ${why}`, cause === undefined ? undefined : { cause }); this.name = "ConnectionError" } }
/** A condition of a transaction did not hold, so nothing was changed. `condition` is its number, from 0. */
export class ConflictError extends Error { constructor(condition) { super(`EmperorDB: condition ${condition} of the transaction does not hold any more: nothing was changed`); this.name = "ConflictError"; this.condition = condition } }

class Connection {
  numbers = new Map() // table or bucket -> its number here
  waiting = [] // answers come in the order of the requests
  first = 0 // of `waiting`
  broken = null
  #socket
  #out = new Writer()
  #planned = false
  #parts = []
  #size = 0
  #need = GREETING
  #hello = null // who waits for the greeting
  #number = 0
  #requestTimeoutMs

  /** When very many connect at once, the queue of the system for one socket is full for a moment. Nothing was sent then, so it tries again. */
  static async open(where) {
    const until = where.connectTimeoutMs ? performance.now() + where.connectTimeoutMs : Infinity
    for (let wait = 5; ; wait *= 2) {
      const remaining = until - performance.now()
      if (remaining <= 0) throw new ConnectionError("connection timed out")
      try { return await Connection.#once(where, remaining) } catch (error) {
        if (wait > 400 || !(error instanceof ConnectionError)) throw error
        const local = where.path !== undefined && (error.early || ["ECONNREFUSED", "ECONNRESET", "EAGAIN"].includes(error.cause?.code))
        const reset = error.cause?.syscall === "connect" && error.cause.code === "ECONNRESET"
        if (!local && !reset) throw error
      }
      await new Promise(done => setTimeout(done, Math.min(until - performance.now(), wait + Math.random() * wait)))
    }
  }
  static #once(where, remaining) {
    const c = new Connection()
    c.#requestTimeoutMs = where.requestTimeoutMs
    return new Promise((done, failed) => {
      const { path, host, port, tls, server } = where, name = path ?? `${host}:${port}`
      const socket = c.#socket = path !== undefined ? dial(path) : dialTls({ host, port, key: tls.key, cert: tls.cert, minVersion: "TLSv1.3", rejectUnauthorized: false })
      const timer = Number.isFinite(remaining) ? setTimeout(() => c.end(new ConnectionError("connection timed out")), Math.ceil(remaining)) : null
      c.#hello = {
        done() { clearTimeout(timer); done(c) },
        failed(error) { clearTimeout(timer); failed(error) }
      }
      // The certificate counts for nothing, only the key in it: it must be the one that stands in the address.
      let known = path !== undefined
      if (!known) {
        socket.setNoDelay(true)
        socket.setKeepAlive(true)
        socket.on("secureConnect", () => {
          known = keyIn(socket.getPeerCertificate()?.raw)?.equals(server) === true
          if (!known) c.end(new ConnectionError(`${name} is not the server of this address: it has another key`))
        })
      }
      socket.on("data", b => { try { if (known) c.#take(b) } catch (error) { c.end(error) } })
      socket.on("error", error => c.end(new ConnectionError(`${name}: ${error.message}`, error)))
      socket.on("close", () => { const error = new ConnectionError("the server has closed the connection"); error.early = c.#hello !== null; c.end(error) })
    })
  }
  get load() { return this.waiting.length - this.first }
  end(error) {
    if (this.broken !== null) return
    this.broken = error
    this.#socket.destroy()
    this.#hello?.failed(error)
    for (const w of this.waiting.slice(this.first)) { clearTimeout(w.timer); w.failed(error) }
    this.waiting = []
    this.first = 0
  }
  /** Lets the program end while nothing is asked. */
  #hold() { if (this.load > 0) this.#socket.ref?.(); else this.#socket.unref?.() }

  /** Sends one request; resolves with its status and the rest of its answer. */
  ask(what, build) {
    if (this.broken !== null) return Promise.reject(this.broken)
    const out = this.#out, from = out.n, number = this.#number = (this.#number + 1) >>> 0
    try {
      out.start(number, what)
      build(out)
      if (out.n - from - 4 > MOST) throw new RangeError("EmperorDB: a request can have 128 MiB")
      out.end()
    } catch (error) { out.n = from; return Promise.reject(error) }
    if (!this.#planned) { this.#planned = true; queueMicrotask(() => this.#send()) }
    return new Promise((done, failed) => {
      // Replies are ordered. Retiring this connection also rejects other pending
      // requests, whose writes could already have reached the server.
      const timer = this.#requestTimeoutMs ? setTimeout(() => this.end(new ConnectionError("request timed out")), this.#requestTimeoutMs) : null
      this.waiting.push({ number, done, failed, timer })
      if (this.load === 1) this.#hold()
    })
  }
  #send() {
    this.#planned = false
    if (this.broken !== null || this.#out.n === 0) return
    this.#socket.write(this.#out.bytes())
    if (this.#out.b.length > 1 << 20) this.#out = new Writer(); else this.#out.n = 0
  }
  #take(b) {
    this.#parts.push(b)
    this.#size += b.length
    if (this.#size < this.#need) return
    let all = this.#parts.length === 1 ? b : Buffer.concat(this.#parts), at = 0
    this.#parts = []
    if (this.#hello !== null) {
      if (all.toString("latin1", 0, 7) !== "EMPEROR") throw new ConnectionError("this is no EmperorDB server")
      if (all[7] === 0) throw new EmperorError(NOT_ALLOWED, "the server does not let this app in")
      if (all[7] !== 1) throw new ConnectionError(`the server speaks version ${all[7]}, and this client version 1`)
      const { done } = this.#hello
      this.#hello = null
      at = GREETING
      done()
    }
    const v = new DataView(all.buffer, all.byteOffset, all.length)
    for (;;) {
      if (all.length - at < 4) { this.#need = 4; break }
      const n = v.getUint32(at, true)
      if (n < 5) throw new ConnectionError("the server sent something that is no answer")
      if (all.length - at < n + 4) { this.#need = n + 4; break }
      const w = this.waiting[this.first]
      if (w === undefined || w.number !== v.getUint32(at + 4, true)) throw new ConnectionError("the server sent an answer to nothing")
      this.first++
      clearTimeout(w.timer)
      w.done({ status: all[at + 8], r: new Reader(all.subarray(at + 9, at + 4 + n)) })
      at += n + 4
    }
    if (this.first === this.waiting.length) { this.waiting = []; this.first = 0; this.#hold() }
    else if (this.first > 1000) { this.waiting = this.waiting.slice(this.first); this.first = 0 }
    this.#keep(all.subarray(at))
  }
  #keep(rest) { this.#parts = rest.length > 0 ? [rest] : []; this.#size = rest.length }
}

/** Where a server is: the folder of its database on this machine, or the address that `emperordb-server <folder> add <app>` has shown. */
function placeOf(where) {
  if (typeof where !== "string" || where === "") throw new TypeError("EmperorDB: connect needs the folder of the database or an address emperordb://…")
  if (!where.includes("://")) return { path: where.replace(/\/+$/, "") + "/socket" }
  // The address has a secret, so no error shows it.
  const m = /^emperordb:\/\/([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)@(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):(\d{1,5})\/([A-Za-z0-9_-]+)$/.exec(where), secret = m && keyOf(m[2]), server = m && keyOf(m[5])
  if (!secret || !server) throw new TypeError("EmperorDB: this is not an address of a server: emperordb://<app>:<key>@<host>:<port>/<key of the server>")
  return { host: m[3].replace(/^\[|\]$/g, ""), port: Number(m[4]), tls: identity(secret), server }
}
/** Connects to a server. More `connections` than one only help when single answers are very large. */
export async function connect(where, { connections = 1, connectTimeoutMs = 0, requestTimeoutMs = 0 } = {}) {
  for (const [option, value] of Object.entries({ connectTimeoutMs, requestTimeoutMs })) {
    if (!Number.isInteger(value) || value < 0 || value > 2147483647) throw new RangeError("EmperorDB: invalid " + option)
  }
  const place = { ...placeOf(where), connectTimeoutMs, requestTimeoutMs }
  if (!Number.isInteger(connections) || connections < 1) throw new RangeError("EmperorDB: connections is a number from 1 on")
  const db = new Client(() => Connection.open(place), connections)
  await db.ping()
  return db
}

const changes = new Set([OP.table, OP.insert, OP.update, OP.add, OP.delete, OP.put, OP.remove, OP.transaction])

export class Client {
  #dial
  #all
  #closed = false
  constructor(dial, n) { this.#dial = dial; this.#all = new Array(n).fill(null) }
  /** The connection with the least to do; a broken one is made anew. */
  async #connection() {
    if (this.#closed) throw new Error("EmperorDB: the client is closed")
    let best = 0
    for (let i = 0; i < this.#all.length; i++) {
      const c = this.#all[i]
      if (c === null || c.made?.broken) { best = i; this.#all[i] = null; break }
      if ((c.made?.load ?? 0) < (this.#all[best].made?.load ?? 0)) best = i
    }
    if (this.#all[best] === null) {
      const one = this.#all[best] = { made: null, coming: this.#dial() }
      one.coming.then(made => { one.made = made; if (this.#closed) made.end(new Error("EmperorDB: the client is closed")) }, () => { if (this.#all[best] === one) this.#all[best] = null })
    }
    return this.#all[best].made ?? this.#all[best].coming
  }
  /** Asks something about tables and buckets: `of` are those whose numbers `build` needs. */
  ask(what, of, build) {
    const answer = this.#ask(what, of, build)
    if (changes.has(what)) {
      this.#saving.add(answer)
      const done = () => this.#saving.delete(answer)
      answer.then(done, done)
    }
    return answer
  }
  #saving = new Set()
  /** Wait for durable replies to all writes already requested across the pool. Each write reports its own status. */
  async saved() { await Promise.all(this.#saving) }
  async #ask(what, of, build) {
    const c = this.#pick() ?? await this.#connection(), numbers = []
    for (const x of of) { const n = c.numbers.get(x); numbers.push(typeof n === "number" ? n : await this.#number(c, x)) }
    const a = await c.ask(what, w => build(w, numbers))
    if (a.status === OTHER_TABLE) for (const x of of) c.numbers.delete(x)
    return a
  }
  /** The usual case without waiting: one connection, and it is there. */
  #pick() { const c = this.#all.length === 1 ? this.#all[0]?.made : null; return c && c.broken === null ? c : null }
  #number(c, x) {
    let n = c.numbers.get(x)
    if (n === undefined) {
      n = x.open(c).then(number => { c.numbers.set(x, number); return number })
      n.catch(() => c.numbers.delete(x))
      c.numbers.set(x, n)
    }
    return n
  }

  async ping() { must((await this.ask(OP.ping, [], () => {})).status, "ping") }
  /** Opens a table, or makes or changes it as the description says. */
  async table(name, description) {
    const table = new Table(this, name, description)
    await this.ask(OP.count, [table], (w, [t]) => w.u32(t)).then(a => must(a.status, `table ${name}`))
    return table
  }
  async bucket(name) {
    const bucket = new Bucket(this, name)
    await this.#number(await this.#connection(), bucket)
    return bucket
  }
  /**
   * All changes that `work` names are one: all of them or none. They are sent together when `work` returns, so it cannot read
   * anything. What was read before goes into a condition: `t.expect(posts, id, { views: 5 })`. Gives the ids of the inserts.
   */
  async transaction(work) {
    const t = new Transaction()
    if (typeof work(t)?.then === "function") throw new TypeError("EmperorDB: a transaction cannot wait: its function must not be async")
    const { conditions, changes, of } = t.done()
    if (conditions.length > 65535 || changes.length > 65535) throw new RangeError("EmperorDB: a transaction can have 65,535 changes")
    const used = [...of], { status, r } = await this.ask(OP.transaction, used, (w, numbers) => {
      const number = x => numbers[used.indexOf(x)]
      w.u16(conditions.length).u16(changes.length)
      for (const one of conditions) one(w, number)
      for (const one of changes) one(w, number)
    })
    if (status !== OK) {
      const n = r.left >= 2 ? r.u16() : 0
      if (n < conditions.length && (status === NOT_FOUND || status === 7)) throw new ConflictError(n)
      must(status, n < conditions.length ? `condition ${n} of the transaction` : `change ${n - conditions.length} of the transaction`)
    }
    const ids = []
    while (r.left > 0) ids.push(r.i64())
    return ids
  }
  /** Copies the database on the server into a new folder with this name, in the folder for backups that it was started with. */
  async backup(name) { must((await this.ask(OP.backup, [], w => w.short(name))).status, `backup ${name}`) }
  async close() {
    this.#closed = true
    for (const c of this.#all) c?.made?.end(new Error("EmperorDB: the client is closed"))
  }
  async [Symbol.asyncDispose]() { await this.close() }
}

/** What `transaction` gives to its function. */
class Transaction {
  #conditions = []
  #changes = []
  #of = new Set()
  #over = false
  #add(list, x, one) { if (this.#over) throw new Error("EmperorDB: the transaction is over"); this.#of.add(x); list.push(one) }
  /** The row must be there and still have these values. */
  expect(table, id, values = {}) { const key = table.idOf(id), set = table.valuesOf(values); this.#add(this.#conditions, table, (w, n) => set(w.u32(n(table)).i64(key).u8(1))) }
  /** There must be no row with this id. */
  expectNone(table, id) { const key = table.idOf(id); this.#add(this.#conditions, table, (w, n) => w.u32(n(table)).i64(key).u8(0)) }
  insert(table, values) { const set = table.valuesOf(values); this.#add(this.#changes, table, (w, n) => set(w.u8(OP.insert).u32(n(table)))) }
  /** The row must be there. */
  update(table, id, values) { const key = table.idOf(id), set = table.valuesOf(values, true); this.#add(this.#changes, table, (w, n) => set(w.u8(OP.update).u32(n(table)).i64(key))) }
  /** Adds to numbers of a row that must be there: `t.add(posts, id, { views: 1 })`. */
  add(table, id, values) { const key = table.idOf(id), set = table.valuesOf(values, true); this.#add(this.#changes, table, (w, n) => set(w.u8(OP.add).u32(n(table)).i64(key))) }
  /** The row must be there. */
  delete(table, id) { const key = table.idOf(id); this.#add(this.#changes, table, (w, n) => w.u8(OP.delete).u32(n(table)).i64(key)) }
  put(bucket, key, value) { const k = Uint8Array.from(bytes(key)), v = Uint8Array.from(bytes(value)); this.#add(this.#changes, bucket, (w, n) => w.u8(OP.put).u32(n(bucket)).short(k).long(v)) }
  /** The key must be there. */
  remove(bucket, key) { const k = Uint8Array.from(bytes(key)); this.#add(this.#changes, bucket, (w, n) => w.u8(OP.remove).u32(n(bucket)).short(k)) }
  done() { this.#over = true; return { conditions: this.#conditions, changes: this.#changes, of: this.#of } }
}

/** Keys and values. Both can be text or bytes; `get` gives bytes, and `getText` text. */
export class Bucket {
  #db
  #name
  constructor(db, name) { this.#db = db; this.#name = name; this.open = this.open.bind(this) }
  async open(c) { const { status, r } = await c.ask(OP.bucket, w => w.short(this.#name)); must(status, `bucket ${this.#name}`); return r.u32() }
  async put(key, value) { const k = bytes(key), v = bytes(value); must((await this.#db.ask(OP.put, [this], (w, [b]) => w.u32(b).short(k).long(v))).status, "put") }
  async #take(key) {
    const k = bytes(key), { status, r } = await this.#db.ask(OP.value, [this], (w, [b]) => w.u32(b).short(k))
    if (status === NOT_FOUND) return null
    must(status, "get")
    return r.raw(r.left)
  }
  async get(key) { const v = await this.#take(key); return v === null ? null : Uint8Array.from(v) }
  async getText(key) { const v = await this.#take(key); return v === null ? null : textOf(v, "the value is not text in UTF-8: `get` gives its bytes") }
  /** Whether the key was there. */
  async delete(key) { const k = bytes(key), { status } = await this.#db.ask(OP.remove, [this], (w, [b]) => w.u32(b).short(k)); if (status !== NOT_FOUND) must(status, "delete"); return status === OK }
  /** [key, value] in the order of the keys, as bytes. */
  async *entries(from = "") {
    let key = bytes(from), behind = 0
    for (let most = 64; ; most = 1024) {
      const { status, r } = await this.#db.ask(OP.scan, [this], (w, [b]) => w.u32(b).short(key).u8(behind).u32(most))
      must(status, "scan")
      const some = []
      for (let n = r.u32(); n > 0; n--) some.push([Uint8Array.from(r.short()), Uint8Array.from(r.long())])
      const more = r.u8() === 1
      if (some.length > 0) { key = some.at(-1)[0]; behind = 1 }
      yield* some
      if (!more) return
    }
  }
}

export class Table {
  #db
  #name
  #description
  #indexes
  #kinds
  #fields = null // [name, kind]
  #blank = null
  constructor(db, name, description) { this.#db = db; this.#name = name; this.#description = description }
  async open(c) {
    const { status, r } = await c.ask(OP.table, w => w.short(this.#name).long(this.#description))
    if (status !== OK) {
      const at = r.left >= 4 ? r.i32() : -1
      throw new EmperorError(status, `table ${this.#name}` + (at >= 0 ? `, at "${new TextDecoder().decode(bytes(this.#description).subarray(at, at + 20))}"` : ""))
    }
    const number = r.u32(), kinds = kindsOf(this.#description), fields = []
    for (let n = r.u16(); n > 0; n--) { const name = r.text(r.short()); r.u8(); fields.push([name, kinds.get(name)]) }
    this.#kinds = kinds
    this.#indexes = indexesOf(this.#description)
    this.#fields = fields
    this.#blank = blankOf(fields.map(([name]) => name))
    return number
  }
  idOf(v) { const [name, kind] = this.#fields[0]; mustFit(name, kind, v); return BigInt(v) }
  /** Checks the values now, and gives what writes them. */
  valuesOf(values, noId = false) {
    const set = []
    for (const name of Object.keys(values)) {
      const f = this.#fields.findIndex(x => x[0] === name), v = values[name]
      if (f < 0) throw new TypeError(`EmperorDB: there is no field ${name}`)
      if (v === undefined || (noId && f === 0)) continue
      if (v !== null) mustFit(name, this.#fields[f][1], v)
      set.push([f, this.#fields[f][1], v instanceof Uint8Array ? Uint8Array.from(v) : v])
    }
    return w => { w.u16(set.length); for (const [f, kind, v] of set) w.u16(f).value(kind, v) }
  }
  #row(r) {
    const out = { ...this.#blank }
    for (const [name, kind] of this.#fields) out[name] = r.value(kind, name)
    return out
  }

  /** Adds a row and returns its id. */
  async insert(values) { const set = this.valuesOf(values), { status, r } = await this.#db.ask(OP.insert, [this], (w, [t]) => set(w.u32(t))); must(status, "insert"); return r.i64() }
  /** Changes some fields of a row, and no other. Whether the row was there. */
  async update(id, values) {
    const key = this.idOf(id), set = this.valuesOf(values, true), { status } = await this.#db.ask(OP.update, [this], (w, [t]) => set(w.u32(t).i64(key)))
    if (status !== NOT_FOUND) must(status, "update")
    return status === OK
  }
  async get(id) {
    const key = this.idOf(id), { status, r } = await this.#db.ask(OP.get, [this], (w, [t]) => w.u32(t).i64(key))
    if (status === NOT_FOUND) return null
    must(status, "get")
    return this.#row(r)
  }
  /** Adds to numbers of a row, without reading it first: `add(id, { views: 1 })`. Whether the row was there. */
  async add(id, values) {
    const key = this.idOf(id), set = this.valuesOf(values, true), { status } = await this.#db.ask(OP.add, [this], (w, [t]) => set(w.u32(t).i64(key)))
    if (status !== NOT_FOUND) must(status, "add")
    return status === OK
  }
  /** Whether the row was there. */
  async delete(id) { const key = this.idOf(id), { status } = await this.#db.ask(OP.delete, [this], (w, [t]) => w.u32(t).i64(key)); if (status !== NOT_FOUND) must(status, "delete"); return status === OK }
  #number(name) { const f = this.#fields.findIndex(x => x[0] === name); if (f < 0) throw new TypeError(`EmperorDB: there is no field ${name}`); return f }
  // Plan with the same description as the embedded table. A new index may still be under construction on the server.
  #plan(how, order, indexes = this.#indexes) {
    return planOf(this.#fields[0][0], indexes, conditionsOf(this.#kinds, how), order, how.limit !== undefined)
  }
  #conditions(w, plan) {
    const give = ({ kind, op, v }) => w.value(kind, op === IS_NULL ? null : v)
    const ways = waysOf(plan.keys)
    if (ways.length > 65535) throw new RangeError("EmperorDB: too many index alternatives")
    w.short(plan.index).u32(ways.length)
    for (const way of ways) {
      w.u16(way.length)
      way.forEach(give)
      w.u8((plan.until === null ? 0 : 1) | (plan.from === null ? 0 : 2))
      if (plan.until !== null) give(plan.until)
      if (plan.from !== null) give(plan.from)
    }
    w.u32(plan.left.reduce((n, group) => n + group.length, 0))
    plan.left.forEach((group, i) => {
      for (const c of group) {
        w.u32(i).u16(this.#number(c.name)).u8(c.op)
        if (c.op !== IS_NULL && c.op !== NOT_NULL) give(c)
      }
    })
  }
  /** One request per portion. Sorted rows and groups have no index cursor, so the next portion uses an offset. */
  async #find(how, order, names, group) {
    const mode = names === undefined ? 1 : group === undefined ? 0 : group.by.length + group.must.length === 0 ? 2 : 3 // a server before 0.4 does not know 3
    // Return projected fields in table order, like the embedded reader.
    if (names !== undefined) names = this.#fields.map(([name]) => name).filter(name => names.includes(name))
    const fields = names?.map(name => this.#number(name)), rows = []
    const skip = how.skip === undefined ? 0n : amount("skip", how.skip), limit = how.limit === undefined ? -1n : amount("limit", how.limit)
    const question = mode >= 2 ? { where: how.where, any: how.any, all: how.all } : how
    let indexes = this.#indexes, plan = this.#plan(question, order, indexes)
    for (;;) {
      if (plan.left.some(g => g.length === 0)) return mode === 1 ? 0 : []
      const { status, r } = await this.#db.ask(OP.find, [this], (w, [t]) => {
        this.#conditions(w.u32(t).u8(mode), plan)
        if (mode === 1) return
        if (mode === 0) w.short(plan.ordered ? "" : order.text)
        else {
          w.short(group.parts.text).i64(group.per).u16(group.wanted.length)
          for (const name of group.wanted) w.u16(this.#number(name))
          if (mode === 3) {
            const value = total => { const [n, what, less] = valueOf(group.wanted, total); return w.u32(n).u8(what).u32(less >>> 0) }
            w.u16(group.must.length)
            for (const [total, op, v] of group.must) value(total).u8(op).i64(v)
            w.u16(group.by.length)
            for (const [total, down] of group.by) value(total).u8(down ? 1 : 0)
          }
        }
        const offset = BigInt(rows.length)
        w.i64(skip + offset).i64(limit < 0n ? -1n : limit - offset).u16(fields.length)
        for (const f of fields) w.u8(f)
      })
      if (status === MORE && plan.index !== "") {
        indexes = indexes.filter(parts => parts.text !== plan.index)
        plan = this.#plan(question, order, indexes)
        rows.length = 0
        continue
      }
      must(status, mode === 1 ? "count" : mode >= 2 ? "group" : "find")
      if (mode === 1) return Number(r.i64())
      const n = r.u32(), more = r.u8(), blank = names.length === this.#fields.length ? this.#blank : n > 8 ? blankOf(names) : {} // to make one costs as much as some rows
      for (let i = 0; i < n; i++) {
        const row = { ...blank }
        for (const name of names) row[name] = r.packed(this.#kinds.get(name), name)
        if (group !== undefined) this.#totals(r, row, names, group)
        rows.push(row)
      }
      if (!more) return rows
      if (!n) throw new ConnectionError("empty continuation of a query")
    }
  }
  #totals(r, row, names, { all, per, wanted }) {
    const count = Number(r.i64()), values = wanted.map(() => [r.i64(), r.i64(), r.i64(), r.i64()])
    if (per > 1n) for (const name of names) if (typeof row[name] === "bigint") row[name] -= (row[name] % per + per) % per
    for (const [as, name, what, less] of all) {
      if (name === null) { row[as] = count; continue }
      const total = values[wanted.indexOf(name)], kind = this.#kinds.get(name), v = total[what]
      row[as] = what === 3 ? Number(v) : what === 0 ? less === undefined ? v : v - values[wanted.indexOf(less)][0] : total[3] === 0n ? null : kind === "i64" ? v : kind === "bool" ? v === 1n : Number(v)
    }
  }
  #order(text) {
    if (text === undefined) return NO_PARTS
    const parts = partsOf(String(text))
    for (const [name] of parts) this.#number(name)
    return parts
  }

  /**
   * The rows that fit, as a list: `where`, `any` and `all` say which, `order` in which order, `skip` and `limit` how many, `fields` what of
   * each, and `with` brings rows of other tables along, by `other.by(field)` and `other.of(field)`.
   */
  async find(how = {}) {
    const { join, only } = selectionOf(this.#kinds, this.#fields[0][0], how), order = this.#order(how.order)
    const rows = await this.#find(how, order, only ?? this.#fields.map(([name]) => name))
    for (const [as, bring] of join) await bring.bring(rows, as, this.#fields[0][0])
    return projectRows(rows, how.fields, join)
  }
  /** The first of them, or null. */
  async findOne(how = {}) { return (await this.find({ ...how, limit: 1 }))[0] ?? null }
  /** For `with`: the row here whose id is in this field of the other row, or null. `key` names another field here than the id, a unique one. */
  by(field, how = {}) { return this.#relation(field, how, false) }
  /** For `with`: the rows here that have the id of the other row in this field, as a list. `key` names another field there than the id. */
  of(field, how = {}) { return this.#relation(field, how, true) }
  #relation(field, how, many) {
    return relationOf(this.#kinds, this.#fields[0][0], field, how, many, async (lookup, attach) => attach(await this.find(lookup)))
  }
  /** How many rows fit. `limit`, `skip`, `order`, `fields` and `with` change nothing, so it takes the same question as `find`. */
  async count(how = {}) {
    knows(how, "where", "any", "all", "order", "limit", "skip", "fields", "with")
    if (Object.keys(how.where ?? {}).length === 0 && how.any === undefined && how.all === undefined) {
      const { status, r } = await this.#db.ask(OP.count, [this], (w, [t]) => w.u32(t))
      must(status, "count")
      return Number(r.i64())
    }
    return this.#find({ where: how.where, any: how.any, all: how.all }, NO_PARTS)
  }
  /** The sum of a field over all rows that fit, as a bigint; a null counts as 0. */
  async sum(field, how = {}) { knows(how, "where", "any", "all"); return (await this.group([], { sum: `sum ${field}` }, how))[0]?.sum ?? 0n }
  /**
   * One row for each group: the fields in `by`, and the totals, like { orders: "count", revenue: "sum total", last: "max createdAt" }.
   * A sum is a bigint, and can be one field less another: "sum stock - reserved". `having` says what the totals must be, and
   * `order` sorts the groups by them, like "revenue desc". With `per` an i64 in `by` is rounded down to a multiple of it, so 86400000 makes days of milliseconds.
   */
  async group(by, totals = { count: "count" }, how = {}) {
    knows(how, "where", "any", "all", "limit", "skip", "per", "order", "having")
    const parts = by.length === 0 ? NO_PARTS : this.#order(Array.isArray(by) ? by.join(", ") : by), names = parts.map(p => p[0]), all = totalsOf(this.#kinds, totals), per = how.per === undefined ? 0n : amount("per", how.per)
    for (const [as] of all) if (names.includes(as)) throw new TypeError(`EmperorDB: ${as} is a field and a total`)
    const wanted = summedOf(all)
    return this.#find(how, NO_PARTS, [...new Set(names)], { all, parts, per, wanted, ...choiceOf(all, how) })
  }
  /** Which index `find` would use, how many of its fields have a value, and whether it still has to sort: to see why something is slow. */
  how(how = {}) {
    const order = this.#order(how.order), plan = this.#plan(how, order)
    return explain(plan, order)
  }

  async #some(index, equal, from, most, after) {
    const fields = index === "" ? [this.#fields[0][0]] : index.split(",").map(f => f.trim().split(/\s+/)[0]), values = from === undefined ? equal : [...equal, from]
    const kinds = values.map((v, i) => { const kind = this.#fields.find(f => f[0] === fields[i])?.[1]; if (v !== null && kind !== undefined) mustFit(fields[i], kind, v); return kind ?? "bytes" })
    if (values.length > fields.length) throw new EmperorError(BAD, `where ${index}`)
    const { status, r } = await this.#db.ask(OP.query, [this], (w, [t]) => {
      w.u32(t).short(index).u8(values.length)
      values.forEach((v, i) => w.value(kinds[i], v))
      w.u8(from === undefined ? 0 : 1).u32(most).short(after)
    })
    must(status, `where ${index}`)
    const rows = []
    for (let n = r.u32(); n > 0; n--) rows.push(this.#row(r))
    return { rows, after: Uint8Array.from(r.short()) }
  }
  /**
   * The rows in the order of an index, "" for the id. `equal` has what its first fields must be, as many as you like, and with
   * `from` the next field starts there. They come in portions; the table may change meanwhile.
   */
  async *where(index = "", equal = [], { from } = {}) {
    let after = new Uint8Array(0)
    for (let most = 64; ; most = 1024) {
      const some = await this.#some(index, equal, from, most, after)
      yield* some.rows
      after = some.after
      if (after.length === 0) return
    }
  }
  /** The same as one array, with at most `limit` rows. */
  async list(index = "", equal = [], { from, limit = Infinity } = {}) {
    const out = []
    let after = new Uint8Array(0)
    while (out.length < limit) {
      const some = await this.#some(index, equal, from, Math.min(limit - out.length, 0xffffffff), after)
      for (const row of some.rows) out.push(row)
      after = some.after
      if (after.length === 0) break
    }
    return out
  }
  async first(index, equal = [], { from } = {}) { return (await this.#some(index, equal, from, 1, new Uint8Array(0))).rows[0] ?? null }
}
