// tables.ts [first seed] [seeds]: rows with their indexes and outside texts, on the simulated disk: fixed cases, then random
// changes against a model, with power failures. After each, every row, every index and every outside text must be those of
// one moment, not older than the last confirmed one.
import { BAD_ARGUMENT, DAMAGED, type Engine, EXISTS, NOT_FOUND, OK, TOO_LARGE } from "../src/engine.ts"
import { begin, closeStore, commit, create, del, end, openStore, undo } from "../src/store.ts"
import { copyCellOut, durableSeq, lastSeq, rowCount, storeStatus } from "../src/access.ts"
import { freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { tableProblem, treeProblem } from "../src/check.ts"
import { BOOL, getBool, getI32, getI64, I32, I64, isNull, isOutside, newLayout, newWriter, putBool, putI32, putI64, putNull, putOutside, putText, startRow, TEXT, textLength, textStart } from "../src/row.ts"
import { addIndex, clashOf, copyRow, copyText, deleteRow, entryId, findEntry, freeTable, insertRow, newTable, type Table, updateRow } from "../src/table.ts"
import { keyI32, keyText } from "../src/key.ts"
import { simCrash, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0, rng = 1, place = "fixed"
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) }
}
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }

// A page of a CMS, about. The order of the fields is: id, kind, slug, locale, live, at, title, body, note, tag.
const KINDS = new Uint8Array([I64, TEXT, TEXT, I32, BOOL, I64, TEXT, TEXT, TEXT, TEXT]), OPTIONAL = new Uint8Array([0, 0, 0, 0, 0, 1, 0, 1, 1, 1])
const ROWS = 3, TEXTS = 4, BY_SLUG = 5, BY_LIVE = 6, BY_TAG = 7, TREES = [ROWS, TEXTS, BY_SLUG, BY_LIVE, BY_TAG]
type Row = { id: bigint; kind: Uint8Array; slug: Uint8Array; locale: number; live: boolean; at: bigint | null; title: Uint8Array; body: Uint8Array | null; note: Uint8Array | null; tag: Uint8Array | null; seq?: number }
const layout = newLayout(1, KINDS), b = new Uint8Array(17_000_000), w = newWriter(layout, b), got = new Uint8Array(4096), text = new Uint8Array(262144), key = new Uint8Array(2048)
function newPages(): Table {
  const t = newTable(1, KINDS, OPTIONAL, ROWS, TEXTS)
  addIndex(t, BY_SLUG, true, new Uint8Array([1, 2, 3]), new Uint8Array([0, 0, 0]))
  addIndex(t, BY_LIVE, false, new Uint8Array([4, 5]), new Uint8Array([0, 1])) // the newest first
  addIndex(t, BY_TAG, true, new Uint8Array([9]), new Uint8Array([0]))
  return t
}
/** Writes a row into `b`. `keep` are fields whose text stays where it is, outside, with its length. */
function write(r: Row, keep: number[] = []): void {
  startRow(w, 0n)
  const texts = (f: number, v: Uint8Array | null): void => { if (v === null) putNull(w, f); else if (keep.includes(f)) putOutside(w, f, v.length); else putText(w, f, v, v.length) }
  putI64(w, 0, r.id); texts(1, r.kind); texts(2, r.slug); putI32(w, 3, r.locale); putBool(w, 4, r.live)
  if (r.at === null) putNull(w, 5); else putI64(w, 5, r.at)
  texts(6, r.title); texts(7, r.body); texts(8, r.note); texts(9, r.tag)
}
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const fill = (n: number, v: number): Uint8Array => { const t = new Uint8Array(n); for (let i = 0; i < n; i++) t[i] = (v + i * 7) & 255; return t }
const page = (id: number, slug: string, more: Partial<Row> = {}): Row => ({ id: BigInt(id), kind: bytes("page"), slug: bytes(slug), locale: 1, live: true, at: BigInt(id * 10), title: bytes("title " + id), body: null, note: null, tag: null, ...more })
const insert = (e: Engine, t: Table, r: Row): number => { write(r); return insertRow(e, t, b, 0n) }
const update = (e: Engine, t: Table, r: Row, keep: number[] = []): number => { write(r, keep); return updateRow(e, t, b, 0n) }

function same(a: Uint8Array, from: number, n: number, v: Uint8Array): boolean {
  if (n !== v.length) return false
  for (let i = 0; i < n; i++) if (a[from + i] !== v[i]) return false
  return true
}
/** Whether the stored row is this one, field by field. */
function isRow(e: Engine, t: Table, r: Row): boolean {
  if (copyRow(e, t, r.id, got) === 0) return false
  const texts = (f: number, v: Uint8Array | null): boolean => {
    if (v === null) return isNull(got, 0, f)
    if (isNull(got, 0, f) || textLength(layout, got, 0, f) !== v.length || !copyText(e, t, r.id, f, text) || !same(text, 0, v.length, v)) return false
    return isOutside(layout, got, 0, f) || same(got, textStart(layout, got, 0, f), v.length, v)
  }
  if (r.seq !== undefined && (got[4] | (got[5] << 8) | (got[6] << 16)) !== r.seq) return false
  return getI64(layout, got, 0, 0) === r.id && texts(1, r.kind) && texts(2, r.slug) && getI32(layout, got, 0, 3) === r.locale && getBool(layout, got, 0, 4) === r.live &&
    (r.at === null ? isNull(got, 0, 5) : !isNull(got, 0, 5) && getI64(layout, got, 0, 5) === r.at) && texts(6, r.title) && texts(7, r.body) && texts(8, r.note) && texts(9, r.tag)
}
const order = (a: Uint8Array, c: Uint8Array): number => { for (let i = 0; i < a.length && i < c.length; i++) if (a[i] !== c[i]) return a[i] - c[i]; return a.length - c.length }
const num = (a: bigint | number, c: bigint | number): number => a < c ? -1 : a > c ? 1 : 0
const nullFirst = <T>(a: T | null, c: T | null, by: (a: T, c: T) => number): number => a === null || c === null ? (a === c ? 0 : a === null ? -1 : 1) : by(a, c)
const SORTS: [number, (a: Row, c: Row) => number][] = [
  [BY_SLUG, (a, c) => order(a.kind, c.kind) || order(a.slug, c.slug) || num(a.locale, c.locale)],
  [BY_LIVE, (a, c) => num(Number(a.live), Number(c.live)) || -nullFirst(a.at, c.at, num)],
  [BY_TAG, (a, c) => nullFirst(a.tag, c.tag, order)],
]
/** The database must have these rows and nothing else. */
function compare(e: Engine, t: Table, rows: Map<bigint, Row>): void {
  const problem = treeProblem(e)
  check(problem === 0, "tree problem " + problem)
  const wrong = tableProblem(e, t)
  check(wrong === 0, "table problem " + wrong)
  check(Number(rowCount(e, ROWS)) === rows.size, `${rowCount(e, ROWS)} rows, not ${rows.size}`)
  let texts = 0
  for (const r of rows.values()) {
    check(isRow(e, t, r), `row ${r.id} is another`)
    for (const f of [1, 2, 6, 7, 8, 9]) if (!isNull(got, 0, f) && isOutside(layout, got, 0, f)) texts++
  }
  check(Number(rowCount(e, TEXTS)) === texts, `${rowCount(e, TEXTS)} texts outside, not ${texts}`)
  for (const [tree, by] of SORTS) {
    const want = [...rows.values()].sort((a, c) => by(a, c) || num(a.id, c.id)), c = newCursor()
    seek(e, c, tree, key, 0)
    let i = 0
    for (let at = next(e, c); at !== 0; at = next(e, c)) { if (i >= want.length || entryId(e, at) !== want[i].id) break; i++ }
    check(i === want.length && Number(rowCount(e, tree)) === want.length, `index ${tree} is wrong at entry ${i} of ${want.length}`)
    freeCursor(c)
  }
}
const folder = new Uint8Array([100])
function start(): Engine { simReset(3); check(create(folder, 4096 * 256) === OK, "create"); return openStore(folder, 300) }
const mapOf = (...rows: Row[]): Map<bigint, Row> => new Map(rows.map(r => [r.id, r]))

{ // each of the three changes is one transaction, and reading finds the row by its id and by a unique index
  const e = start(), t = newPages()
  const one = page(1, "one", { body: fill(20000, 1), tag: bytes("x") }), two = page(-2, "two", { at: null, live: false })
  check(insert(e, t, one) === OK && insert(e, t, two) === OK && Number(lastSeq(e)) === 2, "two rows, two numbers")
  compare(e, t, mapOf({ ...one, seq: 1 }, { ...two, seq: 2 }))
  check(isRow(e, t, one) && isOutside(layout, got, 0, 7) && !isOutside(layout, got, 0, 6), "only the body is outside")
  let n = keyI32(key, keyText(key, keyText(key, 0, bytes("page"), 4), bytes("one"), 3), 1)
  let at = findEntry(e, t, BY_SLUG, key, n)
  check(at !== 0 && entryId(e, at) === 1n, "found by its slug")
  n = keyI32(key, keyText(key, keyText(key, 0, bytes("page"), 4), bytes("one"), 3), 2)
  check(findEntry(e, t, BY_SLUG, key, n) === 0, "not in another language, though a later key is there")
  const changed = page(1, "uno", { body: one.body, title: bytes("other"), tag: null })
  check(update(e, t, changed, [7]) === OK && Number(lastSeq(e)) === 3, "an update that keeps the body")
  compare(e, t, mapOf({ ...changed, seq: 3 }, two))
  check(insert(e, t, page(3, "one", { tag: bytes("x") })) === OK && Number(lastSeq(e)) === 4, "its old slug and tag are free")
  check(deleteRow(e, t, 1n, 0n) === OK && deleteRow(e, t, 1n, 0n) === NOT_FOUND && copyRow(e, t, 1n, got) === 0 && !copyText(e, t, 1n, 7, text), "delete")
  compare(e, t, mapOf(two, page(3, "one", { tag: bytes("x") })))
  check(update(e, t, page(1, "one")) === NOT_FOUND && Number(lastSeq(e)) === 5, "no update of a row that is not there")
  closeStore(e); freeTable(t)
}
{ // what is refused changes nothing, and a transaction goes on after it
  const e = start(), t = newPages(), one = page(1, "one", { tag: bytes("x") }), two = page(2, "two", { body: fill(5000, 2) }), big = fill(5000, 9)
  insert(e, t, one); insert(e, t, two)
  for (const inside of [false, true]) {
    if (inside) check(begin(e, 0n) === OK, "begin")
    check(insert(e, t, page(1, "new")) === EXISTS && clashOf(t) === 0, "an id twice")
    check(insert(e, t, page(3, "one")) === EXISTS && clashOf(t) === BY_SLUG, "a slug twice")
    check(insert(e, t, page(3, "new", { tag: bytes("x") })) === EXISTS && clashOf(t) === BY_TAG, "a tag twice")
    check(update(e, t, page(2, "one")) === EXISTS && update(e, t, page(2, "two", { tag: bytes("x") })) === EXISTS, "or with an update")
    write(two); putNull(w, 6)
    check(updateRow(e, t, b, 0n) === BAD_ARGUMENT, "a null where none may be")
    check(insert(e, t, page(3, "x".repeat(1010))) === TOO_LARGE, "a key that is too long")
    check(insert(e, t, page(3, "a", { body: new Uint8Array(16777217) })) === TOO_LARGE, "a text that is too long")
    write(page(3, "a", { body: big }), [7])
    check(insertRow(e, t, b, 0n) === BAD_ARGUMENT, "an insert keeps nothing")
    check(update(e, t, { ...one, body: big }, [7]) === BAD_ARGUMENT && update(e, t, { ...two, body: fill(5001, 2) }, [7]) === BAD_ARGUMENT, "nor is there anything to keep")
    check(update(e, t, one) === OK && update(e, t, two, [7]) === OK, "the same row again is no clash with itself")
    if (inside) check(end(e) === OK, "end")
    compare(e, t, mapOf(one, two))
  }
  check(Number(lastSeq(e)) === 5, "numbers only for changes")
  check(insert(e, t, page(3, "three")) === OK && insert(e, t, page(4, "four")) === OK, "several rows without a tag")
  closeStore(e); freeTable(t)
}
{ // what goes outside: the longest first, until the row is small; and it comes back
  const e = start(), t = newPages()
  const outside = (r: Row): string => { check(isRow(e, t, r), "the row"); let s = ""; for (let f = 1; f < 10; f++) if (KINDS[f] === TEXT && isOutside(layout, got, 0, f)) s += f; return s }
  const row = (title: number, body: number, note: number): Row => page(1, "s", { title: fill(title, 1), body: fill(body, 2), note: fill(note, 3) })
  const fixed = layoutSize() + 4 + 1 // page, s
  const steps: [Row, string][] = [[row(300, 300, 300), ""], [row(1500, 1600, 1400), "678"], [row(700, 300, 600), "6"], [row(100, 1024 - fixed - 100, 0), ""], [row(100, 1024 - fixed - 99, 0), "7"],
    [row(511, 511, 511), ""], [row(511, 512, 511), "7"], [row(512, 511, 4000), "68"], [row(0, 0, 200000), "8"], [row(10, 262144, 262144), "78"], [row(5, 5, 5), ""]]
  check(insert(e, t, steps[0][0]) === OK, "insert")
  let now = steps[0][0]
  for (const [r, want] of steps) {
    const status = update(e, t, r)
    now = r
    check(status === OK && outside(r) === want, `outside is ${outside(r)}, not ${want}`)
    compare(e, t, mapOf(r))
  }
  // To the byte: a text outside still has 4 bytes in the row, moved just now or kept.
  const room = 1024 - fixed - 4 - 100
  for (const [note, want] of [[room, "7"], [room + 1, "78"], [room + 3, "78"], [room + 4, "78"]] as const) {
    check(update(e, t, row(100, 5000, note)) === OK && outside(row(100, 5000, note)) === want, `moved, and ${note} bytes beside it`)
    check(update(e, t, row(100, 5000, 1)) === OK && update(e, t, row(100, 5000, note), [7]) === OK && outside(row(100, 5000, note)) === want, `kept, and ${note} bytes beside it`)
    compare(e, t, mapOf(row(100, 5000, note)))
  }
  check(!copyText(e, t, 1n, 9, text), "a null has no text")
  // An indexed text stays inside, even when it is the longest.
  const tagged = page(1, "s".repeat(1000), { kind: bytes("k"), title: fill(600, 1), body: fill(990, 2), note: fill(990, 3), tag: fill(400, 1) })
  check(update(e, t, tagged) === OK && outside(tagged) === "678", "all but the indexed ones: " + outside(tagged))
  tagged.title = fill(995, 1); tagged.body = fill(994, 2); tagged.tag = fill(700, 1)
  check(update(e, t, tagged) === OK && outside(tagged) === "678", "not the slug: " + outside(tagged))
  compare(e, t, mapOf(tagged))
  closeStore(e); freeTable(t)
}
{ // texts that are not long stay inside, until the row does not fit into its cell
  const kinds = new Uint8Array(11).fill(TEXT), e = start(), l = newLayout(1, (kinds[0] = I64, kinds)), t = newTable(1, kinds, new Uint8Array(11), 10, 11), x = newWriter(l, b)
  for (const [last, moved] of [[34, 0], [35, 1], [0, 0], [500, 2]]) {
    startRow(x, 0n); putI64(x, 0, 7n)
    for (let f = 1; f < 11; f++) { const n = f < 9 ? 500 : f === 9 || last === 500 ? last : 0; putText(x, f, fill(n, f), n) }
    check((Number(rowCount(e, 10)) === 0 ? insertRow(e, t, b, 0n) : updateRow(e, t, b, 0n)) === OK && copyRow(e, t, 7n, got) > 0 && tableProblem(e, t) === 0, "the row")
    let there = 0
    for (let f = 1; f < 11; f++) if (isOutside(l, got, 0, f)) there++
    check(there === moved && isOutside(l, got, 0, 1) === moved > 0, `${there} texts outside, not ${moved}, with ${last} bytes in the last one`)
  }
  closeStore(e); freeTable(t)
}
{ // indexed texts alone can be too long for a row
  const kinds = new Uint8Array([I64, TEXT, TEXT, TEXT, TEXT, TEXT]), e = start(), t = newTable(1, kinds, new Uint8Array(6), 10, 11), l = newLayout(1, kinds), x = newWriter(l, b)
  for (let f = 1; f < 6; f++) addIndex(t, 11 + f, false, new Uint8Array([f]), new Uint8Array([0]))
  const set = (last: number): void => { startRow(x, 0n); putI64(x, 0, 7n); for (let f = 1; f < 6; f++) putText(x, f, fill(1000, f), f < 5 ? 1000 : last) }
  const most = 4096 - 4000 - 12 - 1 - 8 - 20
  set(most + 1)
  check(insertRow(e, t, b, 0n) === TOO_LARGE && copyRow(e, t, 7n, got) === 0 && Number(lastSeq(e)) === 0, "one byte too many")
  set(most)
  check(insertRow(e, t, b, 0n) === OK && copyRow(e, t, 7n, got) === 4096 && tableProblem(e, t) === 0, "a row of 4,096 bytes")
  closeStore(e); freeTable(t)
}
for (const [what, tree, call] of [["update", BY_LIVE, 0], ["delete", BY_LIVE, 1], ["update", TEXTS, 0], ["delete", TEXTS, 1]] as const) { // an entry or a text that should be there is not: that is damage, not success
  for (const inside of [false, true]) {
    const e = start(), t = newPages(), one = page(1, "one", { body: fill(5000, 1) })
    insert(e, t, one)
    const c = newCursor(), cell = new Uint8Array(1024)
    seek(e, c, tree, key, 0)
    copyCellOut(e, next(e, c), cell)
    const n = cell[0]
    check(del(e, tree, cell.slice(4, 4 + n), n, 0n) === OK && tableProblem(e, t) === (tree === TEXTS ? 4 : 3), "an entry is gone")
    if (inside) begin(e, 0n)
    const status = call === 0 ? update(e, t, { ...one, live: false, body: null }) : deleteRow(e, t, 1n, 0n)
    check(status === DAMAGED && (!inside || end(e) === DAMAGED) && storeStatus(e) === DAMAGED, `${what} with something missing in tree ${tree} gives ${status}`)
    freeCursor(c); closeStore(e); freeTable(t)
  }
}
function layoutSize(): number { startRow(w, 0n); return textStart(layout, b, 0, 1) }

let crashes = 0, undone = 0, clashes = 0, several = 0, keptTexts = 0, outsideTexts = 0, tail = 0
const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 30)
function randomRow(id: bigint): Row {
  const size = (): number => { const k = random(8); return k < 4 ? random(30) : k < 6 ? random(1500) : k === 6 ? random(4200) : random(40000) }
  const some = (n: number): Uint8Array => fill(n, random(256))
  return { id, kind: bytes("k" + random(2)), slug: new Uint8Array([random(3) * 127, ...(random(12) === 0 ? fill(700, random(4)) : bytes("s" + random(25)))]), locale: random(3) - 1, live: random(2) === 0, at: random(4) === 0 ? null : BigInt(random(20) - 10),
    title: some(random(200)), body: random(4) === 0 ? null : some(size()), note: random(2) === 0 ? null : some(size()), tag: random(3) !== 0 ? null : bytes("t" + random(30)) }
}
const clash = (rows: Map<bigint, Row>, r: Row): boolean => { for (const o of rows.values()) if (o.id !== r.id && (SORTS[0][1](o, r) === 0 || (r.tag !== null && o.tag !== null && order(o.tag, r.tag) === 0))) return true; return false }
for (let seed = first; seed < first + seeds; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1
  place = "seed " + seed
  simReset(seed)
  const frames = 60 + random(200), logSize = 4096 * (30 + random(400)), ids = 10 + random(60), t = newPages()
  check(create(folder, logSize) === OK, "create")
  let e = openStore(folder, frames), history: Map<bigint, Row>[] = [new Map()] // the rows after each number
  for (let crash = 0; crash < 5 && failed === 0; crash++) {
    place = `seed ${seed} crash ${crash}`
    const broken = random(5) === 0, when = 1 + random(150)
    simPlan(broken ? 0 : when, broken ? when : 0)
    let status = OK, confirmed = Number(durableSeq(e))
    while (status === OK) {
      const many = random(2) === 0 ? 0 : 1 + random(6), rows = new Map(history[history.length - 1]), seq = history.length
      let changed = 0
      if (many > 0) status = begin(e, 0n)
      if (status !== OK) break
      history.push(rows) // it may be there after a crash
      for (let j = 0; j < Math.max(1, many) && status === OK; j++) {
        const id = BigInt(random(ids)) * (random(2) === 0 ? 1n : -1n), had = rows.get(id), r = randomRow(id)
        if (had !== undefined && random(3) === 0) {
          rows.delete(id); changed++
          status = deleteRow(e, t, id, 0n)
          continue
        }
        const keep: number[] = []
        if (had !== undefined) {
          check(copyRow(e, t, id, got) !== 0 || storeStatus(e) !== OK, "a row is not there")
          if (storeStatus(e) !== OK) { status = storeStatus(e); break }
          if (random(2) === 0) { r.kind = had.kind; r.slug = had.slug; r.locale = had.locale; r.tag = had.tag } // the usual update
          for (const f of [6, 7, 8]) if (!isNull(got, 0, f) && isOutside(layout, got, 0, f)) {
            outsideTexts++
            if (random(2) === 0) { keep.push(f); keptTexts++; if (f === 6) r.title = had.title; else if (f === 7) r.body = had.body; else r.note = had.note }
          }
        }
        const twice = clash(rows, r)
        if (!twice) { rows.set(id, { ...r, seq }); changed++ }
        status = had === undefined ? insert(e, t, r) : update(e, t, r, keep)
        if (twice) { clashes++; check(status === EXISTS || storeStatus(e) !== OK, `a clash gives ${status}`); if (status === EXISTS) status = OK }
      }
      if (status === TOO_LARGE) { // more than this small memory can take at once
        if (many > 0) check(end(e) === TOO_LARGE, "end after a refused change")
        history.pop()
        status = storeStatus(e)
        if (status === OK) {
          simPlan(0, 0)
          compare(e, t, history[history.length - 1])
          simPlan(1 + random(150), 0)
        }
        continue
      }
      if (many > 0 && status === OK) {
        if (random(4) === 0) { status = undo(e); undone++; changed = 0 } else { status = end(e); if (changed > 1) several++ }
      }
      if (changed === 0 && status === OK) history.pop()
      if (status !== OK) break
      check(Number(lastSeq(e)) === history.length - 1, `the number is ${lastSeq(e)}, not ${history.length - 1}`)
      if (random(12) === 0) status = commit(e)
      if (status === OK && random(60) === 0) {
        simPlan(0, 0) // no failure while the test itself reads
        compare(e, t, history[history.length - 1])
        simPlan(1 + random(150), 0)
      }
      if (failed > 0) break
      confirmed = Number(durableSeq(e))
    }
    confirmed = Math.max(confirmed, Number(durableSeq(e)))
    closeStore(e)
    crashes++
    simCrash(); simPlan(0, 0)
    e = openStore(folder, frames)
    const seq = Number(lastSeq(e))
    check(storeStatus(e) === OK && seq >= confirmed && seq < history.length, `status ${storeStatus(e)}, number ${seq}, confirmed ${confirmed}, made ${history.length - 1}`)
    if (failed > 0) break
    if (seq < history.length - 1) tail++
    compare(e, t, history[seq])
    history = history.slice(0, seq + 1)
  }
  closeStore(e); freeTable(t)
  if (failed > 0) break
}
console.log(`tables: ${checks} checks, ${failed} failed, ${crashes} crashes (${tail} times the last changes were gone), ${several} transactions of several rows, ${undone} taken back, ${clashes} clashes, ${outsideTexts} texts outside met by an update, ${keptTexts} kept`)
if (seeds >= 30 && (tail < 20 || several < 200 || undone < 100 || clashes < 100 || keptTexts < 100)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (failed > 0) process.exit(1)
