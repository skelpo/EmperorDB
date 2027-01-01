// The classes of the package: the same for every way to call the library, which `library.mjs` has.
import { amount, EQUAL, explain, projectRows, relationOf, selectionOf, conditionsOf, indexesOf, IS_NULL, isPlainQuestion, knows, NO_PARTS, NOT_NULL, partsOf, planOf, choiceOf, summedOf, totalsOf, valueOf, waysOf } from "./find.mjs"
import { Saves } from "./saves.mjs"
import { blankOf, bytes, EmperorError, insertOf, kindsOf, MORE, must, mustFit, NOT_FOUND, OK, textIn, textOf } from "./values.mjs"
export { EmperorError }
import { c } from "./library.mjs"

const some = new Uint8Array(1) // an empty array has no address
const at = b => b.length === 0 ? some : b
let room = new Uint8Array(4096), view = new DataView(room.buffer)
/** Makes `room` larger. */
function grow(n) { room = new Uint8Array(n); view = new DataView(room.buffer) }
let block = null // for many rows, once somebody asks for some
class Rows { // the rows that one call has brought, and where the next one starts
  constructor(size) { this.bytes = new Uint8Array(size); this.view = new DataView(this.bytes.buffer) }
  at = 0
}
/** What `read(buffer, size)` gives, however long; null when there is nothing. The bytes are only good until the next call. */
function take(db, read) {
  let n = read(room, room.length)
  if (n > room.length) { grow(n); n = read(room, n) }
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
    must(c.begin(db), "a transaction in another is not possible")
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
  #description
  constructor(t, description, db, change, closed) {
    this.#t = t
    this.#db = db
    this.#change = change
    this.#row = c.row_new(t)
    this.#closed = closed
    this.#description = description
    this.#kinds = kindsOf(description)
    this.#allIndexes = this.#indexes = indexesOf(description)
    for (const [name, kind] of this.#kinds) this.#fields[c.field(t, bytes(name), bytes(name).length)] = [name, kind]
    this.#all = { fields: this.#fields, numbers: new Uint8Array(0), blank: blankOf(this.#fields.map(([name]) => name)) }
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
    const fields = this.#fields.map(([name, kind], f) => [name, kind, f]).filter(([name]) => only.includes(name)), shape = { fields, numbers: Uint8Array.from(fields, f => f[2]), blank: blankOf(fields.map(([name]) => name)) }
    if (this.#shapes.size < 1000) this.#shapes.set(key, shape)
    return shape
  }
  #shapes = new Map()
  /** The row that was read, or only some of its fields. The library gives all values with one call. */
  #get(only) {
    const { fields, numbers, blank } = this.#shapeOf(only), out = { ...blank }
    if (fields.length === 0) return out
    const wanted = numbers.length === 0 ? some : numbers
    let size = c.get_row(this.#row, wanted, numbers.length, room, room.length)
    if (size > room.length) { grow(size); size = c.get_row(this.#row, wanted, numbers.length, room, size) }
    if (size < 0) throw new EmperorError(c.status(this.#db()) || 2, "read")
    this.#unpack(fields, room, view, 0, out)
    return out
  }
  /** Reads the fields of a row from `i` on into `out`, a copy of the blank row, and returns where they end. */
  #unpack(fields, b, v, i, out) {
    for (const [name, kind] of fields) {
      if (b[i++] === 0) continue
      if (kind === "i32") { out[name] = v.getInt32(i, true); i += 4 }
      else if (kind === "i64") { out[name] = v.getBigInt64(i, true); i += 8 }
      else if (kind === "bool") out[name] = b[i++] === 1
      else {
        const n = v.getUint32(i, true), from = i += 4
        i += n
        out[name] = kind === "text" ? textIn(b, from, i, () => `${name}${(out[this.#fields[0][0]] ?? null) !== null ? ` of row ${out[this.#fields[0][0]]}` : ""} is not text in UTF-8: describe the field as bytes to read it`) : b.slice(from, i)
      }
    }
    return i
  }
  /** Calls `each` for all rows of a query, or groups, with their fields. The library packs many of them with one call. */
  #each(q, only, what, each) {
    const { fields, numbers, blank } = this.#shapeOf(only)
    if (fields.length === 0) { // no fields would be all of them
      for (;;) {
        const status = c.query_next(q, this.#row)
        if (status === NOT_FOUND) return
        must(status, what)
        each({}, null)
      }
    }
    let to = block ?? new Rows(65536)
    block = null // `each` can ask something too
    for (let more = true; more;) {
      const wanted = numbers.length === 0 ? some : numbers
      let size = c.query_rows(q, wanted, numbers.length, to.bytes, to.bytes.length)
      if (size > to.bytes.length) { to = new Rows(size); size = c.query_rows(q, wanted, numbers.length, to.bytes, size) }
      if (size < 0) { must(c.query_next(q, this.#row), what); throw new EmperorError(2, what) }
      more = to.bytes[4] === 1
      to.at = 5
      for (let n = to.view.getUint32(0, true); n > 0; n--) {
        const row = { ...blank }
        to.at = this.#unpack(fields, to.bytes, to.view, to.at, row)
        each(row, to)
      }
    }
    if (to.bytes.length <= 1 << 20) block = to
  }

  /** Adds a row and returns its id. */
  insert(values) { this.#writable; this.#set(values); must(c.insert(this.#row), () => insertOf(this.#description, values)); return BigInt(c.row_id(this.#row)) }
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
      const parts = index === "" ? null : partsOf(index), values = from === undefined ? equal : [...equal, from]
      values.forEach((v, i) => {
        const field = parts === null ? (i === 0 ? this.#fields[0][0] : undefined) : parts[i]?.[0], kind = this.#kinds.get(field)
        if (v !== null && kind !== undefined) mustFit(field, kind, v)
        must(v === null ? c.where_null(q) : kind === "bool" ? c.where_bool(q, v ? 1 : 0) : kind === "i32" ? c.where_i32(q, v) : kind === "i64" ? c.where_i64(q, BigInt(v)) : (b => c.where_text(q, at(b), b.length))(bytes(kind === undefined ? "" : v)), () => `where ${field ?? index}`)
      })
      if (from !== undefined) must(c.where_from(q), "from")
      for (;;) {
        this.#open
        const status = c.query_next(q, this.#row)
        if (status === NOT_FOUND) return
        must(status, "the rows of an index")
        yield this.#get()
      }
    } finally { c.query_free(q) }
  }
  first(index, equal, more) {
    const rows = this.where(index, equal, more), { done, value } = rows.next()
    rows.return()
    return done ? null : value
  }

  // Questions. The engine checks the conditions, sorts and adds up itself, so only rows that are wanted come here.

  #number(name) { const f = this.#fields.findIndex(x => x[0] === name); if (f < 0) throw new TypeError(`EmperorDB: there is no field ${name}`); return f }
  #plan(how, order) {
    this.#open
    return planOf(this.#fields[0][0], this.#indexes, conditionsOf(this.#kinds, how), order, how.limit !== undefined)
  }
  /** For a plain question: its plan, and the query of the last one, which only needs the new values. */
  #plans = new Map()
  #forget() { for (const p of this.#plans.values()) if (p.q !== null) c.query_free(p.q); this.#plans.clear() }
  #plainPlan(how, where, order) {
    const key = Object.keys(where).join() + "|" + order.text + "|" + (how.limit !== undefined), old = this.#plans.get(key)
    if (old !== undefined) return old
    const plan = this.#plan(how, order), part = ([{ name, kind }]) => ({ name, kind, f: this.#number(name) })
    const made = { index: bytes(plan.index), ordered: plan.ordered, keys: plan.keys.map(part), left: plan.left.map(part), key, q: null }
    if (this.#plans.size >= 100) this.#forget()
    this.#plans.set(key, made)
    return made
  }
  #askPlain(how, order, work) {
    const { where = {} } = how, plan = this.#plainPlan(how, where, order), { q: kept, index, keys, left } = plan
    plan.q = null // nobody else gets it meanwhile
    const q = kept ?? c.query_new(this.#t, at(index), index.length)
    let done = false
    try {
      for (const { name, kind } of keys) {
        const v = where[name]
        mustFit(name, kind, v)
        if (kind === "text" || kind === "bytes") { const b = bytes(v); must(c.where_text(q, at(b), b.length), "where") }
        else must(kind === "i64" ? c.where_i64(q, BigInt(v)) : kind === "i32" ? c.where_i32(q, v) : c.where_bool(q, v ? 1 : 0), "where")
      }
      for (let i = 0; i < left.length; i++) {
        const { name, kind, f } = left[i], v = where[name]
        mustFit(name, kind, v)
        if (kind === "text" || kind === "bytes") { const b = bytes(v); must(c.match_text(q, i, f, EQUAL, at(b), b.length), "where") }
        else must(kind === "i64" ? c.match_i64(q, i, f, EQUAL, BigInt(v)) : kind === "i32" ? c.match_i32(q, i, f, EQUAL, v) : c.match_bool(q, i, f, EQUAL, v ? 1 : 0), "where")
      }
      const out = work(q, plan)
      c.query_clear(q)
      done = true
      return out
    } finally {
      if (done && plan.q === null && this.#plans.get(plan.key) === plan) plan.q = q
      else c.query_free(q)
    }
  }
  /** Calls `work` with a query for the plan, or with none when no row can fit. */
  #ask(how, order, work) {
    if (isPlainQuestion(how)) {
      try { return this.#askPlain(how, order, work) } catch (error) { if (error.status !== MORE) throw error } // its index is not built yet: see below
    }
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
        this.#indexes = this.#indexes.filter(parts => parts.text !== plan.index)
        this.#forget()
        this.#later = true
      } finally { c.query_free(q) }
    }
  }
  #later = false
  #limit(q, { limit, skip = 0 }) { if (limit !== undefined || skip !== 0) must(c.query_limit(q, amount("skip", skip), limit === undefined ? -1n : amount("limit", limit)), "limit") }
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
  find(how = {}) {
    const { join, only } = selectionOf(this.#kinds, this.#fields[0][0], how), order = this.#order(how.order)
    const rows = this.#ask(how, order, (q, plan) => {
      if (q === null) return []
      if (order.length > 0 && !plan.ordered) { const text = bytes(order.text); must(c.query_order(q, at(text), text.length), "order") }
      this.#limit(q, how)
      const out = []
      this.#each(q, only, "find", row => out.push(row))
      return out
    })
    for (const [as, bring] of join) bring.bring(rows, as, this.#fields[0][0])
    return projectRows(rows, how.fields, join)
  }
  /** The first of them, or null. */
  findOne(how = {}) { return this.find({ ...how, limit: 1 })[0] ?? null }
  /** For `with`: the row here whose id is in this field of the other row, or null. `key` names another field here than the id, a unique one. */
  by(field, how = {}) { return this.#relation(field, how, false) }
  /** For `with`: the rows here that have the id of the other row in this field, as a list. `key` names another field there than the id. */
  of(field, how = {}) { return this.#relation(field, how, true) }
  #relation(field, how, many) {
    return relationOf(this.#kinds, this.#fields[0][0], field, how, many, (lookup, attach) => attach(this.find(lookup)))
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
   * A sum is a bigint, and can be one field less another: "sum stock - reserved". `having` says what the totals must be, and
   * `order` sorts the groups by them, like "revenue desc". With `per` an i64 in `by` is rounded down to a multiple of it, so 86400000 makes days of milliseconds.
   */
  group(by, totals = { count: "count" }, how = {}) {
    knows(how, "where", "any", "all", "limit", "skip", "per", "order", "having")
    const parts = by.length === 0 ? NO_PARTS : this.#order(Array.isArray(by) ? by.join(", ") : by), names = parts.map(p => p[0]), all = totalsOf(this.#kinds, totals), per = how.per === undefined ? 0n : amount("per", how.per)
    for (const [as] of all) if (names.includes(as)) throw new TypeError(`EmperorDB: ${as} is a field and a total`)
    const { by: order, must: having } = choiceOf(all, how)
    return this.#ask({ where: how.where, any: how.any, all: how.all }, [], q => {
      if (q === null) return []
      const text = bytes(parts.text)
      must(c.group_by(q, at(text), text.length, per), "group")
      const wanted = summedOf(all)
      for (const name of wanted) if (c.group_total(q, this.#number(name)) < 0) throw new TypeError("EmperorDB: too many totals")
      for (const [total, op, v] of having) must(c.group_having(q, ...valueOf(wanted, total), op, v), "having")
      for (const [total, down] of order) must(c.group_order(q, ...valueOf(wanted, total), down ? 1 : 0), "order")
      this.#limit(q, how)
      const out = []
      this.#each(q, names, "group", (row, from) => {
        if (per > 1n) for (const name of names) if (typeof row[name] === "bigint") row[name] -= (row[name] % per + per) % per
        const start = from?.at
        const value = from === null ? (total, what) => BigInt(c.group_value(q, total, what)) : (total, what) => from.view.getBigInt64(start + 8 + 8 * (4 * total + what), true)
        for (const [as, name, what, less] of all) {
          if (name === null) { row[as] = Number(from === null ? c.group_rows(q) : from.view.getBigInt64(start, true)); continue }
          const total = wanted.indexOf(name), kind = this.#kinds.get(name), v = value(total, what)
          row[as] = what === 3 ? Number(v) : what === 0 ? less === undefined ? v : v - value(wanted.indexOf(less), 0) : value(total, 3) === 0n ? null : kind === "i64" ? v : kind === "bool" ? v === 1n : Number(v)
        }
        if (from !== null) from.at += 8 + 32 * wanted.length
        out.push(row)
      })
      return out
    })
  }
  /** Which index `find` would use, how many of its fields have a value, and whether it still has to sort: to see why something is slow. */
  how(how = {}) {
    const order = this.#order(how.order), plan = this.#plan(how, order)
    return explain(plan, order)
  }

  /** Builds new indexes of a table that has rows, at most `most` rows of one. True as long as there is more to do. */
  tidy(most = 1000) { const status = c.table_tidy(this.#writable, most); if (status !== MORE) must(status, "an index"); if (status === OK && this.#later) { this.#indexes = this.#allIndexes; this.#later = false; this.#forget() } return status === MORE }
  close() {
    if (this.#t === null) return
    this.#forget()
    c.row_free(this.#row)
    c.table_close(this.#t)
    this.#t = null
    this.#closed()
  }
}
