// EmperorDB for Node.js (from 26.1, with --experimental-ffi), Bun and Deno: the C library behind a few classes.
//
//   const db = open("data")
//   const posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug; index views desc")
//   const id = posts.insert({ slug: "hello" })
//   posts.first("slug", ["hello"])                    // { id: 1n, slug: "hello", views: 0 }
//   for (const post of posts.where("views desc")) …
//   db.commit()                                       // from here on it survives a power failure
//
// An i64 is a bigint, a field of the kind `bytes` a Uint8Array; the other kinds are what one expects.

const FUNCTIONS = {
  open: ["ptr", "buf", "u32", "u32", "u32"], status: ["i32", "ptr"], close: ["i32", "ptr"], begin: ["i32", "ptr"], end: ["i32", "ptr"], undo: ["i32", "ptr"],
  commit: ["i32", "ptr"], checkpoint: ["i32", "ptr"], backup: ["i32", "ptr", "buf", "u32"], bucket: ["u32", "ptr", "buf", "u32"],
  put: ["i32", "ptr", "u32", "buf", "u32", "buf", "u32"], delete: ["i32", "ptr", "u32", "buf", "u32"], get: ["i32", "ptr", "u32", "buf", "u32", "buf", "u32"],
  scan_new: ["ptr", "ptr", "u32", "buf", "u32"], scan_next: ["i32", "ptr"], scan_key: ["i32", "ptr", "buf", "u32"], scan_value: ["i32", "ptr", "buf", "u32"], scan_free: ["void", "ptr"],
  table_open: ["ptr", "ptr", "buf", "u32", "buf", "u32"], table_status: ["i32", "ptr"], table_mistake: ["i32", "ptr"], table_tidy: ["i32", "ptr", "u32"], table_rows: ["u64", "ptr"], table_close: ["void", "ptr"],
  field: ["i32", "ptr", "buf", "u32"], delete_row: ["i32", "ptr", "i64"], row_new: ["ptr", "ptr"], row_free: ["void", "ptr"], row_clear: ["void", "ptr"], row_id: ["i64", "ptr"],
  set_null: ["i32", "ptr", "u32"], set_bool: ["i32", "ptr", "u32", "u8"], set_i32: ["i32", "ptr", "u32", "i32"], set_i64: ["i32", "ptr", "u32", "i64"], set_text: ["i32", "ptr", "u32", "buf", "u32"],
  insert: ["i32", "ptr"], update: ["i32", "ptr"], read: ["i32", "ptr", "i64"], is_null: ["u8", "ptr", "u32"], get_bool: ["u8", "ptr", "u32"], get_i32: ["i32", "ptr", "u32"], get_i64: ["i64", "ptr", "u32"], get_text: ["i32", "ptr", "u32", "buf", "u32"],
  query_new: ["ptr", "ptr", "buf", "u32"], query_free: ["void", "ptr"], where_null: ["i32", "ptr"], where_bool: ["i32", "ptr", "u8"], where_i32: ["i32", "ptr", "i32"], where_i64: ["i32", "ptr", "i64"], where_text: ["i32", "ptr", "buf", "u32"], where_from: ["i32", "ptr"], query_next: ["i32", "ptr", "ptr"],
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

const OK = 0, NOT_FOUND = 1, MORE = 11
const WHY = ["", "not found", "wrong use", "the disk is full or broken", "the files are damaged", "", "too little memory", "it exists already", "too large", "in use", "the table in the database does not fit to the description", "there is more to do", "opened for reading only"]

export class EmperorError extends Error {
  constructor(status, what) { super(`EmperorDB: ${what}: ${WHY[status] || "status " + status}`); this.name = "EmperorError"; this.status = status }
}
const must = (status, what) => { if (status !== OK) throw new EmperorError(status, what) }

// A text comes back as it is, also one that starts with a byte order mark, and bytes that are no text are never made into one.
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true })
const isText = b => { try { decoder.decode(b); return true } catch { return false } }
const textOf = (b, what) => { try { return decoder.decode(b) } catch { throw new TypeError(`EmperorDB: ${what}`) } }
const some = new Uint8Array(1) // an empty array has no address
const bytes = v => {
  if (typeof v === "string") return encoder.encode(v)
  if (v instanceof Uint8Array) return v
  throw new TypeError(`EmperorDB: ${typeof v} is not text or bytes`)
}
/** Whether a field of this kind can have the value. A number above 2 ** 53 may be another one that JavaScript has rounded: such an i64 must be a bigint. */
const fits = (kind, v) => kind === "bool" ? typeof v === "boolean"
  : kind === "i32" ? Number.isInteger(v) && v === (v | 0)
  : kind === "i64" ? typeof v === "bigint" ? BigInt.asIntN(64, v) === v : Number.isSafeInteger(v)
  : typeof v === "string" || (v instanceof Uint8Array && (kind === "bytes" || isText(v)))
function mustFit(name, kind, v) { if (!fits(kind, v)) throw new TypeError(`EmperorDB: ${name} is ${kind}, and ${typeof v} ${String(v).slice(0, 40)} is not` + (kind === "i64" && Number.isInteger(v) ? ": above 2 ** 53 it must be a bigint" : "")) }
const at = b => b.length === 0 ? some : b
let room = new Uint8Array(4096)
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
  #late = 0 // functions of transactions that turned out to wait, and still run
  constructor(db) { this.#db = db }
  get #open() { if (this.#db === null) throw new Error("EmperorDB: the database is closed"); return this.#db }
  /** For everything that can change something. What a refused transaction still does must not get in as changes on their own. */
  get #change() {
    const db = this.#open
    if (this.#late > 0) throw new Error("EmperorDB: no changes now: the function of a transaction was async, and it is still running")
    return db
  }

  /** Everything up to now survives a crash and a power failure when this returns. */
  commit() { must(c.commit(this.#open), "commit") }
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
    must(c.close(db), "close")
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
  #db
  #change
  #closed
  constructor(t, description, db, change, closed) {
    this.#t = t
    this.#db = db
    this.#change = change
    this.#row = c.row_new(t)
    this.#closed = closed
    const kinds = new Map()
    // A value of a text can have anything in it, so it goes first; then each part starts with a name and a kind.
    for (const part of description.replace(/'(?:[^']|'')*'/g, "").split(";")[0].split(",")) { const [name, kind] = part.trim().split(/\s+/); kinds.set(name, kind) }
    for (const [name, kind] of kinds) this.#fields[c.field(t, encoder.encode(name), encoder.encode(name).length)] = [name, kind]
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
  #get() {
    const out = {}
    this.#fields.forEach(([name, kind], f) => {
      if (c.is_null(this.#row, f)) out[name] = null
      else if (kind === "bool") out[name] = Boolean(c.get_bool(this.#row, f))
      else if (kind === "i32") out[name] = c.get_i32(this.#row, f)
      else if (kind === "i64") out[name] = BigInt(c.get_i64(this.#row, f))
      else { const b = take(this.#db(), (room, n) => c.get_text(this.#row, f, room, n)); out[name] = kind === "text" ? textOf(b, `${name} of row ${c.row_id(this.#row)} is not text in UTF-8: describe the field as bytes to read it`) : b.slice() }
    })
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
  /** Builds new indexes of a table that has rows, at most `most` rows of one. True as long as there is more to do. */
  tidy(most = 1000) { const status = c.table_tidy(this.#writable, most); if (status !== MORE) must(status, "an index"); return status === MORE }
  close() {
    if (this.#t === null) return
    c.row_free(this.#row)
    c.table_close(this.#t)
    this.#t = null
    this.#closed()
  }
}
