// server/test.mjs <server program> <empty folder> [network]: the server over its local socket, or through the gate, with the client in js/client.mjs.
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { connect as dial, createServer } from "node:net"
import { ConflictError, connect, ConnectionError, EmperorError } from "../js/client.mjs"
import { resolve } from "node:path"
import { connect as dialTls } from "node:tls"
import { identity, keyOf, newSecret, written } from "../js/keys.mjs"
import { OP, Writer } from "../js/wire.mjs"

const [program, folder, how] = [resolve(process.argv[2]), ...process.argv.slice(3)], NET = how === "network"
let checks = 0, failed = 0, last = "start"
setTimeout(() => { console.log(`server: no end after "${last}", ${checks} checks`); server?.kill("SIGKILL"); process.exit(1) }, 80_000).unref()
process.on("uncaughtException", e => { console.log(`FAILED after "${last}", ${checks} checks: ${e?.stack ?? e}\nthe server: ${server === null ? "stopped" : server.exitCode ?? server.signalCode ?? "runs"}; it said: ${output.slice(-1500)}`); process.exit(1) })
const show = v => JSON.stringify(v, (_, x) => typeof x === "bigint" ? x + "n" : x instanceof Uint8Array ? [...x] : x) ?? "undefined"
function same(got, want, what) { checks++; last = what; const a = show(got), b = show(want); if (a !== b) { failed++; console.log(`FAILED ${what}: ${a.slice(0, 300)}, not ${b.slice(0, 300)}`) } }
async function fails(work, want, what) {
  checks++; last = what
  try { await work() } catch (e) { if (want instanceof RegExp ? want.test(e.message) : typeof want === "number" ? e instanceof EmperorError && e.status === want : e instanceof want) return e; failed++; console.log(`FAILED ${what}: ${e}`); return e }
  failed++; console.log(`FAILED ${what}: no exception`)
}
const sleep = ms => new Promise(done => setTimeout(done, ms))
const port = await new Promise(done => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)) }) })
let server = null, output = ""
process.on("exit", () => server?.kill("SIGKILL")); process.on("SIGTERM", () => process.exit(1)); process.on("SIGALRM", () => process.exit(1))
/** Starts the server and waits until it is ready; gives its exit code when it is not going to be. */
function start(where, more = [], net = NET) {
  output = ""
  const p = spawn(program, [where, "--memory", "256", ...(net ? ["--port", String(port), "--host", "127.0.0.1"] : []), ...more])
  return new Promise(done => {
    const hear = b => { output += b; if (/^ready on/m.test(output)) { server = p; done("ready") } }
    p.stdout.on("data", hear); p.stderr.on("data", hear); p.on("exit", code => done(code))
  })
}
/** What the program says when it does one thing and ends. */
const once = (...args) => { const r = spawnSync(program, args, { encoding: "utf8" }); return { code: r.status, out: r.stdout.trim(), err: r.stderr } }
/** The way to a database for `connect`: with all rights, as the local socket gives them. */
const ways = new Map()
function way(where, name = "test", right = "--manage") {
  if (!NET) return where
  if (!ways.has(where + name)) { const { code, out, err } = once(where, "add", name, right, "--host", "127.0.0.1", "--port", String(port)); if (code !== 0) throw new Error(err); ways.set(where + name, out) }
  return ways.get(where + name)
}
function stop(signal = "SIGTERM") { const p = server; server = null; return new Promise(done => { if (p.exitCode !== null || p.signalCode !== null) done(p.exitCode); p.on("exit", (code, by) => done(code ?? by)); p.kill(signal) }) }
mkdirSync(folder, { recursive: true }); process.chdir(folder) // a socket has a short path
const where = "db", copies = "copies"
const WAY = way(where)
same(await start(where, ["--backups", copies]), "ready", "start")
let db = await connect(WAY)
const ABOUT = "id i64, slug text, views i32 = 0, live bool = true, big i64 null, raw bytes null; unique slug; index views desc, slug"
let posts = await db.table("posts", ABOUT)

{ // The same questions as on embedded tables, including keys needed only for a relation.
  const people = await db.table("people", "id i64, external text, name text; unique external")
  const notes = await db.table("notes", "id i64, person text null, at i64, price i32 null, live bool, body text; index person, at desc")
  await db.transaction(t => {
    t.insert(people, { external: "a", name: "Anna" })
    t.insert(people, { external: "b", name: "Bob" })
    for (const [person, at, price, live, body] of [["a", -1, 10, true, "Apple"], ["a", 9, 20, true, "Tea"], ["b", 13, null, false, "Tea"], [null, 16, 5, true, "Cup"]])
      t.insert(notes, { person, at, price, live, body })
  })
  const range = { where: { person: "a", at: { ">=": -1, "<": 10 } }, order: "at desc", fields: ["at"] }
  same(notes.how(range), { index: "person, at desc", equal: 1, list: 0, range: true, checks: 1, sorts: false }, "the descending range")
  same(await notes.find(range), [{ at: 9n }, { at: -1n }], "both ends of a range")
  const how = { where: { person: ["a", "b"], price: { "!=": [null, 1] } }, all: [{ any: [{ body: { starts: "app" } }, { live: true, body: { has: "ea" } }] }] }
  same([await notes.count({ ...how, limit: 1 }), await notes.sum("price", how)], [2, 30n], "filtered totals")
  same(await notes.find({ ...how, order: "price", skip: 1, limit: 1, fields: [] }), [{}], "empty projection")
  same([await notes.findOne({ where: { person: [] } }), await notes.sum("price", { any: [] })], [null, 0n], "none")
  same(await notes.findOne({ where: { person: null }, fields: ["body"], with: { author: people.by("person", { key: "external" }) } }), { body: "Cup", author: null }, "no related row")
  const author = people.by("person", { key: "external", fields: ["name"] })
  const related = notes.of("person", { key: "external", fields: ["body"], order: "at desc", with: { author } })
  same(await people.findOne({ where: { external: "a" }, fields: [], with: { related } }), { related: [{ body: "Tea", author: { name: "Anna" } }, { body: "Apple", author: { name: "Anna" } }] }, "two levels of text keys")
  same(await notes.group("at", { n: "count", total: "sum price", high: "max at", allLive: "min live" }, { per: 10, skip: 1, limit: 2 }),
    [{ at: 0n, n: 1, total: 20n, high: 9n, allLive: true }, { at: 10n, n: 2, total: 5n, high: 16n, allLive: false }], "time buckets and totals")
  const best = { low: "min price", n: "count", gap: "sum price - at" }, plain = await notes.group("person", best), of = v => v === null ? -Infinity : Number(v), by = (rows, k, down) => [...rows].sort((a, b) => (of(a[k]) - of(b[k])) * (down ? -1 : 1))
  same(plain.length > 2 && new Set(plain.map(g => g.gap)).size === plain.length, true, "groups that differ")
  same([await notes.group("person", best, { order: "gap" }), await notes.group("person", best, { order: "gap desc", skip: 1 })], [by(plain, "gap"), by(plain, "gap", true).slice(1)], "groups by a total")
  const edge = by(plain, "gap")[1].gap; same(await notes.group("person", best, { having: { gap: { ">": edge } } }), plain.filter(g => g.gap > edge), "groups above a total"); same(await notes.group("person", best, { having: { n: 1, low: { "!=": null === plain[0].low ? 0 : plain[0].low } }, order: "n desc, low desc" }), by(plain.filter(g => g.n === 1 && g.low !== (plain[0].low ?? 0)), "low", true), "two conditions")
  await fails(() => notes.group("person", best, { order: "person" }), /no total person/, "an order by a field")
  same(await notes.group([], { n: "count price", low: "min price", high: "max price" }, { where: { person: "b" } }), [{ n: 0, low: null, high: null }], "all null")
  await fails(() => notes.find({ fields: ["missing"] }), /no field/, "unknown projection")
  await fails(() => notes.find({ where: { price: { has: "2" } } }), /only a text/, "wrong operator")
  const pool = await connect(WAY, { connections: 3 }), entries = await pool.table("entries", "id i64, n i32, raw bytes null")
  const writes = Array.from({ length: 15 }, (_, n) => entries.insert({ n }))
  await pool.saved()
  same(await entries.count(), 15, "wait for durable answers on all connections")
  await Promise.all(writes)
  const raw = new Uint8Array(1 << 20).fill(42)
  await pool.transaction(t => { for (let n = 15; n < 33; n++) t.insert(entries, { n, raw }) })
  const page = await entries.find({ order: "n desc", skip: 1, limit: 17, fields: ["n", "raw"] })
  same(page.map(r => [r.n, r.raw.length, r.raw[0]]), Array.from({ length: 17 }, (_, i) => [31 - i, raw.length, 42]), "sorted query across three answers")
  await pool.close()
}

{ // the calls of the client
  same(await posts.insert({ slug: "a" }), 1n, "insert"); same(await posts.get(1), { id: 1n, slug: "a", views: 0, live: true, big: null, raw: null }, "get")
  const full = { id: -9223372036854775808n, slug: "\ufeff\ud834\udd1e", views: -2147483648, live: false, big: 9223372036854775807n, raw: new Uint8Array([0, 255]) }
  same([await posts.insert(full), await posts.get(full.id)], [full.id, full], "the limits of every kind")
  await fails(() => posts.insert({ slug: "a" }), 7, "unique"); await fails(() => posts.insert({}), 2, "no value"); await fails(() => posts.insert({ slug: "x", vews: 1 }), /no field vews/, "no such field")
  for (const [f, v] of [["views", 1.5], ["views", 2 ** 31], ["big", 2 ** 60], ["live", 1], ["slug", 5], ["slug", new Uint8Array([255])]]) await fails(() => posts.insert({ slug: "x", [f]: v }), TypeError, `${f} ${v}`)
  await fails(() => posts.get(2 ** 53), TypeError, "a rounded id"); await fails(() => posts.delete(Number("9007199254740993")), TypeError, "a rounded id to delete")
  same([await posts.update(1, { big: 7, raw: "" }), await posts.update(9, { big: 7 }), await posts.delete(9), await posts.get(9), (await posts.get(1)).big], [true, false, false, null, 7n], "update and what is not there")
  same([await posts.add(1, { views: 5, big: 1n }), await posts.add(1, { views: -2 }), await posts.add(9, { views: 1 }), await posts.get(1)].map(x => x?.views ?? x), [true, true, false, 3], "add"); same((await posts.get(1)).big, 8n, "add to a large number")
  await fails(() => posts.add(1, { views: 2147483647 }), 8, "too much added"); await fails(() => posts.add(1, { slug: "x" }), 2, "a text cannot be added")
  await fails(() => db.transaction(t => { t.add(posts, 1, { views: 1 }); t.add(posts, 9, { views: 1 }) }), Error, "add to a row that is not there, in a transaction"); await db.transaction(t => { t.add(posts, 1, { views: 1 }); t.add(posts, 1, { views: 1 }) }); same((await posts.get(1)).views, 5, "two adds in a transaction, and none of the refused one"); await posts.update(1, { views: 0, big: 7 })
  await Promise.all(Array.from({ length: 3000 }, (_, i) => posts.insert({ slug: "n" + String(i).padStart(4, "0"), views: i % 3 })))
  same(await posts.count(), 3002, "3,000 inserts at once")
  const names = []; for await (const p of posts.where("views desc, slug", [2])) names.push(p.slug)
  same(names, Array.from({ length: 1000 }, (_, i) => "n" + String(3 * i + 2).padStart(4, "0")), "all rows of a query, in order")
  same((await posts.list("views desc, slug", [1], { from: "n2990", limit: 3 })).map(p => p.slug), ["n2992", "n2995", "n2998"], "from, limit"); same((await posts.list()).length, 3002, "by id")
  same([(await posts.first("slug", ["n0007"])).views, await posts.first("slug", ["none"])], [1, null], "first"); await fails(() => posts.first("big"), 2, "no such index"); await fails(() => posts.first("slug", ["a", "b"]), 2, "too many values")
  for await (const _ of posts.where()) break
  await fails(() => db.table("posts", "id i64, slug text; indx slug"), /indx/, "a wrong description"); await fails(() => db.table("posts", "id i64"), 10, "one that does not fit")
  await fails(() => db.bucket(""), EmperorError, "empty bucket name")
  await fails(() => db.bucket("x".repeat(256)), EmperorError, "oversized bucket name")
  const things = await db.bucket("things"), big = new Uint8Array(262144).fill(7)
  await things.put("\u00e4", "\u20ac"); await things.put("big", big)
  same([await things.getText("\u00e4"), await things.get("none"), (await things.get("big")).length, await things.delete("big"), await things.delete("big")], ["\u20ac", null, 262144, true, false], "a bucket")
  await Promise.all(Array.from({ length: 200 }, (_, i) => things.put("k" + String(i).padStart(3, "0"), "v" + i)))
  const keys = []; for await (const [k, v] of things.entries("k100")) keys.push(new TextDecoder().decode(k) + new TextDecoder().decode(v)); same([keys.length, keys[0], keys[99]], [101, "k100v100", "k199v199"], "entries"); await fails(() => things.put("", "x"), 2, "no key")
  const huge = new Uint8Array(16 << 20).map((_, i) => i * 7 >>> 3); await things.put("huge", huge); same(Buffer.compare(Buffer.from(await things.get("huge")), Buffer.from(huge)), 0, "a value of 16 MiB"); same(await things.delete("huge"), true, "and gone")
  // Answers of many megabytes, more than anybody wants at a time: 300 values of 256 KB.
  await things.put("big", big); same((await Promise.all(Array.from({ length: 300 }, () => things.get("big")))).every(b => b.length === big.length && b[5] === 7), true, "75 MB of answers")
}
{ // sizes at the edge of the buffers, and answers to changes between large ones
  const things = await db.bucket("things"), big = new Uint8Array(200000).fill(9)
  for (let n = 32730; n < 32775; n++) { await things.put("edge", big.subarray(0, n)); const got = await things.get("edge"); if (got.length !== n) same(got.length, n, "a value at the edge") }
  await things.put("big", big); const all = await Promise.all(Array.from({ length: 400 }, (_, i) => i % 2 ? things.get("big") : things.put("m" + i, "v" + i).then(() => null)))
  same(all.every((b, i) => i % 2 === 0 || (b.length === big.length && b.every(x => x === 9))), true, "large answers between changes")
  // One who sends without a pause does not keep the others waiting, nor the end of the server.
  // Eight connections send what is much work for the server and little for this program: conditions, of which the last one does not hold. While
  // the server works for the others, the system takes the next ones of each, so none of them ever has nothing to say.
  let sending = true, heard = 0; const loud = await Promise.all(Array.from({ length: 8 }, async () => {
    const { socket } = await loggedIn(), ask = new Writer(); ask.start(1, OP.table).short("posts").long(ABOUT).end(); const told = new Promise(done => socket.once("data", done)); socket.write(ask.bytes()); const number = (await told).readUInt32LE(9), much = new Writer()
    for (let m = 0; m < 100; m++) { much.start(m, OP.transaction).u16(151).u16(0); for (let k = 0; k <= 150; k++) { much.u32(number).i64(1n).u8(k < 150 ? 1 : 0); if (k < 150) much.u16(0) } much.end() }
    const block = Buffer.from(much.bytes()), more = () => { if (sending) socket.write(block, more) }; socket.on("data", b => { heard += b.length }); more(); more(); return socket
  }))
  let worst = 0; for (let i = 0; i < 60; i++) { const t = performance.now(); await things.put("s", "x"); await (await connect(WAY)).close(); worst = Math.max(worst, performance.now() - t) } sending = false; for (const x of loud) x.destroy()
  same(heard > 10000, true, "the loud ones get answers"); same(worst < 1000, true, `changes and logins beside one who sends all the time: ${worst.toFixed(0)} ms at most`)
  // Whoever changes something all the time still gets answers all the time.
  const alone = []; for (let i = 0; i < 20; i++) { const t = performance.now(); await things.put("s", "x"); alone.push(performance.now() - t) }
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1], one = middle(alone), wait = [], took = [], begun = performance.now(); let n = 0
  while (performance.now() - begun < 700) { const t = performance.now(); wait.push(things.put("s", String(n++)).then(() => took.push(performance.now() - t))); if (n % 2 === 0) await new Promise(done => setImmediate(done)) }
  await Promise.all(wait); const usual = middle(took); same(usual < 10 * one + 20, true, `an answer takes ${usual.toFixed(1)} ms during ${n} changes without a pause, and ${one.toFixed(1)} ms alone`)
}
{ // transactions
  const things = await db.bucket("things")
  same(await db.transaction(t => { t.expect(posts, 1, { slug: "a", big: 7n }); t.expectNone(posts, 5000); t.update(posts, 1, { views: 50 }); t.insert(posts, { slug: "t1" }); t.insert(posts, { slug: "t2" }); t.put(things, "t", "1") }), [3002n, 3003n], "the ids")
  const e = await fails(() => db.transaction(t => { t.expect(posts, 1); t.expect(posts, 1, { views: 49 }); t.delete(posts, 1) }), ConflictError, "a condition"); same(e.condition, 1, "which one"); same((await posts.get(1)).views, 50, "nothing was changed")
  await fails(() => db.transaction(t => { t.delete(posts, 1); t.insert(posts, { slug: "t1" }) }), /change 1/, "a change that cannot be"); same((await posts.get(1)).views, 50, "the other one is taken back"); await fails(() => db.transaction(async () => {}), TypeError, "async")
  // Twenty clients that count in one row, each by reading and changing under a condition: nothing gets lost.
  const clients = await Promise.all(Array.from({ length: 20 }, () => connect(WAY))); let conflicts = 0
  await Promise.all(clients.map(async c => {
    const p = await c.table("posts", ABOUT)
    for (let i = 0; i < 10;) { const { views } = await p.get(1); try { await c.transaction(t => { t.expect(p, 1, { views }); t.update(p, 1, { views: views + 1 }) }); i++ } catch (e) { if (!(e instanceof ConflictError)) throw e; conflicts++ } }
    await c.close()
  }))
  same([(await posts.get(1)).views, conflicts > 0], [250, true], "200 times one more")
}
{ // where a server is
  await fails(() => connect(), TypeError, "nowhere"); await fails(() => connect("none"), ConnectionError, "no such folder"); await fails(() => connect({ port }), TypeError, "no address")
  const secret = written(newSecret()); for (const bad of [`emperordb://a:${secret}@h:1`, `emperordb://a:short@h:1/${secret}`, `http://a:${secret}@h:1/${secret}`, `emperordb://a:${secret}@h/${secret}`]) { const e = await fails(() => connect(bad), TypeError, "a wrong address"); same(e?.message.includes(secret), false, "the error does not show the secret") }
  same([statSync(where + "/socket").mode & 0o777, once("no/such/folder").code], [0o600, 1], "only for this user"); same(once(where).code, 1, "a second server"); await db.ping()
}
{ // many clients: more than the 256 files that macOS gives to a program at first
  const many = await Promise.all(Array.from({ length: 400 }, () => connect(WAY))); same((await Promise.all(many.map(async c => (await c.table("posts", ABOUT)).get(1)))).every(p => p.id === 1n), true, "400 clients"); await Promise.all(many.slice(10).map(c => c.close()))
  // Ten who change something again as soon as they are told share every sync, so nobody waits for that of the others and then for the own. In
  // memory a sync takes no time, and then there is nothing to see.
  const all = await Promise.all(many.slice(0, 10).map(c => c.bucket("things"))), took = async (list, n) => { const t = performance.now(); await Promise.all(list.map(async (b, k) => { for (let i = 0; i < n; i++) await b.put("t" + k, "x") })); return (performance.now() - t) / n }
  // Through the gate they may be so slow to come back that the server rightly takes turns.
  if (!NET) { const times = []; for (let i = 0; i < 5; i++) { const one = await took(all.slice(0, 1), 25), ten = await took(all, 25); times.push(one < 1 ? 1 : ten / one) } const usual = times.sort((a, b) => a - b)[2]; same(usual < 1.7, true, `ten clients wait ${usual.toFixed(2)} times as long as one alone`) }
  await Promise.all(many.slice(0, 10).map(c => c.close()))
}
{ // garbage behind a login, and clients that vanish
  for (const junk of [Buffer.from([1, 0, 0, 0, 9]), Buffer.from([255, 255, 255, 255, 1, 2, 3]), Buffer.alloc(40000)]) {
    const c = await connect(WAY), p = await c.table("posts", ABOUT), good = p.get(1), write = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(c), "ask").value
    same((await good).id, 1n, "before"); void write
    const s = await loggedIn(); s.socket.write(junk); same(await Promise.race([s.closed, sleep(3000).then(() => "open")]), "closed", "bytes that are no message close the connection"); await c.close()
  }
  for (let i = 0; i < 30; i++) { const s = await loggedIn(), w = new Writer(); for (let k = 0; k < 50; k++) { w.start(k, OP.ping).end() } s.socket.write(w.bytes().subarray(0, 100 + 7 * i)); if (i % 2) s.socket.destroy(); else s.socket.end(); await Promise.race([s.closed, sleep(3000)]) }
  // One that never takes its answers does not stop the others.
  const s = await loggedIn(), w = new Writer(); s.socket.pause(); w.start(1, OP.bucket).short("things").end(); s.socket.write(w.bytes()); await sleep(100)
  const q = new Writer(); for (let k = 0; k < 2000; k++) q.start(k, OP.table).short("posts").long(ABOUT).end(); for (let k = 0; k < 20; k++) s.socket.write(q.bytes())
  const at = performance.now(); for (let i = 0; i < 100; i++) await posts.get(1); same(performance.now() - at < 2000, true, "100 answers beside one who does not listen"); s.socket.destroy()
}
/** A connection of our own, behind the greeting. */
async function loggedIn() {
  let socket
  if (NET) { const [, secret] = /:([A-Za-z0-9_-]{43})@/.exec(WAY), { key, cert } = identity(keyOf(secret)); socket = dialTls({ port, host: "127.0.0.1", key, cert, rejectUnauthorized: false }) } else socket = dial(where + "/socket")
  const closed = new Promise(done => socket.on("close", () => done("closed"))); socket.on("error", () => {})
  same((await new Promise(done => socket.once("data", done))).toString("latin1"), "EMPEROR\u0001", "the greeting")
  return { socket, closed }
}
{ // backups while others write, new indexes while others ask
  let on = true, wrote = 0; const writer = (async () => { while (on) { await posts.insert({ slug: "w" + wrote }); wrote++ } })()
  await db.backup("monday"); await fails(() => db.backup("monday"), 7, "a second one of that name"); for (const bad of ["", "../x", "a/b", ".x"]) await fails(() => db.backup(bad), 2, `a name like ${bad}`)
  same((await Promise.all([db.backup("a1"), db.ping(), posts.get(1)]))[2].id, 1n, "requests behind a backup")
  const other = await connect(WAY), both = await Promise.allSettled([db.backup("b1"), other.backup("b2")]); same([both.some(r => r.status === "fulfilled"), both.every(r => r.status === "fulfilled" || r.reason.status === 9)], [true, true], "two at once"); on = false; await writer; same(wrote > 0, true, "writes meanwhile")
  // Another description of the same table: the first client is told, and then can open it again.
  const next = await other.table("posts", ABOUT.replace("; unique", ", more i32 = 3; unique") + "; index live, slug")
  await fails(() => posts.get(1), 10, "the old description"); let found = null; for (let i = 0; i < 200 && found === null; i++) try { found = await next.first("live, slug", [true]) } catch (e) { if (e.status !== 11) throw e; await sleep(20) }
  same([found?.slug, found?.more], ["a", 3], "the new index"); posts = next; db.close(); db = other
}
{ // a long query does not keep the others waiting, and its answer is from one moment
  const N = 60_000, text = "x".repeat(100), big = await db.table("accounts", "id i64, name text, balance i64; index balance")
  for (let i = 0; i < N; i += 2000) await db.transaction(t => { for (let k = 1; k <= 2000; k++) t.insert(big, { id: i + k, name: text, balance: 1000 }) })
  const others = await Promise.all(Array.from({ length: 4 }, () => connect(WAY))), theirs = await Promise.all(others.map(c => c.table("accounts", "id i64, name text, balance i64; index balance")))
  const sum = t => t.group("name", { total: "sum balance", rows: "count" }, { where: { name: { "!=": "y" } } }), whole = JSON.stringify(await sum(big), (_, v) => String(v)), times = []
  for (let i = 0; i < 9; i++) { const t = performance.now(); await sum(big); times.push(performance.now() - t) }
  const alone = times.sort((a, b) => a - b)[4], small = []; let on = true, wrong = 0, sums = 0, moved = 0
  const long = Promise.all(theirs.slice(0, 2).map(async t => { for (let i = 0; i < 25; i++) { if (JSON.stringify(await sum(t), (_, v) => String(v)) !== whole) wrong++; sums++ } })).then(() => { on = false })
  const mover = (async () => { while (on) { const a = 1 + Math.floor(Math.random() * N), b = 1 + (a + 7) % N; await others[2].transaction(t => { t.add(theirs[2], a, { balance: -5 }); t.add(theirs[2], b, { balance: 5 }) }); moved++ } })()
  while (on) { const t = performance.now(); await theirs[3].get(1 + small.length % N); small.push(performance.now() - t) }
  await Promise.all([long, mover]); const usual = small.sort((a, b) => a - b)[small.length >> 1]
  same([sums, wrong, moved > 50], [50, 0, true], "every sum is right while others move money"); same(usual < alone / 4, true, `a row in ${usual.toFixed(2)} ms beside sums that take ${alone.toFixed(1)} ms each`)
  same(alone < 150, true, `a sum does not wait when nobody else is there: ${alone.toFixed(1)} ms`)
  const heavy = t => t.find({ order: "name, balance desc", skip: 59_990, limit: 5 }), h = performance.now(); await heavy(big); const slow = performance.now() - h
  // Who asks for much and goes away: nobody works on for them.
  for (let i = 0; i < 120; i++) { const c = await connect(WAY), t = await c.table("accounts", "id i64, name text, balance i64; index balance"); sum(t).catch(() => {}); await c.ping().catch(() => {}); for (let k = 0; k < 20; k++) heavy(t).catch(() => {}); await sleep(4); await c.close() }
  const t = performance.now(); await heavy(big); const then = performance.now() - t; same(then < 4 * slow + 50, true, `a sorted list after many have gone: ${then.toFixed(0)} ms, alone ${slow.toFixed(1)}`)
  const first = (await big.find({ order: "name, balance desc", limit: 3 })).length; same(first, 3, "sorted"); for (const c of others) await c.close()
}
const count = await posts.count()
{ // the end of the server
  same(await start(where), 1, "a second server on the same database"); same(output.includes("another program"), true, "says why")
  const lost = db.ping().then(() => stop()); await lost; await fails(() => posts.get(1), ConnectionError, "no server"); same(output.includes("stopped"), false, "a good end")
  same(await start(where), "ready", "again"); same([await posts.count(), (await posts.get(1)).views], [count, 250], "the same client goes on, and all is there"); await db.close(); await fails(() => db.ping(), /closed/, "closed")
  same(await stop("SIGINT"), 0, "Ctrl-C")
  const monday = copies + "/monday", there = way(monday); same(await start(monday), "ready", "a copy opens"); const c = await connect(there), p = await c.table("posts", ABOUT); same([(await p.get(1)).views, (await p.count()) <= count], [250, true], "and has the rows"); await c.close(); await stop()
}
{ // wrong ways to start it
  same([await start("x", ["--host", "nowhere", "--port", String(port)], false), await start("x", ["--prt", "1"], false), once("x", "--read").code, once("x", "ad", "blog").code], [1, 1, 1, 1], "wrong options")
  same(once("x".repeat(120)).err.includes("no socket"), true, "a path that is too long is told")
}
if (NET) { // the gate: which keys come in, and what they may do
  const file = "g.access", add = (...a) => once("g", "add", ...a, "--host", "127.0.0.1", "--port", String(port)), reads = add("reads", "--read").out, writes = add("writes").out, manages = add("manages", "--manage").out
  same([statSync(file).mode & 0o777, once("g", "list").out, reads.split("\n").length], [0o600, "reads read\nwrites write\nmanages manage", 1], "the apps"); same([add("reads").code, add("a b").code, add("x", "--read", "--write").code, once("g", "remove", "none").code], [1, 1, 1, 1], "what cannot be added or removed")
  const secretOf = a => /:([A-Za-z0-9_-]{43})@/.exec(a)[1], kept = readFileSync(file, "utf8"); same([reads, writes, manages].some(a => kept.includes(secretOf(a))), false, "the secret of an app is not kept")
  same(await start("g"), "ready", "start"); const m = await connect(manages), about = "id i64, n i32", mt = await m.table("t", about); await mt.insert({ n: 1 })
  const w = await connect(writes), wt = await w.table("t", about), r = await connect(reads), rt = await r.table("t", about); await wt.insert({ n: 2 }); same([await rt.count(), (await rt.get(2)).n], [2, 2], "one writes, one reads")
  same([await rt.count({ where: { n: 2 } }), await rt.sum("n"), await rt.findOne({ order: "n desc" })], [1, 3n, { id: 2n, n: 2 }], "query as a reader")
  await fails(() => rt.insert({ n: 3 }), 13, "read: insert"); await fails(() => rt.delete(1), 13, "read: delete"); await fails(() => r.transaction(t => t.delete(rt, 1)), 13, "read: transaction"); await fails(() => r.table("new", about), 13, "read: a new table"); await fails(() => w.table("new", about), 13, "write: a new table"); await fails(() => w.backup("x"), 13, "write: backup"); await fails(() => m.backup("x"), 2, "manage: no folder for backups")
  // Everybody whose key is not one of these. TLS checks who has the secret; what follows, the gate.
  const port1 = port, knock = o => new Promise(done => { let got = ""; const c = dialTls({ port: port1, host: "127.0.0.1", rejectUnauthorized: false, ...o }), t = setTimeout(() => c.destroy(), 3000); c.on("data", b => { got += b.toString("latin1") }); c.on("error", () => {}); c.on("close", () => { clearTimeout(t); done(got) }); c.on("secureConnect", () => { const x = new Writer(); x.start(1, OP.ping).end(); c.write(x.bytes()) }) })
  const { key, cert } = identity(keyOf(secretOf(manages))), stranger = identity(newSecret()), NO = "EMPEROR\0"
  same([await knock({}), await knock({ key: stranger.key, cert: stranger.cert }), await knock({ key, cert, maxVersion: "TLSv1.2", minVersion: "TLSv1.2" })], [NO, NO, ""], "no key, another key, an old TLS")
  await fails(() => connect(manages.replace(secretOf(manages), written(newSecret()))), 13, "the client says so"); await fails(() => connect(manages.replace(/[^/]+$/, written(newSecret()))), /another key/, "a server with another key")
  const plain = await new Promise(done => { let n = 0; const c = dial(port, "127.0.0.1", () => c.write("GET / HTTP/1.1\r\n\r\n")); c.on("data", b => { n += b.toString("latin1").includes("EMPEROR") ? 1 : 0 }); c.on("error", () => {}); c.on("close", () => done(n)) }); same(plain, 0, "without TLS there is nothing")
  const silent = performance.now(); await new Promise(done => { const c = dial(port, "127.0.0.1"); c.on("error", () => {}); c.on("close", done); setTimeout(() => c.destroy(), 14000) }); same(performance.now() - silent < 13000, true, "who says nothing is sent away")
  // Taking a key away works at once, also for who is inside, and for nobody else.
  same(once("g", "remove", "writes").code, 0, "remove"); await sleep(1500); await fails(() => wt.insert({ n: 9 }), Error, "its connection has ended"); await fails(() => connect(writes), 13, "it does not come in again"); same([await rt.count(), (await mt.get(1)).n], [2, 1], "the others stay")
  const more = add("writes", "--read").out; same(more !== writes, true, "another key"); await (await connect(more)).ping(); await fails(() => connect(writes), 13, "the old one is no good")
  writeFileSync(file, kept.replace("reads read", "reads raed")); await sleep(1500); await fails(() => mt.count(), Error, "a file that is wrong lets nobody in"); await fails(() => connect(manages), 13, "nobody"); writeFileSync(file, kept); await (await connect(manages)).ping()
  // None of the processes lives on without the others: the database, the gate that has started it, and on Linux more gates for the same port.
  const LINUX = process.platform === "linux", args = pid => { try { return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }) } catch { return "" } }
  const kids = () => execFileSync("pgrep", ["-P", String(server.pid)], { encoding: "utf8" }).trim().split("\n").map(Number), gone = pid => { try { process.kill(pid, 0); return false } catch { return true } }
  const allGone = async list => { for (let i = 0; i < 50 && !list.every(gone); i++) await sleep(100); return list.every(gone) }
  const ends = async () => { const p = server; server = null; return Promise.race([new Promise(done => p.on("exit", code => done(code))), sleep(5000).then(() => "alive")]) }
  const gates = LINUX ? ["--gates", "3"] : []
  await stop(); same(await start("g", gates), "ready", "with more gates"); let all = kids(); same([all.length, all.filter(k => args(k).includes("--child")).length], [LINUX ? 3 : 1, 1], "one database, and the other gates")
  const many = await Promise.all(Array.from({ length: 60 }, () => connect(manages))); same((await Promise.all(many.map(async c => { await c.ping(); return 1 }))).length, 60, "sixty at once, through any gate"); await Promise.all(many.map(c => c.close()))
  { const p = spawn(program, [folder + "/other", "--port", String(port), "--host", "127.0.0.1"]); let said = ""; p.stderr.on("data", b => { said += b }); const code = await Promise.race([new Promise(done => p.on("exit", done)), sleep(8000).then(() => "alive")]); if (code === "alive") p.kill("SIGKILL"); same([code, /EADDRINUSE/.test(said)], [1, true], "a port that another one has") }
  { const more = all.filter(k => args(k).includes("--gate ")); for (const pid of more) process.kill(pid, "SIGINT"); await sleep(300); same(more.filter(gone), [], "the other gates leave Ctrl-C to the first one") }
  { const main = server.pid, end = ends(); for (const pid of [...all, main]) process.kill(pid, "SIGINT"); same(await end, 0, "Ctrl-C reaches all of them, and all is well"); same(await allGone(all), true, "nobody stays behind") }
  same(await start("g", gates), "ready", "and starts again"); all = kids(); await stop("SIGKILL"); same(await allGone(all), true, "without the first gate all end")
  for (const what of LINUX ? ["--child", "--gate "] : ["--child"]) { same(await start("g", gates), "ready", "again"); all = kids(); const end = ends(); process.kill(all.find(k => args(k).includes(what)), "SIGKILL"); same(["alive", 0].includes(await end), false, `without ${what} the server ends, and says so`); same(await allGone(all), true, "and nobody stays behind") }
}
console.log(`server${NET ? " over the network" : ""}: ${checks} checks, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
