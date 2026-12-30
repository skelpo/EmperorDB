// lib.ts [first seed] [seeds]: the C interface (lib/emperordb.ts) on the simulated disk: descriptions, wrong use, then random
// work on a table and a bucket against a model, with power failures.
import * as L from "../lib/emperordb.ts"
import { engineOf, treeOf } from "./lib-inside.ts"
import { check as wholeProblem } from "../src/verify.ts"
import { create } from "../src/store.ts"
import { durableSeq, lastSeq } from "../src/access.ts"
import { simCrash, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0, rng = 1, place = "fixed"
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) } }
function is(a: unknown, b: unknown, what: string): void { check(a === b, `${what}: ${String(a).slice(0, 60)}, not ${String(b).slice(0, 60)}`) }
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }
const b = (s: string): Uint8Array => new TextEncoder().encode(s), str = (x: Uint8Array): string => new TextDecoder().decode(x)
const folder = b("d"), out = new Uint8Array(300_000), none = new Uint8Array(0)
type Db = ReturnType<typeof L.emperor_open>; type Table = ReturnType<typeof L.emperor_table_open>; type Row = ReturnType<typeof L.emperor_row_new>; type Query = ReturnType<typeof L.emperor_query_new>
const { EMPEROR_OK: OK, EMPEROR_NOT_FOUND: NOT_FOUND, EMPEROR_BAD_ARGUMENT: BAD, EMPEROR_EXISTS: EXISTS, EMPEROR_OTHER_TABLE: OTHER, EMPEROR_MORE: MORE, EMPEROR_IN_USE: IN_USE, EMPEROR_TOO_LARGE: TOO_LARGE, EMPEROR_READ_ONLY: READ_ONLY } = L
function fresh(seed = 3, pages = 256): Db { simReset(seed); is(create(folder, 4096 * pages), OK, "create"); return L.emperor_open(folder, 1, 0) }
const table = (db: Db, d: string, name = "t"): Table => L.emperor_table_open(db, b(name), b(d))
function textOf(r: Row, f: number): string | null { const n = L.emperor_get_text(r, f, out); return n < 0 ? null : str(out.subarray(0, n)) }
function opened(db: Db, d: string, want: number, what: string): void { const t = table(db, d); is(L.emperor_table_status(t), want, `${what}: ${d}`); L.emperor_table_close(t) }
function tidy(t: Table): number { let s = MORE; while (s === MORE) s = L.emperor_table_tidy(t, 7); return s }

{ // descriptions: what is right, and where a wrong one is wrong
  const db = fresh()
  opened(db, " id  i64 ,\n\tslug text null , n i32=-5,big i64 = -9223372036854775807, yes bool = true, no bool=false, q text = 'it''s', e bytes = '' ; unique slug ; index n desc,slug;", OK, "all kinds")
  for (const [d, at] of [["", 0], ["id", 2], ["id i32", 6], ["id i64 null", 11], ["id i64 = 1", 10], ["id i64,", 7], ["id i64 x", 7], ["id i64, id text", 10], ["id i64, 1a text", 8], ["id i64, a txt", 10], ["id i64, a text null null", 24], ["id i64, a text null = 'x'", 21],
    ["id i64, a i32 = 2147483648", 26], ["id i64, a i32 = 'x'", 16], ["id i64, a i64 = 9223372036854775808", 16], ["id i64, a text = 'x", 19], ["id i64, a text = x", 17], ["id i64, a bool = maybe", 17], ["id i64; index", 13], ["id i64; index b", 15], ["id i64; uniqu id", 8], ["id i64; index id,", 17], ["id i64; drop id", 15], ["id i64; drop", 12], ["id i64, a text was", 18], ["id i64;;", 7], [`id i64, a text = '${"x".repeat(256)}'`, 273]] as [string, number][]) {
    const t = table(db, d, "wrong"); is(L.emperor_table_status(t), BAD, "wrong: " + d.slice(0, 40)); check(Math.abs(L.emperor_table_mistake(t) - at) <= 1, `the mistake in ${d.slice(0, 40)} is at ${L.emperor_table_mistake(t)}, not ${at}`); L.emperor_table_close(t)
  }
  const n = Array.from({ length: 255 }, (_, i) => `, f${i} bool null`).join("")
  opened(db, "id i64" + n, OTHER, "another table")
  const w = table(db, "id i64" + n, "w"); is(L.emperor_table_status(w), OK, "256 fields"); is(L.emperor_field(w, b("f254")), 255, "the last one"); is(L.emperor_field(w, b("f255")), -1, "none"); L.emperor_table_close(w)
  opened(db, "id i64" + n + ", x bool null", BAD, "257 fields")
  const x = (n: number): string => "id i64, a text" + Array.from({ length: n }, (_, i) => `; index a${", id".repeat(i)}`).join("")
  for (const [n, want] of [[32, BAD], [33, BAD], [22, OK]]) { const t = table(db, x(n), "x" + n); is(L.emperor_table_status(t), want, n + " indexes"); L.emperor_table_close(t) }
  const many = (n: number): string => "id i64" + Array.from({ length: n }, (_, i) => `, f${i} text`).join("") + Array.from({ length: n }, (_, i) => `; index f${i}`).join("")
  for (const [n, want] of [[32, OK], [33, BAD]]) { const t = table(db, many(n), "m" + n); is(L.emperor_table_status(t), want, n + " indexes"); L.emperor_table_close(t) }
  const v = table(db, "id i64, n i32 = -5, big i64 = -9000000000, yes bool = true, q text = 'it''s', no bool = false", "v"), r = L.emperor_row_new(v)
  is(L.emperor_insert(r), OK, "only values of the description"); is(L.emperor_read(r, 1n), OK, "read")
  check(L.emperor_get_i32(r, 1) === -5 && L.emperor_get_i64(r, 2) === -9000000000n && L.emperor_get_bool(r, 3) && textOf(r, 4) === "it's" && !L.emperor_get_bool(r, 5) && !L.emperor_is_null(r, 5), "they are there")
  check(L.emperor_is_null(r, 6) && !L.emperor_is_null(r, 0), "no field 6")
  L.emperor_set_i32(r, 1, 8); L.emperor_read(r, 1n); is(L.emperor_update(r), OK, "update"); L.emperor_read(r, 1n); is(L.emperor_get_i32(r, 1), -5, "reading forgets what was set")
  L.emperor_row_free(r); L.emperor_table_close(v)
  is(L.emperor_close(db), OK, "close")
}
{ // a table that changes by its description
  const db = fresh()
  let t = table(db, "id i64, slug text, n i32; unique slug; index n"), r = L.emperor_row_new(t)
  for (let i = 1; i <= 20; i++) { L.emperor_row_clear(r); L.emperor_set_text(r, 1, b("s" + i)); L.emperor_set_i32(r, 2, i % 4); is(L.emperor_insert(r), OK, "insert"); is(L.emperor_row_id(r), BigInt(i), "the next id") }
  L.emperor_row_free(r); L.emperor_table_close(t)
  const seq = lastSeq(engineOf(db))
  for (const d of ["id i64, slug text", "id i64, slug text, n i64", "id i64, slug text, n i32 null", "id i64, slug text null, n i32", "id i64, slug text, m i32", "id i64, m text was slug", "id i64, m text was slug, n i64", "id i64, m text was slug, n i32, x text", "id i64, slug text, n i32, x text", "slug i64, id text, n i32", "id i64, a text was slug, n i32, x text"]) opened(db, d, OTHER, "does not fit")
  is(lastSeq(engineOf(db)), seq, "nothing has changed")
  // Another order, a new name, new fields in the middle, one that goes.
  t = table(db, "id i64, lang text = 'en', name text was slug, more i32 null; index lang, name desc; unique name; drop n"); r = L.emperor_row_new(t)
  is(L.emperor_table_status(t), OK, "changed"); is(tidy(t), OK, "tidied"); is(L.emperor_table_rows(t), 20n, "rows")
  is(L.emperor_read(r, 7n), OK, "read"); is(textOf(r, 1), "en", "a value for old rows"); is(textOf(r, 2), "s7", "under another name"); check(L.emperor_is_null(r, 3), "null")
  L.emperor_set_i32(r, 3, 70); is(L.emperor_update(r), OK, "one field"); is(L.emperor_read(r, 7n), OK, "read"); is(L.emperor_get_i32(r, 3), 70, "is new"); is(textOf(r, 2), "s7", "the others are not")
  L.emperor_row_clear(r); L.emperor_set_text(r, 2, b("s7")); is(L.emperor_insert(r), EXISTS, "unique as before")
  L.emperor_set_text(r, 2, b("new")); is(L.emperor_insert(r), OK, "insert"); is(L.emperor_read(r, L.emperor_row_id(r)), OK, "read"); is(textOf(r, 1), "en", "and for new rows")
  let q = L.emperor_query_new(t, b(" lang,name  desc ")); L.emperor_where_text(q, b("en"))
  const names: string[] = []; while (L.emperor_query_next(q, r) === OK) names.push(textOf(r, 2)!)
  is(names.join(), ["new", ...Array.from({ length: 20 }, (_, i) => "s" + (i + 1))].sort().reverse().join(), "down"); L.emperor_query_free(q)
  for (const x of ["lang, name desc x", "name desc", "lang", "lang, name", "nothing", "lang, name desc,", "lang name"]) { q = L.emperor_query_new(t, b(x)); is(L.emperor_query_next(q, r), BAD, "no index " + x); L.emperor_query_free(q) }
  // The same table twice
  const two = table(db, "id i64, lang text = 'en', name text was slug, more i32 null; drop n"); is(L.emperor_table_status(two), IN_USE, "open already"); L.emperor_table_close(two)
  is(L.emperor_close(db), BAD, "a table is open")
  L.emperor_row_free(r); L.emperor_table_close(t)
  // The same description again changes nothing, and swapped names do not work.
  opened(db, "id i64, lang text = 'en', name text was slug, more i32 null; index lang, name desc; unique name; drop n", OK, "again")
  opened(db, "id i64, lang text was name, name text was lang, more i32 null", OK, "both names are there: nothing to rename")
  t = table(db, "id i64, lang text, name text, more i32 null; index more"); is(L.emperor_table_status(t), OK, "a new index"); q = L.emperor_query_new(t, b("more")); r = L.emperor_row_new(t); is(L.emperor_query_next(q, r), MORE, "not built yet")
  L.emperor_query_free(q); L.emperor_row_free(r); L.emperor_table_close(t); is(wholeProblem(engineOf(db)), "", "whole"); is(L.emperor_close(db), OK, "close")
}
{ // wrong use
  const db = fresh()
  const t = table(db, "id i64, a text, n i32 null, on bool null, big i64 null; index a, n; index big; index on"), r = L.emperor_row_new(t)
  is(L.emperor_set_text(r, 2, b("x")), BAD, "text into a number"); is(L.emperor_set_i32(r, 1, 1), BAD, "a number into a text"); is(L.emperor_set_i32(r, 5, 1), BAD, "no such field"); is(L.emperor_set_i32(r, 0xffffffff, 1), BAD, "nor this"); is(L.emperor_set_null(r, 1), BAD, "not null"); is(L.emperor_set_null(r, 0), BAD, "nor the id"); is(L.emperor_set_i32(r, 4, 1), BAD, "i32 into i64")
  is(L.emperor_insert(r), BAD, "a field without a value"); is(L.emperor_update(r), BAD, "which row?"); is(L.emperor_read(r, 1n), NOT_FOUND, "no row"); is(L.emperor_delete_row(t, 1n), NOT_FOUND, "no row")
  check(L.emperor_is_null(r, 1) && L.emperor_is_null(r, 77) && textOf(r, 1) === null && L.emperor_get_i32(r, 2) === 0 && L.emperor_get_i64(r, 9) === 0n && !L.emperor_get_bool(r, 3), "nothing was read")
  is(L.emperor_set_text(r, 1, new Uint8Array(262145)), TOO_LARGE, "a text"); L.emperor_set_text(r, 1, new Uint8Array(262144)); is(L.emperor_insert(r), TOO_LARGE, "too long for its index")
  L.emperor_set_text(r, 1, b("a")); L.emperor_set_i64(r, 0, -5n); is(L.emperor_insert(r), OK, "an id of its own"); L.emperor_row_clear(r); L.emperor_set_text(r, 1, b("a")); is(L.emperor_insert(r), OK, "then"); is(L.emperor_row_id(r), 1n, "1 follows")
  L.emperor_set_i64(r, 0, 9223372036854775807n); is(L.emperor_insert(r), OK, "the last id"); L.emperor_row_clear(r); L.emperor_set_text(r, 1, b("a")); is(L.emperor_insert(r), TOO_LARGE, "none is left")
  is(L.emperor_read(r, 1n), OK, "read"); is(L.emperor_get_text(r, 1, none), 1, "the length without room"); is(L.emperor_get_i32(r, 1), 0, "of another kind")
  const q = L.emperor_query_new(t, b("a, n")), id = L.emperor_query_new(t, none)
  is(L.emperor_where_from(q), BAD, "from what?"); is(L.emperor_where_i32(q, 1), BAD, "a comes first"); is(L.emperor_where_null(q), BAD, "a is never null"); is(L.emperor_where_text(q, b("a")), OK, "a"); is(L.emperor_where_null(q), OK, "n is null"); is(L.emperor_where_i64(q, 1n), BAD, "there is no more")
  is(L.emperor_query_next(q, r), OK, "found"); is(L.emperor_where_i32(q, 1), BAD, "too late"); L.emperor_query_clear(q); L.emperor_where_text(q, b("x".repeat(1024))); is(L.emperor_query_next(q, r), NOT_FOUND, "too long to be there"); L.emperor_query_clear(q); is(L.emperor_query_next(q, r), OK, "clear helps"); L.emperor_query_clear(q); L.emperor_where_text(q, b("a")); is(L.emperor_where_from(q), OK, "from a"); is(L.emperor_where_from(q), BAD, "once"); is(L.emperor_where_null(q), BAD, "nothing after a start")
  is(L.emperor_where_text(id, b("a")), BAD, "the id is a number"); is(L.emperor_where_i64(id, 1n), OK, "id"); is(L.emperor_query_next(id, r), OK, "found"); is(L.emperor_row_id(r), 1n, "it"); is(L.emperor_query_next(id, r), NOT_FOUND, "only one"); is(L.emperor_query_next(id, r), NOT_FOUND, "and no more")
  const k = L.emperor_bucket(db, b("k"))
  check(k > 0 && L.emperor_bucket(db, b("k")) === k && L.emperor_bucket(db, b("k2")) !== k && L.emperor_bucket(db, none) === 0, "buckets"); is(L.emperor_put(db, treeOf(t), b("x"), b("y")), BAD, "a table is no bucket"); is(L.emperor_put(db, 0, b("x"), b("y")), BAD, "nor is the catalog"); is(L.emperor_put(db, 5000, b("x"), b("y")), BAD, "nor this")
  is(L.emperor_put(db, k, none, b("y")), BAD, "no key"); is(L.emperor_put(db, k, new Uint8Array(1025), b("y")), BAD, "a long key"); is(L.emperor_put(db, k, b("x"), new Uint8Array(262145)), TOO_LARGE, "a long value"); is(L.emperor_put(db, k, b("x"), none), OK, "an empty value"); is(L.emperor_get(db, k, b("x"), out), 0, "is there"); is(L.emperor_get(db, k, b("y"), out), -1, "this one is not")
  is(L.emperor_put(db, k, b("x"), new Uint8Array(9000).fill(7)), OK, "long"); out.fill(1); is(L.emperor_get(db, k, b("x"), out.subarray(0, 8999)), 9000, "no room"); is(out[0], 1, "nothing was copied"); const s = L.emperor_scan_new(db, k, none); is(L.emperor_scan_key(s, out), -1, "before the first"); is(L.emperor_scan_next(s), OK, "scan"); is(L.emperor_scan_value(s, out), 9000, "a long one"); is(out[8999], 7, "to its end"); is(L.emperor_scan_next(s), NOT_FOUND, "end"); L.emperor_put(db, k, b("y"), b("later")); is(L.emperor_scan_next(s), NOT_FOUND, "still"); L.emperor_delete(db, k, b("y")); is(L.emperor_scan_value(s, out), -1, "nothing"); L.emperor_scan_free(s)
  // A transaction
  is(L.emperor_begin(db), OK, "begin"); is(L.emperor_put(db, k, b("z"), b("1")), OK, "put"); is(L.emperor_delete_row(t, 1n), OK, "delete"); is(L.emperor_undo(db), OK, "undo"); is(L.emperor_get(db, k, b("z"), out), -1, "gone"); is(L.emperor_read(r, 1n), OK, "back"); is(L.emperor_end(db), BAD, "none is open")
  L.emperor_query_free(q); L.emperor_query_free(id); L.emperor_row_free(r); L.emperor_table_close(t); is(L.emperor_backup(db, b("b")), EXISTS === 7 ? OK : OK, "backup"); is(L.emperor_backup(db, b("b")), EXISTS, "there is one"); is(L.emperor_close(db), OK, "close")
  const copy = L.emperor_open(b("b"), 1, L.EMPEROR_ONLY_READ); is(L.emperor_status(copy), OK, "the copy"); const c = table(copy, "id i64, a text, n i32 null, on bool null, big i64 null; index a, n; index big; index on"), cr = L.emperor_row_new(c)
  is(L.emperor_read(cr, 1n), OK, "has the row"); L.emperor_set_text(cr, 1, b("q")); is(L.emperor_update(cr), READ_ONLY, "for reading"); L.emperor_row_free(cr); L.emperor_table_close(c); L.emperor_close(copy)
}
{ // every start of a range, up and down, with nulls and with texts that have zeros
  const db = fresh(), t = table(db, "id i64, a text null, n i32 null, on bool, big i64; index a, n desc; index on, big desc; index n; index a desc"), r = L.emperor_row_new(t), rows: { id: bigint; a: string | null; n: number | null; on: boolean; big: bigint }[] = []
  const texts = [null, "", "\0", "\0\0", "\0x", "a", "a\0", "a\0b", "ab", "b"], cmp = (x: unknown, y: unknown): number => x === y ? 0 : x === null ? -1 : y === null ? 1 : (x as number) < (y as number) ? -1 : 1
  for (let i = 0; i < 150; i++) { const v = { id: BigInt(i + 1), a: texts[random(10)], n: random(4) === 0 ? null : random(7) - 3, on: random(2) === 0, big: BigInt(random(9) - 4) }; rows.push(v); L.emperor_row_clear(r); if (v.a !== null) L.emperor_set_text(r, 1, b(v.a)); if (v.n !== null) L.emperor_set_i32(r, 2, v.n); L.emperor_set_bool(r, 3, v.on); L.emperor_set_i64(r, 4, v.big); is(L.emperor_insert(r), OK, "insert") }
  type V = typeof rows[0]
  const all = (q: Query): string => { const ids: bigint[] = []; while (L.emperor_query_next(q, r) === OK) ids.push(L.emperor_row_id(r)); L.emperor_query_free(q); return ids.join() }
  const sorted = (keep: (v: V) => boolean, ...by: [keyof V, number][]): string => rows.filter(keep).sort((x, y) => { for (const [f, s] of by) { const c = cmp(x[f], y[f]) * s; if (c !== 0) return c } return cmp(x.id, y.id) }).map(v => v.id).join()
  const put = (q: Query, v: unknown): number => v === null ? L.emperor_where_null(q) : typeof v === "string" ? L.emperor_where_text(q, b(v)) : typeof v === "boolean" ? L.emperor_where_bool(q, v) : typeof v === "bigint" ? L.emperor_where_i64(q, v) : L.emperor_where_i32(q, v as number)
  for (const a of texts) {
    let q = L.emperor_query_new(t, b("a, n desc")); put(q, a); is(all(q), sorted(v => v.a === a, ["n", -1]), "a = " + JSON.stringify(a))
    q = L.emperor_query_new(t, b("a, n desc")); put(q, a); is(L.emperor_where_from(q), OK, "from"); is(all(q), sorted(v => cmp(v.a, a) >= 0, ["a", 1], ["n", -1]), "a from " + JSON.stringify(a))
    q = L.emperor_query_new(t, b("a desc")); put(q, a); L.emperor_where_from(q); is(all(q), sorted(v => cmp(v.a, a) <= 0, ["a", -1]), "a down from " + JSON.stringify(a))
    for (const n of [null, -3, 0, 3]) { q = L.emperor_query_new(t, b("a, n desc")); put(q, a); put(q, n); L.emperor_where_from(q); is(all(q), sorted(v => v.a === a && cmp(v.n, n) <= 0, ["n", -1]), `a = ${JSON.stringify(a)}, n down from ${n}`) }
  }
  for (const on of [true, false]) for (const big of [-4n, 0n, 4n]) { const q = L.emperor_query_new(t, b("on, big desc")); put(q, on); put(q, big); L.emperor_where_from(q); is(all(q), sorted(v => v.on === on && v.big <= big, ["big", -1]), `on ${on}, big down from ${big}`) }
  const q = L.emperor_query_new(t, none); L.emperor_where_i64(q, 100n); L.emperor_where_from(q); is(all(q), sorted(v => v.id >= 100n), "ids from 100")
  L.emperor_row_free(r); L.emperor_table_close(t); L.emperor_close(db)
}

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 40)
type V = { a: string; n: number | null; note: string | null }
type State = { rows: Map<bigint, V>; keys: Map<string, string> }
let crashes = 0, tail = 0, during = 0, updates = 0
for (let seed = first; seed < first + seeds && failed === 0; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1; place = "seed " + seed
  const d = "id i64, a text, n i32 null, note text null; index n, a; unique a"
  let db = fresh(seed, 200 + random(400)), k = L.emperor_bucket(db, b("k")), t = table(db, d)
  is(L.emperor_commit(db), OK, "commit")
  let states: State[] = []
  states[Number(lastSeq(engineOf(db)))] = { rows: new Map(), keys: new Map() }
  const near = 20 + random(60), text = (): string => random(12) === 0 ? "L".repeat(random(9000)) + random(99) : "t" + random(99)
  for (let crash = 0; crash < 5 && failed === 0; crash++) {
    place = `seed ${seed} crash ${crash}`
    let r = L.emperor_row_new(t), other = L.emperor_row_new(t), status = OK, confirmed = Number(durableSeq(engineOf(db)))
    simPlan(30 + random(200), 0)
    while (status === OK && failed === 0) {
      const now = states[Number(lastSeq(engineOf(db)))]
      if (now === undefined) { check(false, "no state " + lastSeq(engineOf(db))); break }
      const s: State = { rows: new Map(now.rows), keys: new Map(now.keys) }, many = random(4) === 0 ? 2 + random(5) : 1, seq = Number(lastSeq(engineOf(db)))
      if (many > 1) status = L.emperor_begin(db)
      let changed = 0
      states[seq + 1] = s; states.length = seq + 2
      for (let j = 0; j < many && status === OK; j++) {
        const what = random(8), id = BigInt(random(near) + 1)
        const used = (a: string, but: bigint): boolean => [...s.rows].some(([i, v]) => v.a === a && i !== but)
        if (what < 2) { const key = "k" + random(near), v = text(); status = L.emperor_put(db, k, b(key), b(v)); if (status === OK) { s.keys.set(key, v); changed++ } }
        else if (what === 2) { const key = "k" + random(near), had = s.keys.has(key); status = L.emperor_delete(db, k, b(key)); if (status === (had ? OK : NOT_FOUND)) { if (had) { s.keys.delete(key); changed++ } status = OK } }
        else if (what === 3) { const had = s.rows.has(id); status = L.emperor_delete_row(t, id); if (status === (had ? OK : NOT_FOUND)) { if (had) { s.rows.delete(id); changed++ } status = OK } }
        else if (what < 6) {
          const v: V = { a: text().slice(0, 300), n: random(3) === 0 ? null : random(9), note: random(3) === 0 ? null : text() }, own = random(2) === 0
          L.emperor_row_clear(r)
          for (let twice = random(2); twice >= 0; twice--) { L.emperor_set_text(r, 3, b(twice > 0 ? text() : v.note ?? "gone")); L.emperor_set_text(r, 1, b(twice > 0 ? text() : v.a)) }
          if (v.note === null) L.emperor_set_null(r, 3)
          if (v.n !== null) L.emperor_set_i32(r, 2, v.n)
          if (own) L.emperor_set_i64(r, 0, id)
          const next = [...s.rows.keys()].reduce((x, y) => x > y ? x : y, 0n) + 1n, at = own ? id : next, clash = s.rows.has(at) || used(v.a, at)
          status = L.emperor_insert(r)
          if (clash && status === EXISTS) { status = OK; continue }
          if (status === OK) { check(!clash, "it is there twice"); is(L.emperor_row_id(r), at, "the id"); s.rows.set(at, v); changed++ }
        } else {
          const had = s.rows.get(id), v: Partial<V> = {}
          L.emperor_row_clear(r); L.emperor_set_i64(r, 0, id)
          if (random(2) === 0) { v.a = text().slice(0, 300); L.emperor_set_text(r, 1, b(v.a)) }
          if (random(2) === 0) { v.n = random(3) === 0 ? null : random(9); if (v.n === null) L.emperor_set_null(r, 2); else L.emperor_set_i32(r, 2, v.n) }
          if (random(3) === 0) { v.note = random(3) === 0 ? null : text(); if (v.note === null) L.emperor_set_null(r, 3); else L.emperor_set_text(r, 3, b(v.note)) }
          status = L.emperor_update(r)
          if (had === undefined && status === NOT_FOUND) { status = OK; continue }
          if (had !== undefined && v.a !== undefined && used(v.a, id) && status === EXISTS) { status = OK; continue }
          if (status === OK) { check(had !== undefined, "no such row"); s.rows.set(id, { ...had!, ...v }); changed++; updates++ }
        }
        if (status !== OK) check(L.emperor_status(db) !== OK, `step gives ${status}`)
      }
      if (status !== OK) break
      if (many > 1) { if (random(4) === 0) { status = L.emperor_undo(db); states.length = seq + 1 } else status = L.emperor_end(db) }
      if (status !== OK) { check(L.emperor_status(db) !== OK, "end gives " + status); break }
      if (Number(lastSeq(engineOf(db))) === seq) { if (changed === 0 || states.length === seq + 1) states.length = seq + 1; else check(false, "a change without a number") } else if (changed === 0) states[seq + 1] = now
      if (random(8) === 0) { status = L.emperor_commit(db); if (status === OK) confirmed = Number(durableSeq(engineOf(db))) }
      if (random(25) === 0 && status === OK) { // all of it, while rows and keys go
        simPlan(0, 0)
        const live = states[Number(lastSeq(engineOf(db)))], q = L.emperor_query_new(t, b("n, a")), order = [...live.rows].sort(([, x], [, y]) => x.n !== y.n ? (x.n === null ? -1 : y.n === null ? 1 : x.n - y.n) : x.a < y.a ? -1 : 1)
        let i = 0
        const gone = new Set<bigint>()
        for (const [id, v] of order) {
          if (gone.has(id)) continue
          is(L.emperor_query_next(q, r), OK, "a row of the query"); is(L.emperor_row_id(r), id, "in the order of the index"); is(textOf(r, 1), v.a, "a"); is(L.emperor_is_null(r, 2) ? null : L.emperor_get_i32(r, 2), v.n, "n"); is(textOf(r, 3), v.note, "note")
          if (random(6) === 0) { const x = order[random(order.length)][0]; if (!gone.has(x)) { const m = states[Number(lastSeq(engineOf(db)))]; is(L.emperor_delete_row(t, x), OK, "delete meanwhile"); gone.add(x); const rows = new Map(m.rows); rows.delete(x); states[Number(lastSeq(engineOf(db)))] = { rows, keys: m.keys }; during++ } }
          i++
        }
        is(L.emperor_query_next(q, other), NOT_FOUND, "the end"); L.emperor_query_free(q)
        const from = "k" + random(near), scan = L.emperor_scan_new(db, k, b(from)), keys = [...live.keys.keys()].filter(x => x >= from).sort()
        for (const key of keys) { is(L.emperor_scan_next(scan), OK, "a key"); is(str(out.slice(0, L.emperor_scan_key(scan, out))), key, "the key"); is(str(out.slice(0, L.emperor_scan_value(scan, out))), live.keys.get(key), "its value") }
        is(L.emperor_scan_next(scan), NOT_FOUND, "no more keys"); L.emperor_scan_free(scan); check(wholeProblem(engineOf(db)) === "", "whole: " + wholeProblem(engineOf(db)))
        simPlan(1 + random(25), 0)
      }
    }
    confirmed = Math.max(confirmed, Number(durableSeq(engineOf(db))))
    L.emperor_row_free(r); L.emperor_row_free(other); L.emperor_table_close(t); L.emperor_close(db)
    simCrash(); simPlan(0, 0); crashes++
    db = L.emperor_open(folder, 1, L.EMPEROR_CREATE); is(L.emperor_status(db), OK, "opened again")
    const seq = Number(lastSeq(engineOf(db))), s = states[seq]
    check(seq >= confirmed && s !== undefined, `number ${seq}, confirmed ${confirmed}, ${states.length} states`)
    if (failed > 0) break
    if (seq < states.length - 1) tail++
    states = states.slice(0, seq + 1); k = L.emperor_bucket(db, b("k")); t = table(db, d); is(L.emperor_table_status(t), OK, "the table"); is(lastSeq(engineOf(db)), BigInt(seq), "opening changes nothing")
    is(L.emperor_table_rows(t), BigInt(s.rows.size), "rows"); r = L.emperor_row_new(t)
    for (const [id, v] of s.rows) { is(L.emperor_read(r, id), OK, "row " + id); is(textOf(r, 1), v.a, "a"); is(textOf(r, 3), v.note, "note") }
    for (const [key, v] of s.keys) is(str(out.slice(0, Math.max(0, L.emperor_get(db, k, b(key), out)))), v, "key " + key)
    is(wholeProblem(engineOf(db)), "", "whole"); L.emperor_row_free(r)
  }
  L.emperor_table_close(t); L.emperor_close(db)
}
console.log(`lib: ${checks} checks, ${failed} failed, ${crashes} crashes (${tail} times the last changes were gone), ${updates} updates, ${during} rows deleted during a query`)
if (seeds >= 40 && (tail < 20 || during < 50 || updates < 500)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (failed > 0) process.exit(1)
