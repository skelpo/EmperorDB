// js/test.mjs <empty folder>: the interface for JavaScript in Node.js, Bun and Deno.
import { EmperorError, open } from "./emperordb.mjs"
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs"

const folder = (globalThis.Deno?.args ?? process.argv.slice(2))[0], decoder = new TextDecoder()
let checks = 0, failed = 0
const show = v => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x + "n" : x instanceof Uint8Array ? [...x] : x)
function same(got, want, what) { checks++; if (show(got) !== show(want)) { failed++; console.log(`FAILED ${what}: ${show(got)}, not ${show(want)}`) } }
function fails(work, want, what) {
  checks++
  try { work() } catch (e) { if (want instanceof RegExp ? want.test(e.message) : e instanceof EmperorError && e.status === want) return; failed++; console.log(`FAILED ${what}: ${e}`); return }
  failed++; console.log(`FAILED ${what}: no exception`)
}

fails(() => open(folder + "/none", { create: false }), 1, "no database")
let db = open(folder + "/db", { memory: 32 })
fails(() => open(folder + "/db"), 9, "a second open")

// Buckets
const b = db.bucket("things")
b.put("ä", "ö€𝄞")
b.put(new Uint8Array([0, 255]), new Uint8Array([1, 0, 2]))
b.put("empty", "")
same([b.getText("ä"), b.get(new Uint8Array([0, 255])), b.get("empty"), b.getText("empty"), b.get("none"), b.getText("none")], ["ö€𝄞", new Uint8Array([1, 0, 2]), new Uint8Array(0), "", null, null], "values")
const big = "x".repeat(262144), kept = b.get("ä")
b.put("big", big)
same([b.getText("big") === big, decoder.decode(kept)], [true, "ö€𝄞"], "a long value, and one from before stays")
fails(() => b.put("", "x"), 2, "an empty key")
same([b.delete("big"), b.delete("big"), b.get("big")], [true, false, null], "delete")
same([...b.entries()].map(([k]) => [...k]), [[0, 255], [101, 109, 112, 116, 121], [195, 164]], "the order of the keys")
same([...b.entries("f")].map(([k, v]) => [decoder.decode(k), decoder.decode(v)]), [["ä", "ö€𝄞"]], "from a key on")
for (const _ of b.entries()) break
same(db.bucket("things").getText("ä"), "ö€𝄞", "the same bucket again")

// Tables: every kind, its limits, null, values by themselves
const TEXT = "id i64, name text, ok bool = true, small i32 = -5, large i64 null, raw bytes null, word text = 'it''s, null; here'; unique name; index small desc, name; index ok"
let t = db.table("all", TEXT)
const first = t.insert({ name: "a" })
same([first, t.get(first)], [1n, { id: 1n, name: "a", ok: true, small: -5, large: null, raw: null, word: "it's, null; here" }], "values by themselves")
{ // every row is an object of its own, and null where the database has nothing, whatever the program did with the rows before
  const some = db.table("alone", "id i64, name text, n i32 null; index n"); some.insert({ name: "a", n: 1 }); some.insert({ name: "b" }); some.insert({ name: "c", n: 3 })
  const want = [{ id: 1n, name: "a", n: 1 }, { id: 2n, name: "b", n: null }, { id: 3n, name: "c", n: 3 }]
  for (let i = 0; i < 2; i++) {
    const rows = some.find(), one = some.get(1), two = some.get(2), part = some.find({ fields: ["n"] })
    same([rows, one, two, part], [want, want[0], want[1], [{ n: 1 }, { n: null }, { n: 3 }]], "rows of their own")
    for (const r of [...rows, one, two, ...part]) { r.n = 99; r.more = 1; delete r.name }
  }
}
const full = { id: -9223372036854775808n, name: "", ok: false, small: -2147483648, large: 9223372036854775807n, raw: new Uint8Array([0, 1, 255]), word: "𝄞" }
same([t.insert(full), t.get(full.id)], [full.id, full], "the limits of every kind")
fails(() => t.insert({ name: "a" }), 7, "a value of a unique index twice")
fails(() => t.insert({ ok: true }), 2, "a field without a value")
{ const n = db.table("numbers", "id i64, v i32"), a = n.insert({ v: 1 }), b = n.insert({ v: 2 }), c = n.insert({ v: 3 }); n.delete(b); const d = n.insert({ v: 4 }); n.delete(d); same([a, b, c, d, n.insert({ v: 5 })], [1n, 2n, 3n, 4n, 4n], "only the number of the newest row is used again") }
fails(() => t.insert({ name: "x", nmae: 1 }), /no field nmae/, "a field that is not there")
for (const [field, value] of [["ok", 1], ["small", 1.5], ["small", 2 ** 31], ["small", "1"], ["large", 2 ** 63], ["large", 2n ** 63n], ["large", 0.5], ["name", 5], ["raw", [1]], ["small", NaN]]) fails(() => t.insert({ name: "x", [field]: value }), new RegExp(field + " is "), `${field} = ${value}`)
fails(() => t.insert({ name: null }), 2, "null where it may not be")
fails(() => t.insert({ ok: true }), /insert, no value for name: wrong use/, "which field has no value")
same([t.rows, t.get(99), t.update(99, { ok: false }), t.delete(99)], [2, null, false, false], "a row that is not there")
same([t.update(1, { large: 7, raw: new Uint8Array(0) }), t.get(1)], [true, { id: 1n, name: "a", ok: true, small: -5, large: 7n, raw: new Uint8Array(0), word: "it's, null; here" }], "only some fields")
same([t.update(1, { large: null }), t.get(1n).large], [true, null], "to null")

// Queries
for (let i = 0; i < 20; i++) t.insert({ name: "n" + String(i).padStart(2, "0"), small: i % 3, ok: i % 2 === 0 })
const names = q => [...q].map(r => r.name)
same(names(t.where("small desc, name", [2])), ["n02", "n05", "n08", "n11", "n14", "n17"], "the first field")
same(names(t.where("small desc, name", [2], { from: "n11" })), ["n11", "n14", "n17"], "from a value on")
same(names(t.where("small desc, name", [], { from: 0 })).slice(0, 2), ["n00", "n03"], "from in the first field")
same([t.first("name", ["n07"]).small, t.first("name", ["none"]), t.first("small desc, name").name], [1, null, "n02"], "first")
same([...t.where("ok", [false])].length, 11, "by a bool")
same(names(t.where("", [], { from: 20 })), ["n18", "n19"], "by id")
fails(() => t.first("small"), 2, "an index that is not there")
fails(() => t.first("name", ["a", "b"]), 2, "more values than fields")
let seen = 0
for (const row of t.where("small desc, name", [1])) { for (const other of t.where("name")) if (other.id === row.id) seen++; t.delete(row.id) }
same([seen, t.first("small desc, name", [1])], [7, null], "queries in a query, and rows that go meanwhile")

// Transactions
fails(() => db.transaction(() => { t.insert({ name: "gone" }); throw new Error("no") }), /^no$/, "an exception")
same([t.first("name", ["gone"]), db.transaction(() => t.insert({ name: "stays" })) > 0n], [null, true], "none or all")
fails(() => db.transaction(async () => { t.insert({ name: "early" }) }), /must not be async/, "a function that waits")
same(t.first("name", ["early"]), null, "nothing of that either")
fails(() => db.transaction(() => db.transaction(() => {})), 2, "one in another")
fails(() => db.transaction(() => db.transaction(() => {})), /a transaction in another/, "and why")
fails(() => db.transaction(() => { for (let i = 0; i < 900; i++) b.put("k" + i, big.slice(0, 100000)) }), 8, "a transaction too large for the memory")
same([b.get("k0"), t.first("name", ["stays"]).name], [null, "stays"], "nothing of it")
db.transaction(() => { for (let i = 0; i < 100; i++) b.put("k" + i, big.slice(0, 100000 + i)) })
same([b.get("k0").length, b.get("k99").length], [100000, 100099], "10 MB in one"); b.put("huge", "y".repeat(5000000)); same(b.getText("huge").length, 5000000, "a value of 5 MB")
fails(() => b.put("huge", new Uint8Array(16777217)), 8, "one of more than 16 MB"); for (let i = 0; i < 100; i++) b.delete("k" + i); b.delete("huge")

// Saving while the program goes on
{
  let turns = 0, on = true
  const turn = () => { turns++; if (on) setImmediate(turn) } // not a timer: a fast disk leaves no time for those
  turn(); await db.saved()
  const order = []
  for (let round = 0; round < 20; round++) {
    const all = Array.from({ length: 50 }, async (_, i) => { b.put("s" + i, "r" + round); await db.saved(); order.push(i); return b.getText("s" + i) })
    same((await Promise.all(all)).every(v => v === "r" + round), true, "each has its change")
  }
  on = false; same([turns >= 20, order.length], [true, 1000], "other work went on")
  b.put("last", "1"); const first = db.saved(); b.put("last", "2"); db.commit(); await first; await db.saved()
  db.transaction(() => { b.put("last", "3"); db.saved() }); await db.saved(); same(b.getText("last"), "3", "asked in a transaction")
  const other = open(folder + "-saved"), o = other.bucket("o"); o.put("x", "1"); const pending = other.saved(); o.put("y", "2"); const next = other.saved(); other.close(); await pending; await next
  let gone = null; try { await other.saved() } catch (error) { gone = error }; same(/closed/.test(gone?.message), true, "closed")
  const again = open(folder + "-saved"); same([again.bucket("o").getText("x"), again.bucket("o").getText("y")], ["1", "2"], "all saved by close"); again.close()
}

// Another description, a mistake in one, a backup, closing
fails(() => db.table("all", TEXT), 9, "the same table twice")
t.close()
fails(() => t.get(1), /closed/, "a closed table")
fails(() => db.table("all", "id i64, name txet"), /at "txet"/, "a mistake in the description")
fails(() => db.table("all", "id i64, name i32"), 10, "a table that does not fit")
t = db.table("all", "id i64, title text was name, small i32 = -5, large i64 null, raw bytes null, word text = 'x', lang text = 'en'; unique title; index lang, title; drop ok")
while (t.tidy(3));
same([t.first("title", ["stays"]), t.first("lang, title", ["en"]).title], [{ id: 21n, title: "stays", small: -5, large: null, raw: null, word: "it's, null; here", lang: "en" }, ""], "fields that changed")
db.commit()
db.backup(folder + "/copy")
fails(() => db.backup(folder + "/copy"), 7, "a backup over another")
db.close()
db.close()
fails(() => db.commit(), /closed/, "a closed database")
fails(() => b.get("ä"), /closed/, "its bucket")
fails(() => t.get(1), /closed/, "its table")
db = open(folder + "/copy", { readOnly: true })
const other = open(folder + "/copy", { readOnly: true })
same([db.bucket("things").getText("ä"), other.bucket("things").getText("ä")], ["ö€𝄞", "ö€𝄞"], "two that read")
fails(() => db.bucket("things").put("a", "b"), 12, "a change")
db.close()
other.close()

// Ids and values: a number that JavaScript has rounded, or one of another kind, never stands for a row
db = open(folder + "/ids"); t = db.table("ids", "id i64, slug text, n i32 null, big i64 null, raw bytes null, ok bool null; unique slug; index n; index big; index ok; index raw")
const last = 9007199254740992n
for (const id of [0n, 1n, last, last + 1n, -last - 1n]) t.insert({ id, slug: "s" + id, n: 1, big: id, ok: true })
for (const id of [Number("9007199254740993"), -(2 ** 53) - 2, 1.5, NaN, Infinity, 2n ** 64n + 1n, -(2n ** 63n) - 1n, "1", true, null, undefined, [1], ""]) {
  for (const [what, work] of [["get", () => t.get(id)], ["update", () => t.update(id, { n: 2 })], ["delete", () => t.delete(id)]]) fails(work, /id is i64, and/, `${what} ${typeof id} ${String(id)}`)
  if (id === null) continue
  fails(() => t.first("", [id]), /id is i64, and/, `where id is ${String(id)}`)
  fails(() => t.first("big", [], { from: id === undefined ? "x" : id }), /big is i64, and/, `from big ${String(id)}`)
}
same([t.rows, [...t.where("n", [2])].length], [5, 0], "all are still there")
for (const n of [1.5, 2 ** 32 + 1, 1n, "1", undefined, true]) fails(() => t.first("n", [n]), /n is i32, and/, `where n is ${typeof n} ${n}`)
for (const ok of [1, "true", undefined]) fails(() => t.first("ok", [ok]), /ok is bool, and/, `where ok is ${ok}`)
fails(() => t.first("slug", [5]), /slug is text, and/, "where slug is 5")
same([t.get(last + 1n).slug, t.get(Number.MAX_SAFE_INTEGER), t.first("", [last]).id, t.first("big", [1]).id, t.first("n", [null]), t.first("slug", ["s1"]).id], ["s" + (last + 1n), null, last, 1n, null, 1n], "what is right")
same([t.delete(last + 1n), t.get(last)?.id, t.get(last + 1n)], [true, last, null], "the row that was meant")
const keys = db.bucket("k")
for (const no of [5, null, undefined, {}, ["a"], 1n]) { fails(() => keys.put(no, "x"), /text or bytes/, `a key ${no}`); fails(() => keys.put("x", no), /text or bytes/, `a value ${no}`); fails(() => keys.get(no), /text or bytes/, `get ${no}`); fails(() => keys.delete(no), /text or bytes/, `delete ${no}`) }

// Texts come back as they are
for (const slug of ["a", "\uFEFFa", "\uFEFF\uFEFFa", "\uFEFF", "a\uFEFF", "\0a", "\uFFFE"]) { const id = t.insert({ slug }); same([t.get(id).slug, t.first("slug", [slug]).id], [slug, id], "a text with " + JSON.stringify(slug)); keys.put(slug, slug); same(keys.getText(slug), slug, "and in a bucket") }
same(keys.get("a"), new Uint8Array([97]), "each key has its own")
const wrong = new Uint8Array([97, 255, 98])
fails(() => t.insert({ slug: wrong }), /slug is text, and/, "bytes that are no text")
same(t.get(t.insert({ slug: new Uint8Array([195, 164]), raw: wrong })), { id: t.first("slug", ["ä"]).id, slug: "ä", n: null, big: null, raw: wrong, ok: null }, "bytes that are one, and bytes")
keys.put("wrong", wrong); same(keys.get("wrong"), wrong, "as bytes"); fails(() => keys.getText("wrong"), /not text in UTF-8/, "as text")
t.close(); t = db.table("ids", "id i64, slug bytes, n i32 null, big i64 null, raw text null, ok bool null; unique slug; index n; index big; index ok; index raw")
const odd = t.insert({ slug: wrong }); t.close()
t = db.table("ids", "id i64, slug text, n i32 null, big i64 null, raw bytes null, ok bool null; unique slug; index n; index big; index ok; index raw")
fails(() => t.get(odd), /slug .*not text in UTF-8/, "a text that is none is not changed silently"); fails(() => t.find(), /slug of row \d+ is not text in UTF-8/, "nor among many"); fails(() => t.find({ fields: ["slug"] }), /slug is not text in UTF-8/, "nor alone")

// A transaction that waits: nothing that its function does later gets in
const wait = () => new Promise(done => setTimeout(done, 5))
let began = false
fails(() => db.transaction(async () => { began = true; keys.put("early", "1"); await 0; keys.put("late", "1") }), /must not be async/, "an async function")
same(began, false, "it is not even called")
fails(() => db.transaction(function* () { keys.put("early", "1") }), /must not be async/, "nor one with yield")
const errors = [], later = async () => { keys.put("early", "1"); await 0; for (const work of [() => keys.put("late", "1"), () => keys.delete("a"), () => t.insert({ slug: "late" }), () => t.update(1, { n: 9 }), () => t.delete(1), () => t.tidy(), () => db.table("late", "id i64"), () => db.bucket("late"), () => db.transaction(() => 1)]) try { work(); errors.push("none") } catch (e) { errors.push(/still running/.test(e.message)) } throw new Error("its end") }
fails(() => db.transaction(() => later()), /must not be async/, "a function that gives a promise")
fails(() => keys.put("meanwhile", "1"), /still running/, "a change while it runs"); same([keys.getText("a"), t.get(1).n], ["a", 1], "reading goes on"); db.commit()
await wait()
same(errors, Array(9).fill(true), "all of its later changes"); same([keys.get("early"), keys.get("late"), t.first("slug", ["late"]), t.get(1).n], [null, null, null, 1], "nothing of it is there")
keys.put("after", "1"); same([keys.getText("after"), db.transaction(() => { keys.put("again", "1"); return 5 })], ["1", 5], "when it has ended, changes are possible again")
db.close()

// Damage is an error, not a value that is not there, and nothing is made over it
const flip = (path, ...places) => { const f = readFileSync(path); for (const at of places) f[at] ^= 1; writeFileSync(path, f) }, PAGE = 16384
db = open(folder + "/hurt"); const h = db.bucket("b"); for (let i = 0; i < 3000; i++) h.put("k" + i, "x".repeat(200)); h.put("long", big); db.commit(); db.backup(folder + "/whole"); db.close()
for (const at of [0, 40, 100, 9000]) {
  flip(folder + "/whole/pages", at); const size = statSync(folder + "/whole/pages").size
  for (const how of [{}, { create: false }, { readOnly: true }]) fails(() => open(folder + "/whole", how), 4, `a copy with damage at ${at}`)
  same(statSync(folder + "/whole/pages").size, size, "its size"); flip(folder + "/whole/pages", at)
}
db = open(folder + "/whole", { readOnly: true }); same(db.bucket("b").getText("k7"), "x".repeat(200), "without the damage it is all there"); db.close()
const pages = statSync(folder + "/whole/pages").size / PAGE; let refused = 0
for (let p = 1; p < pages; p++) {
  flip(folder + "/whole/pages", p * PAGE + 8000)
  try {
    db = open(folder + "/whole", { readOnly: true }); const hurt = db.bucket("b"), all = []
    for (const key of ["k0", "k7", "k1500", "k2999", "long"]) all.push(hurt.get(key)?.length ?? null)
    if (show(all) !== show([200, 200, 200, 200, 262144])) same(all, "no null", "a damaged page " + p)
    let n = 0; for (const [,] of hurt.entries()) n++; same(n, 3001, "every key")
  } catch (e) { if (e.status === 4) refused++; else throw e }
  try { db.close() } catch (e) { if (e.status !== 4) throw e }
  flip(folder + "/whole/pages", p * PAGE + 8000)
}
same(refused > pages / 2, true, `${refused} of ${pages} damaged pages were noticed`)
rmSync(folder + "/whole/pages"); fails(() => open(folder + "/whole"), 4, "the pages are gone"); fails(() => open(folder + "/hurt/pages"), 3, "a file is no folder")
console.log(`js: ${checks} checks, ${failed} failed`)
if (failed > 0) throw new Error("failed")
