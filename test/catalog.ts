// catalog.ts [first seed] [seeds]: tables that change, on the simulated disk: fixed cases, then random fields and indexes that
// come and go between random changes of rows and steps of `tidyTable`, with power failures anywhere.
import { BAD_ARGUMENT, type Engine, EXISTS, MORE, OK, OTHER_TABLE, READ_ONLY, TOO_LARGE } from "../src/engine.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openForReading, openStore, put, undo } from "../src/store.ts"
import { copyCellOut, copyValueOut, durableSeq, lastSeq, rowCount, storeStatus, valueLength } from "../src/access.ts"
import { freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { tableProblem, treeProblem } from "../src/check.ts"
import { check as wholeProblem } from "../src/verify.ts"
import { BOOL, getBool, getI32, getI64, I32, I64, isNull, isOutside, newWriter, putBool, putI32, putI64, putNull, putOutside, putText, startRow, TEXT, textLength, textStart } from "../src/row.ts"
import { clashOf, COPY_ROOM, copyRow, copyText, covers, deleteRow, freeTable, insertRow, type Table, updateRow } from "../src/table.ts"
import { indexIsReady, layoutOfTable, openTable, tableStatus, tidyTable, treeOfIndex, treeOfRows, treeOfTexts } from "../src/catalog.ts"
import { simCalls, simCrash, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0, rng = 1, place = "fixed"
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) } }
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }

type Field = [name: string, kind: number, optional: boolean]
type Index = { name: string; unique: boolean; on: [field: number, down: boolean][] }
type Value = null | boolean | number | bigint | Uint8Array
type Row = Value[]
type Rows = Map<bigint, Row>
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const fill = (n: number, v: number): Uint8Array => { const t = new Uint8Array(n); for (let i = 0; i < n; i++) t[i] = (v + i * 7) & 255; return t }
const fieldBytes = (fields: Field[]): Uint8Array => new Uint8Array(fields.flatMap(([n, k, o]) => [k, o ? 1 : 0, bytes(n).length, ...bytes(n)]))
const indexBytes = (indexes: Index[]): Uint8Array => new Uint8Array(indexes.flatMap(x => [0, 0, 0, 0, 0, x.unique ? 1 : 0, x.on.length, bytes(x.name).length, ...x.on.flatMap(([f, d]) => [f, d ? 1 : 0]), ...bytes(x.name)]))
const open = (e: Engine, name: string, fields: Field[], indexes: Index[]): Table => openTable(e, bytes(name), fieldBytes(fields), fields.length, indexBytes(indexes), indexes.length)
const on = (name: string, unique: boolean, ...fields: number[]): Index => ({ name, unique, on: fields.map(f => [f, false]) })

const b = new Uint8Array(1_100_000), got = new Uint8Array(COPY_ROOM), text = new Uint8Array(262144), folder = new Uint8Array([100])
function write(t: Table, r: Row, keep: number[] = []): void {
  const w = newWriter(layoutOfTable(t), b)
  startRow(w, 0n)
  r.forEach((v, f) => {
    if (v === null) putNull(w, f)
    else if (v instanceof Uint8Array) { if (keep.includes(f)) putOutside(w, f, v.length); else putText(w, f, v, v.length) }
    else if (typeof v === "bigint") putI64(w, f, v)
    else if (typeof v === "number") putI32(w, f, v)
    else putBool(w, f, v)
  })
}
const insert = (e: Engine, t: Table, r: Row): number => { write(t, r); return insertRow(e, t, b, 0n) }
const update = (e: Engine, t: Table, r: Row, keep: number[] = []): number => { write(t, r, keep); return updateRow(e, t, b, 0n) }
function sameBytes(a: Uint8Array, from: number, n: number, v: Uint8Array): boolean { if (n !== v.length) return false; for (let i = 0; i < n; i++) if (a[from + i] !== v[i]) return false; return true }
function isRow(e: Engine, t: Table, fields: Field[], r: Row): boolean {
  const l = layoutOfTable(t)
  if (copyRow(e, t, r[0] as bigint, got) === 0) return false
  return fields.every(([, kind], f) => {
    const v = r[f] ?? null // the row is older than the field
    if (v === null) return isNull(got, 0, f) && !copyText(e, t, r[0] as bigint, f, text)
    if (isNull(got, 0, f)) return false
    if (kind === BOOL) return getBool(l, got, 0, f) === v
    if (kind === I32) return getI32(l, got, 0, f) === v
    if (kind === I64) return getI64(l, got, 0, f) === v
    const n = textLength(l, got, 0, f), t8 = v as Uint8Array
    return n === t8.length && copyText(e, t, r[0] as bigint, f, text) && sameBytes(text, 0, n, t8) && (isOutside(l, got, 0, f) || sameBytes(got, textStart(l, got, 0, f), n, t8))
  })
}
/** The table must have these rows, whole and in every index, and nothing else. */
function compare(e: Engine, t: Table, fields: Field[], rows: Rows): void {
  const tree = treeProblem(e), wrong = tableProblem(e, t)
  check(tree === 0, "tree problem " + tree)
  if (checks % 3 === 0) { const all = wholeProblem(e); check(all === "", "the check of everything says: " + all) }
  check(wrong === 0, "table problem " + wrong)
  check(Number(rowCount(e, treeOfRows(t))) === rows.size, `${rowCount(e, treeOfRows(t))} rows, not ${rows.size}`)
  for (const r of rows.values()) check(isRow(e, t, fields, r), `row ${r[0]} is another`)
}
const equal = (a: Value | undefined, c: Value | undefined): boolean => a != null && c != null && (a instanceof Uint8Array ? sameBytes(a, 0, a.length, c as Uint8Array) : a === c)
const twins = (x: Index, a: Row, c: Row): boolean => a[0] !== c[0] && x.on.every(([f]) => equal(a[f], c[f]))
const hasTwins = (x: Index, rows: Rows): boolean => { const all = [...rows.values()]; return all.some((a, i) => all.slice(i + 1).some(c => twins(x, a, c))) }
const longest = (x: Index, r: Row): number => x.on.reduce((n, [f]) => n + (r[f] instanceof Uint8Array ? (r[f] as Uint8Array).length : 0), 0)
/** Nothing is left over: every tree with something in it is one of these tables', and the catalog has only the tables. */
function nothingLeft(e: Engine, tables: [Table, number][]): void {
  const mine = new Set([0, ...tables.flatMap(([t, n]) => [treeOfRows(t), treeOfTexts(t), ...Array.from({ length: n }, (_, i) => treeOfIndex(t, i))])])
  for (let t = 0; t < 1000; t++) if (Number(rowCount(e, t)) > 0) check(mine.has(t), `tree ${t} belongs to nobody`)
  check(Number(rowCount(e, 0)) === tables.length, `the catalog has ${rowCount(e, 0)} records for ${tables.length} tables`)
}
function start(frames = 300): Engine { simReset(3); check(create(folder, 4096 * 256) === OK, "create"); return openStore(folder, frames) }
function finish(e: Engine, t: Table, most: number): number { let s = MORE, n = 0; while (s === MORE && n++ < 100000) s = tidyTable(e, t, most); return s }
const mapOf = (...rows: Row[]): Rows => new Map(rows.map(r => [r[0] as bigint, r]))
const F: Field[] = [["id", I64, false], ["slug", TEXT, false], ["n", I32, true], ["body", TEXT, true]]

{ // the check of everything knows all tables by itself, whatever state their indexes are in, and finds what is missing
  simReset(8); create(folder, 4096 * 64)
  const fields: Field[] = [["id", I64, false], ["n", I32, false], ["t", TEXT, true]], byN = on("byN", false, 1), other = on("other", false, 1, 0)
  const names = ["a", "a\0", "ab", "b".repeat(255), "z"]
  const e = openStore(folder, 400), tables: Table[] = []
  check(wholeProblem(e) === "", "no table yet")
  for (const name of names) {
    const t = open(e, name, fields, [byN]); tables.push(t)
    for (let i = 0; i < 40; i++) check(insert(e, t, [BigInt(i), i % 7, fill(i % 9 === 0 ? 6000 : 20, i)]) === OK, "insert")
  }
  freeTable(tables[1]); tables[1] = open(e, names[1], fields, [other]) // one index goes, and one is not built yet
  freeTable(tables[2]); tables[2] = open(e, names[2], fields, [other]); while (rowCount(e, treeOfIndex(tables[2], 0)) === 0n) check(tidyTable(e, tables[2], 5) === MORE, "a part of the work")
  check(Number(rowCount(e, treeOfIndex(tables[2], 0))) < 40, "not all of it")
  check(wholeProblem(e) === "", "all are whole: " + wholeProblem(e))
  const key = new Uint8Array(1024), row = new Uint8Array(8192), c = newCursor()
  names.forEach((name, i) => {
    const t = tables[i]
    for (const [tree, says] of [[treeOfRows(t), /an index has|texts without|row is not|text is missing/], ...(i === 1 ? [] : [[treeOfIndex(t, 0), /row is not in an index/]]), [treeOfTexts(t), /text is missing/]] as [number, RegExp][]) {
      seek(e, c, tree, key, 0)
      const at = next(e, c); check(at !== 0, "an entry")
      copyCellOut(e, at, row)
      const kn = row[0] | row[1] << 8, vn = valueLength(e, at), k = row.slice(4, 4 + kn), v = new Uint8Array(vn)
      check(copyValueOut(e, at, v) && del(e, tree, k, kn, 0n) === OK, "taken out")
      const found = wholeProblem(e)
      check(says.test(found) && found.startsWith(`table ${name}: `), `without an entry of tree ${tree} of ${name}: ${found}`)
      check(put(e, tree, k, kn, v, vn, 0n) === OK && wholeProblem(e) === "", "and with it again")
    }
  })
  freeCursor(c); tables.forEach(freeTable); closeStore(e)
}
{ // for reading only: a table as it is, no other one, and none of the work that is left
  simReset(9); create(folder, 4096 * 64)
  const fields: Field[] = [["id", I64, false], ["n", I32, false], ["t", TEXT, true]], more: Field[] = [...fields, ["x", I32, true]], byN = on("byN", false, 1), rows: Rows = new Map()
  let e = openStore(folder, 400), t = open(e, "t", fields, [])
  for (let i = 0; i < 50; i++) { const r: Row = [BigInt(i), i % 7, fill(i * 90, i)]; rows.set(r[0] as bigint, r); check(insert(e, t, r) === OK, "insert") }
  freeTable(t); t = open(e, "t", fields, [byN]) // the index is not built yet
  check(tableStatus(t) === OK && !indexIsReady(t, 0), "a new index")
  freeTable(t); closeStore(e)
  simPlan(0, 0)
  e = openForReading(folder, 400); t = open(e, "t", fields, [byN])
  check(tableStatus(t) === OK && !indexIsReady(t, 0), "the table as it is")
  compare(e, t, fields, rows)
  check(tidyTable(e, t, 10) === READ_ONLY, "no work on an index")
  check(insert(e, t, [99n, 1, null]) === READ_ONLY && update(e, t, [1n, 1, null]) === READ_ONLY && deleteRow(e, t, 1n, 0n) === READ_ONLY, "no changes")
  for (const [name, f, x] of [["t", more, [byN]], ["t", fields, []], ["new", fields, []]] as [string, Field[], Index[]][]) {
    const other = open(e, name, f, x)
    check(tableStatus(other) === READ_ONLY, `${name}, ${f.length} fields, ${x.length} indexes: ${tableStatus(other)}`)
    freeTable(other)
  }
  compare(e, t, fields, rows)
  freeTable(t)
  check(storeStatus(e) === OK && closeStore(e) === OK && simCalls() === 0, "nothing was written")
}
{ // what fits and what does not; what does not changes nothing
  let e = start(), t = open(e, "pages", F, [on("slug", true, 1)])
  check(tableStatus(t) === OK && indexIsReady(t, 0) && tidyTable(e, t, 10) === OK, "a new table")
  const rows = mapOf([1n, bytes("one"), 5, null], [2n, bytes("two"), null, fill(9000, 1)])
  for (const r of rows.values()) check(insert(e, t, r) === OK, "insert")
  freeTable(t)
  const seq = lastSeq(e)
  const others: Field[][] = [F.slice(0, 3), [F[0], F[1], F[3], F[2]], [F[0], F[1], ["n", I64, true], F[3]], [F[0], F[1], ["m", I32, true], F[3]], [F[0], F[1], ["n", I32, false], F[3]], [...F, ["more", I32, false]]]
  others.forEach((f, i) => { const x = open(e, "pages", f, []); check(tableStatus(x) === OTHER_TABLE, `other fields ${i} give ${tableStatus(x)}`); freeTable(x) })
  const bad: [Field[], Index[]][] = [[[], []], [[["id", I32, false]], []], [[["id", I64, true]], []], [[F[0], ["x", 5, true]], []], [[F[0], ["x", 0, true]], []], [F, [on("a", false, 4)]], [F, [on("a", false)]], [F, [on("a", false, 1), on("b", false, 2), on("a", false, 2)]]]
  bad.forEach(([f, x], i) => { const y = open(e, "pages", f, x); check(tableStatus(y) === BAD_ARGUMENT, `nonsense ${i} gives ${tableStatus(y)}`); freeTable(y) })
  const cut = fieldBytes(F), cutX = indexBytes([on("slug", true, 1)])
  for (let n = 0; n < cut.length; n++) { const x = openTable(e, bytes("pages"), cut.slice(0, n), 4, new Uint8Array(0), 0); check(tableStatus(x) === BAD_ARGUMENT, "fields cut at " + n); freeTable(x) }
  for (let n = 0; n < cutX.length; n++) { const x = openTable(e, bytes("pages"), cut, 4, cutX.slice(0, n), 1); check(tableStatus(x) === BAD_ARGUMENT, "indexes cut at " + n); freeTable(x) }
  for (const [f, x] of [[1, 0], [0, 1]]) { const y = openTable(e, bytes("pages"), new Uint8Array([...cut, ...fill(f, 0)]), 4, new Uint8Array([...cutX, ...fill(x, 0)]), 1); check(tableStatus(y) === BAD_ARGUMENT, "a byte too many"); freeTable(y) }
  for (const name of ["", "x".repeat(256)]) { const x = open(e, name, F, []); check(tableStatus(x) === BAD_ARGUMENT, "a name of " + name.length); freeTable(x) }
  begin(e, 0n)
  const x = open(e, "pages", F, [])
  check(tableStatus(x) === BAD_ARGUMENT, "not in a transaction"); freeTable(x); end(e)
  t = open(e, "pages", F, [on("slug", true, 1)])
  check(lastSeq(e) === seq && tableStatus(t) === OK && indexIsReady(t, 0), "nothing has changed")
  begin(e, 0n); check(tidyTable(e, t, 10) === BAD_ARGUMENT, "no tidying in a transaction"); end(e)
  compare(e, t, F, rows); nothingLeft(e, [[t, 1]])
  // Another table does not touch this one, also after opening again.
  let u = open(e, "x".repeat(255), F, [on("slug", true, 1)])
  check(insert(e, u, [1n, bytes("one"), 6, null]) === OK, "the same row in another table")
  freeTable(t); freeTable(u); closeStore(e)
  e = openStore(folder, 300)
  t = open(e, "pages", F, [on("slug", true, 1)]); u = open(e, "x".repeat(255), F, [on("slug", true, 1)])
  compare(e, t, F, rows); compare(e, u, F, mapOf([1n, bytes("one"), 6, null])); nothingLeft(e, [[t, 1], [u, 1]])
  freeTable(t); freeTable(u); closeStore(e)
}
{ // tables without rows have their trees already
  const e = start(), all = ["a", "b", "c"].map(n => open(e, n, F, [on("slug", true, 1)]))
  all.forEach((t, i) => check(insert(e, t, [BigInt(i), bytes("one"), i, fill(5000, i)]) === OK, "the first row of table " + i))
  all.forEach((t, i) => { compare(e, t, F, mapOf([BigInt(i), bytes("one"), i, fill(5000, i)])) })
  nothingLeft(e, all.map(t => [t, 1])); all.forEach(freeTable); closeStore(e)
}
{ // a step that is too large for one transaction becomes smaller, also right after a clash in the same index
  const e = start(), rows: Rows = new Map()
  let t = open(e, "t", F, [])
  for (let i = 0; i < 1200; i++) { const r: Row = [BigInt(i), new Uint8Array([1 + i % 250, 1 + (i / 250 | 0), ...fill(998, 3).map(v => v | 1)]), null, null]; rows.set(BigInt(i), r); check(insert(e, t, r) === OK, "insert") }
  freeTable(t); t = open(e, "t", F, [on("slug", true, 1)])
  check(tidyTable(e, t, 10) === MORE && insert(e, t, [-1n, rows.get(3n)![1], null, null]) === EXISTS && clashOf(t) === treeOfIndex(t, 0), "a clash while it is being built")
  check(tidyTable(e, t, 1190) === MORE && clashOf(t) === 0 && finish(e, t, 1190) === OK && indexIsReady(t, 0), "built all the same")
  compare(e, t, F, rows); freeTable(t); closeStore(e)
}
{ // an index that is left out in the middle of its building leaves nothing that a later one could take for its own
  const e = start(), rows: Rows = new Map()
  let t = open(e, "pages", F, [])
  for (let i = 0; i < 100; i++) { const r: Row = [BigInt(i), bytes("s" + i), i % 7, null]; rows.set(BigInt(i), r); insert(e, t, r) }
  freeTable(t); t = open(e, "pages", F, [on("n", false, 2)])
  check(!indexIsReady(t, 0) && tidyTable(e, t, 60) === MORE && !indexIsReady(t, 0), "the first rows")
  compare(e, t, F, rows)
  freeTable(t); t = open(e, "pages", F, [on("n", false, 2)])
  check(covers(t, 0, 59n) && !covers(t, 0, 60n), "it goes on where it was")
  freeTable(t); t = open(e, "pages", F, [])
  check(finish(e, t, 7) === OK, "taken out"); nothingLeft(e, [[t, 0]])
  freeTable(t); t = open(e, "pages", F, [on("slug", true, 1)])
  check(finish(e, t, 30) === OK && indexIsReady(t, 0), "another one in its place")
  compare(e, t, F, rows); nothingLeft(e, [[t, 1]])
  freeTable(t); closeStore(e)
}
{ // a step of a building is one transaction, the last one too: found by a kill (seed 1002) that came between its entries and "ready".
  // So that the log is written in between, the group is almost as full as it can be for one more transaction.
  let ready = 0, open_ = 0
  for (let pending = 455; pending < 490 && failed === 0; pending++) for (let cut = 1; cut < 8; cut++) {
    place = `the last step after ${pending} changes, cut at ${cut}`
    let e = start(), rows: Rows = new Map(), t = open(e, "t", F, [])
    for (let i = 0; i < 60; i++) { const r: Row = [BigInt(i), bytes("s" + i), i, null]; rows.set(BigInt(i), r); insert(e, t, r) }
    freeTable(t); t = open(e, "t", F, [on("slug", true, 1)])
    check(tidyTable(e, t, 40) === MORE && commit(e) === OK, "the first step")
    for (let i = 0; i < pending; i++) { const r: Row = [BigInt(i % 60), bytes("s" + i % 60), i, fill(1000, 7)]; rows.set(BigInt(i % 60), r); check(update(e, t, r) === OK, "update") }
    simPlan(cut, 0)
    const seq = lastSeq(e), status = tidyTable(e, t, 40)
    if (storeStatus(e) === OK) check(status === MORE && indexIsReady(t, 0) && lastSeq(e) === seq + 1n, `the last step gives ${status} and ${lastSeq(e) - seq} transactions`)
    freeTable(t); closeStore(e); simCrash(); simPlan(0, 0)
    e = openStore(folder, 300); t = open(e, "t", F, [on("slug", true, 1)])
    if (indexIsReady(t, 0)) ready++; else open_++
    check(tableProblem(e, t) === 0, "table problem " + tableProblem(e, t))
    for (const id of [45n, 59n]) check(update(e, t, [id, bytes("other" + id), 1, null]) === OK, "a change after it")
    check(finish(e, t, 7) === OK && tableProblem(e, t) === 0, "and at the end " + tableProblem(e, t))
    freeTable(t); closeStore(e)
  }
  place = "fixed"
  check(ready > 20 && open_ > 20, `${ready} times ready, ${open_} times not`)
}
{ // two rows with the same fields: the index is given up, the table goes on, and it can be tried again
  const e = start()
  let t = open(e, "pages", F, [])
  const rows = mapOf([1n, bytes("a"), 1, null], [2n, bytes("b"), null, null], [3n, bytes("c"), null, null], [4n, bytes("a"), 2, null], [5n, bytes("d"), 3, null])
  for (const r of rows.values()) insert(e, t, r)
  freeTable(t); t = open(e, "pages", F, [on("n", true, 2), on("slug", true, 1)])
  let s = MORE, gaveUp = 0
  for (let i = 0; i < 100 && s !== OK; i++) { s = tidyTable(e, t, 2); if (s === EXISTS) { gaveUp++; check(clashOf(t) === treeOfIndex(t, 1), "which one") } else check(s === OK || s === MORE, "status " + s) }
  check(s === OK && gaveUp === 1 && indexIsReady(t, 0) && !indexIsReady(t, 1), "one is built, the other given up; nulls are no clash")
  const long: Row = [6n, bytes("x".repeat(1100)), 9, null]
  check(insert(e, t, long) === OK, "an index that was given up has no say"); rows.set(6n, long)
  compare(e, t, F, rows); check(Number(rowCount(e, 0)) === 1, "no record is left")
  rows.delete(4n); rows.delete(6n); check(deleteRow(e, t, 4n, 0n) === OK && deleteRow(e, t, 6n, 0n) === OK, "delete")
  freeTable(t); t = open(e, "pages", F, [on("n", true, 2), on("slug", true, 1)])
  check(finish(e, t, 2) === OK && indexIsReady(t, 1), "and now it works")
  check(insert(e, t, [7n, bytes("a"), 8, null]) === EXISTS, "it is unique"); compare(e, t, F, rows); nothingLeft(e, [[t, 2]])
  freeTable(t); closeStore(e)
}
{ // texts that lie outside of the row and get an index
  const T: Field[] = [["id", I64, false], ["a", TEXT, false], ["b", TEXT, false], ["c", TEXT, false], ["d", TEXT, false], ["e", TEXT, false], ["f", TEXT, false]]
  for (const [sizes, want] of [[[900, 3500, 800, 5, 5, 5], OK], [[900, 5000, 800, 5, 5, 5], OK], [[1100, 5000, 5000, 5, 5, 5], TOO_LARGE], [[1000, 1000, 1000, 1000, 1000, 5], TOO_LARGE]] as [number[], number][]) {
    const e = start(), all = sizes.length > 0 && sizes[3] === 1000 ? [1, 2, 3, 4, 5] : [1]
    let t = open(e, "t", T, [])
    const row: Row = [1n, ...sizes.map((n, i) => fill(n, i).map(v => v | 1))], rows = mapOf(row, [2n, ...[1, 2, 3, 4, 5, 6].map(i => bytes("s" + i))])
    for (const r of rows.values()) check(insert(e, t, r) === OK, "insert")
    const x = all.map(f => on("i" + f, false, f))
    freeTable(t); t = open(e, "t", T, x)
    // Before the index has this row, an update that keeps the text where it is must work, or be refused.
    copyRow(e, t, 1n, got)
    const out = [1, 2, 3, 4, 5, 6].filter(f => isOutside(layoutOfTable(t), got, 0, f)), s = update(e, t, row, out)
    check(s === want, `an update gives ${s}, not ${want}`)
    let status = MORE, refused = 0
    for (let i = 0; i < 100 && status !== OK; i++) { status = tidyTable(e, t, 5); if (status === TOO_LARGE) refused++; else if (status !== OK && status !== MORE) break }
    check(status === OK && (want === OK ? refused === 0 : refused > 0), `sizes ${sizes}: status ${status}, ${refused} refused`)
    compare(e, t, T, rows)
    check(update(e, t, row) === OK || want === OK, "the table goes on")
    freeTable(t); closeStore(e)
  }
}
{ // two new indexes, and only the text of one is too long: the other must not suffer, whichever comes first
  for (const swap of [false, true]) {
    const T: Field[] = [["id", I64, false], ["a", TEXT, false], ["b", TEXT, false], ["c", TEXT, false]], e = start(), x = [on("a", false, 1), on("b", false, 2)], rows = mapOf([1n, fill(1000, 1).map(v => v | 1), fill(5000, 2), fill(3500, 3)])
    let t = open(e, "t", T, [])
    for (const r of rows.values()) insert(e, t, r)
    freeTable(t); t = open(e, "t", T, swap ? [x[1], x[0]] : x)
    let s = MORE, lost = 0
    for (let i = 0; i < 100 && s !== OK; i++) { s = tidyTable(e, t, 1); if (s === TOO_LARGE) { lost++; check(clashOf(t) === treeOfIndex(t, swap ? 0 : 1), "the wrong one is given up") } }
    check(s === OK && lost === 1 && indexIsReady(t, swap ? 1 : 0) && !indexIsReady(t, swap ? 0 : 1), `one built, one given up, swapped ${swap}`)
    compare(e, t, T, rows); freeTable(t); closeStore(e)
  }
}
{ // a text that comes into its row while another one, too long for its own index, stays outside
  const T: Field[] = [["id", I64, false], ...["a", "b", "c", "d", "e", "f"].map((n): Field => [n, TEXT, false])], e = start()
  const row: Row = [1n, fill(1000, 1), fill(5000, 2), ...[3, 4, 5, 6].map(i => fill(999, i))].map(v => v instanceof Uint8Array ? v.map(c => c | 1) : v), rows = mapOf(row)
  let t = open(e, "t", T, [])
  check(insert(e, t, row) === OK && copyRow(e, t, 1n, got) > 0 && isOutside(layoutOfTable(t), got, 0, 1) && isOutside(layoutOfTable(t), got, 0, 2), "both are outside")
  freeTable(t); t = open(e, "t", T, [on("b", false, 2), on("a", false, 1)]) // the last one is built first
  for (const n of [999, 1001]) { const r = [...row]; r[1] = fill(n, 1); r[2] = bytes("b"); check(update(e, t, r, [1]) === BAD_ARGUMENT, "a kept text of another length") }
  check(tidyTable(e, t, 1) === MORE && clashOf(t) === 0 && covers(t, 1, 1n) && !covers(t, 0, 1n), "only the text of the first one")
  compare(e, t, T, rows)
  check(insert(e, t, [2n, bytes("a"), fill(1100, 1).map(c => c | 1), ...[3, 4, 5, 6].map(() => bytes("x"))]) === TOO_LARGE, "a new row must fit into the index that comes")
  check(finish(e, t, 1) === TOO_LARGE && clashOf(t) === treeOfIndex(t, 0) && finish(e, t, 1) === OK && indexIsReady(t, 1), "then the other is given up")
  compare(e, t, T, rows); freeTable(t); closeStore(e)
}
{ // definitions of the longest indexes
  const e = start(), one = (i: number): Index => ({ name: (i + "-").padEnd(255, "x"), unique: false, on: Array.from({ length: 255 }, (_, p) => [2, (i >> p & 1) === 1 && p < 31] as [number, boolean]) })
  let refused = 0
  for (let i = 0; i < 200; i++) { const t = open(e, "t", F, [one(i)]); if (i === 0) insert(e, t, [1n, bytes("a"), 1, null]); if (tableStatus(t) !== OK) refused++; freeTable(t) }
  check(refused > 20 && refused < 60 && storeStatus(e) === OK, `${refused} of the longest refused`)
  const t = open(e, "t", F, [])
  check(tableStatus(t) === OK && finish(e, t, 50) === OK, "and tidied"); nothingLeft(e, [[t, 0]]); freeTable(t); closeStore(e)
}
{ // so many indexes that come and go, never tidied, that no definition can hold them
  const e = start(), name = (i: number): string => (i + "-").padEnd(255, "x"), W: Field[] = Array.from({ length: 9 }, (_, i) => ["f" + i, i === 0 ? I64 : BOOL, i > 0])
  let t = open(e, "t", W, []), refused = 0
  insert(e, t, [1n, ...Array.from({ length: 8 }, () => true)])
  freeTable(t)
  for (let round = 0; round < 40; round++) {
    t = open(e, "t", W, Array.from({ length: 32 }, (_, i) => ({ name: name(round * 32 + i), unique: false, on: Array.from({ length: 8 }, (_, p) => [Math.floor((round * 32 + i) / 9 ** p) % 9, false] as [number, boolean]) })))
    if (tableStatus(t) === TOO_LARGE) refused++; else check(tableStatus(t) === OK, "status " + tableStatus(t))
    freeTable(t)
  }
  check(refused > 20 && storeStatus(e) === OK, `${refused} refused`)
  t = open(e, "t", W, [])
  check(tableStatus(t) === OK && finish(e, t, 50) === OK, "and tidied"); nothingLeft(e, [[t, 0]])
  check(treeProblem(e) === 0, "trees"); freeTable(t); closeStore(e)
}

let crashes = 0, tail = 0, grown = 0, built = 0, resumed = 0, dropped = 0, gone = 0, oldRows = 0, brought = 0, clashes = 0
const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 40)
function value(f: Field, near: number): Value {
  if (f[2] && random(4) === 0) return null
  if (f[1] === BOOL) return random(2) === 0
  if (f[1] === I32) return random(near) - 3
  if (f[1] === I64) return BigInt(random(near) - 3)
  const k = random(30)
  return k === 0 ? fill(random(9000), random(256)) : k < 4 ? fill(random(700), random(256)) : bytes("t" + random(near))
}
for (let seed = first; seed < first + seeds && failed === 0; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  place = "seed " + seed
  simReset(seed)
  const frames = 100 + random(200), logSize = 4096 * (60 + random(400)), ids = 20 + random(100), near = random(2) === 0 ? 40 : 4000
  const pool: Field[] = [["id", I64, false], ...Array.from({ length: 11 }, (_, i): Field => ["f" + i, random(2) === 0 ? TEXT : 1 + random(3), i >= 2 || random(2) === 0])]
  const choices: Index[] = Array.from({ length: 6 }, (_, i) => ({ name: "x" + i, unique: random(3) === 0, on: Array.from({ length: 1 + random(3) }, (): [number, boolean] => [random(pool.length), random(3) === 0]) }))
  check(create(folder, logSize) === OK, "create")
  let e = openStore(folder, frames), count = 3 + random(4), history: Rows[] = [new Map()] // the rows after each number
  let sureCount = count // the fields that the file is known to have
  const same = (): void => { while (history.length <= Number(lastSeq(e))) history.push(history[history.length - 1]) }
  for (let crash = 0; crash < 7 && failed === 0; crash++) {
    place = `seed ${seed} crash ${crash}`
    const broken = random(5) === 0, when = 1 + random(120)
    simPlan(broken ? 0 : when, broken ? when : 0)
    let confirmed = Number(durableSeq(e)), status = OK
    while (status === OK && failed === 0) { // one description after another
      if (random(2) === 0 && count < pool.length) { count = Math.min(pool.length, count + 1 + random(3)); grown++ }
      const fields = pool.slice(0, count), indexes = choices.filter(x => x.on.every(([f]) => f < count) && random(3) !== 0), lost = new Set<number>()
      const t = open(e, "t", fields, indexes)
      status = tableStatus(t)
      if (status !== OK) { check(storeStatus(e) !== OK, "openTable gives " + status); freeTable(t); break }
      same()
      if (indexes.some((_, i) => !indexIsReady(t, i) && covers(t, i, -1000n))) resumed++
      for (let step = 10 + random(80); step > 0 && status === OK; step--) {
        const now = history[history.length - 1]
        if (random(3) === 0) {
          const before = indexes.map((_, i) => indexIsReady(t, i))
          status = tidyTable(e, t, 1 + random(20))
          if (status === EXISTS || status === TOO_LARGE) {
            const i = indexes.findIndex((_, i) => treeOfIndex(t, i) === clashOf(t))
            check(i >= 0 && !lost.has(i) && (status === EXISTS ? indexes[i].unique && hasTwins(indexes[i], now) : [...now.values()].some(r => longest(indexes[i], r) > 300 || r.reduce((n: number, v, f) => n + (v instanceof Uint8Array && v.length <= 1024 && indexes.some(x => x.on.some(([g]) => g === f)) ? v.length : 0), 0) > 3500)), `index ${i} is given up with ${status} for no reason`)
            lost.add(i); dropped++; status = OK
          } else if (status === MORE) status = OK
          else if (status === OK) { check(indexes.every((_, i) => indexIsReady(t, i) || lost.has(i)), "nothing left, but not ready"); if (storeStatus(e) === OK && lost.size === 0) { simPlan(0, 0); nothingLeft(e, [[t, indexes.length]]); simPlan(1 + random(120), 0); gone++ } }
          if (status === OK) { same(); indexes.forEach((x, i) => { if (indexIsReady(t, i) && !before[i]) { built++; if (x.unique) check(!hasTwins(x, now), "a unique index with twins") } }) }
          continue
        }
        const many = random(3) === 0 ? 1 + random(5) : 0, rows = new Map(now), seq = history.length
        let changed = 0
        if (many > 0) status = begin(e, 0n)
        history.push(rows)
        for (let j = 0; j < Math.max(1, many) && status === OK; j++) {
          const id = BigInt(random(ids)) * (random(2) === 0 ? 1n : -1n), had = rows.get(id), r: Row = fields.map((f, i) => i === 0 ? id : value(f, near)), keep: number[] = []
          if (had !== undefined && random(4) === 0) { status = deleteRow(e, t, id, 0n); rows.delete(id); changed++; continue }
          if (had !== undefined) {
            if (copyRow(e, t, id, got) === 0) { check(storeStatus(e) !== OK, "a row is not there"); status = storeStatus(e); break }
            for (let f = 1; f < count; f++) if (!isNull(got, 0, f) && isOutside(layoutOfTable(t), got, 0, f) && random(3) !== 0) { keep.push(f); r[f] = had[f]; if (indexes.some((x, i) => !lost.has(i) && x.on.some(([g]) => g === f))) brought++ }
          }
          const twice = indexes.some((x, i) => x.unique && !lost.has(i) && covers(t, i, id) && [...rows.values()].some(o => covers(t, i, o[0] as bigint) && twins(x, o, r)))
          status = had === undefined ? insert(e, t, r) : update(e, t, r, keep)
          if (storeStatus(e) !== OK) { if (!twice) rows.set(id, r); break }
          if (status === TOO_LARGE) { check(indexes.some((x, i) => !lost.has(i) && longest(x, r) > 300) || many > 0, "a row is too large"); if (many === 0 || storeStatus(e) !== OK) { status = storeStatus(e); continue } break }
          check(status === (twice ? EXISTS : OK), `a change gives ${status}, with a clash ${twice}`)
          if (twice) { clashes++; status = OK } else { rows.set(id, r); changed++ }
        }
        if (many > 0 && storeStatus(e) === OK) {
          if (status !== OK || random(4) === 0) { undo(e); status = storeStatus(e); changed = 0 } else status = end(e)
        }
        if (status !== OK) break
        if (changed === 0) history.length = seq
        check(Number(lastSeq(e)) === history.length - 1, `the number is ${lastSeq(e)}, not ${history.length - 1}`)
        if (random(12) === 0) status = commit(e)
        if (random(60) === 0 && status === OK) status = checkpoint(e)
        if (random(50) === 0 && status === OK) { simPlan(0, 0); compare(e, t, fields, history[history.length - 1]); simPlan(1 + random(120), 0) }
        confirmed = Math.max(confirmed, Number(durableSeq(e)))
      }
      if (status === OK) { simPlan(0, 0); compare(e, t, fields, history[history.length - 1]); simPlan(1 + random(120), 0) }
      if (status === OK && random(3) === 0) status = commit(e)
      freeTable(t)
    }
    confirmed = Math.max(confirmed, Number(durableSeq(e)))
    closeStore(e); crashes++
    simCrash(); simPlan(0, 0)
    e = openStore(folder, frames)
    const seq = Number(lastSeq(e))
    check(storeStatus(e) === OK && seq >= confirmed, `status ${storeStatus(e)}, number ${seq}, confirmed ${confirmed}`)
    if (failed > 0) break
    if (seq < history.length - 1) tail++
    while (history.length <= seq) history.push(history[history.length - 1]) // a step whose end was not seen
    history.length = seq + 1
    // As many fields as the file has: with fewer it is another table.
    let t = open(e, "t", pool.slice(0, sureCount), []) // the first number that fits
    while (tableStatus(t) === OTHER_TABLE && sureCount < count) { freeTable(t); t = open(e, "t", pool.slice(0, ++sureCount), []) }
    check(tableStatus(t) === OK, "opened again: " + tableStatus(t))
    if (failed === 0) { same(); for (const r of history[history.length - 1].values()) if (r.length < sureCount) oldRows++; compare(e, t, pool.slice(0, sureCount), history[history.length - 1]) }
    freeTable(t)
  }
  closeStore(e)
}
console.log(`catalog: ${checks} checks, ${failed} failed, ${crashes} crashes (${tail} times the last changes were gone), fields added ${grown} times, ${oldRows} older rows met, ${built} indexes built, ${resumed} times gone on, ${dropped} given up, ${gone} times nothing left, ${brought} texts brought in, ${clashes} clashes`)
if (seeds >= 40 && (tail < 20 || grown < 50 || oldRows < 200 || built < 100 || resumed < 20 || dropped < 10 || gone < 50 || brought < 10 || clashes < 100)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (failed > 0) process.exit(1)
