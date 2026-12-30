// Many requests that share one sync, on the simulated disk.
import { BAD_ARGUMENT, type Engine, IO_ERROR, OK } from "../src/engine.ts"
import { newCursor, next, seek } from "../src/cursor.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openStore, put, synced, undo, writeGroup } from "../src/store.ts"
import { checkpointCount, checkpointIsOpen, copyCellOut, copyValueOut, durableSeq, lastSeq, rowCount, seenSeq, startSeeing, storeStatus, valueLength } from "../src/access.ts"
import { Shared } from "../src/shared.ts"
import { find } from "../src/tree.ts"
import { simCalls, simCrash, simPlan, simReset } from "../src/disk.ts"
import { LogSync, simLand, simTurns } from "../src/sync.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) }
}
const folder = new Uint8Array([100]), other = new Uint8Array([98]), value = new Uint8Array(100)
const keyOf = (i: number): Uint8Array => new Uint8Array([107, i >> 8, i & 255])
function start(): Engine {
  simReset(3)
  check(create(folder, 256 * 4096) === OK, "create")
  return openStore(folder, 200)
}
const set = (e: Engine, i: number): number => put(e, 0, keyOf(i), 3, value, 100, 0n)
const has = (e: Engine, i: number): boolean => find(e, 0, keyOf(i), 3) !== 0
const turn = (): Promise<void> => new Promise(done => setImmediate(() => done()))
/** Until a sync is under way: at once, or when `Shared` has waited long enough for others. */
async function underWay(): Promise<void> { for (const from = performance.now(); LogSync.busy === 0 && performance.now() < from + 2000;) await turn() }
const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

{ // forty requests of one moment: one write and one sync, and nobody hears before it
  const e = start(), s = new Shared(e, "d")
  let early = 0
  const before = simCalls()
  const all = Array.from({ length: 40 }, async (_, i) => {
    check(set(e, i) === OK, "a change")
    const mine = lastSeq(e), status = await s.saved()
    if (durableSeq(e) < mine) early++
    return status
  })
  check(simCalls() === before, "nothing is written before all have had their turn")
  check((await Promise.all(all)).every(x => x === OK), "all are told OK")
  check(early === 0, "nobody hears before the change is safe")
  check(simCalls() === before + 2, `one write and one sync, not ${simCalls() - before} calls`)
  simCrash()
  const f = openStore(folder, 200)
  for (let i = 0; i < 40; i++) check(has(f, i), `change ${i} is there after a crash`)
  closeStore(f)
}
{ // a reader waits for what it has seen; with nothing open it waits for no disk
  const e = start(), s = new Shared(e, "d")
  const before = simCalls()
  check(await s.saved() === OK && simCalls() === before, "nothing to wait for")
  set(e, 1)
  let told = false
  const writer = s.saved()
  check(has(e, 1), "the reader sees the change")
  const reader = s.saved().then(x => { told = true; check(x === OK && durableSeq(e) === lastSeq(e), "the reader hears when the change is safe") })
  await Promise.resolve()
  check(!told, "the reader is not told at once")
  await Promise.all([writer, reader])
  check(told, "the reader is told")
  closeStore(e)
}
{ // a change made while the others are being told belongs to the next sync
  const e = start(), s = new Shared(e, "d")
  set(e, 1)
  await s.saved()
  set(e, 2)
  const before = simCalls(), second = s.saved()
  check(durableSeq(e) < lastSeq(e), "the second is open")
  check(await second === OK && durableSeq(e) === lastSeq(e) && simCalls() === before + 2, "it has a sync of its own")
  await turn()
  check(simCalls() === before + 2, "and nothing follows")
  closeStore(e)
}
{ // the disk fails: everybody of this sync is told, and everybody after it
  const e = start(), s = new Shared(e, "d")
  set(e, 1)
  check(await s.saved() === OK, "the first is safe")
  simPlan(0, 2)
  set(e, 2)
  const a = s.saved()
  set(e, 3)
  const b = s.saved()
  check(await a === IO_ERROR && await b === IO_ERROR, "both hear of the error")
  check(storeStatus(e) === IO_ERROR && await s.saved() === IO_ERROR, "so does a later one")
  closeStore(e)
}
{ // a transaction that is left open over a wait is a mistake of the program, and nobody is told OK
  const e = start(), s = new Shared(e, "d")
  set(e, 1)
  begin(e, 0n)
  set(e, 2)
  check(await s.saved() === BAD_ARGUMENT, "refused while a transaction is open")
  check(end(e) === OK && await s.saved() === OK && durableSeq(e) === lastSeq(e), "afterwards it works")
  closeStore(e)
}
{ // closing with somebody waiting: told first, and the turn that was planned finds nothing to do
  const e = start(), s = new Shared(e, "d")
  set(e, 1)
  const a = s.saved()
  check(s.close() === OK && await a === OK, "told before it is closed")
  await turn()
  check(await s.saved() === BAD_ARGUMENT && s.close() === BAD_ARGUMENT, "closed is closed")
  simCrash()
  const f = openStore(folder, 200)
  check(has(f, 1), "the change is there")
  closeStore(f)
}
{ // while a sync is under way the next requests are served, and what they change waits for the next one
  const e = start(), s = new Shared(e, "d"), told: string[] = []
  simTurns(-1)
  set(e, 1)
  const a = s.saved().then(x => told.push(`a${x}`))
  await turn()
  check(told.length === 0 && durableSeq(e) < lastSeq(e), "the first is under way")
  const reader = s.saved().then(x => told.push(`r${x}`))
  check(set(e, 2) === OK, "a change meanwhile")
  const b = s.saved().then(x => told.push(`b${x}`)), before = simCalls()
  await turn()
  await turn()
  check(told.length === 0 && simCalls() === before, "and nobody hears, and no second sync starts")
  simLand()
  await turn()
  check(told.join() === "a0,r0" && Number(durableSeq(e)) === 1, `the first and its reader hear, not the second: ${told}`)
  await underWay()
  simLand()
  await Promise.all([a, b, reader])
  check(told.join() === "a0,r0,b0" && durableSeq(e) === lastSeq(e), "then the second")
  simTurns(1)
  closeStore(e)
}
{ // what piles up during one sync is one group, however much: nobody waits for the disk in between, and all of it is there after a crash
  const big = new Uint8Array(100_000).map((_, i) => i * 31 & 255), N = 36, back = new Uint8Array(100_000)
  const sizeOf = (i: number): number => i < 12 ? 300 + i : big.length - i // short ones first: of those a power failure leaves some
  const setBig = (e: Engine, i: number): number => { const b = begin(e, 0n), x = put(e, 0, keyOf(i), 3, big, sizeOf(i), 0n); return b === OK && x === OK ? end(e) : x }
  const hasBig = (f: Engine, i: number): boolean => {
    const at = find(f, 0, keyOf(i), 3)
    return at !== 0 && valueLength(f, at) === sizeOf(i) && copyValueOut(f, at, back) && back.every((x, k) => k >= sizeOf(i) || x === big[k])
  }
  let some = 0, none = 0, whole = 0
  for (let seed = 1; seed <= 40; seed++) {
    simReset(seed)
    check(create(folder, 4 * 1048576) === OK, "create")
    const e = openStore(folder, 1600), s = new Shared(e, "d"), checkpoints = checkpointCount(e)
    simTurns(-1)
    set(e, 1)
    const a = s.saved()
    await turn()
    const before = simCalls()
    for (let i = 2; i < N; i++) check(setBig(e, i) === OK, "a long text during the sync")
    check(simCalls() === before && checkpointCount(e) === checkpoints && !checkpointIsOpen(e), `${simCalls() - before} calls of the disk while a sync was under way`)
    const b = s.saved()
    simLand()
    simTurns(1)
    if (seed % 2 === 0) check(await a === OK && await b === OK, "all are told")
    else { // the power goes before the sync of the large group
      check(await a === OK, "the first is told")
      await underWay()
    }
    simCrash()
    const f = openStore(folder, 1600)
    let there = 2
    while (there < N && hasBig(f, there)) there++
    check(storeStatus(f) === OK && has(f, 1) && Number(rowCount(f, 0)) === there - 1, `seed ${seed}: ${there} and ${rowCount(f, 0)} rows after a crash, status ${storeStatus(f)}`)
    if (seed % 2 === 0) check(there === N, `seed ${seed}: only ${there} of the changes that were told`)
    else if (there === 2) none++; else if (there === N) whole++; else some++
    closeStore(f)
    simReset(1)
    s.close()
  }
  check(some > 3 && none > 3, `the large group was never there in part: ${none} ${some} ${whole}`)
  { // so many changed pages that a checkpoint is due: it begins with the next group, not in the middle of a request
    simReset(1)
    check(create(folder, 4 * 1048576) === OK, "create")
    const e = openStore(folder, 200), s = new Shared(e, "d"), before = simCalls()
    for (let i = 12; i < 26; i++) check(setBig(e, i) === OK, "a long text")
    check(simCalls() === before && !checkpointIsOpen(e), `${simCalls() - before} calls of the disk in the middle of requests`)
    check(await s.saved() === OK && (checkpointIsOpen(e) || checkpointCount(e) > 1), "the checkpoint was due")
    check(s.close() === OK, "close")
  }
  // More than the buffer has: then it is written after all.
  simReset(1)
  check(create(folder, 1048576) === OK, "create")
  const e = openStore(folder, 1600), s = new Shared(e, "d")
  simTurns(-1)
  set(e, 1)
  const a = s.saved()
  await turn()
  for (let i = 2; i < 60; i++) check(setBig(e, i) === OK, "more than fits")
  check(checkpointCount(e) > 0 && durableSeq(e) > 1n, "a checkpoint made it safe")
  for (let i = 2; i < 60; i++) check(hasBig(e, i), `text ${i} is there`)
  simLand()
  check(await a === OK, "and the first is told")
  simTurns(1)
  check(s.close() === OK, "close")
}
{ // a checkpoint, a commit and the end of the database do not wait for the sync that is under way, and are right without it
  for (const how of ["checkpoint", "commit", "close"] as const) {
    const e = start(), s = new Shared(e, "d")
    simTurns(-1)
    set(e, 1)
    const a = s.saved()
    await turn()
    set(e, 2)
    const b = s.saved()
    if (how === "close") check(s.close() === OK && await a === OK && await b === OK, "both are told at the end")
    else check((how === "commit" ? commit(e) : checkpoint(e)) === OK && durableSeq(e) === lastSeq(e), `${how} makes all of it safe`)
    simCrash()
    const f = openStore(folder, 200)
    check(has(f, 1) && has(f, 2), `both are there after ${how} and a crash`)
    closeStore(f)
    simLand()
    simTurns(1)
    if (how !== "close") {
      check(await a === OK && await b === OK, `told after ${how}`)
      closeStore(e)
    }
  }
}
{ // the same without a change after the sync began: a commit has to wait all the same, and the late sync takes nothing back
  const e = start(), s = new Shared(e, "d")
  simTurns(-1)
  set(e, 1)
  const a = s.saved()
  await turn()
  check(commit(e) === OK && durableSeq(e) === lastSeq(e), "a commit during the sync")
  set(e, 2)
  check(commit(e) === OK, "and one more")
  simLand()
  check(await a === OK && durableSeq(e) === lastSeq(e), "what was safe stays safe")
  set(e, 3)
  void s.saved()
  await underWay()
  check(commit(e) === OK, "a commit during the next sync")
  simCrash()
  const f = openStore(folder, 200)
  check(has(f, 1) && has(f, 2) && has(f, 3), "all are there after a crash")
  closeStore(f)
  simLand()
  simTurns(1)
  closeStore(e)
}
{ // the disk fails while the database closes: those who wait hear of it
  const e = start(), s = new Shared(e, "d")
  set(e, 1)
  const a = s.saved()
  simPlan(0, 2)
  check(s.close() === IO_ERROR && await a === IO_ERROR, "told of the error at the end")
}
{ // the sync under way fails: neither its requests nor later ones are told OK, also when a commit came in between
  for (const between of [false, true]) {
    const e = start(), s = new Shared(e, "d")
    simTurns(-1)
    set(e, 1)
    const a = s.saved()
    await turn()
    set(e, 2)
    const b = s.saved()
    if (between) check(commit(e) === OK, "a commit in between")
    simPlan(0, 1)
    simLand()
    check(await a === IO_ERROR && await b === IO_ERROR && storeStatus(e) === IO_ERROR, "both hear of the error")
    simTurns(1)
    closeStore(e)
  }
}
{ // the next sync waits for those who were just told and come back at once, but not for ever; who is alone does not wait
  const e = start(), s = new Shared(e, "d")
  let n = 0, told = 0
  const save = (): Promise<unknown> => { set(e, n++); return s.saved().then(x => { check(x === OK, "told OK"); told++ }) }
  simTurns(-1)
  const first = [save(), save(), save()]
  await turn()
  const second = [save(), save()] // they come during the sync
  await pause(400)
  simLand()
  await Promise.all(first)
  for (let i = 0; i < 5; i++) await turn()
  check(LogSync.busy === 0, "it waits for the three")
  second.push(save(), save())
  for (let i = 0; i < 5; i++) await turn()
  check(LogSync.busy === 0, "one is missing")
  second.push(save())
  await turn()
  check(LogSync.busy === 1, "with all of them it begins at once")
  const third = [save()]
  await pause(200)
  simLand()
  await Promise.all(second)
  check(told === 8 && durableSeq(e) === 8n, "one sync for five")
  await turn()
  check(LogSync.busy === 0, "it waits again")
  const from = performance.now()
  await underWay()
  check(LogSync.busy === 1 && performance.now() - from < 150, "nobody comes, and it begins without them")
  simLand()
  await Promise.all(third)
  for (let i = 0; i < 3; i++) {
    const alone = save()
    await turn()
    check(LogSync.busy === 1, "who is alone does not wait")
    await pause(50)
    simLand()
    await alone
  }
  const last = [save(), save()]
  await turn()
  void save()
  await pause(200)
  simLand()
  await Promise.all(last)
  await turn()
  check(LogSync.busy === 0 && s.close() === OK && told === 14, "closing while the next sync waits for others")
  await pause(80)
  check(LogSync.busy === 0, "and nothing follows")
  simTurns(1)
}
{ // a request waits only for what it has seen or changed itself
  const e = start(), s = new Shared(e, "d")
  simTurns(-1)
  for (let i = 0; i < 400; i++) set(e, i)
  check(commit(e) === OK, "rows on several pages")
  const writer = s.request(), near = s.request(), far = s.request(), told: string[] = []
  writer.run(() => set(e, 1))
  check(writer.run(() => has(e, 399)), "it reads elsewhere afterwards, and still has to wait for its change")
  void writer.saved().then(() => told.push("writer"))
  check(near.run(() => has(e, 1)) && far.run(() => has(e, 399)), "both read")
  void near.saved().then(() => told.push("near"))
  void far.saved().then(() => told.push("far"))
  await turn()
  check(told.join() === "far", `only the reader of another page is told before the sync: ${told}`)
  // Its own later look at the changed page counts too, and what others do in between does not.
  far.run(() => has(e, 2))
  near.run(() => has(e, 398))
  void far.saved().then(() => told.push("far again"))
  await turn()
  check(told.length === 1, "it waits after it has seen the change")
  simLand()
  await turn()
  check(told.join() === "far,writer,near,far again", `then all are told: ${told}`)
  simTurns(1)
  s.close()
}
// What anybody sees is as it is on the disk for sure, or they know that it is not. Random changes, also taken back, of a few
// trees that grow, shrink and get empty, against two models: all changes, and those that are safe.
let looks = 0, differ = 0, needless = 0
for (let seed = 1; seed <= 60; seed++) {
  let x = (Math.imul(seed, 0x9e3779b1) | 1) >>> 0
  const random = (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  const e = start(), c = newCursor(), out = new Uint8Array(20000), long = new Uint8Array(9000), space = 1 + random(seed % 3 === 0 ? 3 : 300)
  type Change = [seq: bigint, id: number, value: string | null]
  const all = new Map<number, string>(), safe = new Map<number, string>()
  let open: Change[] = [], flight = -1n
  const settle = (): void => {
    const done = durableSeq(e)
    for (const [seq, id, v] of open) if (seq <= done) { if (v === null) safe.delete(id); else safe.set(id, v) }
    open = open.filter(o => o[0] > done)
  }
  const change = (inside: Change[] | null): void => {
    const t = random(3), i = random(space), id = t * 1000 + i, gone = random(5) < (seed % 5), n = random(8) === 0 ? 2000 + random(7000) : 8 + random(300)
    const tag = random(1 << 30)
    new DataView(long.buffer).setUint32(0, tag)
    const status = gone ? del(e, t, keyOf(i), 3, 0n) : put(e, t, keyOf(i), 3, long, n, 0n)
    if (status !== OK) return
    const v = gone ? null : `${tag} ${n}`
    if (inside !== null) inside.push([0n, id, v])
    else { open.push([lastSeq(e), id, v]); if (v === null) all.delete(id); else all.set(id, v) }
  }
  for (let step = 0; step < 400; step++) {
    const what = random(20)
    if (what < 9) change(null)
    else if (what < 12) {
      if (begin(e, 0n) !== OK) continue
      const inside: Change[] = []
      for (let n = random(12); n > 0; n--) change(inside)
      const keep = random(2) === 0
      if ((keep ? end(e) : undo(e)) === OK && keep) for (const [, id, v] of inside) { open.push([lastSeq(e), id, v]); if (v === null) all.delete(id); else all.set(id, v) }
    } else if (what === 12 && flight < 0n) {
      if (writeGroup(e) === OK && durableSeq(e) < lastSeq(e)) flight = lastSeq(e)
    } else if (what < 15 && flight >= 0n) {
      synced(e, flight, true)
      flight = -1n
    } else if (what === 15 && random(6) === 0) commit(e)
    settle()
    // One look: a row, or some rows in order. What it finds is right by `all`; is it the same by `safe`?
    startSeeing(e, 0n)
    const t = random(3), from = random(space), most = random(3) === 0 ? 1 + random(20) : 0
    const want = (m: Map<number, string>): string => {
      if (most === 0) return m.get(t * 1000 + from) === undefined ? "" : String(from)
      return [...m.keys()].filter(id => id >= t * 1000 + from && id < t * 1000 + 1000).sort((a, b) => a - b).slice(0, most).map(id => id % 1000).join()
    }
    const same = (): boolean => {
      if (most === 0) return all.get(t * 1000 + from) === safe.get(t * 1000 + from)
      const ids = want(all)
      return ids === want(safe) && ids.split(",").every(i => i === "" || all.get(t * 1000 + Number(i)) === safe.get(t * 1000 + Number(i)))
    }
    const found: number[] = []
    if (most === 0) { if (find(e, t, keyOf(from), 3) !== 0) found.push(from) }
    else {
      seek(e, c, t, keyOf(from), 3)
      for (let at = next(e, c); at !== 0 && found.length < most; at = next(e, c)) { copyCellOut(e, at, out); found.push(out[5] << 8 | out[6]) }
    }
    check(found.join() === want(all), `seed ${seed} step ${step}: found ${found}, not ${want(all)}`)
    const waits = seenSeq(e) > durableSeq(e)
    looks++
    if (!same()) { differ++; check(waits, `seed ${seed} step ${step}: tree ${t} from ${from}, ${most} rows: not on the disk yet, and nobody says so`) }
    else if (waits) needless++
  }
  if (flight >= 0n) synced(e, flight, true)
  closeStore(e)
}
check(differ > 2000 && looks - differ - needless > 2000, "all three cases are frequent")
console.log(`shared: ${looks} looks, ${differ} at something that is not on the disk yet, ${needless} waited without need`)
// Random requests with syncs that take 0 to 4 turns, until the power goes: every change that was told OK is there, and no
// change without all before it. The log is small, so that checkpoints fall into syncs.
let crashes = 0, inFlight = 0, lost = 0
for (let seed = 1; seed <= 500; seed++) {
  let x = (Math.imul(seed, 0x9e3779b1) | 1) >>> 0
  const random = (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  simReset(seed)
  check(create(folder, 256 * 4096) === OK, "create")
  const e = openStore(folder, 200), s = new Shared(e, "d"), first = LogSync.open
  let confirmed = 0, made = 0
  simPlan(1 + random(40), 0)
  const big = new Uint8Array(1500)
  while (storeStatus(e) === OK && made < 2000) {
    simTurns(random(5))
    for (let n = random(8); n > 0; n--) {
      const i = made
      if (put(e, 0, keyOf(i), 3, big, 1 + random(1500), 0n) !== OK) break
      made++
      void s.saved().then(status => { if (status === OK && i + 1 > confirmed) confirmed = i + 1 })
      if (random(200) === 0) commit(e)
      if (random(200) === 0) checkpoint(e)
    }
    await turn()
  }
  check(storeStatus(e) !== OK, "the power went")
  if (LogSync.busy > 0) inFlight++
  const promised = confirmed
  simCrash()
  const f = openStore(folder, 200)
  check(storeStatus(f) === OK, `opens after a crash, seed ${seed}`)
  let there = 0
  while (there < made + 1 && has(f, there)) there++
  if (there < promised) { lost++; check(false, `seed ${seed}: told of ${promised} changes, ${there} are there`) }
  for (let i = there; i <= made; i++) check(!has(f, i), `seed ${seed}: change ${i} is there without ${there}`)
  closeStore(f)
  for (let i = 0; i < 6; i++) await turn() // the sync under way ends, and finds the disk it had no longer
  crashes++
  check(confirmed === promised, `seed ${seed}: nobody is told OK after the power went`)
  s.close()
  check(LogSync.open === first - 1 && LogSync.busy === 0, "closed")
}
// A copy between the requests: they go on being saved, and when the promise says OK the copy has all from before it, and nothing
// without what came before. In half of the seeds the power goes meanwhile.
let copies = 0, noCopies = 0, during = 0
for (let seed = 1; seed <= 120; seed++) {
  let x = (Math.imul(seed, 0x9e3779b1) | 1) >>> 0
  const random = (n: number): number => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  simReset(seed); simPlan(0, 0)
  check(create(folder, 256 * 4096) === OK, "create")
  const e = openStore(folder, 200), s = new Shared(e, "d"), big = new Uint8Array(1500)
  let confirmed = 0, made = 0, result = -1
  const save = (): void => {
    const i = made
    if (put(e, 0, keyOf(i), 3, big, 1 + random(1500), 0n) !== OK) return
    made++
    void s.saved().then(status => { if (status === OK && i + 1 > confirmed) confirmed = i + 1 })
  }
  for (let i = random(600); i > 0; i--) save()
  await s.saved()
  const wanted = made
  if (seed % 2 === 0) simPlan(1 + random(60), 0)
  void s.backup(other).then(status => { result = status })
  if (seed % 2 === 1) check(await s.backup(other) === BAD_ARGUMENT, "a second one meanwhile")
  for (let i = 0; i < 3000 && result < 0; i++) { simTurns(random(5)); if (seed % 5 !== 0) for (let n = random(6); n > 0; n--) save(); await new Promise(done => setTimeout(done, 0)) }
  check(result >= 0, `seed ${seed}: it has no end`)
  if (seed % 2 === 1) check(result === OK && storeStatus(e) === OK, `seed ${seed}: the copy gives ${result}`)
  for (let i = 0; i < 8; i++) await turn()
  if (made > wanted) during++
  const told = confirmed
  simCrash()
  const f = openStore(folder, 400), c = openStore(other, 400)
  let there = 0, copied = 0
  while (there <= made && has(f, there)) there++
  check(storeStatus(f) === OK && there >= told, `seed ${seed}: told of ${told} changes, ${there} are there`)
  if (storeStatus(c) === OK) {
    copies++
    while (copied <= made && has(c, copied)) copied++
    check(copied >= wanted && Number(rowCount(c, 0)) === copied, `seed ${seed}: the copy has ${copied} of ${wanted}, and ${rowCount(c, 0)} rows`)
  } else { noCopies++; check(result !== OK, `seed ${seed}: a copy that is done cannot be opened`) }
  closeStore(f); closeStore(c); s.close()
}
{ // closed while a copy is made
  simReset(1); simPlan(0, 0)
  check(create(folder, 256 * 4096) === OK, "create")
  const e = openStore(folder, 200), s = new Shared(e, "d"), copy = s.backup(other)
  check(s.close() === OK && await copy === BAD_ARGUMENT && await s.backup(other) === BAD_ARGUMENT, "the close ends it")
}
check(copies > 70 && noCopies > 20 && during > 60, `the cases are missing: ${copies}, ${noCopies}, ${during}`)
console.log(`shared: ${copies} copies between requests, ${noCopies} not done when the power went`)
check(inFlight > 30, `the power went during a sync only ${inFlight} times`)
console.log(`shared: ${crashes} power failures, ${inFlight} during a sync, ${lost} with a loss`)
console.log(`shared: ${checks} checks, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
