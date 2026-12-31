// server/test.mjs <server program> <empty folder>: the server over the network, with the client in js/client.mjs.
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { connect as dial, createServer } from "node:net"
import { ConflictError, connect, ConnectionError, EmperorError } from "../js/client.mjs"
import { OP, Writer } from "../js/wire.mjs"

const [program, folder] = process.argv.slice(2), PASSWORD = "p\u00e4ss word"
let checks = 0, failed = 0, last = "start"
setTimeout(() => { console.log(`server: no end after "${last}", ${checks} checks`); server?.kill("SIGKILL"); process.exit(1) }, process.env.QUICK ? 30_000 : 80_000).unref()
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
function start(where, env = { EMPERORDB_PASSWORD: PASSWORD }, more = []) {
  output = ""
  const { EMPERORDB_PASSWORD, ...rest } = process.env
  const p = spawn(program, [where, "--port", String(port), "--memory", "256", ...more], { env: { ...rest, ...env } })
  return new Promise(done => {
    const hear = b => { output += b; if (output.includes("ready on")) { server = p; done("ready") } }
    p.stdout.on("data", hear); p.stderr.on("data", hear); p.on("exit", code => done(code))
  })
}
function stop(signal = "SIGTERM") { const p = server; server = null; return new Promise(done => { if (p.exitCode !== null || p.signalCode !== null) done(p.exitCode); p.on("exit", (code, by) => done(code ?? by)); p.kill(signal) }) }
/** A connection without the client: sends these bytes, and gives all that comes until the end or for so long. */
function raw(send, ms = 3000) {
  return new Promise(done => {
    const s = dial(port, "127.0.0.1"), got = []; let started = false
    const end = () => { clearTimeout(timer); s.destroy(); done(Buffer.concat(got)) }, timer = setTimeout(end, ms)
    s.on("data", b => { got.push(b); if (!started) { started = true; if (send !== null) s.write(send) } }); s.on("close", end); s.on("error", () => {})
  })
}

mkdirSync(folder, { recursive: true })
const where = folder + "/db", copies = folder + "/copies"
same(await start(where, undefined, ["--backups", copies]), "ready", "start")
let db = await connect({ port, password: PASSWORD })
const ABOUT = "id i64, slug text, views i32 = 0, live bool = true, big i64 null, raw bytes null; unique slug; index views desc, slug"
let posts = await db.table("posts", ABOUT)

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
  const things = await db.bucket("things"), big = new Uint8Array(262144).fill(7)
  await things.put("\u00e4", "\u20ac"); await things.put("big", big)
  same([await things.getText("\u00e4"), await things.get("none"), (await things.get("big")).length, await things.delete("big"), await things.delete("big")], ["\u20ac", null, 262144, true, false], "a bucket")
  await Promise.all(Array.from({ length: 200 }, (_, i) => things.put("k" + String(i).padStart(3, "0"), "v" + i)))
  const keys = []; for await (const [k, v] of things.entries("k100")) keys.push(new TextDecoder().decode(k) + new TextDecoder().decode(v)); same([keys.length, keys[0], keys[99]], [101, "k100v100", "k199v199"], "entries"); await fails(() => things.put("", "x"), 2, "no key")
  // Answers of many megabytes, more than anybody wants at a time: 300 values of 256 KB.
  await things.put("big", big); same((await Promise.all(Array.from({ length: 300 }, () => things.get("big")))).every(b => b.length === big.length && b[5] === 7), true, "75 MB of answers")
}
{ // sizes at the edge of the buffers, and answers to changes between large ones
  const things = await db.bucket("things"), big = new Uint8Array(200000).fill(9)
  for (let n = 32730; n < 32775; n++) { await things.put("edge", big.subarray(0, n)); const got = await things.get("edge"); if (got.length !== n) same(got.length, n, "a value at the edge") }
  await things.put("big", big); const all = await Promise.all(Array.from({ length: 400 }, (_, i) => i % 2 ? things.get("big") : things.put("m" + i, "v" + i).then(() => null)))
  same(all.every((b, i) => i % 2 === 0 || (b.length === big.length && b.every(x => x === 9))), true, "large answers between changes")
  // One who sends without a pause does not keep the others waiting, nor the end of the server.
  const loud = await loggedIn(), pings = new Writer(); for (let k = 0; k < 3000; k++) pings.start(k, OP.ping).end(); const block = Buffer.from(pings.bytes()); let sending = true; loud.socket.on("data", () => {}); (function more() { if (sending) loud.socket.write(block, more) })()
  let worst = 0; for (let i = 0; i < 60; i++) { const t = performance.now(); await things.put("s", "x"); await (await connect({ port, password: PASSWORD })).close(); worst = Math.max(worst, performance.now() - t) } sending = false; loud.socket.destroy()
  same(worst < 1000, true, `changes and logins beside one who sends all the time: ${worst.toFixed(0)} ms at most`)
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
  const clients = await Promise.all(Array.from({ length: 20 }, () => connect({ port, password: PASSWORD }))); let conflicts = 0
  await Promise.all(clients.map(async c => {
    const p = await c.table("posts", ABOUT)
    for (let i = 0; i < 10;) { const { views } = await p.get(1); try { await c.transaction(t => { t.expect(p, 1, { views }); t.update(p, 1, { views: views + 1 }) }); i++ } catch (e) { if (!(e instanceof ConflictError)) throw e; conflicts++ } }
    await c.close()
  }))
  same([(await posts.get(1)).views, conflicts > 0], [250, true], "200 times one more")
}
{ // who may come in
  await fails(() => connect({ port, password: "wrong" }), /password is wrong/, "a wrong password"); await fails(() => connect({ port }), TypeError, "no password")
  const t = performance.now(), wrong = await raw(Buffer.alloc(64)); same([wrong.length, wrong[60], performance.now() - t > 900], [61, 2, true], "a wrong proof is told so after a second")
  const early = new Writer().start(1, OP.ping).end().bytes(); same((await raw(Buffer.concat([Buffer.alloc(64), early]))).length, 61, "no request is answered before the login")
  same((await raw(Buffer.from("GET / HTTP/1.1\r\n\r\n"), 1500)).length, 60, "something else is no login")
  const from = performance.now(); same([(await raw(null, 14000)).length, performance.now() - from < 13000], [60, true], "a login that never comes is ended")
}
{ // garbage behind a login, and clients that vanish
  for (const junk of [Buffer.from([1, 0, 0, 0, 9]), Buffer.from([255, 255, 255, 255, 1, 2, 3]), Buffer.alloc(40000)]) {
    const c = await connect({ port, password: PASSWORD }), p = await c.table("posts", ABOUT), good = p.get(1), write = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(c), "ask").value
    same((await good).id, 1n, "before"); void write
    const s = await loggedIn(); s.socket.write(junk); same(await Promise.race([s.closed, sleep(3000).then(() => "open")]), "closed", "bytes that are no message close the connection"); await c.close()
  }
  for (let i = 0; i < 30; i++) { const s = await loggedIn(), w = new Writer(); for (let k = 0; k < 50; k++) { w.start(k, OP.ping).end() } s.socket.write(w.bytes().subarray(0, 100 + 7 * i)); if (i % 2) s.socket.resetAndDestroy(); else s.socket.end(); await Promise.race([s.closed, sleep(3000)]) }
  // One that never takes its answers does not stop the others.
  const s = await loggedIn(), w = new Writer(); s.socket.pause(); w.start(1, OP.bucket).short("things").end(); s.socket.write(w.bytes()); await sleep(100)
  const q = new Writer(); for (let k = 0; k < 2000; k++) q.start(k, OP.table).short("posts").long(ABOUT).end(); for (let k = 0; k < 20; k++) s.socket.write(q.bytes())
  const at = performance.now(); for (let i = 0; i < 100; i++) await posts.get(1); same(performance.now() - at < 2000, true, "100 answers beside one who does not listen"); s.socket.destroy()
}
/** A connection of our own after a right login. */
async function loggedIn() {
  const { createHash, createHmac, pbkdf2Sync, randomBytes } = await import("node:crypto"), hmac = (k, x) => createHmac("sha256", k).update(x).digest(), socket = dial(port, "127.0.0.1"), closed = new Promise(done => socket.on("close", () => done("closed")))
  socket.on("error", () => {})
  const hello = await new Promise(done => socket.once("data", done)), mine = randomBytes(32), key = pbkdf2Sync(PASSWORD, hello.subarray(8, 24), hello.readUInt32LE(24), 32, "sha256"), client = hmac(key, "Client Key"), mask = hmac(createHash("sha256").update(client).digest(), Buffer.concat([hello, mine]))
  socket.write(Buffer.concat([mine, client.map((x, i) => x ^ mask[i])])); const answer = await new Promise(done => socket.once("data", done)); same([answer.length, answer[0]], [33, 0], "a login by hand")
  return { socket, closed }
}
{ // backups while others write, new indexes while others ask
  let on = true, wrote = 0; const writer = (async () => { while (on) { await posts.insert({ slug: "w" + wrote }); wrote++ } })()
  await db.backup("monday"); await fails(() => db.backup("monday"), 7, "a second one of that name"); for (const bad of ["", "../x", "a/b", ".x"]) await fails(() => db.backup(bad), 2, `a name like ${bad}`)
  same((await Promise.all([db.backup("a1"), db.ping(), posts.get(1)]))[2].id, 1n, "requests behind a backup")
  const other = await connect({ port, password: PASSWORD }), both = await Promise.allSettled([db.backup("b1"), other.backup("b2")]); same([both.some(r => r.status === "fulfilled"), both.every(r => r.status === "fulfilled" || r.reason.status === 9)], [true, true], "two at once"); on = false; await writer; same(wrote > 0, true, "writes meanwhile")
  // Another description of the same table: the first client is told, and then can open it again.
  const next = await other.table("posts", ABOUT.replace("; unique", ", more i32 = 3; unique") + "; index live, slug")
  await fails(() => posts.get(1), 10, "the old description"); let found = null; for (let i = 0; i < 200 && found === null; i++) try { found = await next.first("live, slug", [true]) } catch (e) { if (e.status !== 11) throw e; await sleep(20) }
  same([found?.slug, found?.more], ["a", 3], "the new index"); posts = next; db.close(); db = other
}
const count = await posts.count()
{ // the end of the server
  same(await start(where), 1, "a second server on the same database"); same(output.includes("another program"), true, "says why")
  const lost = db.ping().then(() => stop()); await lost; await fails(() => posts.get(1), ConnectionError, "no server"); same(output.includes("stopped"), false, "a good end")
  same(await start(where), "ready", "again"); same([await posts.count(), (await posts.get(1)).views], [count, 250], "the same client goes on, and all is there"); await db.close(); await fails(() => db.ping(), /closed/, "closed")
  same(await stop("SIGINT"), 0, "Ctrl-C")
  same(await start(copies + "/monday"), "ready", "a copy opens"); const c = await connect({ port, password: PASSWORD }), p = await c.table("posts", ABOUT); same([(await p.get(1)).views, (await p.count()) <= count], [250, true], "and has the rows"); await c.close(); await stop()
}
{ // a password that the server makes itself
  same(await start(folder + "/own", {}), "ready", "without a password"); const made = /^password (\S+) /m.exec(output)?.[1]; same([made?.length, statSync(folder + "/own.login").mode & 0o777, readFileSync(folder + "/own.login", "utf8").includes(made)], [24, 0o600, false], "made and kept"); const c = await connect({ port, password: made }); await c.close(); await stop()
  same(await start(folder + "/own", {}), "ready", "the next start"); same(output.includes("password"), false, "does not show it"); await (await connect({ port, password: made })).close(); await stop()
  same([await start(folder + "/x", {}, ["--host", "nowhere"]), existsSync(folder + "/x")], [1, false], "a wrong address makes nothing"); same(await start(folder + "/x", {}, ["--prt", "1"]), 1, "a wrong option")
}
console.log(`server: ${checks} checks, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
