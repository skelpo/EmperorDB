// EmperorDB for Node.js (from 26.1, with --experimental-ffi), Bun and Deno: the C library behind a few classes.
//
//   const db = open("data")
//   const posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug; index views desc")
//   const id = posts.insert({ slug: "hello" })
//   posts.first("slug", ["hello"])                    // { id: 1n, slug: "hello", views: 0 }
//   for (const post of posts.where("views desc")) …
//   posts.find({ where: { views: { ">=": 10 } }, order: "views desc", limit: 20 })
//   db.commit()                                       // from here on it survives a power failure
//
// An i64 is a bigint, a field of the kind `bytes` a Uint8Array; the other kinds are what one expects.

import { amount, asKey as same, conditionsOf, indexesOf, IS_NULL, knows, NOT_NULL, partsOf, planOf, textOfParts, totalsOf, waysOf } from "./find.mjs"
import { Saves } from "./saves.mjs"
import { bytes, EmperorError, kindsOf, MORE, must, mustFit, NOT_FOUND, OK, textOf } from "./values.mjs"
export { EmperorError }

const FUNCTIONS = {
  open: ["ptr", "buf", "u32", "u32", "u32"], status: ["i32", "ptr"], close: ["i32", "ptr"], begin: ["i32", "ptr"], end: ["i32", "ptr"], undo: ["i32", "ptr"],
  commit: ["i32", "ptr"], save_start: ["i32", "ptr"], save_done: ["i32", "ptr"], last_change: ["u64", "ptr"], safe_change: ["u64", "ptr"], checkpoint: ["i32", "ptr"], backup: ["i32", "ptr", "buf", "u32"], bucket: ["u32", "ptr", "buf", "u32"],
  put: ["i32", "ptr", "u32", "buf", "u32", "buf", "u32"], delete: ["i32", "ptr", "u32", "buf", "u32"], get: ["i32", "ptr", "u32", "buf", "u32", "buf", "u32"],
  scan_new: ["ptr", "ptr", "u32", "buf", "u32"], scan_next: ["i32", "ptr"], scan_key: ["i32", "ptr", "buf", "u32"], scan_value: ["i32", "ptr", "buf", "u32"], scan_free: ["void", "ptr"],
  table_open: ["ptr", "ptr", "buf", "u32", "buf", "u32"], table_status: ["i32", "ptr"], table_mistake: ["i32", "ptr"], table_tidy: ["i32", "ptr", "u32"], table_rows: ["u64", "ptr"], table_close: ["void", "ptr"],
  field: ["i32", "ptr", "buf", "u32"], delete_row: ["i32", "ptr", "i64"], row_new: ["ptr", "ptr"], row_free: ["void", "ptr"], row_clear: ["void", "ptr"], row_id: ["i64", "ptr"],
  set_null: ["i32", "ptr", "u32"], set_bool: ["i32", "ptr", "u32", "u8"], set_i32: ["i32", "ptr", "u32", "i32"], set_i64: ["i32", "ptr", "u32", "i64"], set_text: ["i32", "ptr", "u32", "buf", "u32"],
  insert: ["i32", "ptr"], update: ["i32", "ptr"], read: ["i32", "ptr", "i64"], is_null: ["u8", "ptr", "u32"], get_bool: ["u8", "ptr", "u32"], get_i32: ["i32", "ptr", "u32"], get_i64: ["i64", "ptr", "u32"], get_text: ["i32", "ptr", "u32", "buf", "u32"], get_row: ["i32", "ptr", "buf", "u32", "buf", "u32"],
  query_new: ["ptr", "ptr", "buf", "u32"], query_free: ["void", "ptr"], where_null: ["i32", "ptr"], where_bool: ["i32", "ptr", "u8"], where_i32: ["i32", "ptr", "i32"], where_i64: ["i32", "ptr", "i64"], where_text: ["i32", "ptr", "buf", "u32"], where_from: ["i32", "ptr"], query_next: ["i32", "ptr", "ptr"],
  where_until: ["i32", "ptr"], where_or: ["i32", "ptr"], match_null: ["i32", "ptr", "u32", "u32", "u8"], match_bool: ["i32", "ptr", "u32", "u32", "u32", "u8"], match_i32: ["i32", "ptr", "u32", "u32", "u32", "i32"], match_i64: ["i32", "ptr", "u32", "u32", "u32", "i64"], match_text: ["i32", "ptr", "u32", "u32", "u32", "buf", "u32"],
  query_order: ["i32", "ptr", "buf", "u32"], query_limit: ["i32", "ptr", "i64", "i64"], query_count: ["i64", "ptr"], group_by: ["i32", "ptr", "buf", "u32", "i64"], group_total: ["i32", "ptr", "u32"], group_rows: ["i64", "ptr"], group_value: ["i64", "ptr", "u32", "u32"],
}

async function load(path) {
  const out = {}, each = make => Object.fromEntries(Object.entries(FUNCTIONS).map(([name, [result, ...args]]) => ["emperor_" + name, make(result, args)]))
  let all
  if (typeof Bun !== "undefined") {
    const { dlopen } = await import("bun:ffi")
    all = dlopen(path, each((returns, args) => ({ returns, args: args.map(a => a === "buf" ? "ptr" : a) }))).symbols
  } else if (typeof Deno !== "undefined") {
    const kinds = { ptr: "pointer", buf: "buffer" }
    all = Deno.dlopen(path, each((result, args) => ({ result: kinds[result] ?? result, parameters: args.map(a => kinds[a] ?? a) }))).symbols
  } else {
    const kinds = { ptr: "pointer", buf: "pointer", u8: "uint8", i32: "int32", u32: "uint32", i64: "int64", u64: "uint64" }
    const { dlopen } = await import("node:ffi")
    all = dlopen(path, each((result, args) => ({ return: kinds[result] ?? result, arguments: args.map(a => kinds[a] ?? a) }))).functions
  }
  for (const name of Object.keys(FUNCTIONS)) out[name] = all["emperor_" + name]
  return out
}

const env = name => typeof Deno !== "undefined" ? Deno.env.get(name) : process.env[name]
const system = typeof Deno !== "undefined" ? Deno.build.os : process.platform, chip = typeof Deno !== "undefined" ? { aarch64: "arm64", x86_64: "x64" }[Deno.build.arch] : process.arch
/** The library is where EMPERORDB says, or in the package for this system. */
const c = await load(env("EMPERORDB") ?? decodeURIComponent(new URL(`../native/${system}-${chip}/libemperordb.${system === "darwin" ? "dylib" : "so"}`, import.meta.url).pathname))

const some = new Uint8Array(1) // an empty array has no address
const at = b => b.length === 0 ? some : b
let room = new Uint8Array(4096), view = new DataView(room.buffer)
/** What `read(buffer, size)` gives, however long; null when there is nothing. The bytes are only good until the next call. */
function take(db, read) {
  let n = read(room, room.length)
  if (n > room.length) { room = new Uint8Array(n); n = read(room, n) }
  if (n < -1) throw new EmperorError(c.status(db) || 2, "read")
  return n < 0 ? null : room.subarray(0, n)
}

/** Opens a database, and makes it when it is not there. `memory` is in MB. */
export function open(folder, { memory = 0, create = true, readOnly = false } = {}) {
  const path = bytes(folder), db = c.open(at(path), path.length, memory, readOnly ? 2 : create ? 1 : 0), status = c.status(db)
  if (status !== OK) { c.close(db); throw new EmperorError(status, folder) }
  return new Database(db)
}

export class Database {
  #db
  #tables = new Set()
  #saves
  #late = 0 // functions of transactions that turned out to wait, and still run
  constructor(db) { this.#db = db; this.#saves = new Saves(c, db) }
  get #open() { if (this.#db === null) throw new Error("EmperorDB: the database is closed"); return this.#db }
  /** For everything that can change something. What a refused transaction still does must not get in as changes on their own. */
  get #change() {
    const db = this.#open
    if (this.#late > 0) throw new Error("EmperorDB: no changes now: the function of a transaction was async, and it is still running")
    return db
  }

  /** Everything up to now survives a crash and a power failure when this returns. */
  commit() { must(c.commit(this.#open), "commit") }
  /**
   * The same without blocking the program: resolves when everything up to now survives, and other work goes on meanwhile.
   * Many who wait at once share one sync. A server waits for it before each answer, also when it has only read: the change
   * that it saw may not be safe yet. When everything is safe already this costs next to nothing.
   */
  async saved() { this.#open; must(await this.#saves.now(), "save") }
  /** The changes that `work` makes are one: all of them or none. After an exception there is none. It must not wait for anything. */
  transaction(work) {
    const db = this.#change, no = "EmperorDB: a transaction cannot wait: its function must not be async"
    if (/^.object (Async|Generator)/.test(Object.prototype.toString.call(work))) throw new TypeError(no)
    must(c.begin(db), "begin")
    let result
    try {
      result = work()
      if (typeof result?.then === "function") {
        this.#late++
        const ended = () => { this.#late-- }
        Promise.resolve(result).then(ended, ended)
        throw new TypeError(no)
      }
    } catch (error) { if (this.#db !== null) c.undo(this.#db); throw error }
    must(c.end(this.#open), "end")
    return result
  }
  table(name, description) {
    const db = this.#change, n = bytes(name), d = bytes(description), t = c.table_open(db, at(n), n.length, at(d), d.length), status = c.table_status(t)
    if (status !== OK) {
      const mistake = c.table_mistake(t)
      c.table_close(t)
      throw new EmperorError(status, `table ${name}` + (mistake >= 0 ? `, at "${new TextDecoder().decode(d.subarray(mistake, mistake + 20))}"` : ""))
    }
    const table = new Table(t, description, () => this.#open, () => this.#change, () => this.#tables.delete(table))
    this.#tables.add(table)
    return table
  }
  bucket(name) {
    const db = this.#change, n = bytes(name), bucket = c.bucket(db, at(n), n.length)
    if (bucket === 0) throw new EmperorError(c.status(db) || 2, `bucket ${name}`)
    return new Bucket(() => this.#open, () => this.#change, bucket)
  }
  /** Copies the database into a folder that has none. */
  backup(folder) { const path = bytes(folder); must(c.backup(this.#open, at(path), path.length), `backup to ${folder}`) }
  /** Commits and closes, with all tables. */
  close() {
    if (this.#db === null) return
    for (const table of [...this.#tables]) table.close()
    const db = this.#db
    this.#db = null
    const status = c.close(db)
    this.#saves.end(status)
    must(status, "close")
  }
  [Symbol.dispose]() { this.close() }
}

/** Keys and values. Both can be text or bytes; `get` gives bytes, and `getText` text. */
export class Bucket {
  #db
  #change
  #bucket
  constructor(db, change, bucket) { this.#db = db; this.#change = change; this.#bucket = bucket }
  put(key, value) { const k = bytes(key), v = bytes(value); must(c.put(this.#change(), this.#bucket, at(k), k.length, at(v), v.length), "put") }
  #take(key) { const k = bytes(key), db = this.#db(); return take(db, (out, n) => c.get(db, this.#bucket, at(k), k.length, out, n)) }
  get(key) { return this.#take(key)?.slice() ?? null }
  getText(key) { const v = this.#take(key); return v === null ? null : textOf(v, "the value is not text in UTF-8: `get` gives its bytes") }
  /** Whether the key was there. */
  delete(key) { const k = bytes(key), status = c.delete(this.#change(), this.#bucket, at(k), k.length); if (status !== NOT_FOUND) must(status, "delete"); return status === OK }
  /** [key, value] in the order of the keys, as bytes. */
  *entries(from = "") {
    const f = bytes(from), scan = c.scan_new(this.#db(), this.#bucket, at(f), f.length)
    try {
      for (;;) {
        const db = this.#db(), status = c.scan_next(scan)
        if (status === NOT_FOUND) return
        must(status, "scan")
        yield [take(db, (out, n) => c.scan_key(scan, out, n)).slice(), take(db, (out, n) => c.scan_value(scan, out, n)).slice()]
      }
    } finally { c.scan_free(scan) }
  }
}

export class Table {
  #t
  #row
  #fields = [] // [name, kind]
  #all
  #db
  #change
  #closed
  #kinds
  #indexes // without those that are not built yet
  #allIndexes
  constructor(t, description, db, change, closed) {
    this.#t = t
    this.#db = db
    this.#change = change
    this.#row = c.row_new(t)
    this.#closed = closed
    this.#kinds = kindsOf(description)
    this.#allIndexes = this.#indexes = indexesOf(description)
    for (const [name, kind] of this.#kinds) this.#fields[c.field(t, bytes(name), bytes(name).length)] = [name, kind]
    this.#all = { fields: this.#fields, numbers: new Uint8Array(0) }
  }
  get #open() { if (this.#t === null) throw new Error("EmperorDB: the table is closed"); return this.#t }
  get #writable() { const t = this.#open; this.#change(); return t }
  #id(v) { const [name, kind] = this.#fields[0]; mustFit(name, kind, v); return BigInt(v) }

  #set(values) {
    for (const name of Object.keys(values)) if (!this.#fields.some(f => f[0] === name)) throw new TypeError(`EmperorDB: there is no field ${name}`)
    c.row_clear(this.#row)
    this.#fields.forEach(([name, kind], f) => {
      const v = values[name]
      if (v === undefined) return
      let status
      if (v !== null) mustFit(name, kind, v)
      if (v === null) status = c.set_null(this.#row, f)
      else if (kind === "bool") status = c.set_bool(this.#row, f, v ? 1 : 0)
      else if (kind === "i32") status = c.set_i32(this.#row, f, v)
      else if (kind === "i64") status = c.set_i64(this.#row, f, BigInt(v))
      else { const b = bytes(v); status = c.set_text(this.#row, f, at(b), b.length) }
      must(status, name)
    })
  }
  /** The number, name and kind of the fields that `only` has, or of all. */
  #shapeOf(only) {
    if (only === undefined) return this.#all
    const key = only.join(), old = this.#shapes.get(key)
    if (old !== undefined) return old
    const fields = this.#fields.map(([name, kind], f) => [name, kind, f]).filter(([name]) => only.includes(name)), shape = { fields, numbers: Uint8Array.from(fields, f => f[2]) }
    if (this.#shapes.size < 1000) this.#shapes.set(key, shape)
    return shape
  }
  #shapes = new Map()
  /** The row that was read, or only some of its fields. The library gives all values with one call. */
  #get(only) {
    const { fields, numbers } = this.#shapeOf(only), out = {}
    if (fields.length === 0) return out
    const b = take(this.#db(), (room, n) => c.get_row(this.#row, at(numbers), numbers.length, room, n))
    if (view.buffer !== b.buffer) view = new DataView(b.buffer)
    let i = 0
    for (const [name, kind] of fields) {
      if (b[i++] === 0) out[name] = null
      else if (kind === "i32") { out[name] = view.getInt32(i, true); i += 4 }
      else if (kind === "i64") { out[name] = view.getBigInt64(i, true); i += 8 }
      else if (kind === "bool") out[name] = b[i++] === 1
      else {
        const n = view.getUint32(i, true), text = b.subarray(i += 4, i += n)
        out[name] = kind === "text" ? textOf(text, `${name} of row ${c.row_id(this.#row)} is not text in UTF-8: describe the field as bytes to read it`) : text.slice()
      }
    }
    return out
  }

  /** Adds a row and returns its id. */
  insert(values) { this.#writable; this.#set(values); must(c.insert(this.#row), "insert"); return BigInt(c.row_id(this.#row)) }
  /** Changes some fields of a row, and no other. Whether the row was there. */
  update(id, values) {
    this.#writable
    const which = this.#id(id)
    this.#set({ ...values, [this.#fields[0][0]]: undefined })
    must(c.set_i64(this.#row, 0, which), "id")
    const status = c.update(this.#row)
    if (status !== NOT_FOUND) must(status, "update")
    return status === OK
  }
  get(id) {
    this.#open
    const status = c.read(this.#row, this.#id(id))
    if (status === NOT_FOUND) return null
    must(status, "get")
    return this.#get()
  }
  /** Whether the row was there. */
  delete(id) { const status = c.delete_row(this.#writable, this.#id(id)); if (status !== NOT_FOUND) must(status, "delete"); return status === OK }
  get rows() { return Number(c.table_rows(this.#open)) }

  /**
   * The rows in the order of an index, "" for the id. `equal` has what its first fields must be, as many as you like, and with
   * `from` the next field starts there. The table may change meanwhile.
   */
  *where(index = "", equal = [], { from } = {}) {
    const t = this.#open, name = bytes(index), q = c.query_new(t, at(name), name.length)
    try {
      const fields = index === "" ? [this.#fields[0][0]] : index.split(",").map(f => f.trim().split(/\s+/)[0]), values = from === undefined ? equal : [...equal, from]
      values.forEach((v, i) => {
        const kind = this.#fields.find(f => f[0] === fields[i])?.[1]
        if (v !== null && kind !== undefined) mustFit(fields[i], kind, v)
        must(v === null ? c.where_null(q) : kind === "bool" ? c.where_bool(q, v ? 1 : 0) : kind === "i32" ? c.where_i32(q, v) : kind === "i64" ? c.where_i64(q, BigInt(v)) : (b => c.where_text(q, at(b), b.length))(bytes(kind === undefined ? "" : v)), `where ${fields[i] ?? index}`)
      })
      if (from !== undefined) must(c.where_from(q), "from")
      for (;;) {
        this.#open
        const status = c.query_next(q, this.#row)
        if (status === NOT_FOUND) return
        must(status, `where ${index}`)
        yield this.#get()
      }
    } finally { c.query_free(q) }
  }
  first(index, equal, more) { for (const row of this.where(index, equal, more)) return row; return null }

  // Questions. The engine checks the conditions, sorts and adds up itself, so only rows that are wanted come here.

  #number(name) { const f = this.#fields.findIndex(x => x[0] === name); if (f < 0) throw new TypeError(`EmperorDB: there is no field ${name}`); return f }
  #plan(how, order) {
    this.#open
    return planOf(this.#fields[0][0], this.#indexes, conditionsOf(this.#kinds, how), order, how.limit !== undefined)
  }
  /** Calls `work` with a query for the plan, or with none when no row can fit. */
  #ask(how, order, work) {
    for (;;) {
      const plan = this.#plan(how, order)
      if (plan.left.some(group => group.length === 0)) return work(null, plan)
      const name = bytes(plan.index), q = c.query_new(this.#t, at(name), name.length)
      try {
        const give = ({ kind, op, v }) => must(op === IS_NULL ? c.where_null(q) : kind === "bool" ? c.where_bool(q, v ? 1 : 0) : kind === "i32" ? c.where_i32(q, v) : kind === "i64" ? c.where_i64(q, v) : c.where_text(q, at(v), v.length), "where")
        for (const [i, way] of waysOf(plan.keys).entries()) {
          if (i > 0) must(c.where_or(q), "where")
          way.forEach(give)
          if (plan.until !== null) { give(plan.until); must(c.where_until(q), "where") }
          if (plan.from !== null) { give(plan.from); must(c.where_from(q), "where") }
        }
        plan.left.forEach((group, i) => {
          for (const { name, kind, op, v } of group) {
            const f = this.#number(name)
            must(op === IS_NULL || op === NOT_NULL ? c.match_null(q, i, f, op === IS_NULL ? 1 : 0) : kind === "bool" ? c.match_bool(q, i, f, op, v ? 1 : 0) : kind === "i32" ? c.match_i32(q, i, f, op, v) : kind === "i64" ? c.match_i64(q, i, f, op, v) : c.match_text(q, i, f, op, at(v), v.length), `where ${name}`)
          }
        })
        return work(q, plan)
      } catch (error) {
        // This index is not built yet: without it the answer is the same, only later.
        if (error.status !== MORE || plan.index === "") throw error
        this.#indexes = this.#indexes.filter(parts => textOfParts(parts) !== plan.index)
        this.#later = true
      } finally { c.query_free(q) }
    }
  }
  #later = false
  #limit(q, { limit, skip = 0 }) { if (limit !== undefined || skip !== 0) must(c.query_limit(q, amount("skip", skip), limit === undefined ? -1n : amount("limit", limit)), "limit") }
  #order(text) {
    if (text === undefined) return []
    const parts = partsOf(String(text))
    for (const [name] of parts) this.#number(name)
    return parts
  }

  /**
   * The rows that fit, as a list: `where`, `any` and `all` say which, `order` in which order, `skip` and `limit` how many, `fields` what of
   * each, and `with` brings rows of other tables along, by `other.by(field)` and `other.of(field)`.
   */
  find(how = {}) {
    knows(how, "where", "any", "all", "order", "limit", "skip", "fields", "with")
    const order = this.#order(how.order), { fields, with: others = {} } = how
    if (how.limit !== undefined) amount("limit", how.limit)
    if (how.skip !== undefined) amount("skip", how.skip)
    fields?.forEach(name => this.#number(name))
    const join = Object.entries(others).map(([as, bring]) => { if (typeof bring?.bring !== "function") throw new TypeError(`EmperorDB: with ${as}: say other.by("field") or other.of("field")`); if (this.#kinds.has(as)) throw new TypeError(`EmperorDB: with ${as}: the row has a field ${as} already`); return [as, bring, bring.needs ?? this.#fields[0][0]] })
    for (const [, , name] of join) this.#number(name)
    const only = fields === undefined ? undefined : [...fields, ...join.map(j => j[2])]
    const rows = this.#ask(how, order, (q, plan) => {
      if (q === null) return []
      if (order.length > 0 && !plan.ordered) { const text = bytes(textOfParts(order)); must(c.query_order(q, at(text), text.length), "order") }
      this.#limit(q, how)
      const out = []
      for (;;) {
        const status = c.query_next(q, this.#row)
        if (status === NOT_FOUND) return out
        must(status, "find")
        out.push(this.#get(only))
      }
    })
    for (const [as, bring] of join) bring.bring(rows, as, this.#fields[0][0])
    if (fields !== undefined) for (const [, , name] of join) if (!fields.includes(name)) for (const row of rows) delete row[name]
    return rows
  }
  /** The first of them, or null. */
  findOne(how = {}) { return this.find({ ...how, limit: 1 })[0] ?? null }
  /** For `with`: the row here whose id is in this field of the other row, or null. `key` names another field here than the id, a unique one. */
  by(field, how = {}) {
    knows(how, "where", "any", "all", "fields", "with", "key")
    const key = how.key ?? this.#fields[0][0]
    this.#number(key)
    return { needs: field, bring: (rows, as) => {
      const found = new Map()
      for (const row of this.#some(how, key, rows.map(row => row[field]))) { found.set(same(row[key]), row); if (how.fields !== undefined && !how.fields.includes(key)) delete row[key] }
      for (const row of rows) row[as] = row[field] === null ? null : found.get(same(row[field])) ?? null
    } }
  }
  /** For `with`: the rows here that have the id of the other row in this field, as a list. `key` names another field there than the id. */
  of(field, how = {}) {
    knows(how, "where", "any", "all", "order", "fields", "with", "key")
    this.#number(field)
    return { needs: how.key, bring: (rows, as, id) => {
      const key = how.key ?? id, lists = new Map()
      for (const row of rows) { if (row[key] !== null && !lists.has(same(row[key]))) lists.set(same(row[key]), []); row[as] = lists.get(same(row[key])) ?? [] }
      for (const row of this.#some(how, field, rows.map(row => row[key]))) { lists.get(same(row[field])).push(row); if (how.fields !== undefined && !how.fields.includes(field)) delete row[field] }
    } }
  }
  #some({ key, ...how }, field, keys) {
    const ids = [...new Map(keys.filter(k => k !== null).map(k => [same(k), k])).values()]
    if (ids.length === 0) return []
    if (how.where !== undefined && Object.hasOwn(how.where, field)) throw new TypeError(`EmperorDB: ${field} is what the rows are brought by, so it cannot be in \`where\``)
    return this.find({ ...how, where: { ...how.where, [field]: ids }, ...how.fields === undefined ? {} : { fields: [...how.fields, field] } })
  }
  /** How many rows fit. `limit`, `skip`, `order`, `fields` and `with` change nothing, so it takes the same question as `find`. */
  count(how = {}) {
    knows(how, "where", "any", "all", "order", "limit", "skip", "fields", "with")
    if (Object.keys(how.where ?? {}).length === 0 && how.any === undefined && how.all === undefined) return this.rows
    return this.#ask({ where: how.where, any: how.any, all: how.all }, [], q => {
      if (q === null) return 0
      const n = Number(c.query_count(q))
      if (n < 0) { const status = c.query_next(q, this.#row); throw new EmperorError(status === NOT_FOUND || status === OK ? c.status(this.#db()) || 2 : status, "count") }
      return n
    })
  }
  /** The sum of a field over all rows that fit, as a bigint; a null counts as 0. */
  sum(field, how = {}) { knows(how, "where", "any", "all"); return this.group([], { sum: `sum ${field}` }, how)[0]?.sum ?? 0n }
  /**
   * One row for each group: the fields in `by`, and the totals, like { orders: "count", revenue: "sum total", last: "max createdAt" }.
   * A sum is a bigint. With `per` an i64 in `by` is rounded down to a multiple of it, so 86400000 makes days of milliseconds.
   */
  group(by, totals = { count: "count" }, how = {}) {
    knows(how, "where", "any", "all", "limit", "skip", "per")
    const parts = by.length === 0 ? [] : this.#order(Array.isArray(by) ? by.join(", ") : by), names = parts.map(p => p[0]), all = totalsOf(this.#kinds, totals), per = how.per === undefined ? 0n : amount("per", how.per)
    for (const [as] of all) if (names.includes(as)) throw new TypeError(`EmperorDB: ${as} is a field and a total`)
    return this.#ask({ where: how.where, any: how.any, all: how.all }, [], q => {
      if (q === null) return []
      const text = bytes(textOfParts(parts))
      must(c.group_by(q, at(text), text.length, per), "group")
      const wanted = [...new Set(all.map(a => a[1]).filter(name => name !== null))]
      for (const name of wanted) if (c.group_total(q, this.#number(name)) < 0) throw new TypeError("EmperorDB: too many totals")
      this.#limit(q, how)
      const out = []
      for (;;) {
        const status = c.query_next(q, this.#row)
        if (status === NOT_FOUND) return out
        must(status, "group")
        const row = this.#get(names)
        if (per > 1n) for (const name of names) if (typeof row[name] === "bigint") row[name] -= (row[name] % per + per) % per
        for (const [as, name, what] of all) {
          if (name === null) { row[as] = Number(c.group_rows(q)); continue }
          const total = wanted.indexOf(name), kind = this.#kinds.get(name), v = BigInt(c.group_value(q, total, what))
          row[as] = what === 3 ? Number(v) : what === 0 ? v : BigInt(c.group_value(q, total, 3)) === 0n ? null : kind === "i64" ? v : kind === "bool" ? v === 1n : Number(v)
        }
        out.push(row)
      }
    })
  }
  /** Which index `find` would use, how many of its fields have a value, and whether it still has to sort: to see why something is slow. */
  how(how = {}) {
    const order = this.#order(how.order), plan = this.#plan(how, order)
    return { index: plan.index, equal: plan.keys.length - plan.lists, list: plan.lists > 0 ? plan.ways : 0, range: plan.from !== null || plan.until !== null, checks: plan.left.length, sorts: order.length > 0 && !plan.ordered }
  }

  /** Builds new indexes of a table that has rows, at most `most` rows of one. True as long as there is more to do. */
  tidy(most = 1000) { const status = c.table_tidy(this.#writable, most); if (status !== MORE) must(status, "an index"); if (status === OK && this.#later) { this.#indexes = this.#allIndexes; this.#later = false } return status === MORE }
  close() {
    if (this.#t === null) return
    c.row_free(this.#row)
    c.table_close(this.#t)
    this.#t = null
    this.#closed()
  }
}
