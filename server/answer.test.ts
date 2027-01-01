// answer.test.ts [first seed] [seeds]: messages to the server's core and its answers, on the simulated disk (test/sim.sh): each
// kind of request, wrong ones, random work of several clients against a model, and random bytes, which must do no harm.
import * as L from "../lib/emperordb.ts"
import { create } from "../src/store.ts"
import { check as wholeProblem } from "../src/verify.ts"
import { simReset } from "../src/disk.ts"
import { durableSeq, isReadOnly, lastSeq, seenSeq, startSeeing } from "../src/access.ts"
import { engineOf, openTables } from "../test/lib-inside.ts"
import { answer, answerSize, clearAnswers, copyAnswer, atOnceCount, freeService, giveUp, goOnWithLong, hasLongs, newestTable, newService, readInside, setWork, tidyService, wasPaused } from "./answer.ts"
// @ts-ignore: plain JavaScript, the part of the client that knows the messages
import { OP, Reader, Writer } from "../js/wire.mjs"

const [first, seeds] = [Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 40)]
let checks = 0, failed = 0, rng = 1, place = "fixed"
function is(a: unknown, b: unknown, what: string): void { checks++; const x = show(a), y = show(b); if (x !== y && failed++ < 20) console.log(`FAILED ${place}: ${what}: ${x.slice(0, 200)}, not ${y.slice(0, 200)}`) }
const show = (x: unknown): string => JSON.stringify(x, (_, v) => typeof v === "bigint" ? v + "n" : v) ?? "undefined"
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }
const text = (s: string): Uint8Array => new TextEncoder().encode(s), folder = text("d")
const OK = 0, NOT_FOUND = 1, BAD = 2, EXISTS = 7, OTHER = 10
type Build = (w: any) => unknown
type Service = ReturnType<typeof newService>
function fresh(seed: number): { db: ReturnType<typeof L.emperor_open>; s: Service } {
  simReset(seed); is(create(folder, 4096 * 256), OK, "create")
  const db = L.emperor_open(folder, 1, 0)
  return { db, s: newService(db) }
}
function answered(s: Service): Uint8Array { const out = new Uint8Array(answerSize(s)); copyAnswer(s, out); return out }
let number = 0, pauses = 0
/** One message, and what comes back: the status, and the rest to read. */
function ask(s: Service, what: number, build: Build = () => {}): { status: number; r: any } {
  const w = new Writer().start(++number, what)
  build(w)
  const m = w.end().bytes()
  clearAnswers(s)
  is(answer(s, m, 4, m.length), true, "a message"); is(readInside(s), true, "nothing read behind it")
  if (wasPaused(s, 1)) { pauses++; do { is(answerSize(s), 0, "nothing while it is paused") } while (goOnWithLong(s) !== 1 || wasPaused(s, 1)) }
  const r = new Reader(answered(s))
  is(r.u32(), answerSize(s) - 4, "the length of the answer"); is(r.u32(), number, "its number")
  return { status: r.u8(), r }
}
const FIELDS: [string, string][] = [["id", "i64"], ["slug", "text"], ["views", "i32"], ["yes", "bool"], ["note", "bytes"]]
const ABOUT = "id i64, slug text, views i32 = 0, yes bool = true, note bytes null; unique slug; index views desc, slug"
type Row = Record<string, unknown>
const row = (r: any): Row => Object.fromEntries(FIELDS.map(([n, k]) => [n, r.value(k)]))
const fields = (w: any, x: Row): void => { const e = Object.entries(x); w.u16(e.length); for (const [n, v] of e) { const f = FIELDS.findIndex(y => y[0] === n); w.u16(f).value(FIELDS[f][1], v) } }
function open(s: Service, name = "posts", about = ABOUT): { status: number; t: number; fields: [string, number][] } {
  const { status, r } = ask(s, OP.table, w => w.short(name).long(about))
  if (status !== OK) return { status, t: 0, fields: [] }
  const t = r.u32(), n = r.u16()
  return { status, t, fields: Array.from({ length: n }, () => [r.text(r.short()), r.u8()]) }
}
function query(s: Service, t: number, index: string, values: [string, unknown][], from: boolean, most: number, after: Uint8Array = new Uint8Array(0)): { status: number; rows: Row[]; more: Uint8Array } {
  const { status, r } = ask(s, OP.query, w => { w.u32(t).short(index).u8(values.length); for (const [k, v] of values) w.value(k, v); w.u8(from ? 1 : 0).u32(most).short(after) })
  if (status !== OK) return { status, rows: [], more: after }
  const rows = Array.from({ length: r.u32() }, () => row(r)), more = r.short()
  is(r.left, 0, "nothing behind the rows")
  return { status, rows, more }
}
/** All rows of a query, a few with each request. */
function all(s: Service, t: number, index: string, values: [string, unknown][], from: boolean, most: number): Row[] {
  const out: Row[] = []
  let after: Uint8Array = new Uint8Array(0)
  do { const x = query(s, t, index, values, from, most, after); is(x.status, OK, "query"); out.push(...x.rows); after = x.more } while (after.length > 0)
  return out
}

{ // long queries of many clients, while others change the rows: each sees one moment, and the sum over all rows is always the same
  const N = 3000, rest = (w: any): any => w.i64(0).i64(-1).u16(1).u8(0), all = (w: any, t: number, mode: number): any => w.u32(t).u8(mode).short("").u32(1).u16(0).u8(0).u32(0)
  for (const memory of [64, 3]) { // with little memory the old pages do not fit, and they have to start again
    simReset(77); is(create(folder, 4096 * 256), OK, "create")
    const db = L.emperor_open(folder, memory, 0), s = newService(db), t = open(s).t, left = new Map<number, number>(), got = new Map<number, [number, any]>()
    const put = (w: any, x: Row): void => { w.u32(t); fields(w, x) }, mark = new Uint8Array(900)
    for (let i = 1; i <= N; i++) is(ask(s, OP.insert, w => put(w, { slug: "s" + i, views: 1000, note: mark })).status, OK, "insert")
    const value = new Map<number, number>(), saw = new Map<number, unknown>()
    setWork(s, 60)
    const begin = (owner: number, build: Build, what = OP.find): void => {
      const w = new Writer().start(owner, what); build(w); const m = w.end().bytes(); left.set(owner, what); saw.set(owner, lastSeq(engineOf(db)))
      ask(s, OP.ping); startSeeing(engineOf(db), 0n); const before = answerSize(s); answer(s, m, 4, m.length) // behind another answer
      if (wasPaused(s, owner)) is(answerSize(s), before, "the other answer is as it was"); else { clearAnswers(s); answer(s, m, 4, m.length); wasPaused(s, owner) || take(owner) }
    }
    const take = (owner: number): void => { const r = new Reader(answered(s)); is(r.u32(), answerSize(s) - 4, "the length"); is(r.u32(), owner, "whose answer"); if (owner <= 8 && memory > 9 && answered(s)[8] === OK) is(seenSeq(engineOf(db)), saw.get(owner), "it tells of the last change before it, and of none after it"); got.set(owner, [r.u8(), r]); left.delete(owner) }
    const transfer = (): void => {
      const a = 1 + random(N), b = 1 + random(N), n = 1 + random(50); if (a === b) return
      value.set(a, (value.get(a) ?? 1000) - n); value.set(b, (value.get(b) ?? 1000) + n)
      is(ask(s, OP.transaction, w => { w.u16(0).u16(2); for (const x of [a, b]) { w.u8(OP.update).u32(t).i64(x); fields(w, { views: value.get(x) }) } }).status, OK, "a transfer")
    }
    let lost = 0
    const go = (): void => { const owner = goOnWithLong(s); lost = Math.max(lost, atOnceCount(s)); if (owner >= 0 && !wasPaused(s, owner)) take(owner) }
    const KINDS: Build[] = [w => all(w, t, 1), w => rest(all(w, t, 2).short("").i64(0).u16(1).u16(2)), w => rest(all(w, t, 0).short("views desc")), w => rest(all(w, t, 2).short("yes").i64(0).u16(1).u16(2))]
    for (let owner = 1; owner <= 24; owner++) { begin(owner, KINDS[owner % 4]); transfer() }
    is(left.size, 24, "all of them go on in steps"); let steps = 0, small = 0
    giveUp(s, 5); left.delete(5); giveUp(s, 23); left.delete(23) // one that has a place, and one that waits
    begin(30, w => w.u32(t).short("").u8(0).u8(0).u32(N).short(new Uint8Array(0)), OP.query)
    while (left.size > 0 && steps < 20000) {
      go(); steps++
      if (steps % 3 === 0) transfer()
      if (ask(s, OP.get, w => w.u32(t).i64(1 + random(N))).status === OK) small++
      if (hasLongs(s) !== left.size > 0) { is(hasLongs(s), left.size > 0, "who still waits"); break }
    }
    is([left.size, small === steps, steps > (memory > 9 ? 500 : 30), lost > 0], [0, true, true, memory < 9], "all have their answers, and small requests theirs in between")
    for (const [owner, [status, r]] of got) {
      is(status, OK, "its status"); if (owner === 30) { let sum = 0; const n = r.u32(); for (let i = 0; i < n; i++) sum += row(r).views as number; is([n, sum, r.short().length > 0, r.left], [N, N * 1000, true, 0], "rows of one moment"); continue }
      if (owner % 4 === 0) { is(r.i64(), BigInt(N), "count"); continue }
      const rows = r.u32(); is(r.u8(), 0, "no more")
      if (owner % 4 === 2) { const seen = new Set<unknown>(); for (let i = 0; i < rows; i++) seen.add(r.packed("i64")); is([rows, seen.size, r.left], [N, N, 0], "each row once"); continue }
      is(rows, 1, "one group"); r.packed("i64"); is([r.i64(), r.i64()], [BigInt(N), BigInt(N * 1000)], "one moment for the whole sum")
    }
    if (memory < 9) { // it hurries when the room for old pages gets scarce
      setWork(s, 220); lost = 0; begin(1, KINDS[1]); let n = 0
      while (left.size > 0) { go(); transfer(); n++ }
      is([got.get(1)![0], lost, n > 5], [OK, 0, true], `it is not lost, ${n} steps`); setWork(s, 60)
    }
    for (let i = 0n; i < 3n; i++) is(ask(s, OP.insert, w => { w.u32(t); w.u16(2).u16(0).value("i64", 2n ** 62n + i).u16(1).value("text", "big" + i) }).status, OK, "a large id")
    begin(1, w => rest(all(w, t, 2).short("").i64(0).u16(1).u16(0))); while (left.size > 0) go()
    is([got.get(1)![0], got.get(1)![1].left], [8, 0], "a sum that is too large says so at the end, and has no rows")
    // Another client changes the table: whoever still waits for the old one hears it, and the others are not touched.
    const other = open(s, "other").t; is(ask(s, OP.insert, w => { w.u32(other); fields(w, { slug: "x" }) }).status, OK, "insert"); got.clear()
    for (let owner = 1; owner <= 10; owner++) begin(owner, KINDS[owner % 4])
    is(ask(s, OP.table, w => w.short("posts").long("id i64, slug text, wrong")).status, BAD, "a wrong description"); const { status: changed, t: now } = open(s, "posts", ABOUT + "; index yes"); is(changed, OK, "another description")
    while (left.size > 0) go()
    is([...got.values()].map(x => x[0]), Array(10).fill(OTHER), "it is another table now")
    begin(1, w => rest(w.u32(now).u8(0).short("yes").u32(1).u16(0).u8(0).u32(0).short(""))); is([got.get(1)![0], left.size], [11, 0], "an index that is not ready is no query that goes on later")
    begin(1, KINDS[1]); freeService(s); is([wholeProblem(engineOf(db)), L.emperor_close(db)], ["", OK], "close")
  }
}
{ // what a limited client may do
  const { db, s } = fresh(4), t = open(s).t, bucket = ask(s, OP.bucket, w => w.short("b")).r.u32(), NO = 13, one = (w: any): void => { w.u32(t); fields(w, { slug: "x" }) }, rows = (): bigint => ask(s, OP.count, w => w.u32(t)).r.i64()
  is(ask(s, OP.insert, one).status, OK, "all is allowed at first"); is(ask(s, OP.put, w => w.u32(bucket).short("k").value("text", "v").u8(0)).status !== NO, true, "put")
  is([0, 4, 255].map(x => ask(s, OP.limit, w => w.u8(x)).status), [BAD, BAD, BAD], "no such right"); is(ask(s, OP.limit).status, BAD, "none"); is(ask(s, OP.limit, w => w.u8(2)).status, OK, "write"); is(ask(s, OP.limit, w => w.u8(3)).status, NO, "never more again")
  const plan = (): number[] => [open(s).status, open(s, "new").status, open(s, "posts", ABOUT + "; index yes").status, ask(s, OP.bucket, w => w.short("b")).status, ask(s, OP.bucket, w => w.short("c")).status]
  is(plan(), [OK, NO, OTHER, OK, NO], "tables and buckets that are there, and none else"); is(open(s).t, t, "the table stays open for the others"); is(ask(s, OP.update, w => { w.u32(t).i64(1); fields(w, { views: 4 }) }).status, OK, "a change")
  is(ask(s, OP.limit, w => w.u8(1)).status, OK, "read"); is(plan(), [OK, NO, OTHER, OK, NO], "the same"); is([rows(), all(s, t, "", [], false, 9).length, ask(s, OP.get, w => w.u32(t).i64(1)).status, ask(s, OP.ping).status, ask(s, OP.scan, w => w.u32(bucket).short("").u8(0).u32(5)).status], [1n, 1, OK, OK, OK], "reading")
  const prefix = (w: any, mode: number): any => w.u32(t).u8(mode).short("").u32(1).u16(0).u8(0)
  const filtered = (w: any): any => prefix(w, 1).u32(1).u32(0).u16(2).u8(1).value("i32", 4)
  const result = ask(s, OP.find, filtered)
  is([result.status, result.r.i64()], [OK, 1n], "read-only filtered count")
  const selection = (w: any): any => prefix(w, 0).u32(0).short("").i64(0).i64(-1)
  const sample = selection(new Writer()).u16(2).u8(0).u8(2).bytes()
  for (let n = 0; n < sample.length; n++) is(ask(s, OP.find, w => w.raw(sample.subarray(0, n))).status, BAD, "truncated query")
  for (const invalid of [
    (w: any) => filtered(w).u8(0), (w: any) => prefix(w, 4).u32(0), (w: any) => prefix(w, 3).u32(0),
    (w: any) => prefix(w, 1).u32(1).u32(0).u16(2).u8(7).value("i32", 4),
    (w: any) => prefix(w, 1).u32(1).u32(0).u16(3).u8(1).u8(1).u8(2),
    (w: any) => prefix(w, 2).u32(0).short("").i64(0).u16(1).u16(1).i64(0).i64(-1).u16(0),
    (w: any) => selection(w).u16(1).u8(5), (w: any) => selection(w).u16(2).u8(4).u8(4)
  ]) is(ask(s, OP.find, invalid).status, BAD, "invalid query")
  { // groups chosen by their totals
    const groups = (having: (w: any) => any, order: (w: any) => any): any => (w: any) => order(having(prefix(w, 3).u32(0).short("").i64(0).u16(1).u16(2))).i64(0).i64(-1).u16(0), none = (w: any): any => w.u16(0), sum = (op: number, v: bigint) => (w: any): any => w.u16(1).u32(0).u8(0).u32(4294967295).u8(op).i64(v), count = (build: any): number => { const { status, r } = ask(s, OP.find, build); return status === OK ? r.u32() : -status }
    is([count(groups(none, none)), count(groups(sum(1, 4n), none)), count(groups(sum(1, 5n), none)), count(groups(none, w => w.u16(1).u32(0).u8(4).u32(4294967295).u8(1)))], [1, 1, 0, 1], "groups by their totals")
    is([count(groups(sum(7, 4n), none)), count(groups(w => w.u16(1).u32(1).u8(0).u32(4294967295).u8(1).i64(4), none)), count(groups(none, w => w.u16(1).u32(0).u8(0).u32(4294967295).u8(2))), count(groups(none, w => w.u16(1).u32(0).u8(0).u32(1).u8(0)))], [-BAD, -BAD, -BAD, -BAD], "wrong ones")
    const whole = groups(sum(1, 4n), w => w.u16(1).u32(0).u8(0).u32(4294967295).u8(0))(new Writer()).bytes()
    is(ask(s, OP.find, w => w.raw(whole)).status, OK, "whole"); for (let n = 0; n < whole.length; n++) is(ask(s, OP.find, w => w.raw(whole.subarray(0, n))).status, BAD, "truncated groups")
  }
  const packed = ask(s, OP.find, w => w.raw(sample)).r
  is([packed.u32(), packed.u8(), packed.packed("i64"), packed.packed("i32"), packed.left], [1, 0, 1n, 4, 0], "only projected fields")
  const seq = lastSeq(engineOf(db)); is([OP.insert, OP.update, OP.delete, OP.add, OP.put, OP.remove, OP.transaction, OP.backup, 0, 19, 255].map(x => ask(s, x, one).status), Array(11).fill(NO), "no change, and nothing unknown"); is([lastSeq(engineOf(db)), isReadOnly(engineOf(db)), rows()], [seq, false, 1n], "nothing has happened")
  freeService(s); is(L.emperor_close(db), OK, "close")
  // The same when the table is not open yet: here the engine itself has to notice that something would change.
  const d2 = L.emperor_open(folder, 1, 0), s2 = newService(d2); ask(s2, OP.limit, w => w.u8(1)); const before = lastSeq(engineOf(d2))
  is([open(s2, "posts", ABOUT + "; index yes").status, open(s2, "new").status, open(s2).status, open(s2, "posts", ABOUT.replace("note bytes null", "note bytes null, more i32 = 1")).status, lastSeq(engineOf(d2)) === before, isReadOnly(engineOf(d2))], [NO, NO, OK, OTHER, true, false], "nothing changes through a limited client")
  freeService(s2); is(L.emperor_close(d2), OK, "close")
}
{ // each request, and wrong ones
  const { db, s } = fresh(3)
  is(ask(s, OP.ping).status, OK, "ping"); is(ask(s, OP.ping, w => w.u8(1)).status, BAD, "a ping with more"); is(ask(s, 99).status, BAD, "no such request"); is(ask(s, 0).status, BAD, "nor 0")
  clearAnswers(s); is(answer(s, new Uint8Array(4), 0, 4), false, "no message")
  const o = open(s), t = o.t
  is(o.fields, [["id", 3], ["slug", 4], ["views", 2], ["yes", 1], ["note", 4]], "fields")
  is(open(s).t, t, "the same for the next client"); is(open(s, "posts", "id i32").status, BAD, "a wrong description"); is(ask(s, OP.table, w => w.short("posts").long("id i64, x wrong")).r.i32(), 10, "where it is wrong"); is(open(s, "posts", "id i64, slug text").status, OTHER, "one that does not fit")
  const add = (x: Row): { status: number; id: bigint } => { const { status, r } = ask(s, OP.insert, w => { w.u32(t); fields(w, x) }); return { status, id: status === OK ? r.i64() : 0n } }
  const get = (id: number | bigint): Row | number => { const { status, r } = ask(s, OP.get, w => w.u32(t).i64(id)); return status === OK ? row(r) : status }
  is(add({ slug: "a" }), { status: OK, id: 1n }, "insert"); is(get(1), { id: 1n, slug: "a", views: 0, yes: true, note: null }, "get")
  is(add({ slug: "a" }).status, EXISTS, "unique"); is(get(2), NOT_FOUND, "nothing of it"); is(add({ slug: null }).status, BAD, "null"); is(add({ id: 7n, slug: "\uFEFFb", note: new Uint8Array([0, 255]) }).id, 7n, "with an id")
  is((get(7) as Row).slug, "\uFEFFb", "as it was")
  is(ask(s, OP.insert, w => { w.u32(t); fields(w, { slug: "x" }); w.u8(0) }).status, BAD, "something behind the row"); is(ask(s, OP.count, w => w.u32(t)).r.i64(), 2n, "it was not inserted")
  is(ask(s, OP.insert, w => w.u32(t).u16(1).u16(9).value("i32", 1)).status, BAD, "no such field"); is(ask(s, OP.insert, w => w.u32(t).u16(1).u16(1).value("i32", 1)).status, BAD, "another kind"); is(ask(s, OP.insert, w => w.u32(t).u16(1).u16(1).u8(4).u32(4000000000)).status, BAD, "a length of nothing")
  is(ask(s, OP.insert, w => w.u32(77).u16(0)).status, OTHER, "no such table"); is(ask(s, OP.get, w => w.u32(77).i64(1)).status, OTHER, "nor here")
  is(ask(s, OP.update, w => { w.u32(t).i64(1); fields(w, { views: 5 }) }).status, OK, "update"); is((get(1) as Row).views, 5, "updated"); is(ask(s, OP.update, w => { w.u32(t).i64(3); fields(w, { views: 5 }) }).status, NOT_FOUND, "no such row")
  is(ask(s, OP.insert, w => w.u32(t).u16(2).u16(9).value("i32", 1).u16(1).value("text", "y")).status, BAD, "a wrong field before a right one")
  { // A text that ends behind the message, but before the end of what has come: the next message is not part of this one.
    const w = new Writer().start(++number, OP.insert).u32(t).u16(1).u16(1).u8(4).u32(12).raw(text("abc")).end(), n = w.n, m = w.raw(text("the next message")).bytes()
    clearAnswers(s); answer(s, m, 4, n); is(answered(s)[8], BAD, "a text that is longer than its message"); is(readInside(s), true, "nor read")
  }
  is(openTables(db), 1, "open tables")
  const long = "ü".repeat(60000)
  is(ask(s, OP.update, w => { w.u32(t).i64(7); fields(w, { note: text(long) }) }).status, OK, "a long one"); is(new TextDecoder().decode((get(7) as any).note), long, "comes back")
  is(query(s, t, "views desc, slug", [["i32", 0]], false, 10).rows.map(r => r.id), [7n], "query"); is(query(s, t, "views", [], false, 10).status, BAD, "no such index"); is(query(s, t, "slug", [], false, 0).status, BAD, "no rows at most")
  // Conditions and changes as one.
  const tx = (conditions: Build[], changes: [number, Build][]): { status: number; r: any } => ask(s, OP.transaction, w => { w.u16(conditions.length).u16(changes.length); for (const c of conditions) c(w); for (const [what, c] of changes) { w.u8(what); c(w) } })
  const still = (id: number, x: Row): Build => w => { w.u32(t).i64(id).u8(1); fields(w, x) }, gone = (id: number): Build => w => w.u32(t).i64(id).u8(0)
  const change = (id: number, x: Row): [number, Build] => [OP.update, w => { w.u32(t).i64(id); fields(w, x) }]
  is(tx([still(1, { views: 5, slug: "a", note: null }), gone(9)], [change(1, { views: 6 }), change(7, { views: 1 })]).status, OK, "a transaction"); is([(get(1) as Row).views, (get(7) as Row).views], [6, 1], "both")
  let x = tx([gone(9), still(1, { views: 5 })], [change(1, { views: 9 })]); is([x.status, x.r.u16()], [NOT_FOUND, 1], "the second condition"); is((get(1) as Row).views, 6, "nothing changed")
  x = tx([gone(1)], []); is([x.status, x.r.u16()], [EXISTS, 0], "it is there")
  x = tx([], [change(1, { views: 8 }), [OP.insert, w => { w.u32(t); fields(w, { slug: "a" }) }]]); is([x.status, x.r.u16(), x.r.left], [EXISTS, 1, 0], "the second change"); is((get(1) as Row).views, 6, "the first one is taken back")
  x = tx([], [[OP.insert, w => { w.u32(t); fields(w, { slug: "new" }) }], [OP.insert, w => { w.u32(t); fields(w, { slug: "a" }) }]]); is([x.status, x.r.u16(), x.r.left], [EXISTS, 1, 0], "no id of a row that is not there")
  is(tx([still(50, {})], []).status, NOT_FOUND, "a row that must be there, whatever it has")
  is(ask(s, OP.transaction, w => { w.u16(0).u16(1).u8(OP.update).u32(t).i64(1); fields(w, { views: 8 }); w.u8(0) }).status, BAD, "something behind a transaction"); is((get(1) as Row).views, 6, "it was not made")
  x = tx([], [change(1, { views: 8 }), [OP.get, w => w.u32(t).i64(1)]]); is(x.status, BAD, "no reading inside"); is((get(1) as Row).views, 6, "nor what was before it")
  x = tx([still(7, { note: text(long) })], [[OP.insert, w => { w.u32(t); fields(w, { slug: "c" }) }], [OP.insert, w => { w.u32(t); fields(w, { slug: "d" }) }]]); is([x.status, x.r.i64(), x.r.i64()], [OK, 8n, 9n], "the ids")
  // Another description: the old number is no longer good, and nothing is mixed up.
  const next = open(s, "posts", "id i64, slug text, more i32 = 3, views i32 = 0, yes bool = true, note bytes null; unique slug"); is(next.status, OK, "a new field"); is(next.t !== t, true, "another number"); is(get(1), OTHER, "the old one"); while (tidyService(s, 5)) ;
  is(ask(s, OP.get, w => w.u32(next.t).i64(1)).status, OK, "the new one")
  // Whoever reads a row waits for the changes of this row, and not for those of its neighbours; but what is not there may be so only since just now.
  is(L.emperor_commit(db), OK, "commit"); const waits = (what: number, build: Build): boolean => { startSeeing(engineOf(db), 0n); ask(s, what, build); return seenSeq(engineOf(db)) > durableSeq(engineOf(db)) }, put2 = (id: number, x: Row): number => ask(s, OP.update, w => { w.u32(next.t).i64(id).u16(1).u16(3).value("i32", x.views) }).status
  is(put2(1, { views: 77 }), OK, "a change that is not safe yet"); const row1: Build = w => w.u32(next.t).i64(1), row7: Build = w => w.u32(next.t).i64(7), slug = (v: string): Build => w => w.u32(next.t).short("slug").u8(1).value("text", v).u8(0).u32(1).short("")
  is([waits(OP.get, row1), waits(OP.get, row7), waits(OP.get, w => w.u32(next.t).i64(3)), waits(OP.query, slug("a")), waits(OP.query, slug("\uFEFFb")), waits(OP.query, w => w.u32(next.t).short("").u8(0).u8(0).u32(9).short(""))], [true, false, true, true, false, true], "who waits")
  is(waits(OP.find, w => w.u32(next.t).u8(1).short("").u32(1).u16(0).u8(0).u32(1).u32(0).u16(3).u8(1).value("i32", 77)), true, "filtered count waits for the change")
  is(L.emperor_commit(db), OK, "commit"); is(waits(OP.get, row1), false, "nobody afterwards")
  // Adding to numbers.
  const plus = (id: number, kind: string, f: number, v: unknown): number => ask(s, OP.add, w => w.u32(next.t).i64(id).u16(1).u16(f).value(kind, v)).status, views = (): number => { const { r } = ask(s, OP.get, row1); r.value("i64"); r.value("text"); r.value("i32"); return r.value("i32") }
  is([plus(1, "i32", 3, 5), plus(1, "i32", 3, -2), views()], [OK, OK, 80], "added"); is([plus(1, "i32", 3, 2147483600), plus(3, "i32", 3, 1), plus(1, "text", 1, "x"), plus(1, "i64", 3, 1n), plus(1, "i64", 0, 1n), plus(1, "i32", 9, 1), views()], [8, NOT_FOUND, BAD, BAD, BAD, BAD, 80], "what cannot be added")
  const nums = open(s, "nums", "id i64, n i64, m i64 null, k i32 = 0").t, most = 9223372036854775807n; is(ask(s, OP.insert, w => w.u32(nums).u16(2).u16(0).value("i64", 1n).u16(1).value("i64", most - 1n)).status, OK, "a large number")
  const more = (...fields: [number, string, unknown][]): number => ask(s, OP.add, w => { w.u32(nums).i64(1).u16(fields.length); for (const [f, kind, v] of fields) w.u16(f).value(kind, v) }).status, stored = (): unknown[] => { const { r } = ask(s, OP.get, w => w.u32(nums).i64(1)); return ["i64", "i64", "i64", "i32"].map(k => r.value(k)) }
  is([more([1, "i64", 1n]), more([1, "i64", 1n]), more([2, "i64", 1n]), more([3, "i64", 1n]), more([1, "i32", 1]), more([3, "i32", 1], [3, "i32", 1]), stored()], [OK, 8, BAD, BAD, BAD, BAD, [1n, most, null, 0]], "the largest number, null, another kind, one field twice")
  is([more([1, "i64", -most], [3, "i32", -4]), more([1, "i64", -most]), more([1, "i64", -2n]), stored()], [OK, OK, 8, [1n, -most, null, -4]], "the smallest number")
  // Keys and values.
  const bucket = ask(s, OP.bucket, w => w.short("b")).r.u32(), put = (k: string, v: string): number => ask(s, OP.put, w => w.u32(bucket).short(k).long(v)).status
  for (let i = 0; i < 25; i++) is(put("k" + String(i).padStart(2, "0"), "v" + i), OK, "put")
  is(ask(s, OP.value, w => w.u32(bucket).short("k07")).r.raw(2), text("v7"), "value"); is(ask(s, OP.value, w => w.u32(bucket).short("x")).status, NOT_FOUND, "none"); is(ask(s, OP.value, w => w.u32(500).short("x")).status, BAD, "no such bucket"); is(ask(s, OP.value, w => w.u32(t + 1000).short("x")).status, BAD, "nor this")
  is(ask(s, OP.remove, w => w.u32(bucket).short("k07")).status, OK, "remove"); is(ask(s, OP.remove, w => w.u32(bucket).short("k07")).status, NOT_FOUND, "removed"); is(put("", "x"), BAD, "no key"); is(put("big", "x".repeat(200000)), OK, "a long value"); is(ask(s, OP.value, w => w.u32(bucket).short("big")).r.left, 200000, "all of it")
  const keys: string[] = []; let from = "", behind = 0
  for (;;) { const { status, r } = ask(s, OP.scan, w => w.u32(bucket).short(from).u8(behind).u32(7)); is(status, OK, "scan"); for (let n = r.u32(); n > 0; n--) { from = r.text(r.short()); keys.push(from); r.long() } behind = 1; if (r.u8() === 0) break }
  is(keys, ["big", ...Array.from({ length: 25 }, (_, i) => "k" + String(i).padStart(2, "0")).filter(k => k !== "k07")], "all keys, once")
  // A client goes on with a query after the server was started again.
  const about = "id i64, slug text, more i32 = 3, views i32 = 0, yes bool = true, note bytes null; unique slug", ids = (r: any): bigint[] => Array.from({ length: r.u32() }, () => { const id = r.value("i64"); r.value("text"); r.value("i32"); r.value("i32"); r.value("bool"); r.value("bytes"); return id })
  const some = (s: Service, t: number, most: number, more: Uint8Array): { got: bigint[]; more: Uint8Array } => { const { r } = ask(s, OP.query, w => w.u32(t).short("").u8(0).u8(0).u32(most).short(more)); return { got: ids(r), more: r.short() } }
  const one = some(s, next.t, 2, new Uint8Array(0)), keep = one.more.slice()
  freeService(s); is(wholeProblem(engineOf(db)), "", "the database"); is(L.emperor_close(db), OK, "close")
  const again = L.emperor_open(folder, 1, 0), s2 = newService(again), t2 = open(s2, "posts", about).t
  is([one.got, some(s2, t2, 9, keep).got], [[1n, 7n], [8n, 9n]], "the rest of the rows, from another start")
  freeService(s2); is(L.emperor_close(again), OK, "close again")
}
for (let seed = first; seed < first + seeds; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1; place = "seed " + seed
  const { db, s } = fresh(seed), model = new Map<bigint, Row>(), t = open(s).t
  if (seed % 2 === 0) setWork(s, 1 + random(30))
  const some = (): Row => { const x: Row = { slug: "s" + random(60) }; if (random(2)) x.views = random(5); if (random(3) === 0) x.yes = random(2) === 0; if (random(4) === 0) x.note = random(2) ? null : new Uint8Array(random(6000)).fill(random(256)); return x }
  const taken = (x: Row, not: bigint): boolean => [...model].some(([id, r]) => id !== not && r.slug === x.slug)
  const start = (x: Row, id: bigint): Row => ({ id, slug: "", views: 0, yes: true, note: null, ...x })
  const after = (a: Row, b: Row): number => (b.views as number) - (a.views as number) || ((a.slug as string) < (b.slug as string) ? -1 : 1)
  for (let round = 0; round < 300; round++) {
    const what = random(10), id = BigInt(1 + random(70))
    if (what < 3) {
      const x = some(), highest = [...model.keys()].reduce((a, b) => a > b ? a : b, 0n), { status, r } = ask(s, OP.insert, w => { w.u32(t); fields(w, x) })
      if (taken(x, 0n)) is(status, EXISTS, "insert"); else { is(status, OK, "insert"); is(r.i64(), highest + 1n, "id"); model.set(highest + 1n, start(x, highest + 1n)) }
    } else if (what < 5) {
      const x = some(), had = model.get(id), { status } = ask(s, OP.update, w => { w.u32(t).i64(id); fields(w, x) })
      if (had === undefined) is(status, NOT_FOUND, "update"); else if (taken(x, id)) is(status, EXISTS, "update"); else { is(status, OK, "update"); model.set(id, { ...had, ...x }) }
    } else if (what === 5) { is(ask(s, OP.delete, w => w.u32(t).i64(id)).status, model.delete(id) ? OK : NOT_FOUND, "delete") }
    else if (what === 6) { const { status, r } = ask(s, OP.get, w => w.u32(t).i64(id)), had = model.get(id); is(status === OK ? row(r) : null, had ?? null, "get") }
    else if (what === 7) {
      const views = random(6), from = random(2) === 0, want = [...model.values()].filter(r => from ? (r.views as number) <= views : r.views === views).sort(after)
      is(all(s, t, "views desc, slug", [["i32", views]], from, 1 + random(8)), want, "query")
    } else if (what === 8) {
      // Two changes as one, if a row still is what the client believes.
      const had = model.get(id), believed = had !== undefined && random(3) ? { slug: had.slug, note: had.note } : { slug: "s" + random(60) }, a = { views: random(5) }, b = some()
      const { status } = ask(s, OP.transaction, w => { w.u16(1).u16(2).u32(t).i64(id).u8(1); fields(w, believed); w.u8(OP.update).u32(t).i64(id); fields(w, a); w.u8(OP.insert).u32(t); fields(w, b) })
      const holds = had !== undefined && Object.entries(believed).every(([k, v]) => show(had[k]) === show(v))
      if (!holds) is(status, NOT_FOUND, "it no longer holds"); else if (taken(b, 0n)) is(status, EXISTS, "the second one"); else {
        is(status, OK, "a transaction"); const next = [...model.keys()].reduce((x, y) => x > y ? x : y, 0n) + 1n; model.set(id, { ...had, ...a }); model.set(next, start(b, next))
      }
    } else { // bytes that nobody checked: a right message with some of them changed, or cut off
      const w = new Writer().start(++number, 1 + random(14)); w.u32(random(3) ? t : random(9)); if (random(2)) w.i64(id); if (random(2)) fields(w, some())
      const m = w.end().bytes(), n = 9 + random(m.length - 8)
      for (let k = random(4); k > 0; k--) m[9 + random(Math.max(1, m.length - 9))] = random(256)
      // What it did is not known, so the table is read again.
      clearAnswers(s); answer(s, m, 4, Math.min(n, m.length)); is(answerSize(s) > 8, true, "an answer to anything")
      const now = query(s, t, "", [], false, 100000)
      if (now.status !== OK) { is(now.status, OTHER, "only another description closes the table"); break }
      model.clear(); for (const r of now.rows) model.set(r.id as bigint, r)
    }
  }
  if (newestTable(s) === t) is(all(s, t, "", [], false, 9), [...model.values()].sort((a, b) => (a.id as bigint) < (b.id as bigint) ? -1 : 1), "all rows")
  freeService(s); is(wholeProblem(engineOf(db)), "", "the database"); is(L.emperor_close(db), OK, "close")
}
if (seeds >= 20 && pauses < 100) { failed++; console.log("FAILED: too few queries in steps") }
console.log(`answer: ${checks} checks, ${failed} failed, ${pauses} queries in steps`)
process.exit(failed === 0 ? 0 : 1)
