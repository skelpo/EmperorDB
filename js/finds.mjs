// js/finds.mjs <empty folder> [first seed] [seeds]: find, count, sum, group and related rows. Each random question is also answered
// by a plain loop over a model, once for tables with indexes and once for one without any: the index may change the time, never the answer.
import { EmperorError, open } from "./emperordb.mjs"
let checks = 0, failed = 0, place = "fixed", rng = 1
const [, , folder, first = 1, seeds = 12] = process.argv
const text = v => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x + "n" : x)
function same(got, want, what) { checks++; if (text(got) !== text(want)) { failed++; if (failed < 15) console.log(`FAILED ${place}: ${what}: ${text(got)?.slice(0, 300)}, not ${text(want)?.slice(0, 300)}`) } }
function fails(work, why, what) { checks++; try { work() } catch (e) { if (why.test(e.message)) return; failed++; console.log(`FAILED ${what}: ${e.message}`); return } failed++; console.log(`FAILED ${what}: no exception`) }
const random = n => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }, pick = list => list[random(list.length)]

// A small shop
const db = open(folder)
const customers = db.table("customers", "id i64, email text, name text null, since i64; unique email")
const orders = db.table("orders", "id i64, customerId i64 null, status text, total i64, items i32, paid bool, createdAt i64; index customerId; index status, createdAt desc; index createdAt desc")
const lines = db.table("lines", "id i64, orderId i64, product text, cents i64 null; index orderId")
db.transaction(() => {
  customers.insert({ email: "anna@x.org", name: "Anna Ö", since: 5n }); customers.insert({ email: "bob@x.org", since: 6n })
  const day = 86400000n
  for (const [customerId, status, total, items, paid, at] of [[1n, "open", 500n, 1, false, 10n], [1n, "paid", 900n, 2, true, day + 5n], [2n, "paid", 100n, 1, true, day + 9n], [null, "sent", 100n, 3, true, 3n * day]]) orders.insert({ customerId, status, total, items, paid, createdAt: at })
  for (const [orderId, product, cents] of [[1n, "cup", 500n], [2n, "cup", 500n], [2n, "tea", 400n], [3n, "pen", null]]) lines.insert({ orderId, product, cents })
})
same(orders.find({ where: { status: "paid" }, order: "createdAt desc" }).map(o => o.id), [3n, 2n], "one status"); same(orders.how({ where: { status: "paid" }, order: "createdAt desc" }), { index: "status, createdAt desc", equal: 1, list: 0, range: false, checks: 0, sorts: false }, "by its index")
same(orders.find({ where: { status: ["open", "paid"], total: { ">=": 500 } }, order: "total desc", limit: 1 }).map(o => o.id), [2n], "a list and a range"); same(orders.find({ where: { customerId: null } }).map(o => o.id), [4n], "null"); same(orders.find({ where: { customerId: [null, 2] } }).map(o => o.id), [4n, 3n], "null or 2")
same(orders.find({ where: { status: ["paid", "open"] }, order: "createdAt desc" }).map(o => o.id), [3n, 2n, 1n], "a list before the field of the order"); same(orders.find({ where: { status: ["open", "paid"] }, order: "createdAt desc" }).map(o => o.id), [3n, 2n, 1n], "and the other way round"); same(orders.find({ where: { status: ["sent", "open", "paid"] }, order: "status" }).map(o => o.status), ["open", "paid", "paid", "sent"], "a list in another order"); same(orders.how({ where: { status: "paid" }, order: "status desc, createdAt desc" }).sorts, false, "a field with one value needs no order")
{ const long = "a".repeat(1100); same([customers.count({ where: { email: { ">": long } } }), customers.count({ where: { email: { "<=": long } } }), customers.count({ where: { email: long } }), customers.count({ where: { email: [long, "bob@x.org"] } })], [2, 0, 0, 1], "a text longer than an index can have") }
same(orders.find({ where: { status: [] } }), [], "one of none"); same(orders.count({ where: { status: [] } }), 0, "one of none"); same(orders.group("status", undefined, { where: { status: [] } }), [], "one of none"); same(orders.find({ any: [] }), [], "none of the ways"); { const twice = { any: [{ status: "paid", total: { ">": 500 } }, { status: "paid" }] }; same([orders.find(twice).length, orders.count(twice), orders.sum("total", twice), orders.group("status", { n: "count" }, twice), orders.how(twice).equal], [2, 2, 1000n, [{ status: "paid", n: 2 }], 1], "a condition in both ways") } same(orders.find({ where: { status: ["paid", "paid"] } }).length, 2, "the same twice"); same(orders.find({ where: { id: [2, 2n, 1] } }).map(o => o.id).sort(), [1n, 2n], "the same id twice")
same(customers.find({ any: [{ email: { has: "ANNA" } }, { name: { has: "ö" } }] }).length, 1, "contains"); same(customers.findOne({ where: { email: { starts: "bo" } }, fields: ["name", "email"] }), { email: "bob@x.org", name: null }, "some fields"); same(customers.findOne({ where: { email: "none" } }), null, "nobody")
same(orders.find({ where: { id: { "<=": 2 } }, order: "id", with: { customer: customers.by("customerId", { fields: ["email"] }), lines: lines.of("orderId", { order: "cents", fields: ["product"] }) }, fields: ["total"] }), [{ total: 500n, customer: { email: "anna@x.org" }, lines: [{ product: "cup" }] }, { total: 900n, customer: { email: "anna@x.org" }, lines: [{ product: "tea" }, { product: "cup" }] }], "with related rows")
same(orders.find({ where: { id: 4 }, with: { customer: customers.by("customerId"), lines: lines.of("orderId") } }).map(o => [o.customer, o.lines]), [[null, []]], "with none"); same(customers.find({ with: { orders: orders.of("customerId", { fields: ["id"], order: "id", with: { lines: lines.of("orderId", { fields: ["cents"] }) } }) }, fields: ["id"] }), [{ id: 1n, orders: [{ id: 1n, lines: [{ cents: 500n }] }, { id: 2n, lines: [{ cents: 500n }, { cents: 400n }] }] }, { id: 2n, orders: [{ id: 3n, lines: [{ cents: null }] }] }], "in each other")
{ // ids that are texts, and fields of other kinds
  const people = db.table("people", "n i64, id text, small i32 null, raw bytes null; unique id"), things = db.table("things", "n i64, person text null, small i32, raw bytes null; index person")
  for (const [id, small, raw] of [["cus_1", 5, new Uint8Array([1])], ["cus_2", null, null], ["cus_3", 5, new Uint8Array([1])]]) people.insert({ id, small, raw })
  for (const [person, small, raw] of [["cus_1", 5, null], ["cus_1", 6, new Uint8Array([1])], [null, 7, null], ["cus_9", 1, null]]) things.insert({ person, small, raw })
  same(people.find({ order: "id", fields: ["n"], with: { things: things.of("person", { key: "id", order: "n", fields: ["small"] }) } }), [{ n: 1n, things: [{ small: 5 }, { small: 6 }] }, { n: 2n, things: [] }, { n: 3n, things: [] }], "by a text of")
  same(things.find({ order: "n", fields: ["n"], with: { who: people.by("person", { key: "id", fields: ["n"] }) } }), [{ n: 1n, who: { n: 1n } }, { n: 2n, who: { n: 1n } }, { n: 3n, who: null }, { n: 4n, who: null }], "by a text")
  same(people.find({ order: "id", fields: ["id"], with: { same: things.of("small", { key: "small", fields: ["n"] }), bytes: things.of("raw", { key: "raw", fields: ["n"] }) } }), [{ id: "cus_1", same: [{ n: 1n }], bytes: [{ n: 2n }] }, { id: "cus_2", same: [], bytes: [] }, { id: "cus_3", same: [{ n: 1n }], bytes: [{ n: 2n }] }], "by numbers and bytes, two with the same")
  same(things.find({ order: "n", limit: 3, fields: ["small"], with: { who: people.by("small", { key: "n", fields: ["id"] }) } }).map(t => t.who), [null, null, null], "an i32 and an i64"); same(things.find({ where: { small: 1 }, fields: [], with: { who: people.by("small", { fields: ["id"] }) } }), [{ who: { id: "cus_1" } }], "an i32 and the id")
  fails(() => things.find({ with: { p: people.by("person", { key: "nobody" }) } }), /no field nobody/, "a key that is not there"); fails(() => people.find({ with: { t: things.of("person", { key: "nobody" }) } }), /no field nobody/, "nor there")
}
same(orders.group("createdAt", { orders: "count", revenue: "sum total", most: "max items" }, { per: 86400000, where: { paid: true } }), [{ createdAt: 86400000n, orders: 2, revenue: 1000n, most: 2 }, { createdAt: 259200000n, orders: 1, revenue: 100n, most: 3 }], "days"); same([orders.sum("total"), orders.sum("total", { where: { status: "none" } }), orders.count(), orders.count({ where: { status: "paid" }, limit: 1 })], [1600n, 0n, 4, 2], "sum and count")
same(lines.group("product", { n: "count", known: "count cents", low: "min cents", sum: "sum cents" }), [{ product: "cup", n: 2, known: 2, low: 500n, sum: 1000n }, { product: "pen", n: 1, known: 0, low: null, sum: 0n }, { product: "tea", n: 1, known: 1, low: 400n, sum: 400n }], "nulls in totals"); same(orders.group([], { paid: "max paid", n: "sum paid" }), [{ paid: true, n: 3n }], "bools")
for (const [how, why] of [[{ wher: {} }, /no `wher`/], [{ where: { nmae: 1 } }, /no field nmae/], [{ where: { status: 5 } }, /status is text/], [{ where: { status: undefined } }, /status is text/], [{ where: { total: { "=>": 5 } } }, /no =>/], [{ where: { total: {} } }, /asks nothing/], [{ where: { total: { has: "5" } } }, /only a text/], [{ where: { total: { ">": null } } }, /null can only/], [{ where: { total: { ">": [1] } } }, /a list only/], [{ where: { total: 1.5 } }, /total is i64/], [{ where: { total: 2 ** 53 } }, /must be a bigint/], [{ order: "nothing" }, /no field nothing/], [{ order: "" }, /no field/], [{ limit: -1 }, /from 0 on/], [{ skip: 1.5 }, /from 0 on/], [{ fields: ["x"] }, /no field x/], [{ any: {} }, /is a list/], [{ all: {} }, /is a list/], [{ all: [{ order: "id" }] }, /no `order`/], [{ where: [] }, /is an object/], [{ with: { status: lines.of("orderId") } }, /status already/], [{ with: { x: 5 } }, /say other\.by/], [{ where: { constructor: 1 } }, /no field constructor/], [{ where: { total: { toString: 1 } } }, /no toString/]]) fails(() => orders.find(how), why, text(how) ?? "a question")
fails(() => orders.find(null), /no question/, "null"); fails(() => orders.sum("status"), /only numbers/, "a sum of texts"); fails(() => orders.group("status", { x: "avg total" }), /is not "count"/, "avg"); fails(() => orders.group("status", { status: "count" }), /a field and a total/, "a name twice"); for (const x of ["sum total -", "sum total + total", "count total - total", "sum total - status", "sum total - nothing", "sum total - total total"]) fails(() => orders.group("status", { x }), /is not "count"|only numbers|no field/, x);
for (const how of [{ order: "status" }, { order: "y" }, { having: { status: 1 } }, { having: { y: 1 } }, { having: { x: [1, 2] } }, { having: { x: null } }, { having: { x: 1.5 } }, { having: { x: { has: "1" } } }, { having: 5 }]) fails(() => orders.group("status", { x: "count" }, how), /total|having|object|whole|integer|i64|number/, text(how)); fails(() => orders.find({ with: { l: lines.of("orderId", { where: { orderId: 1 } }) } }), /brought by/, "a condition on the field between them")
{ // the same questions again and again, with changes between them, more kinds of them than are kept, and several at the same time
  const often = db.table("often", "id i64, s text, n i32 null, big i64, ok bool, raw bytes; unique s; index n; index big, ok"), model = []
  for (let round = 0; round < 400; round++) {
    const s = "s" + round % 37, n = round % 5, big = BigInt(round % 3), ok = round % 2 === 0, raw = new Uint8Array([round % 4]), old = model.find(x => x.s === s)
    if (old === undefined) { const r = { s, n, big, ok, raw }; model.push({ id: often.insert(r), ...r }) } else if (round % 7 === 0) { often.delete(old.id); model.splice(model.indexOf(old), 1) } else { often.update(old.id, { n }); old.n = n }
    const byId = [...model].sort((a, b) => a.id < b.id ? -1 : 1), is = f => byId.filter(f)
    same(often.find({ where: { s } }), is(x => x.s === s), "by a text"); same(often.find({ where: { n }, order: "id" }), is(x => x.n === n), "by a number"); same(often.count({ where: { big, ok } }), is(x => x.big === big && x.ok === ok).length, "by two"); same(often.find({ where: { big: Number(big), n }, order: "id desc" }), is(x => x.big === big && x.n === n).reverse(), "one of them left")
    same(often.find({ where: { raw, ok }, order: "id", limit: 2 }), is(x => x.ok === ok && x.raw[0] === raw[0]).slice(0, 2), "without an index"); same(often.sum("n", { where: { ok } }), BigInt(is(x => x.ok === ok).reduce((a, x) => a + x.n, 0)), "a sum"); same(often.find({ order: "id desc", limit: 3 }), [...byId].reverse().slice(0, 3), "no condition")
    if (round % 50 === 3) { often.find({ where: { big, n } }); often.find({ where: { n, big } }); fails(() => often.find({ where: { s: 5 } }), /s is text/, "a wrong value after right ones"); fails(() => often.find({ where: { big: 1.5, n } }), /big is i64/, "and another"); fails(() => often.find({ where: { n, big: "x" } }), /big is i64/, "in what is left"); same(often.find({ where: { s } }), is(x => x.s === s), "and right again") }
  }
  const names = ["s", "n", "big", "ok", "raw"], at = model[0]; for (let i = 0; i < 260; i++) { const some = names.filter((_, k) => i >> k & 1), order = names[i % 5] + (i % 2 ? " desc" : "") + ", id" + (i % 3 ? " desc" : ""); same(often.find({ where: Object.fromEntries(some.map(k => [k, at[k]])), order }).some(r => r.id === at.id), true, "many kinds"); if (i % 9 === 0) same(often.find({ where: { s: at.s } }).length, 1, "and this one between") }
  often.close(); fails(() => often.find({ where: { s: "s1" } }), /closed/, "closed")
}
{ // rows that come many at once: more than fit, one larger than all room, and texts that are none
  const far = db.table("far", "id i64, s text, odd bytes, n i32 null"), texts = Array.from({ length: 1500 }, (_, i) => i === 700 ? "ö".repeat(90_000) : i % 7 === 0 ? "\ufeffx" + i : i % 11 === 0 ? "\ufffd" : "t" + i), whole = texts.map((s, i) => ({ id: BigInt(i + 1), s, odd: new Uint8Array([i & 255, 0xff]), n: i % 3 ? i : null }))
  db.transaction(() => { for (const { id, ...r } of whole) far.insert(r) })
  same(far.find(), whole, "all rows"); same(far.find({ order: "id desc", fields: ["s"] }), texts.map(s => ({ s })).reverse(), "only the texts"); same(far.find({ where: { id: { ">": 699 } }, limit: 3 }), whole.slice(699, 702), "a long one between"); same(far.find({ fields: [] }).length, 1500, "none of the fields")
  same(far.group("s", { n: "count", sum: "sum n" }).reduce((x, g) => [x[0] + g.n, x[1] + g.sum], [0, 0n]), [1500, whole.reduce((x, r) => x + BigInt(r.n ?? 0), 0n)], "groups with long texts")
}
const huge = db.table("huge", "id i64, v i64"); huge.insert({ v: 2n ** 63n - 1n }); same(huge.sum("v"), 2n ** 63n - 1n, "a large sum"); huge.insert({ v: 1n }); try { huge.sum("v"); same(1, 0, "too large a sum") } catch (e) { same([e instanceof EmperorError, e.status], [true, 8], "too large a sum") } same([huge.sum("id"), huge.count(), huge.find().length], [3n, 2, 2], "and then others work")
{ // a list first and one value after it, as for the pages of some products in one language: not all pages of the language are read
  const t = db.table("pages", "id i64, product i32, lang text, slug text; index product, lang; index lang, slug"); db.transaction(() => { for (let i = 0; i < 300; i++) t.insert({ product: i >> 1, lang: i % 2 ? "de" : "en", slug: "s" + i }) })
  const how = { where: { lang: "de", product: [3, 5, 5, 900] } }; same([t.find(how).map(r => r.slug), t.how(how)], [["s7", "s11"], { index: "product, lang", equal: 1, list: 3, range: false, checks: 0, sorts: false }], "a list, then a value"); same(t.find({ where: { lang: ["en", "de"], product: [3, 5] }, order: "slug desc" }).map(r => r.slug), ["s7", "s6", "s11", "s10"], "two lists")
  const many = Array.from({ length: 150 }, (_, i) => i); same(t.count({ where: { product: many, lang: ["en", "de", "fr", "es", "it", "nl", "pl"] } }), 300, "too many ways for the second list"); same(t.how({ where: { product: many, lang: ["en", "de", "fr", "es", "it", "nl", "pl"] } }), { index: "product, lang", equal: 0, list: 150, range: false, checks: 1, sorts: false }, "it is only checked")
}
{ // long texts that only differ at the end: all of a text counts, and the rows that are not wanted do not stay in memory
  const t = db.table("letters", "id i64, body text"), body = i => "x".repeat(20000) + String((i * 7) % 1500).padStart(5, "0"); db.transaction(() => { for (let i = 1; i <= 1500; i++) t.insert({ body: body(i) }) })
  same(t.find({ order: "body, id desc", limit: 3 }).map(r => r.body.slice(-5)), ["00000", "00001", "00002"], "long texts"); same(t.find({ order: "body desc", limit: 2, skip: 1 }).map(r => r.body.slice(-5)), ["01498", "01497"], "long texts, down")
}
{ // an index that is not built yet: the same answer without it, and with it afterwards
  let t = db.table("grown", "id i64, k i32"); db.transaction(() => { for (let i = 0; i < 500; i++) t.insert({ k: i % 7 }) }); t.close(); t = db.table("grown", "id i64, k i32; index k")
  const ask = () => t.find({ where: { k: 3 } }).length; same([ask(), t.count({ where: { k: 3 } }), t.how({ where: { k: 3 } }).index], [71, 71, ""], "before"); while (t.tidy(100)); same([ask(), t.count({ where: { k: 3 } }), t.how({ where: { k: 3 } }).index], [71, 71, "k"], "after")
}

const KINDS = { id: "i64", s: "text", n: "i32", at: "i64", ok: "bool", note: "text", raw: "bytes" }, FIELDS = "id i64, s text, n i32 null, at i64, ok bool, note text null, raw bytes null"
const code = v => v === null ? [0] : typeof v === "string" ? [1, ...Buffer.from(v)] : v instanceof Uint8Array ? [1, ...v] : null
const order = (a, b) => { if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1; const x = code(a); return x !== null ? Buffer.compare(Buffer.from(x), Buffer.from(code(b))) : a < b ? -1 : a > b ? 1 : 0 }
const low = v => v.toLowerCase()
function holds(v, asked) {
  if (Array.isArray(asked)) return asked.some(x => holds(v, x))
  if (asked === null || typeof asked !== "object" || asked instanceof Uint8Array) return order(v, norm(asked)) === 0 && (v === null) === (asked === null)
  return Object.entries(asked).every(([op, x]) => op === "=" ? holds(v, x) : op === "!=" ? !holds(v, x) : v !== null && (op === "has" ? low(v).includes(low(x)) : op === "starts" ? low(v).startsWith(low(x)) : (o => op === "<" ? o < 0 : op === "<=" ? o <= 0 : op === ">" ? o > 0 : o >= 0)(order(v, norm(x)))))
}
let kindNow = null
const norm = v => kindNow === "i64" && typeof v === "number" ? BigInt(v) : v
const fit = (row, where) => Object.entries(where).every(([name, asked]) => { kindNow = KINDS[name]; return holds(row[name], asked) })
const fits = (row, how) => fit(row, how.where ?? {}) && (how.any === undefined || how.any.some(w => fit(row, w))) && (how.all ?? []).every(one => fits(row, one))
const used = {}; let empty = 0, asked = 0
for (let seed = Number(first); seed < Number(first) + Number(seeds) && failed === 0; seed++) {
  rng = Math.imul(seed, 0x9e3779b1) | 1; place = "seed " + seed
  const names = ["fast" + seed, "plain" + seed], fast = db.table(names[0], FIELDS + "; index s, at desc; index n, ok; index at; unique note, id; index raw, n desc, at; index s, n, at"), plain = db.table(names[1], FIELDS), rows = []
  const word = () => pick(["", "a", "A", "ab", "aB", "b\0", "Öl", "öL", "z".repeat(600), "z".repeat(601)]), value = { id: () => BigInt(random(700)), s: () => pick(["open", "paid", "sent"]), n: () => random(6) === 0 ? null : random(9) - 4, at: () => BigInt(random(40) - 5), ok: () => random(2) === 0, note: () => random(4) === 0 ? null : word(), raw: () => random(3) === 0 ? null : new Uint8Array([random(3), 255]) }
  db.transaction(() => { for (let i = 1; i <= pick([5, 80, 600]); i++) { const row = Object.fromEntries(Object.entries(value).map(([k, make]) => [k, k === "id" ? BigInt(i) : make()])); rows.push(row); fast.insert(row); plain.insert(row) } })
  const condition = name => {
    const v = value[name], some = () => { let x = v(); while (x === null) x = v(); return x }, isText = KINDS[name] === "text"
    switch (random(isText ? 9 : 7)) {
      case 0: case 1: return v()
      case 2: return Array.from({ length: random(4) }, v)
      case 3: return { [pick(["<", "<="])]: some() }
      case 4: return { [pick([">", ">="])]: some() }
      case 5: return { [pick([">", ">="])]: some(), [pick(["<", "<="])]: some() }
      case 6: return { "!=": pick([v(), [v(), v()]]) }
      case 7: return { has: some().slice(0, 2) }
      default: return { starts: some().slice(0, 2) }
    }
  }
  const where = () => { const out = {}; for (let i = random(4); i > 0; i--) { const name = pick(Object.keys(KINDS)); out[name] = condition(name) } return out }
  for (let round = 0; round < 250 && failed === 0; round++) {
    const how = {}; if (random(5) > 0) how.where = where(); if (random(4) === 0) how.any = Array.from({ length: random(4) }, where)
    if (random(4) === 0) how.all = Array.from({ length: random(4) }, () => pick([() => ({ where: where() }), () => ({ any: [where(), where()] }), () => ({ where: where(), all: [{ any: [where(), where()] }] })])())
    let want = rows.filter(row => fits(row, how)); asked++; if (want.length === 0) empty++
    place = `seed ${seed}: ${text(how)}`; const total = want.length
    for (const t of [fast, plain]) {
      same(t.count(how), total, "count"); same(t.sum("at", how), want.reduce((x, r) => x + r.at, 0n), "sum")
      const by = pick([["s"], ["n", "ok"], ["raw"], ["note"], ["s desc", "n"]]), keys = by.map(b => b.split(" ")), groups = new Map()
      for (const row of want) { const k = text(keys.map(([k]) => row[k] instanceof Uint8Array ? [...row[k]] : row[k])); groups.set(k, [...groups.get(k) ?? [], row]) }
      const sorted = [...groups.values()].sort((a, b) => { for (const [k, down] of keys) { const x = order(a[0][k], b[0][k]); if (x !== 0) return down ? -x : x } return 0 })
      same(t.group(by, { c: "count", known: "count n", low: "min n", top: "max at" }, how), sorted.map(g => { const ns = g.map(r => r.n).filter(n => n !== null); return { ...Object.fromEntries(Object.keys(KINDS).filter(k => keys.some(x => x[0] === k)).map(k => [k, g[0][k]])), c: g.length, known: ns.length, low: ns.length === 0 ? null : Math.min(...ns), top: g.map(r => r.at).reduce((x, y) => x > y ? x : y) } }), `groups by ${by}`)
      const least = random(6), edge = BigInt(random(2000) - 1000), one = { ...how, ...pick([{}, { order: "gap desc, c" }, { order: "low" }, { order: "c desc, low desc, gap" }]), ...pick([{}, { having: { c: { ">": least } } }, { having: { gap: { ">=": edge }, low: { "!=": 0 } } }, { having: { low: least } }]), ...pick([{}, { limit: 3 }, { limit: 2, skip: 1 }]) }
      let some = sorted.map(g => { const ns = g.map(r => r.n).filter(n => n !== null); return { ...Object.fromEntries(Object.keys(KINDS).filter(k => keys.some(x => x[0] === k)).map(k => [k, g[0][k]])), low: ns.length === 0 ? null : Math.min(...ns), c: g.length, gap: g.reduce((x, r) => x + r.at - BigInt(r.n ?? 0), 0n) } })
      if (one.having?.c) some = some.filter(g => g.c > least); if (one.having?.gap) some = some.filter(g => g.gap >= edge && g.low !== 0); if (one.having?.low === least) some = some.filter(g => g.low === least)
      const ways = (one.order ?? "").split(", ").filter(Boolean).map(p => p.split(" ")), of = v => v === null ? -Infinity : Number(v); some.sort((a, b) => { for (const [k, down] of ways) if (of(a[k]) !== of(b[k])) return of(a[k]) < of(b[k]) !== (down !== undefined) ? -1 : 1; return 0 })
      same(t.group(by, { low: "min n", c: "count", gap: "sum at - n" }, one), some.slice(one.skip ?? 0, (one.skip ?? 0) + (one.limit ?? 1e9)), `chosen groups by ${by} ${text({ order: one.order, having: one.having, limit: one.limit, skip: one.skip })}`)
    }
    const wanted = Array.from({ length: random(4) }, () => pick(Object.keys(KINDS)) + pick(["", " desc"])).filter((p, i, all) => all.findIndex(q => q.split(" ")[0] === p.split(" ")[0]) === i)
    if (wanted.length > 0) how.order = wanted.join(", ")
    const compare = (a, b) => { for (const p of wanted) { const [k, down] = p.split(" "), x = order(a[k], b[k]); if (x !== 0) return down ? -x : x } return 0 }
    want = [...want].sort((a, b) => compare(a, b) || (a.id < b.id ? -1 : 1)); if (random(2) === 0) how.limit = random(20); if (random(4) === 0) how.skip = random(10)
    place = `seed ${seed}: ${text(how)}`; const used1 = fast.how(how); used[used1.index + (used1.list > 0 ? " list" : "") + (used1.range ? " range" : "") + (used1.sorts ? " sorts" : "")] = 1
    for (const t of [fast, plain]) {
      const got = t.find(how), size = Math.max(0, Math.min(want.length - (how.skip ?? 0), how.limit ?? Infinity)); same(got.length, size, "how many")
      // Rows that are the same in this order can come in another one; each is a row that fits, none comes twice.
      const from = how.skip ?? 0; same(got.every((row, i) => compare(row, want[from + i]) === 0), true, "the order"); same(new Set(got.map(r => r.id)).size, got.length, "none twice"); same(got.every(row => text(row) === text(want.find(r => r.id === row.id))), true, "the rows")
    }
  }
  fast.close(); plain.close()
}
db.commit(); db.close()
console.log(`finds: ${checks} checks, ${failed} failed, ${asked} questions, ${empty} with no row, ${Object.keys(used).length} ways to answer one`)
if (Number(seeds) >= 12 && Object.keys(used).length < 15) { console.log("FAILED: too few ways: " + Object.keys(used).join(" | ")); failed++ }
if (failed > 0) process.exit(1)
