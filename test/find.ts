// find.ts [first seed] [seeds]: conditions, order, limits and groups of queries (src/filter.ts, src/found.ts), on the simulated disk:
// fixed cases, then random questions that a plain loop over a model answers too.
import * as L from "../lib/emperordb.ts"
import { closeView, copyCount, enterView, leaveView, openView } from "../src/view.ts"
import { engineOf } from "./lib-inside.ts"
import { create } from "../src/store.ts"
import { simPlanReads, simReset } from "../src/disk.ts"

let checks = 0, failed = 0, rng = 1, place = "fixed"
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) } }
function is(a: unknown, b: unknown, what: string): void { check(String(a) === String(b), `${what}: ${String(a).slice(0, 160)}, not ${String(b).slice(0, 160)}`) }
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }
const b = (s: string): Uint8Array => new TextEncoder().encode(s), str = (x: Uint8Array): string => new TextDecoder().decode(x), out = new Uint8Array(300_000)
const { EMPEROR_OK: OK, EMPEROR_NOT_FOUND: NOT_FOUND, EMPEROR_BAD_ARGUMENT: BAD, EMPEROR_TOO_LARGE: TOO_LARGE, EMPEROR_IO_ERROR: IO_ERROR } = L
const [EQ, NE, LT, LE, GT, GE, HAS, STARTS] = [1, 2, 3, 4, 5, 6, 7, 8]
type Db = ReturnType<typeof L.emperor_open>; type Table = ReturnType<typeof L.emperor_table_open>; type Row = ReturnType<typeof L.emperor_row_new>; type Query = ReturnType<typeof L.emperor_query_new>
type V = { id: bigint; status: string; n: number | null; at: bigint; paid: boolean; note: string | null; long: string }
const FIELDS = ["id", "status", "n", "at", "paid", "note", "long"] as const
const ABOUT = "id i64, status text, n i32 null, at i64, paid bool, note text null, long text; index status, at desc; index n; index at; index note"
function fresh(seed: number, memory = 4): Db { simReset(seed); is(create(b("d"), 4096 * 1000), OK, "create"); return L.emperor_open(b("d"), memory, 0) }
function add(r: Row, v: V): void { fill(r, v); is(L.emperor_insert(r), OK, "insert") }
function fill(r: Row, v: V): void {
  L.emperor_row_clear(r); L.emperor_set_i64(r, 0, v.id); L.emperor_set_text(r, 1, b(v.status)); if (v.n === null) L.emperor_set_null(r, 2); else L.emperor_set_i32(r, 2, v.n)
  L.emperor_set_i64(r, 3, v.at); L.emperor_set_bool(r, 4, v.paid); if (v.note === null) L.emperor_set_null(r, 5); else L.emperor_set_text(r, 5, b(v.note)); L.emperor_set_text(r, 6, b(v.long))
}
// Every third seed asks in steps, as the server does. In between others change rows, which no answer may show; afterwards all is as before.
let steps: { db: Db; w: Row; rows: V[]; view: number; touched: Set<number>; extra: bigint[] } | null = null, paused = 0, disturbed = 0
function inSteps<T>(call: () => T, more: T): T {
  const s = steps
  if (s === null) return call()
  const e = engineOf(s.db)
  for (;;) {
    if (s.view >= 0) check(enterView(e, s.view), "the state is still there")
    L.letPause(s.db, 1 + random([3, 40, 2000][random(3)]))
    const got = call()
    L.letPause(s.db, 0)
    if (s.view >= 0) leaveView(e, s.view)
    if (got !== more) return got
    paused++
    if (s.view < 0) { s.view = openView(e); check(s.view >= 0, "a view") }
    if (s.touched.size + s.extra.length < 24) for (let n = random(4); n > 0; n--) disturb(s)
  }
}
function disturb(s: NonNullable<typeof steps>): void {
  const i = random(s.rows.length), other = s.rows[random(s.rows.length)], kind = random(3); disturbed++
  if (kind === 0) { const id = BigInt(1_000_000 + s.extra.length) - (random(2) === 0 ? 3_000_000n : 0n); s.extra.push(id); add(s.w, { ...other, id }) }
  else if (!s.touched.has(i)) {
    s.touched.add(i)
    if (kind === 1) is(L.emperor_delete_row(engineTable!, s.rows[i].id), OK, "delete"); else { fill(s.w, { ...other, id: s.rows[i].id, n: 7 }); is(L.emperor_update(s.w), OK, "update") }
  }
}
let engineTable: Table | null = null
function next(q: Query, r: Row): number { return inSteps(() => L.emperor_query_next(q, r), L.EMPEROR_MORE) }
function count(q: Query): bigint { return inSteps(() => L.emperor_query_count(q), L.PAUSED) }
/** The query is over: the rows become what they were. */
function restore(): void {
  const s = steps
  if (s === null) return
  if (s.view >= 0) closeView(engineOf(s.db), s.view)
  s.view = -1; is(copyCount(engineOf(s.db)), 0, "no copies are left")
  for (const id of s.extra) is(L.emperor_delete_row(engineTable!, id), OK, "delete")
  for (const i of s.touched) { fill(s.w, s.rows[i]); let status = L.emperor_update(s.w); if (status === NOT_FOUND) { fill(s.w, s.rows[i]); status = L.emperor_insert(s.w) } is(status, OK, "restore") }
  s.extra = []; s.touched.clear()
}
function ids(q: Query, r: Row): bigint[] { const all: bigint[] = []; let s = next(q, r); while (s === OK) { all.push(L.emperor_row_id(r)); s = next(q, r) } is(s, NOT_FOUND, "the end"); is(L.emperor_query_next(q, r), NOT_FOUND, "and it stays the end"); return all }

{ // each operation on each kind, also at the edges, and wrong use
  const db = fresh(1), t = L.emperor_table_open(db, b("t"), b(ABOUT)), r = L.emperor_row_new(t), x = "x".repeat(9000)
  const rows: V[] = [{ id: -5n, status: "open", n: null, at: -86_400_001n, paid: false, note: null, long: x + "ÄPFEL" }, { id: 1n, status: "Open", n: -2147483648, at: -1n, paid: true, note: "", long: "" }, { id: 2n, status: "paid", n: 0, at: 0n, paid: false, note: "Anna Müller", long: "ab" }, { id: 3n, status: "paid", n: 2147483647, at: 86_399_999n, paid: true, note: "ΣΊΣΥΦΟΣ Жанна Ł", long: x }, { id: 9223372036854775807n, status: "z\0", n: 7, at: 86_400_000n, paid: true, note: "annaanna", long: x + "y" }]
  for (const v of rows) add(r, v)
  const q = L.emperor_query_new(t, b(""))
  const ask = (match: () => number, want: bigint[], what: string): void => { L.emperor_query_clear(q); is(match(), OK, what); is(ids(q, r), want, what); L.emperor_query_clear(q); match(); is(L.emperor_query_count(q), want.length, "count of " + what) }
  const all = rows.map(v => v.id)
  for (const [v, name] of [[0, "n"], [-2147483648, "n"], [2147483647, "n"], [5, "n"]] as const) for (const [op, holds] of [[EQ, (a: number): boolean => a === v], [NE, a => a !== v], [LT, a => a < v], [LE, a => a <= v], [GT, a => a > v], [GE, a => a >= v]] as [number, (a: number) => boolean][])
    ask(() => L.emperor_match_i32(q, 0, 2, op, v), rows.filter(o => o[name] === null ? op === NE : holds(o[name])).map(o => o.id), `n ${op} ${v}`)
  for (const v of [-1n, 0n, 86_400_000n]) for (const [op, holds] of [[EQ, (a: bigint): boolean => a === v], [NE, a => a !== v], [LT, a => a < v], [LE, a => a <= v], [GT, a => a > v], [GE, a => a >= v]] as [number, (a: bigint) => boolean][]) ask(() => L.emperor_match_i64(q, 0, 3, op, v), rows.filter(o => holds(o.at)).map(o => o.id), `at ${op} ${v}`)
  for (const v of ["", "paid", "pai", "paid2", "open", "z", "z\0"]) for (const [op, holds] of [[EQ, (a: string): boolean => a === v], [NE, a => a !== v], [LT, a => a < v], [LE, a => a <= v], [GT, a => a > v], [GE, a => a >= v]] as [number, (a: string) => boolean][]) ask(() => L.emperor_match_text(q, 0, 1, op, b(v)), rows.filter(o => holds(o.status)).map(o => o.id), `status ${op} ${JSON.stringify(v)}`)
  ask(() => L.emperor_match_bool(q, 0, 4, EQ, true), [1n, 3n, all[4]], "paid"); ask(() => L.emperor_match_null(q, 0, 5, true), [-5n], "no note"); ask(() => L.emperor_match_null(q, 0, 5, false), all.slice(1), "a note"); ask(() => L.emperor_match_null(q, 0, 1, true), [], "no field that must be there")
  for (const [v, want] of [["müller", [2n]], ["MÜLL", [2n]], ["ANNA", [2n, all[4]]], ["annaa", [all[4]]], ["annab", []], ["", all.slice(1)], ["σίσυφοσ", []], ["жАННА", [3n]], ["ł", [3n]], ["Ł", [3n]], ["r", [2n]], ["annaannaa", []]] as [string, bigint[]][]) ask(() => L.emperor_match_text(q, 0, 5, HAS, b(v)), want, "has " + v)
  for (const [v, want] of [["an", [2n, all[4]]], ["Anna m", [2n]], ["nna", []], ["annaannaa", []], ["", all.slice(1)]] as [string, bigint[]][]) ask(() => L.emperor_match_text(q, 0, 5, STARTS, b(v)), want, "starts " + v)
  ask(() => L.emperor_match_text(q, 0, 6, HAS, b("xäpf")), [-5n], "in a long text"); ask(() => L.emperor_match_text(q, 0, 6, EQ, b(x)), [3n], "a long text"); ask(() => L.emperor_match_text(q, 0, 6, GT, b(x)), [-5n, all[4]], "behind a long text")
  ask(() => { L.emperor_match_text(q, 1, 1, EQ, b("open")); L.emperor_match_text(q, 1, 1, EQ, b("paid")); return L.emperor_match_bool(q, 2, 4, EQ, false) }, [-5n, 2n], "one of two, and another"); ask(() => { L.emperor_match_bool(q, 2, 4, EQ, false); L.emperor_match_text(q, 1, 1, EQ, b("nothing")); return L.emperor_match_i32(q, 1, 2, EQ, 0) }, [2n], "the second of a group")
  ask(() => { let s = 0; for (let i = 0; i < 300; i++) s = L.emperor_match_text(q, 1, 1, EQ, b("text " + i)); return s || L.emperor_match_text(q, 1, 1, EQ, b("paid")) }, [2n, 3n], "300 conditions")
  L.emperor_query_clear(q)
  for (const [s, what] of [[L.emperor_match_i32(q, 0, 1, EQ, 1), "a number and a text"], [L.emperor_match_text(q, 0, 2, EQ, b("1")), "a text and a number"], [L.emperor_match_i64(q, 0, 0, HAS, 1n), "has of a number"], [L.emperor_match_i64(q, 0, 0, 0, 1n), "operation 0"], [L.emperor_match_text(q, 0, 1, 9, b("")), "operation 9"], [L.emperor_match_text(q, 0, 7, EQ, b("")), "field 7"], [L.emperor_match_i64(q, 0, 0xffffffff, EQ, 0n), "no field"], [L.emperor_query_limit(q, -1n, 1n), "less than none"], [L.emperor_query_limit(q, 0n, -2n), "a limit of -2"], [L.emperor_group_total(q, 2), "a total without groups"]] as [number, string][]) check(s === BAD || s === -1, what)
  is(L.emperor_query_order(q, b("nothing")), BAD, "an order by nothing"); L.emperor_query_clear(q); is(L.emperor_query_order(q, b("n desc x")), BAD, "a wrong order"); L.emperor_query_clear(q); is(L.emperor_query_order(q, b("n")), OK, "order"); is(L.emperor_query_order(q, b("n")), BAD, "twice"); is(L.emperor_group_by(q, b("n"), 0n), BAD, "groups in an order")
  L.emperor_query_clear(q); is(L.emperor_query_next(q, r), OK, "a row"); is(L.emperor_match_null(q, 0, 5, true), BAD, "too late"); is(L.emperor_query_order(q, b("n")), BAD, "too late"); is(L.emperor_query_count(q), -1, "too late"); is(L.emperor_query_limit(q, 0n, 1n), BAD, "too late"); is(L.emperor_where_or(q), BAD, "too late")
  // groups by day, down below 0 too, and a sum that no i64 has
  L.emperor_query_clear(q); is(L.emperor_group_by(q, b("at"), 86_400_000n), OK, "by day"); is(L.emperor_group_total(q, 2), 0, "the first total"); is(L.emperor_group_total(q, 0), 1, "the second"); is(L.emperor_group_total(q, 1), -1, "a total of texts")
  const days: string[] = []; is(L.emperor_group_rows(q), 0, "before the first group")
  while (L.emperor_query_next(q, r) === OK) days.push([L.emperor_get_i64(r, 3), L.emperor_group_rows(q), L.emperor_group_value(q, 0, 0), L.emperor_group_value(q, 0, 1), L.emperor_group_value(q, 0, 2), L.emperor_group_value(q, 0, 3)].join(" "))
  is(days.join(), "-86400001 1 0 0 0 0,-1 1 -2147483648 -2147483648 -2147483648 1,0 2 2147483647 0 2147483647 2,86400000 1 7 7 7 1", "days"); is(L.emperor_group_value(q, 9, 0), 0, "no such total")
  { // conditions and order of totals: what is refused
    L.emperor_query_clear(q); is(L.emperor_group_order(q, 0, 4, -1, false), BAD, "no groups yet"); is(L.emperor_group_having(q, 0, 4, -1, EQ, 1n), BAD, "no groups yet")
    L.emperor_group_by(q, b("status"), 0n); is(L.emperor_group_order(q, 0, 0, -1, false), BAD, "no total yet"); L.emperor_group_total(q, 2); L.emperor_group_total(q, 3)
    for (const [total, what, less] of [[2, 0, -1], [4294967295, 0, -1], [0, 5, -1], [0, 0, 2], [0, 0, -2], [0, 1, 1], [0, 3, 1], [0, 4, 0]]) { is(L.emperor_group_order(q, total, what, less, false), BAD, `order ${total} ${what} ${less}`); is(L.emperor_group_having(q, total, what, less, EQ, 1n), BAD, `having ${total} ${what} ${less}`) }
    is(L.emperor_group_having(q, 0, 0, -1, 0, 1n), BAD, "operation 0"); is(L.emperor_group_having(q, 0, 0, -1, HAS, 1n), BAD, "a number has nothing")
    for (let i = 0; i < 9; i++) { is(L.emperor_group_order(q, 9, 4, -1, true), i < 8 ? OK : BAD, "8 are enough"); is(L.emperor_group_having(q, 9, 4, -1, GE, 1n), i < 8 ? OK : BAD, "8 are enough") }
    is(L.emperor_query_next(q, r), OK, "groups"); is(L.emperor_group_order(q, 0, 4, -1, false), BAD, "too late"); is(L.emperor_group_having(q, 0, 4, -1, EQ, 1n), BAD, "too late")
    { // packed: a wrong field changes nothing, and a row that waits for room is not passed over
      const to = new Uint8Array(500), one = new Uint8Array([0]), rows = (): number => new DataView(to.buffer).getUint32(0, true); L.emperor_query_clear(q)
      is(L.emperor_query_rows(q, new Uint8Array([7]), to), -1, "no such field"); is(L.emperor_query_rows(q, one, new Uint8Array(3)), 14, "room for a row"); is(L.emperor_query_next(q, r), BAD, "not mixed"); is([L.emperor_query_rows(q, one, to.subarray(0, 14)), rows(), to[4]], [14, 1, 1], "exactly one"); const n = L.emperor_query_rows(q, one, to); is([n, rows() > 1, to[4]], [5 + 9 * rows(), true, 0], "the rest"); is([L.emperor_query_rows(q, one, to), rows(), to[4]], [5, 0, 0], "no more"); is(L.emperor_query_rows(q, one, new Uint8Array(0)), 5, "room for none")
      L.emperor_query_clear(q); is(L.emperor_query_rows(q, one, new Uint8Array(3)), 14, "waits"); L.emperor_query_clear(q); is(L.emperor_query_next(q, r), OK, "not after clearing")
    }
    L.emperor_query_clear(q); L.emperor_group_by(q, b(""), 0n); L.emperor_group_total(q, 3); is(L.emperor_query_next(q, r), OK, "one group"); is(L.emperor_group_order(q, 0, 0, -1, false), BAD, "too late, with room"); is(L.emperor_group_having(q, 0, 0, -1, EQ, 1n), BAD, "too late, with room")
  }
  L.emperor_query_clear(q); L.emperor_group_by(q, b(""), 0n); L.emperor_group_total(q, 0); is(L.emperor_query_next(q, r), TOO_LARGE, "a sum that is too large"); is(L.emperor_query_next(q, r), TOO_LARGE, "and it stays")
  const n = L.emperor_query_new(t, b("status, at desc")); // a value that no index can have, alone and beside others
  is(L.emperor_where_text(n, b("q".repeat(3000))), OK, "too long for the index"); is(L.emperor_where_i64(n, 5n), OK, "and more"); is(L.emperor_query_count(n), 0, "none")
  L.emperor_query_clear(n); L.emperor_where_text(n, b("q".repeat(3000))); is(L.emperor_where_or(n), OK, "or"); L.emperor_where_text(n, b("paid")); is(L.emperor_where_or(n), OK, "or"); L.emperor_where_text(n, b("w".repeat(3000))); is(ids(n, r), [3n, 2n], "only the one in the middle")
  L.emperor_query_clear(n); L.emperor_where_text(n, b("paid")); is(L.emperor_where_until(n), OK, "until paid"); is(ids(n, r), [1n, -5n, 3n, 2n], "with all that begin so")
  L.emperor_query_free(n); L.emperor_query_free(q); L.emperor_row_free(r); L.emperor_table_close(t); L.emperor_close(db)
}

{ // totals at the ends of what an i64 has, groups without a value, and more groups than there was room for at first
  const db = fresh(3), t = L.emperor_table_open(db, b("sums"), b("id i64, kind text, a i64, b i64, n i32 null; index kind")), r = L.emperor_row_new(t), q = L.emperor_query_new(t, b("")), low = -(2n ** 63n), top = 2n ** 63n - 1n
  const put = (kind: string, a: bigint, c: bigint, n: number | null): void => { L.emperor_row_clear(r); L.emperor_set_text(r, 1, b(kind)); L.emperor_set_i64(r, 2, a); L.emperor_set_i64(r, 3, c); if (n === null) L.emperor_set_null(r, 4); else L.emperor_set_i32(r, 4, n); is(L.emperor_insert(r), OK, "a row") }
  put("too much", 5n, low, 1); put("too little", -5n, top, 1); put("just", low, low, 1); put("just up", 0n, -top, 1)
  const sums = (kind: string): void => { L.emperor_query_clear(q); is(L.emperor_match_text(q, 0, 1, EQ, b(kind)), OK, kind); is(L.emperor_group_by(q, b("kind"), 0n), OK, kind); L.emperor_group_total(q, 2); L.emperor_group_total(q, 3) }
  for (const [kind, want, value] of [["too much", TOO_LARGE, 0n], ["too little", TOO_LARGE, 0n], ["just", OK, 0n], ["just up", OK, top]] as const) { sums(kind); is(L.emperor_group_having(q, 0, 0, 1, EQ, value), OK, kind); is(L.emperor_query_next(q, r), want, `${kind}, less the other`); sums(kind); L.emperor_group_order(q, 0, 0, 1, true); is(L.emperor_query_next(q, r), OK, `${kind}, one group needs no order`) }
  L.emperor_query_clear(q); L.emperor_group_by(q, b("kind"), 0n); L.emperor_group_total(q, 2); L.emperor_group_total(q, 3); L.emperor_group_order(q, 0, 0, 1, true); is(L.emperor_query_next(q, r), TOO_LARGE, "in the order"); is(L.emperor_query_next(q, r), TOO_LARGE, "and it stays")
  const seen = (): string => { const all: string[] = []; while (L.emperor_query_next(q, r) === OK) all.push(str(out.slice(0, L.emperor_get_text(r, 1, out)))); return all.join() }
  L.emperor_query_clear(q); while (L.emperor_query_next(q, r) === OK) {} // of all rows
  for (let id = 1n; id <= 4n; id++) is(L.emperor_delete_row(t, id), OK, "away")
  put("x", 1n, 0n, null); put("y", 3n, 0n, null); put("z", 2n, 0n, null); put("w", 2n, 0n, 7)
  for (const [down, want] of [[false, "y,z,x,w"], [true, "w,y,z,x"]] as const) { L.emperor_query_clear(q); L.emperor_group_by(q, b("kind"), 0n); L.emperor_group_total(q, 4); L.emperor_group_total(q, 2); L.emperor_group_order(q, 0, 1, -1, down); L.emperor_group_order(q, 1, 0, -1, true); is(seen(), want, "two without a value go by the next total") }
  for (const [op, value, want] of [[NE, 7n, "x,y,z"], [NE, 0n, "w,x,y,z"], [EQ, 0n, ""], [LE, 7n, "w"], [EQ, 7n, "w"]] as const) { L.emperor_query_clear(q); L.emperor_group_by(q, b("kind"), 0n); L.emperor_group_total(q, 4); is(L.emperor_group_having(q, 0, 1, -1, op, value), OK, "having"); is(seen(), want, `without a value, ${op} ${value}`) }
  for (let i = 0; i < 1500; i++) put("g" + i % 500, BigInt(i % 500 * 7 % 500), 0n, null)
  L.emperor_query_clear(q); L.emperor_match_text(q, 0, 1, STARTS, b("g")); L.emperor_group_by(q, b("kind"), 0n); L.emperor_group_total(q, 2); L.emperor_group_order(q, 0, 0, -1, true); let n = 0, last = 1n << 40n
  while (L.emperor_query_next(q, r) === OK) { n++; is(L.emperor_group_rows(q), 3, "three each"); const v = L.emperor_group_value(q, 0, 0); check(v < last, "going down"); last = v }
  is(n, 500, "many groups")
  L.emperor_query_free(q); L.emperor_row_free(r); L.emperor_table_close(t); L.emperor_close(db)
}

{ // the only row does not fit; when its long text cannot be read, that is an error and not a row
  const db = fresh(2), t = L.emperor_table_open(db, b("t"), b(ABOUT)), r = L.emperor_row_new(t), long = "x".repeat(9000); let errors = 0
  add(r, { id: 1n, status: "", n: 0, at: 0n, paid: false, note: null, long }); L.emperor_row_free(r); L.emperor_table_close(t); is(L.emperor_close(db), OK, "close")
  for (let at = 1; at < 30; at++) {
    const again = L.emperor_open(b("d"), 4, 0), u = L.emperor_table_open(again, b("t"), b(ABOUT)), row = L.emperor_row_new(u), q = L.emperor_query_new(u, b(""))
    is(L.emperor_match_text(q, 0, 6, NE, b(long)), OK, "not this text"); simPlanReads(at); const s = L.emperor_query_next(q, row); simPlanReads(0)
    is(s, L.emperor_status(again) === OK ? NOT_FOUND : L.emperor_status(again), `read ${at} fails`); if (s !== NOT_FOUND) errors++
    L.emperor_query_free(q); L.emperor_row_free(row); L.emperor_table_close(u); L.emperor_close(again)
  }
  check(errors >= 2, "reads of the row and of its text failed")
}

{ // every part of a query pauses: how often at the least, with 100 rows looked at in each step
  const db = fresh(5, 32), t = L.emperor_table_open(db, b("t"), b(ABOUT)), r = L.emperor_row_new(t), N = 6000
  for (let i = 0; i < N; i++) add(r, { id: BigInt(i), status: "s", n: i * 7919 % N, at: BigInt(i), paid: true, note: null, long: "x" })
  const pauses = (prepare: (q: Query) => void, counting: boolean): string => {
    const q = L.emperor_query_new(t, b("")); let n = 0, rows = 0, biggest = 0, work = 0; prepare(q)
    for (;;) {
      if (work === 0) { L.letPause(db, 100); work = 1; biggest = Math.max(biggest, rows); rows = 0 }
      const s = counting ? (L.emperor_query_count(q) === L.PAUSED ? L.EMPEROR_MORE : NOT_FOUND) : L.emperor_query_next(q, r)
      if (s === L.EMPEROR_MORE) { n++; work = 0; continue }
      if (s !== OK) break
      rows++
    }
    L.letPause(db, 0); L.emperor_query_free(q); check(biggest <= 101, `${biggest} rows in a step of 100`); return String(Math.floor(n / 10) * 10)
  }
  const scan = 60, sort = 6000 * 13 / 200, fetch = 600 // 13 rounds of putting runs together, 2 rows of it for one that is looked at; to fetch one is as much as 10
  const least = (got: string, want: number, what: string): void => check(Number(got) >= want - 10 && Number(got) <= want + 40, `${what}: ${got} pauses, not about ${want}`)
  least(pauses(() => {}, true), scan, "a count"); least(pauses(() => {}, false), scan, "all rows"); least(pauses(q => L.emperor_query_limit(q, 5990n, 5n), false), scan, "rows that are passed over")
  least(pauses(q => L.emperor_match_i32(q, 0, 2, LT, -1), false), scan, "no row that fits"); least(pauses(q => L.emperor_query_order(q, b("n")), false), scan + fetch + sort, "sorted")
  least(pauses(q => { L.emperor_group_by(q, b("n"), 0n); L.emperor_group_total(q, 3); L.emperor_group_having(q, 0, 0, -1, GE, 0n); L.emperor_group_order(q, 0, 0, -1, true) }, false), 2 * scan + fetch + 2 * sort, "groups by a total")
  L.emperor_row_free(r); L.emperor_table_close(t); is(L.emperor_close(db), OK, "close")
}

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 20)
const KIND = ["i64", "text", "i32", "i64", "bool", "text", "text"], rooms = (): number => [0, 5, 40, 300, 5000, 100_000][random(6)]
/** All rows of a query as texts, packed into this much room or as much as one of them needs; behind them the totals of a group. */
function packed(q: Query, fields: number[], totals: number, size: number): string[][] {
  const all: string[][] = [], list = fields.length === 0 ? [0, 1, 2, 3, 4, 5, 6] : fields
  for (;;) {
    let to = new Uint8Array(size + 9).fill(77), n = L.emperor_query_rows(q, new Uint8Array(fields), to.subarray(0, size))
    if (n > size) { is([...to].every(x => x === 77), true, "nothing was written"); const need = n; to = new Uint8Array(need + 9).fill(77); n = L.emperor_query_rows(q, new Uint8Array(fields), to.subarray(0, need)); check(n <= need && n >= 5, `room for one: ${n} of ${need}`); size = Math.max(size, 0) }
    check(to.subarray(Math.max(n, 0)).subarray(-9).every(x => x === 77), "only in its room"); if (n < 5) { is(n, "at least 5", "packed"); return all }
    const v = new DataView(to.buffer); let i = 5
    for (let k = v.getUint32(0, true); k > 0; k--) {
      const row: string[] = []
      for (const f of list) {
        if (to[i++] === 0) { row.push("null"); continue }
        if (KIND[f] === "i64") { row.push(String(v.getBigInt64(i, true))); i += 8 } else if (KIND[f] === "i32") { row.push(String(v.getInt32(i, true))); i += 4 } else if (KIND[f] === "bool") row.push(String(to[i++] === 1)); else { const m = v.getUint32(i, true); row.push(str(to.subarray(i + 4, i + 4 + m))); i += 4 + m }
      }
      if (totals > 0) for (let j = 0; j < 1 + 4 * totals; j++, i += 8) row.push(String(v.getBigInt64(i, true)))
      all.push(row)
    }
    is(i, n, "as many bytes as it says"); if (to[4] === 0) return all; check(to[4] === 1 && v.getUint32(0, true) > 0, "more, and so there were some")
  }
}
let packs2 = 0, choices = 0, fewer = 0, asked = 0, sorted = 0, grouped = 0, parted = 0, broken = 0, hits = 0
for (let seed = first; seed < first + seeds && failed === 0; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1; place = "seed " + seed
  const db = fresh(seed, seed % 3 === 0 ? 32 : 4), t = L.emperor_table_open(db, b("t"), b(ABOUT)), r = L.emperor_row_new(t), rows: V[] = [], many = [3, 40, 1500, 6000][random(4)], word = (): string => ["", "Ab", "aB", "abc", "Öl", "öL ab", "b\0a", "zz"][random(8)]
  for (let i = 0; i < many; i++) rows.push({ id: BigInt(i * 3 - 20), status: ["open", "paid", "sent", "Open"][random(4)], n: random(5) === 0 ? null : random(30) - 10, at: BigInt(random(50) * 10_000 - 100_000), paid: random(2) === 0, note: random(5) === 0 ? null : word() + word(), long: random(40) === 0 ? "L".repeat(4000 + random(3000)) + word() : word() })
  for (const v of rows) add(r, v)
  engineTable = t; steps = seed % 3 === 0 ? { db, w: L.emperor_row_new(t), rows, view: -1, touched: new Set(), extra: [] } : null
  const bytesOf = (v: unknown): string => v === null ? "0" : typeof v === "boolean" ? "1" + (v ? 1 : 0) : typeof v === "string" ? "1" + v.replaceAll("\0", "\0\xff") + "\0\0" : "1"
  const order = (a: unknown, c: unknown): number => a === c ? 0 : a === null ? -1 : c === null ? 1 : typeof a === "string" ? (Buffer.compare(Buffer.from(bytesOf(a)), Buffer.from(bytesOf(c)))) : (a as number) < (c as number) ? -1 : 1
  const small = (s: string): string => s.toLowerCase()
  for (let round = 0; round < 60 && failed === 0; round++) {
    // Which part of the rows: all, an index with equal values, one with several, or a range
    const how = random(5), names = ["", "status, at desc", "n", "at", "note"][how]; let part = [...rows], q = L.emperor_query_new(t, b(names)), said = names
    const byIndex = (a: V, c: V): number => how === 0 ? 0 : how === 1 ? order(a.status, c.status) || order(c.at, a.at) : how === 2 ? order(a.n, c.n) : how === 3 ? order(a.at, c.at) : order(a.note, c.note), byId = (a: V, c: V): number => a.id < c.id ? -1 : 1
    if (how === 1) {
      const picks = [...new Set(["paid", "open", "sent", "none", "Open"].filter(() => random(2) === 0))], until = random(2) === 0 ? BigInt(random(50) * 10_000 - 100_000) : null, from = random(2) === 0 ? BigInt(random(50) * 10_000 - 100_000) : null, single = random(2) === 0 || picks.length === 0
      const use = single ? ["paid"] : picks; part = []; parted++; said += ` ${use} until ${until} from ${from}`
      use.forEach((s, i) => { // `at` goes down, so the rows start at the highest one
        if (i > 0) is(L.emperor_where_or(q), OK, "or")
        is(L.emperor_where_text(q, b(s)), OK, "status"); if (until !== null) { is(L.emperor_where_i64(q, until), OK, "until"); is(L.emperor_where_until(q), OK, "until") } if (from !== null) { is(L.emperor_where_i64(q, from), OK, "from"); is(L.emperor_where_from(q), OK, "from") }
        part.push(...rows.filter(v => v.status === s && (until === null || v.at >= until) && (from === null || v.at <= from)).sort((a, c) => byIndex(a, c) || byId(a, c)))
      })
    } else if (how === 2 && random(3) > 0) { const lo = random(30) - 12, hi = lo + random(12); said += ` ${lo} to ${hi}`; L.emperor_where_i32(q, hi); is(L.emperor_where_until(q), OK, "until"); L.emperor_where_i32(q, lo); is(L.emperor_where_from(q), OK, "from"); part = part.filter(v => v.n !== null && v.n >= lo && v.n <= hi).sort((a, c) => byIndex(a, c) || byId(a, c)) }
    else if (how === 0 && random(2) === 0) { const hi = BigInt(random(many * 3)) - 20n; said += " id until " + hi; is(L.emperor_where_i64(q, hi), OK, "id"); is(L.emperor_where_until(q), OK, "until"); part = part.filter(v => v.id <= hi) }
    else part.sort((a, c) => byIndex(a, c) || byId(a, c))
    // Conditions: some groups, of which one each must hold
    for (let any = random(4); any > 0; any--) {
      const group: ((v: V) => boolean)[] = []
      for (let i = 1 + random(3); i > 0; i--) {
        const f = 1 + random(6), op = 1 + random(6), cmp = (x: number): boolean => [x === 0, x !== 0, x < 0, x <= 0, x > 0, x >= 0][op - 1], some = rows[random(rows.length)], name = FIELDS[f], v = some[name]; let s = OK
        said += ` ${any}:${name} ${op} ${v}`
        if (v === null || random(12) === 0) { const yes = random(2) === 0; s = L.emperor_match_null(q, any, f, yes); group.push(o => (o[name] === null) === yes) }
        else if (typeof v === "string" && random(2) === 0) { const starts = random(3) === 0, w = v.slice(0, 1 + random(3)); s = L.emperor_match_text(q, any, f, starts ? STARTS : HAS, b(w)); group.push(o => { const x = o[name] as string | null; return x !== null && (starts ? small(x).startsWith(small(w)) : small(x).includes(small(w))) }) }
        else { s = f === 2 ? L.emperor_match_i32(q, any, f, op, v as number) : f === 3 ? L.emperor_match_i64(q, any, f, op, v as bigint) : f === 4 ? L.emperor_match_bool(q, any, f, op, v as boolean) : L.emperor_match_text(q, any, f, op, b(v as string)); group.push(o => o[name] === null ? op === NE : cmp(order(o[name], v))) }
        is(s, OK, "a condition")
      }
      part = part.filter(o => group.some(holds => holds(o)))
    }
    asked++; hits += part.length; place = `seed ${seed}: ${said}`
    const kind = random(4), packs = steps === null && round % 2 === 1
    if (kind === 0) is(count(q), part.length, "count")
    else if (kind === 3) {
      const by = [[], ["status"], ["n", "paid"], ["note"], ["long"]][random(5)] as (keyof V)[], per = random(3) === 0, keys = per ? ["at"] as (keyof V)[] : by, day = (v: bigint): bigint => (v - ((v % 70_000n) + 70_000n) % 70_000n) / 70_000n, value = (v: V, k: keyof V): unknown => per ? day(v.at) : v[k]
      const want = new Map<string, V[]>(); for (const v of part) { const k = keys.map(k => String(value(v, k)) + typeof value(v, k)).join("|"); want.set(k, [...want.get(k) ?? [], v]) }
      is(L.emperor_group_by(q, b(keys.join(", ")), per ? 70_000n : 0n), OK, "groups"); is(L.emperor_group_total(q, 2), 0, "n"); is(L.emperor_group_total(q, 3), 1, "at"); is(L.emperor_group_total(q, 4), 2, "paid")
      const groups = [...want.values()].sort((a, c) => { for (const k of keys) { const x = order(value(a[0], k), value(c[0], k)); if (x !== 0) return x } return 0 }), limit = random(3) === 0 ? random(5) : -1, skip = limit >= 0 ? random(3) : 0; if (limit >= 0) is(L.emperor_query_limit(q, BigInt(skip), BigInt(limit)), OK, "a limit"); grouped++
      let chosen = groups
      if (random(3) > 0) { // conditions and order of totals: [total, value, less, the same from the rows]
        const ns = (g: V[]): bigint[] => g.filter(v => v.n !== null).map(v => BigInt(v.n!)), sum = (x: bigint[]): bigint => x.reduce((a, c) => a + c, 0n), low = (x: bigint[]): bigint | null => x.length === 0 ? null : x.reduce((a, c) => a < c ? a : c), top = (x: bigint[]): bigint | null => x.length === 0 ? null : x.reduce((a, c) => a > c ? a : c)
        const TERMS: [number, number, number, (g: V[]) => bigint | null][] = [[7, 4, -1, g => BigInt(g.length)], [0, 0, -1, g => sum(ns(g))], [1, 0, 0, g => sum(g.map(v => v.at)) - sum(ns(g))], [0, 0, 1, g => sum(ns(g)) - sum(g.map(v => v.at))], [0, 1, -1, g => low(ns(g))], [0, 2, -1, g => top(ns(g))], [1, 2, -1, g => top(g.map(v => v.at))], [0, 3, -1, g => BigInt(ns(g).length)]]
        for (let i = random(3); i > 0; i--) {
          const [total, what, less, of] = TERMS[random(TERMS.length)], op = 1 + random(6), some = groups.length === 0 ? null : of(groups[random(groups.length)]), than = some ?? BigInt(random(5))
          is(L.emperor_group_having(q, total, what, less, op, than), OK, "having")
          chosen = chosen.filter(g => { const v = of(g); return v === null ? op === NE : op === EQ ? v === than : op === NE ? v !== than : op === LT ? v < than : op === LE ? v <= than : op === GT ? v > than : v >= than })
        }
        const by = Array.from({ length: random(3) }, () => ({ term: TERMS[random(TERMS.length)], down: random(2) === 0 }))
        for (const { term: [total, what, less], down } of by) is(L.emperor_group_order(q, total, what, less, down), OK, "order of groups")
        chosen = [...chosen].sort((a, c) => { for (const { term, down } of by) { const v = term[3](a), w = term[3](c), x = v === w ? 0 : v === null ? -1 : w === null ? 1 : v < w ? -1 : 1; if (x !== 0) return down ? -x : x } return 0 })
        choices += by.length; if (chosen.length < groups.length) fewer++
      }
      if (packs) {
        const all = limit < 0 ? chosen : chosen.slice(skip, skip + limit), got = packed(q, [3, 0, 2], 3, rooms()); packs2 += got.length
        is(got.map(x => x.slice(3).join()).join(" "), all.map(g => { const ns = g.map(v => v.n).filter(v => v !== null), ats = g.map(v => v.at), paid = g.map(v => v.paid ? 1 : 0); return [g.length, ns.reduce((x, y) => x + y, 0), ns.length ? Math.min(...ns) : 0, ns.length ? Math.max(...ns) : 0, ns.length, ats.reduce((x, y) => x + y, 0n), ats.reduce((x, y) => x < y ? x : y), ats.reduce((x, y) => x > y ? x : y), g.length, paid.reduce((x: number, y) => x + y, 0), Math.min(...paid), Math.max(...paid), g.length].join() }).join(" "), "packed groups")
        check(got.every((x, i) => all[i].some(v => v.id === BigInt(x[1] as string) && String(v.at) === x[0] && String(v.n) === x[2])), "a row of each group")
      } else for (const g of limit < 0 ? chosen : chosen.slice(skip, skip + limit)) {
        is(next(q, r), OK, "a group"); is(L.emperor_group_rows(q), g.length, "its rows"); const ns = g.map(v => v.n).filter(v => v !== null), ats = g.map(v => v.at)
        check(g.some(v => v.id === L.emperor_row_id(r)), "the row is one of the group"); is(L.emperor_group_value(q, 0, 3), ns.length, "how many n"); is(L.emperor_group_value(q, 0, 0), ns.reduce((x, y) => x + y, 0), "sum of n"); if (ns.length > 0) { is(L.emperor_group_value(q, 0, 1), Math.min(...ns), "lowest n"); is(L.emperor_group_value(q, 0, 2), Math.max(...ns), "highest n") }
        is(L.emperor_group_value(q, 1, 0), ats.reduce((x, y) => x + y, 0n), "sum of at"); is(L.emperor_group_value(q, 1, 1), ats.reduce((x, y) => x < y ? x : y), "lowest at"); is(L.emperor_group_value(q, 1, 2), ats.reduce((x, y) => x > y ? x : y), "highest at"); is(L.emperor_group_value(q, 2, 0), g.filter(v => v.paid).length, "paid")
      }
      is(next(q, r), NOT_FOUND, "no more groups")
    } else {
      if (kind === 2) { const by = [["n", 0], ["n", 1], ["note", 0], ["status", 1], ["long", 0], ["paid", 1]].filter(() => random(3) === 0) as [keyof V, number][]; if (by.length === 0) by.push(["at", 1]); is(L.emperor_query_order(q, b(by.map(([k, down]) => k + (down ? " desc" : "")).join(", "))), OK, "order"); part.sort((a, c) => { for (const [k, down] of by) { const x = order(a[k], c[k]); if (x !== 0) return down ? -x : x } return byId(a, c) }); sorted++; place += " by " + by.join(" ") }
      if (random(2) === 0) { const skip = random(3) === 0 ? random(60) : 0, most = random(4) === 0 ? 0 : random(300); is(L.emperor_query_limit(q, BigInt(skip), BigInt(most)), OK, "limit"); part = part.slice(skip, skip + most); place += ` limit ${skip} ${most}` }
      if (packs) { const which = random(4) === 0 ? [] : [0, 1, 2, 3, 4, 5, 6].filter(() => random(2) === 0); packs2 += part.length; is(packed(q, which, 0, rooms()).map(x => x.join()).join("|"), part.map(v => (which.length === 0 ? [0, 1, 2, 3, 4, 5, 6] : which).map(f => String(v[FIELDS[f]])).join()).join("|"), "packed rows " + which) }
      else is(ids(q, r).join(), part.map(v => v.id).join(), "the rows")
    }
    L.emperor_query_free(q); restore()
  }
  if (steps !== null) { L.emperor_row_free(steps.w); steps = null }
  { // a read that fails is an error, never a shorter answer
    L.emperor_row_free(r); L.emperor_table_close(t); is(L.emperor_close(db), OK, "close")
    for (let at = 1; at < 40; at += 1 + random(6)) {
      const again = L.emperor_open(b("d"), 4, 0), u = L.emperor_table_open(again, b("t"), b(ABOUT)), row = L.emperor_row_new(u), q = L.emperor_query_new(u, b("")), what = random(3); let n = 0, s = OK
      // Not the row with this long text: it must not come only because its text cannot be read.
      const outside = rows.filter(v => v.long.length > 3990), not = outside.length > 0 && random(2) === 0 ? outside[random(outside.length)] : null, left = new Set(not === null ? [] : rows.filter(v => v.long === not.long).map(v => v.id))
      if (not !== null) L.emperor_match_text(q, 0, 6, NE, b(not.long)); else L.emperor_match_text(q, 0, 6, HAS, b("l")); if (what === 1) L.emperor_query_order(q, b("n")); if (what === 2) L.emperor_group_by(q, b("status"), 0n)
      simPlanReads(at); if (random(3) === 0) { const to = new Uint8Array(3000); let big = to; for (;;) { const k = L.emperor_query_rows(q, new Uint8Array([0, 6]), big); if (k > big.length) { big = new Uint8Array(k); continue } if (k < 0) { s = L.emperor_query_next(q, row); check(s !== OK && s !== NOT_FOUND, "the reason"); break } if (big[4] === 0) { s = NOT_FOUND; break } if (++n > 9000) { is(n, 0, "an end"); break } } }
      else if (random(4) === 0) s = L.emperor_query_count(q) < 0n ? IO_ERROR : NOT_FOUND; else while (s === OK) { s = L.emperor_query_next(q, row); n++; if (s === OK && what === 0) check(!left.has(L.emperor_row_id(row)), "a row that does not fit, after an error") }
      const status = L.emperor_status(again); check(status === OK ? s === NOT_FOUND : s === status, `read ${at} fails: ${s}, the database says ${status}`); if (status !== OK) broken++; simPlanReads(0)
      L.emperor_query_free(q); L.emperor_row_free(row); L.emperor_table_close(u); L.emperor_close(again)
    }
  }
}
console.log(`find: ${checks} checks, ${failed} failed, ${asked} questions with ${hits} rows, ${packs2} of them packed, ${sorted} sorted, ${grouped} in groups, ${choices} times by a total, ${fewer} times not all, ${parted} in several parts, ${broken} with a failed read`)
if (seeds >= 20 && (sorted < 100 || grouped < 100 || broken < 20 || parted < 100 || choices < 100 || fewer < 50 || paused < 1000 || disturbed < 1000)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (seeds >= 3) console.log(`in steps: ${paused} pauses, ${disturbed} changes in between`)
if (failed > 0) process.exit(1)
