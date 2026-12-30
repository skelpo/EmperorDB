// js/test.mjs <empty folder>: the interface for JavaScript in Node.js, Bun and Deno.
import { EmperorError, open } from "./emperordb.mjs"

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
fails(() => b.put("big", big + "x"), 8, "a value too long")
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
const full = { id: -9223372036854775808n, name: "", ok: false, small: -2147483648, large: 9223372036854775807n, raw: new Uint8Array([0, 1, 255]), word: "𝄞" }
same([t.insert(full), t.get(full.id)], [full.id, full], "the limits of every kind")
fails(() => t.insert({ name: "a" }), 7, "a value of a unique index twice")
fails(() => t.insert({ ok: true }), 2, "a field without a value")
fails(() => t.insert({ name: "x", nmae: 1 }), /no field nmae/, "a field that is not there")
for (const [field, value] of [["ok", 1], ["small", 1.5], ["small", 2 ** 31], ["small", "1"], ["large", 2 ** 63], ["large", 2n ** 63n], ["large", 0.5], ["name", 5], ["raw", [1]], ["small", NaN]]) fails(() => t.insert({ name: "x", [field]: value }), new RegExp(field + " is "), `${field} = ${value}`)
fails(() => t.insert({ name: null }), 2, "null where it may not be")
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
fails(() => db.transaction(() => { for (let i = 0; i < 9; i++) b.put("k" + i, big.slice(0, 100000)) }), 8, "a transaction too large")
same([b.get("k0"), t.first("name", ["stays"]).name], [null, "stays"], "nothing of it")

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
console.log(`js: ${checks} checks, ${failed} failed`)
if (failed > 0) throw new Error("failed")
