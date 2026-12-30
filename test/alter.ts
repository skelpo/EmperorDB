// alter.ts [first seed] [seeds]: fields that are renamed, dropped, or added with a value for the rows that are there, on the
// simulated disk: fixed cases, then random ones between changes of rows, with power failures anywhere.
import { BAD_ARGUMENT, type Engine, EXISTS, MORE, NOT_FOUND, OK, OTHER_TABLE, READ_ONLY, TOO_LARGE } from "../src/engine.ts"
import { begin, closeStore, commit, create, openForReading, openStore, undo } from "../src/store.ts"
import { durableSeq, lastSeq, rowCount, storeStatus } from "../src/access.ts"
import { check as wholeProblem } from "../src/verify.ts"
import { BOOL, getBool, getI32, getI64, I32, I64, isNull, isOutside, newWriter, putBool, putI32, putI64, putNull, putText, startRow, TEXT, textLength } from "../src/row.ts"
import { COPY_ROOM, copyRow, copyText, deleteRow, freeTable, insertRow, type Table, updateRow } from "../src/table.ts"
import { dropField, fieldCount, fieldOf, indexIsReady, layoutOfTable, openTable, renameField, tableStatus, tidyTable, treeOfRows } from "../src/catalog.ts"
import { simCrash, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0, rng = 1, place = "fixed"
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) } }
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }

type Value = null | boolean | number | bigint | string
/** `key` stays the same when the name changes. `value` is what rows have that are older than the field. */
type Field = { key: number; name: string; kind: number; optional: boolean; value?: Value }
type Row = Map<number, Value> // by key; what is not there is the value of the field
type State = { fields: Field[]; rows: Map<bigint, Row> }
type Index = { unique: boolean; on: number[] } // keys
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const folder = bytes("d"), T = bytes("t"), b = new Uint8Array(400_000), got = new Uint8Array(COPY_ROOM), text = new Uint8Array(262144)

function valueBytes(kind: number, v: Value): number[] {
  if (kind === BOOL) return [v ? 1 : 0]
  if (kind === TEXT) return [...bytes(v as string)]
  const x = new DataView(new ArrayBuffer(8)); x.setBigInt64(0, BigInt(v as number), true)
  return [...new Uint8Array(x.buffer, 0, kind === I32 ? 4 : 8)]
}
function fieldBytes(fields: Field[]): Uint8Array {
  return new Uint8Array(fields.flatMap(f => {
    const value = f.value == null ? null : valueBytes(f.kind, f.value)
    return [f.kind, f.optional ? 1 : value === null ? 0 : 4, bytes(f.name).length, ...bytes(f.name), ...value === null ? [] : [value.length, ...value]]
  }))
}
function open(e: Engine, fields: Field[], indexes: Index[] = []): Table {
  const x = indexes.flatMap((i, n) => [0, 0, 0, 0, 0, i.unique ? 1 : 0, i.on.length, 1, ...i.on.flatMap(key => [fields.findIndex(f => f.key === key), 0]), 65 + n])
  return openTable(e, T, fieldBytes(fields), fields.length, new Uint8Array(x), indexes.length)
}
const valueOf = (f: Field, r: Row): Value => r.has(f.key) ? r.get(f.key)! : f.value ?? null
function write(t: Table, fields: Field[], id: bigint, r: Row): void {
  const w = newWriter(layoutOfTable(t), b), at = new Map(fields.map((f, i) => [fieldOf(t, i), f]))
  startRow(w, 0n)
  for (let n = 0; n < fieldCount(t); n++) {
    const f = at.get(n), v = f === undefined ? null : n === 0 ? id : valueOf(f, r)
    if (v === null) putNull(w, n)
    else if (typeof v === "string") putText(w, n, bytes(v), bytes(v).length)
    else if (typeof v === "bigint") putI64(w, n, v)
    else if (typeof v === "number") putI32(w, n, v)
    else putBool(w, n, v)
  }
}
const insert = (e: Engine, t: Table, fields: Field[], id: bigint, r: Row): number => { write(t, fields, id, r); return insertRow(e, t, b, 0n) }
const update = (e: Engine, t: Table, fields: Field[], id: bigint, r: Row): number => { write(t, fields, id, r); return updateRow(e, t, b, 0n) }
function read(e: Engine, t: Table, id: bigint, f: Field, n: number): Value {
  const l = layoutOfTable(t)
  if (isNull(got, 0, n)) return copyText(e, t, id, n, text) ? "null, but there is a text" : null
  if (f.kind === BOOL) return getBool(l, got, 0, n)
  if (f.kind === I32) return getI32(l, got, 0, n)
  if (f.kind === I64) return getI64(l, got, 0, n)
  return copyText(e, t, id, n, text) ? new TextDecoder().decode(text.subarray(0, textLength(l, got, 0, n))) : "no text"
}
function compare(e: Engine, t: Table, s: State): void {
  const all = wholeProblem(e)
  check(all === "", "the check of everything says: " + all)
  check(Number(rowCount(e, treeOfRows(t))) === s.rows.size, `${rowCount(e, treeOfRows(t))} rows, not ${s.rows.size}`)
  for (const [id, r] of s.rows) {
    if (copyRow(e, t, id, got) === 0) { check(false, `row ${id} is missing`); continue }
    s.fields.forEach((f, i) => {
      if (i === 0) return
      const is = read(e, t, id, f, fieldOf(t, i)), want = valueOf(f, r)
      check(is === want, `row ${id}, ${f.name}: ${String(is).slice(0, 40)}, not ${String(want).slice(0, 40)}`)
    })
  }
}
const field = (key: number, name: string, kind: number, optional = false, value?: Value): Field => ({ key, name, kind, optional, value })
const row = (...v: [number, Value][]): Row => new Map(v)
function finish(e: Engine, t: Table, most: number): number { let s = MORE, n = 0; while (s === MORE && n++ < 100000) s = tidyTable(e, t, most); return s }
function start(): Engine { simReset(3); check(create(folder, 4096 * 256) === OK, "create"); return openStore(folder, 300) }
const id = field(0, "id", I64)

{ // rows that are older than fields with a value have it, wherever it is read
  const e = start(), old = [id, field(1, "slug", TEXT)]
  let t = open(e, old)
  const s: State = { fields: old, rows: new Map([[1n, row([1, "a"])], [2n, row([1, "b".repeat(5000)])], [3n, row([1, ""])]]) }
  for (const [i, r] of s.rows) check(insert(e, t, old, i, r) === OK, "insert")
  freeTable(t)
  s.fields = [...old, field(2, "lang", TEXT, false, "en"), field(3, "views", I32, false, -7), field(4, "big", I64, false, -(2n ** 40n)), field(5, "on", BOOL, false, true), field(6, "none", TEXT, true), field(7, "empty", TEXT, false, "")]
  t = open(e, s.fields)
  check(tableStatus(t) === OK, "fields with a value"); compare(e, t, s)
  s.rows.set(4n, row([1, "d"], [2, "de"], [3, 1], [4, 2n], [5, false], [6, "x"], [7, "y"])); check(insert(e, t, s.fields, 4n, s.rows.get(4n)!) === OK, "a new row")
  s.rows.set(2n, row([1, "b"], [2, "fr"])); check(update(e, t, s.fields, 2n, s.rows.get(2n)!) === OK, "an old row gets new values")
  compare(e, t, s); freeTable(t)
  const more: State = { fields: [...s.fields, field(8, "late", TEXT, false, "z".repeat(200))], rows: s.rows }
  t = open(e, more.fields, [{ unique: false, on: [2, 8] }, { unique: true, on: [1] }])
  check(finish(e, t, 2) === OK && indexIsReady(t, 0) && indexIsReady(t, 1), "indexes over values of fields"); compare(e, t, more)
  freeTable(t)
  // Without the value, or with another one, it is still the same table.
  const plain = more.fields.map(f => ({ ...f, value: f.key === 3 ? 5 : undefined }))
  t = open(e, plain); check(tableStatus(t) === OK, "the value is only for the start"); compare(e, t, more); freeTable(t)
  t = open(e, [...more.fields, field(9, "bad", I32)]); check(tableStatus(t) === OTHER_TABLE, "a required field without a value"); freeTable(t)
  check(closeStore(e) === OK, "close")
}
{ // descriptions of values that make no sense
  const e = start(), head = [I64, 0, 2, 105, 100]
  for (const f of [[I32, 4, 1, 97, 3, 0, 0, 0], [I32, 4, 1, 97, 8, 0, 0, 0, 0, 0, 0, 0, 0], [I64, 4, 1, 97, 4, 0, 0, 0, 0], [BOOL, 4, 1, 97, 0], [BOOL, 4, 1, 97, 1, 2], [I32, 5, 1, 97, 4, 0, 0, 0, 0], [TEXT, 4, 1, 97], [TEXT, 4, 1, 97, 2, 65], [TEXT, 2, 1, 97], [TEXT, 3, 1, 97]]) {
    const t = openTable(e, T, new Uint8Array([...head, ...f]), 2, new Uint8Array(0), 0)
    check(tableStatus(t) === BAD_ARGUMENT, `${f} gives ${tableStatus(t)}`); freeTable(t)
  }
  const long = (n: number): Field[] => [id, ...Array.from({ length: n }, (_, i) => field(i + 1, "f" + i, TEXT, false, "v".repeat(255)))]
  let t = open(e, long(5)); check(tableStatus(t) === BAD_ARGUMENT, "more than 1,024 bytes of values"); freeTable(t)
  t = open(e, long(4)); check(tableStatus(t) === OK, "as many as there may be"); freeTable(t)
  t = open(e, [...long(4).map(f => ({ ...f, value: f.kind === TEXT && f.key < 4 ? undefined : f.value })).map((f, i) => i === 0 ? f : { ...f, value: f.value ?? "" }), field(9, "x", TEXT, false, "12345")]); check(tableStatus(t) === TOO_LARGE, "with those that are there it is too much: " + tableStatus(t)); freeTable(t)
  closeStore(e)
}
{ // names
  const e = start(), fields = [id, field(1, "slug", TEXT), field(2, "n", I32, true), field(3, "body", TEXT, true)], x = [{ unique: true, on: [1] }, { unique: false, on: [2] }]
  let t = open(e, fields, x)
  const s: State = { fields, rows: new Map([[1n, row([1, "a"], [2, 1], [3, "b".repeat(9000)])], [2n, row([1, "b"], [2, null], [3, "x"])]]) }
  for (const [i, r] of s.rows) check(insert(e, t, fields, i, r) === OK, "insert")
  freeTable(t)
  check(renameField(e, bytes("other"), bytes("slug"), bytes("x")) === NOT_FOUND, "no such table")
  check(renameField(e, T, bytes("slu"), bytes("x")) === NOT_FOUND && dropField(e, T, bytes("slugs")) === NOT_FOUND, "no such field")
  check(renameField(e, T, bytes("slug"), bytes("n")) === EXISTS, "a name that is taken")
  check(renameField(e, T, bytes("slug"), bytes("")) === BAD_ARGUMENT && renameField(e, T, bytes("slug"), new Uint8Array(256)) === BAD_ARGUMENT, "no name")
  check(dropField(e, T, bytes("id")) === BAD_ARGUMENT, "the id stays")
  check(begin(e, 0n) === OK && renameField(e, T, bytes("slug"), bytes("x")) === BAD_ARGUMENT && dropField(e, T, bytes("n")) === BAD_ARGUMENT && undo(e) === OK, "not inside a transaction")
  const seq = lastSeq(e)
  check(renameField(e, T, bytes("slug"), bytes("slug")) === OK && lastSeq(e) === seq, "the same name is no change")
  check(renameField(e, T, bytes("slug"), bytes("a much longer name")) === OK && lastSeq(e) === seq + 1n, "renamed")
  t = open(e, fields, x); check(tableStatus(t) === OTHER_TABLE, "the old name does not fit"); freeTable(t)
  fields[1].name = "a much longer name"
  t = open(e, fields, x); check(tableStatus(t) === OK && indexIsReady(t, 0) && indexIsReady(t, 1), "its index stays"); compare(e, t, s)
  check(insert(e, t, fields, 3n, row([1, "a"])) === EXISTS, "and is unique as before"); freeTable(t)

  // A field with an index goes, then its name is used again.
  check(dropField(e, T, bytes("n")) === OK && dropField(e, T, bytes("n")) === NOT_FOUND, "dropped once")
  t = open(e, fields, x); check(tableStatus(t) === OTHER_TABLE, "described as before"); freeTable(t)
  s.fields = [fields[0], fields[1], fields[3], fields[2]]
  t = open(e, s.fields, x); check(tableStatus(t) === OK && fieldOf(t, 2) === 3 && fieldOf(t, 3) === 4, "one that may be null can come back, as a new field")
  for (const r of s.rows.values()) r.set(2, null)
  compare(e, t, s); freeTable(t)
  closeStore(e)
}
{ // a dropped field leaves nothing that can be seen, and its texts go with the next change of a row
  const e = start(), fields = [id, field(1, "slug", TEXT), field(2, "n", I32), field(3, "body", TEXT)], x = [{ unique: false, on: [2] }, { unique: false, on: [1] }]
  let t = open(e, fields, x)
  const s: State = { fields, rows: new Map() }
  for (let i = 1n; i < 30n; i++) { const r = row([1, "s" + i], [2, Number(i)], [3, "b".repeat(i % 3n === 0n ? 7000 : 10)]); s.rows.set(i, r); check(insert(e, t, fields, i, r) === OK, "insert") }
  freeTable(t)
  check(dropField(e, T, bytes("n")) === OK && dropField(e, T, bytes("body")) === OK, "drop")
  check(wholeProblem(e) === "", "whole: " + wholeProblem(e))
  s.fields = [id, fields[1]]
  t = open(e, s.fields, [x[1]])
  check(tableStatus(t) === OK && fieldOf(t, 1) === 1 && fieldCount(t) === 4, "two fields are left"); compare(e, t, s)
  check(finish(e, t, 4) === OK, "its index is taken out"); compare(e, t, s)
  for (const i of [3n, 4n]) { s.rows.set(i, row([1, "new" + i])); check(update(e, t, s.fields, i, s.rows.get(i)!) === OK, "update") }
  check(deleteRow(e, t, 6n, 0n) === OK, "delete"); s.rows.delete(6n)
  compare(e, t, s); freeTable(t)
  const again = field(4, "n", TEXT, false, "new"), y = [{ unique: false, on: [4, 1] }, x[1]]
  s.fields = [id, fields[1], again]
  t = open(e, s.fields, y)
  check(tableStatus(t) === OK && fieldOf(t, 2) === 4, "the name is free for another field")
  check(finish(e, t, 4) === OK && indexIsReady(t, 0), "with an index"); compare(e, t, s)
  s.rows.set(50n, row([1, "z"], [4, "own"])); check(insert(e, t, s.fields, 50n, s.rows.get(50n)!) === OK, "insert"); compare(e, t, s)
  freeTable(t); closeStore(e)
  const r = openForReading(folder, 300)
  t = open(r, s.fields, y); check(tableStatus(t) === OK, "for reading"); compare(r, t, s); freeTable(t)
  check(renameField(r, T, bytes("slug"), bytes("x")) === READ_ONLY && dropField(r, T, bytes("slug")) === READ_ONLY, "but not for changes"); closeStore(r)
}
{ // an index is on the field that the program means, also behind a dropped one
  const e = start(), fields = [id, field(1, "a", I32), field(2, "b", TEXT), field(3, "c", I32)]
  let t = open(e, fields)
  const s: State = { fields, rows: new Map([[1n, row([1, 5], [2, "x"], [3, 1])], [2n, row([1, 5], [2, "y"], [3, 1])]]) }
  for (const [i, r] of s.rows) check(insert(e, t, fields, i, r) === OK, "insert")
  freeTable(t)
  check(dropField(e, T, bytes("a")) === OK, "drop")
  check(renameField(e, T, bytes(""), bytes("z")) === NOT_FOUND && dropField(e, T, bytes("")) === NOT_FOUND, "a dropped field has no name")
  s.fields = [id, fields[2], fields[3]]
  t = open(e, s.fields, [{ unique: true, on: [2] }])
  check(finish(e, t, 9) === OK && indexIsReady(t, 0), "no two rows have the same b")
  check(insert(e, t, s.fields, 3n, row([2, "x"], [3, 2])) === EXISTS, "x is there")
  s.rows.set(3n, row([2, "z"], [3, 1])); check(insert(e, t, s.fields, 3n, s.rows.get(3n)!) === OK, "z is not")
  compare(e, t, s); freeTable(t); closeStore(e)
}
{ // dropped fields count: there are never more than 256
  const e = start(), many = Array.from({ length: 255 }, (_, i) => field(i + 1, "f" + i, BOOL, true))
  let t = open(e, [id, ...many]); check(tableStatus(t) === OK, "256 fields"); freeTable(t)
  check(dropField(e, T, bytes("f3")) === OK, "drop")
  t = open(e, [id, ...many.filter(f => f.name !== "f3"), field(300, "x", BOOL, true)]); check(tableStatus(t) === TOO_LARGE, "one more: " + tableStatus(t)); freeTable(t)
  t = open(e, [id, ...many.filter(f => f.name !== "f3")]); check(tableStatus(t) === OK && fieldOf(t, 4) === 5, "255 are left"); freeTable(t)
  closeStore(e)
}

let crashes = 0, renamed = 0, droppedFields = 0, added = 0, older = 0, tail = 0, resumed = 0
const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 40)
for (let seed = first; seed < first + seeds && failed === 0; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  simReset(seed)
  check(create(folder, 4096 * (60 + random(400))) === OK, "create")
  const frames = 100 + random(200), ids = 10 + random(60)
  let e = openStore(folder, frames), keys = 0
  const value = (kind: number): Value => kind === BOOL ? random(2) === 0 : kind === I32 ? random(50) - 9 : kind === I64 ? BigInt(random(50) - 9) : random(25) === 0 ? "l".repeat(random(9000)) : "t" + random(60)
  const fresh = (with_: boolean): Field => {
    const kind = 1 + random(4), optional = with_ ? random(2) === 0 : random(3) === 0
    return field(++keys, `n${keys}`, kind, optional, optional || !with_ ? undefined : kind === TEXT ? "d" + random(9) : value(kind))
  }
  // What the database has after each number.
  let states: State[] = [{ fields: [id, fresh(false), fresh(false), fresh(false)], rows: new Map() }]
  const now = (): State => states[states.length - 1]
  /** The change that comes next leads to `s`, if it changes anything; everything up to now is `now`. */
  const next = (s: State): State => { while (states.length <= Number(lastSeq(e))) states.push(now()); states.length = Number(lastSeq(e)) + 1; const was = now(); states.push(s); return was }
  for (let crash = 0; crash < 7 && failed === 0; crash++) {
    place = `seed ${seed} crash ${crash}`
    const when = 1 + random(150), broken = random(5) === 0
    simPlan(broken ? 0 : when, broken ? when : 0)
    let status = OK, confirmed = Number(durableSeq(e))
    while (status === OK && failed === 0) {
      let s = now()
      const kind = random(4)
      if (Number(rowCount(e, 0)) > 0 && kind < 2) {
        const which = s.fields[1 + random(s.fields.length - 1)]
        if (kind === 0) {
          const other = { ...which, name: `r${++keys}` + "x".repeat(random(20)) }, was = next({ fields: s.fields.map(f => f === which ? other : f), rows: s.rows })
          status = renameField(e, T, bytes(which.name), bytes(other.name))
          if (status !== OK) { check(storeStatus(e) !== OK, "rename gives " + status); break }
          check(was === s, "one state"); renamed++
        } else if (s.fields.length > 2) {
          next({ fields: s.fields.filter(f => f !== which), rows: s.rows })
          status = dropField(e, T, bytes(which.name))
          if (status !== OK) { check(storeStatus(e) !== OK, "drop gives " + status); break }
          droppedFields++
        }
      }
      s = now()
      if (kind > 1 && s.fields.length < 12 && keys < 200) { s = { fields: [...s.fields, fresh(Number(rowCount(e, 0)) > 0)], rows: s.rows }; if (s.rows.size > 0) { added++; older += s.rows.size } }
      const indexes = [1, 2, 3].filter(() => random(3) === 0).map((): Index => ({ unique: false, on: [...new Set([1 + random(s.fields.length - 1), 1 + random(s.fields.length - 1)])].map(i => s.fields[i].key) }))
      next(s)
      const t = open(e, s.fields, indexes)
      status = tableStatus(t)
      if (status !== OK) { check(storeStatus(e) !== OK, "openTable gives " + status); freeTable(t); break }
      if (indexes.some((_, i) => !indexIsReady(t, i))) resumed++
      states.length = Math.min(states.length, Number(lastSeq(e)) + 1); while (states.length <= Number(lastSeq(e))) states.push(s)
      for (let step = random(40); step > 0 && status === OK; step--) {
        if (random(3) === 0) {
          status = tidyTable(e, t, 1 + random(20))
          if (status === MORE || (status === TOO_LARGE && storeStatus(e) === OK)) status = OK
          while (states.length <= Number(lastSeq(e))) states.push(s)
          continue
        }
        const i = BigInt(random(ids)), had = s.rows.has(i), rows = new Map(s.rows), r: Row = new Map(s.fields.slice(1).map(f => [f.key, f.optional && random(4) === 0 ? null : value(f.kind)]))
        const gone = had && random(4) === 0
        if (gone) rows.delete(i); else rows.set(i, r)
        const to: State = { fields: s.fields, rows }
        next(to)
        status = gone ? deleteRow(e, t, i, 0n) : had ? update(e, t, s.fields, i, r) : insert(e, t, s.fields, i, r)
        if (status === TOO_LARGE && storeStatus(e) === OK) { states.pop(); status = OK; continue } // a long text with an index
        if (status !== OK) { check(storeStatus(e) !== OK, "a change gives " + status); break }
        s = to
        if (random(10) === 0) status = commit(e)
        confirmed = Math.max(confirmed, Number(durableSeq(e)))
      }
      if (status === OK && random(3) === 0) { simPlan(0, 0); compare(e, t, s); simPlan(1 + random(150), 0) }
      freeTable(t)
    }
    confirmed = Math.max(confirmed, Number(durableSeq(e)))
    closeStore(e); crashes++
    simCrash(); simPlan(0, 0)
    e = openStore(folder, frames)
    const seq = Number(lastSeq(e))
    check(storeStatus(e) === OK && seq >= confirmed, `status ${storeStatus(e)}, number ${seq}, confirmed ${confirmed}`)
    if (failed > 0) break
    if (seq < states.length - 1) tail++
    while (states.length <= seq) states.push(now())
    states = states.slice(0, seq + 1)
    if (Number(rowCount(e, 0)) === 0) { check(now().rows.size === 0, "a table with rows is gone"); continue }
    const t = open(e, now().fields)
    check(tableStatus(t) === OK, "opened again: " + tableStatus(t))
    if (failed === 0) compare(e, t, now())
    freeTable(t)
    while (states.length <= Number(lastSeq(e))) states.push(now())
  }
  closeStore(e)
}
console.log(`alter: ${checks} checks, ${failed} failed, ${crashes} crashes (${tail} times the last changes were gone), ${renamed} renamed, ${droppedFields} dropped, ${added} added to ${older} rows, ${resumed} times with indexes to build`)
if (seeds >= 40 && (tail < 20 || renamed < 100 || droppedFields < 100 || added < 100 || older < 1000 || resumed < 100)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (failed > 0) process.exit(1)
