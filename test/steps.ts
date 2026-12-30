// steps.ts [first seed] [seeds] [every]: checkpoints that go on in small steps between changes, on the simulated disk. The power goes at
// every single call of a run (or every third, …), in turn; then each call fails in turn. After each, the database must have a state that it went
// through, not older than the last confirmed one. With 1 as the first seed fixed cases come before it; they show that steps are taken at all, and that a page which changes
// while it waits for the journal goes there as it was.
import { type Engine, IO_ERROR, OK } from "../src/engine.ts"
import { closeStore, checkpoint, commit, create, del, openStore, put } from "../src/store.ts"
import { checkpointCount, checkpointIsOpen, copyValueOut, durableSeq, lastSeq, savedEarly, storeStatus, waitForSyncs } from "../src/access.ts"
import { find } from "../src/tree.ts"
import { treeProblem } from "../src/check.ts"
import { beginCheckpoint, finishCheckpoint } from "../src/checkpoint.ts"
import { simByte, simBytes, simCalls, simCrash, simPlan, simReset, simSize, simSyncIsSlow } from "../src/disk.ts"

let checks = 0, failed = 0, place = "fixed", rng = 1
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log(`FAILED ${place}: ${what}`) } }
function random(n: number): number { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) % n }
const folder = new Uint8Array([100]), key = new Uint8Array(8), value = new Uint8Array(65536), got = new Uint8Array(262144)
function keyOf(k: number): Uint8Array { key.fill(9); key[6] = k >>> 8; key[7] = k & 255; return key }
function sizeOf(n: number): number { return n % 61 === 0 ? 5000 + n * 37 % 50000 : 700 + n * 37 % 900 } // some are long

/** Change `n` of a run: a put or a delete of a key, which follow from the seed and n. With an even seed the tree grows and shrinks again and again. */
const change = (seed: number, n: number, keys: number): [key: number, put: boolean] => { const x = Math.imul(n ^ seed, 0x9e3779b1) >>> 0; return [seed === 11 && n % 3000 > 1000 ? (x >>> 8) % 10 : (x >>> 8) % keys, (x & 15) < (seed % 2 === 1 ? 13 : n % 700 < 400 ? 15 : 1) || n < keys / 2] }
function make(e: Engine, seed: number, n: number, keys: number): number {
  const [k, isPut] = change(seed, n, keys)
  if (isPut) { value.fill(n & 255, 0, sizeOf(n)); value[0] = n >>> 8; return put(e, 1, keyOf(k), 8, value, sizeOf(n), 0n) }
  const s = del(e, 1, keyOf(k), 8, 0n)
  return s === 1 ? put(e, 1, keyOf(k), 8, value, 0, 0n) : s // so that each has a number
}
/** The rows after change `seq`, as the numbers of the changes they are from. */
function compare(e: Engine, seed: number, keys: number): void {
  const seq = Number(lastSeq(e)), rows = new Map<number, number>()
  for (let n = 1; n <= seq; n++) { const [k, isPut] = change(seed, n, keys); if (isPut) rows.set(k, n); else if (rows.has(k)) rows.delete(k); else rows.set(k, -n) }
  check(treeProblem(e) === 0, `tree problem ${treeProblem(e)} at ${seq}`)
  for (let k = 0; k < keys; k++) {
    const at = find(e, 1, keyOf(k), 8), n = rows.get(k)
    if ((at !== 0) !== (n !== undefined)) { check(false, `key ${k} at ${seq}`); return }
    if (n === undefined || n < 0) continue
    copyValueOut(e, at, got)
    check(got[0] === n >>> 8 && got[1] === (n & 255) && got[sizeOf(n) - 1] === (n & 255), `key ${k} has another value at ${seq}`)
  }
}

const first = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 6), every = Number(process.argv[4] ?? 1)
if (first === 1) fixedCases()
function fixedCases(): void {
  { // a large checkpoint goes on over many commits, new changes are in the other log meanwhile, and pages are saved before they change
    simReset(1); check(create(folder, 4096 * 2000) === OK, "create")
    const e = openStore(folder, 1200), keys = 5000
    let n = 0, open = 0, before = checkpointCount(e), longest = 0
    while (n < 16000 && failed === 0) {
      for (let i = 0; i < 20; i++) check(make(e, 5, ++n, keys) === OK, "change")
      const calls = simCalls()
      check(commit(e) === OK && durableSeq(e) === lastSeq(e), "commit")
      longest = Math.max(longest, simCalls() - calls)
      if (checkpointIsOpen(e)) open++
    }
    check(checkpointCount(e) - before > 2 && open > 100, `${checkpointCount(e) - before} checkpoints, open after ${open} commits`)
    check(savedEarly(e) > 300, `${savedEarly(e)} pages were saved before a change`)
    check(longest <= 80, `a commit makes ${longest} calls`)
    compare(e, 5, keys)
    check(checkpoint(e) === OK && !checkpointIsOpen(e), "a full checkpoint ends the open one")
    compare(e, 5, keys); check(closeStore(e) === OK, "close")
    const f = openStore(folder, 1200); compare(f, 5, keys); closeStore(f)
  }
  // No call has to do much more than its share: with commits all the time, without any, with a small log, with a log that fills
  // while few pages change, and when syncs take long.
  for (const [what, seed, commits, blocks, patient] of [["commits", 5, 20, 2000, false], ["no commits", 5, 0, 2000, false], ["a small log", 5, 25, 500, false], ["few pages", 11, 25, 500, false], ["slow syncs", 5, 5, 700, true]] as const) {
    place = what
    simReset(2); simSyncIsSlow(patient); check(create(folder, 4096 * blocks) === OK, "create")
    const e = openStore(folder, 1200), spread = 3000
    if (!patient) waitForSyncs(e)
    let n = 0, longest = 0, most = 0
    for (; n < 3000 && failed === 0; ) { make(e, seed, ++n, spread); if (n % 50 === 0) commit(e) }
    const before = checkpointCount(e)
    while (n < 11000 && failed === 0) {
      const calls = simCalls()
      simBytes()
      check(make(e, seed, ++n, spread) === OK && (commits === 0 || n % commits !== 0 || commit(e) === OK), "change")
      longest = Math.max(longest, simCalls() - calls)
      most = Math.max(most, simBytes())
    }
    check(checkpointCount(e) > before, `${checkpointCount(e) - before} checkpoints`)
    // Without commits a call writes a whole group of 1 MB, an eighth of this log, and with it three eighths of the checkpoint, in steps of 1 MB.
    check(longest <= 140 && most <= (commits === 0 ? 4.2 : 2.2) * 1048576, `a change makes ${longest} calls and writes ${(most / 1048576).toFixed(1)} MB`)
    compare(e, seed, spread); closeStore(e)
  }
  simSyncIsSlow(false)
  // A free page that is used again, and a page that becomes free, just after the checkpoint began: `pages` and the log must fit.
  for (const reuse of [true, false]) {
    place = reuse ? "a page used again" : "a page set free"
    simReset(3); create(folder, 4096 * 1000)
    let e = openStore(folder, 400)
    const fillUp = (from: number, to: number): void => { for (let k = from; k < to; k++) { value.fill(k & 255, 0, 1000); check(put(e, 1, keyOf(k), 8, value, 1000, 0n) === OK, "put") } }
    const clear = (): void => { for (let k = 5; k < 300; k++) check(del(e, 1, keyOf(k), 8, 0n) === OK, "delete") }
    fillUp(0, 300)
    if (reuse) clear()
    check(commit(e) === OK && beginCheckpoint(e, true) === OK && savedEarly(e) === 0, "begin")
    if (reuse) fillUp(5, 200); else clear()
    check(savedEarly(e) > 3 && commit(e) === OK && finishCheckpoint(e) === OK && closeStore(e) === OK, "end")
    e = openStore(folder, 400)
    check(treeProblem(e) === 0, "tree problem " + treeProblem(e))
    for (let k = 0; k < 300; k++) { const at = find(e, 1, keyOf(k), 8); check((at !== 0) === (k < (reuse ? 200 : 5)), "key " + k); if (at !== 0) { copyValueOut(e, at, got); check(got[0] === (k & 255) && got[999] === (k & 255), "value " + k) } }
    closeStore(e)
  }
  // Another full checkpoint while one is open. The power goes at each of its calls, and then each of them fails: no failure may
  // be passed over, and what was confirmed in the second log must be there.
  for (const how of ["cut", "fail"]) for (let at = 1, last = 0; last === 0 && failed === 0; at++) {
    place = `full checkpoint, ${how} ${at}`
    simReset(at); create(folder, 4096 * 400)
    let e = openStore(folder, 400), n = 0
    while (n < 300) make(e, 5, ++n, 200)
    check(commit(e) === OK && beginCheckpoint(e, true) === OK, "begin")
    while (n < 340) make(e, 5, ++n, 200)
    check(commit(e) === OK, "commit")
    simPlan(how === "cut" ? at : 0, how === "fail" ? at : 0)
    const status = checkpoint(e)
    if (simCalls() < at) { last = 1; check(status === OK && at > 10, "all calls were met") } else check(status === IO_ERROR, `the full checkpoint gives ${status}`)
    closeStore(e); simCrash(); simPlan(0, 0)
    e = openStore(folder, 400)
    check(storeStatus(e) === OK && Number(lastSeq(e)) === 340, `status ${storeStatus(e)}, ${lastSeq(e)} of 340`)
    if (failed === 0) compare(e, 5, 200)
    closeStore(e)
  }
  { // after a full checkpoint nothing is left: the next one writes the meta page alone; and it makes all changes safe
    place = "nothing left"
    simReset(1); create(folder, 4096 * 100)
    const e = openStore(folder, 100)
    for (let n = 1; n <= 60; n++) make(e, 5, n, 50)
    check(checkpoint(e) === OK && durableSeq(e) === lastSeq(e) && simByte(1, 16) > 3 && checkpoint(e) === OK && simByte(1, 16) === 1, `${simByte(1, 16)} pages`)
    closeStore(e)
  }
  { // The power goes before the second log is safe: its header is lost and its records are there. They must never count again,
    // not after the next crash either: a new log must not have the same number. Found by crash.ts, seed 2028.
    place = "leftovers of a log"
    let lost = 0
    for (let seed = 0; seed < 600 && failed === 0; seed++) {
      simReset(seed + 1); create(folder, 4096 * 400)
      let e = openStore(folder, 400)
      const one = (k: number, fill: number): void => { value.fill(fill, 0, 3000); check(put(e, 1, keyOf(k), 8, value, 3000, 0n) === OK, "put") }
      for (let k = 0; k < 20; k++) one(k, 1)
      check(commit(e) === OK && beginCheckpoint(e, true) === OK, "begin")
      for (let k = 100; k < 106; k++) one(k, 2)
      simPlan(2, 0) // the group is written, its sync does not come
      check(commit(e) !== OK, "a commit without power")
      closeStore(e); simCrash(); simPlan(0, 0)
      e = openStore(folder, 400)
      const seq = Number(lastSeq(e))
      check(storeStatus(e) === OK && seq >= 20, `status ${storeStatus(e)}, ${seq} of 20`)
      if (seq === 20) lost++
      const mine = seed % 2 // one change of this life is safe, or none
      if (mine === 1) { one(200, 3); check(commit(e) === OK, "commit") }
      closeStore(e); simCrash()
      e = openStore(folder, 400)
      check(storeStatus(e) === OK && Number(lastSeq(e)) === seq + mine, `seed ${seed}: status ${storeStatus(e)}, change ${lastSeq(e)}, there were ${seq + mine}`)
      for (let k = 100; k < 106; k++) check((find(e, 1, keyOf(k), 8) !== 0) === (k < 100 + seq - 20), `seed ${seed}: key ${k} came back`)
      closeStore(e)
    }
    check(lost > 20, `${lost} times all of them were lost`)
  }
  { // a close leaves no journal, unless a checkpoint is open or something has failed: then the next open needs it
    place = "the journal after a close"
    for (const how of ["closed", "open", "failed", "cut"]) for (let seed = 0; seed < 12 && failed === 0; seed++) {
      simReset(seed + 1); create(folder, 4096 * 400)
      let e = openStore(folder, 400)
      for (let n = 1; n <= 200; n++) make(e, 5, n, 100)
      check(commit(e) === OK && checkpoint(e) === OK && simSize(1) > 3 * 16384, "a journal")
      for (let n = 201; n <= 260; n++) make(e, 5, n, 100)
      check(commit(e) === OK, "commit")
      if (how === "open") {
        check(beginCheckpoint(e, true) === OK, "begin")
        for (let i = 0; i < 40; i++) make(e, 5, 261 + i, 100)
        commit(e)
      }
      if (how === "failed") { make(e, 5, 261, 100); simPlan(0, 1); check(commit(e) === IO_ERROR, "a commit that fails"); simPlan(0, 0) }
      if (how === "cut") simPlan(1, 0)
      const sure = Number(durableSeq(e))
      closeStore(e)
      check((simSize(1) === 0) === (how === "closed"), `${how}: ${simSize(1)} bytes`)
      if (how === "cut" || seed % 3 !== 0) simCrash()
      simPlan(0, 0)
      e = openStore(folder, 400)
      check(storeStatus(e) === OK && Number(lastSeq(e)) >= sure, `${how}: status ${storeStatus(e)}, ${lastSeq(e)} of ${sure}`)
      if (failed === 0) compare(e, 5, 100)
      closeStore(e)
    }
  }
  { // a crash while two logs are in use, and another in the middle of the open: the first log must stay until nobody needs it
    let twoLogs = 0
    for (let i = 0; i < 180 && failed === 0; i++) {
      const cut = 1 + (i % 3 === 0 ? i / 3 : i % 9)
      place = `open cut at ${cut}, ${i}`
      simReset(i + 1); create(folder, 4096 * 400)
      let e = openStore(folder, 400), n = 0
      while (!(checkpointIsOpen(e) && n > 700) && n < 5000) { make(e, 7, ++n, 900); if (n % 7 === 0) commit(e) }
      for (let i = 0; i < 6; i++) make(e, 7, ++n, 900)
      commit(e); if (checkpointIsOpen(e)) twoLogs++
      const sure = Number(durableSeq(e))
      closeStore(e); simCrash()
      simPlan(cut, 0); e = openStore(folder, 400); closeStore(e); simCrash(); simPlan(0, 0)
      e = openStore(folder, 400)
      check(storeStatus(e) === OK && Number(lastSeq(e)) >= sure, `status ${storeStatus(e)}, ${lastSeq(e)} of ${sure}`)
      if (failed === 0) compare(e, 7, 900)
      closeStore(e)
    }
    check(twoLogs === 180, `${twoLogs} crashes with an open checkpoint`)
  }
}

let runs = 0, inside = 0, tail = 0
for (let seed = first; seed < first + seeds && failed === 0; seed++) {
  for (const how of ["cut", "fail", "fail and cut"]) for (let at = 1, last = 0; failed === 0; at += every) {
    place = `seed ${seed} ${how} ${at}`
    rng = Math.imul(seed, 0x9e3779b1) | 1
    const small = seed % 3 === 0, frames = small ? 56 + random(40) : 60 + random(400), keys = small ? 1500 : 100 + random(1500), log = 4096 * (20 + random(300)), group = random(3) === 0 ? 300 : 1 + random(12), changes = 1500, full = random(2) === 0 ? 400 : 60
    simReset(seed * 1000 + at); simSyncIsSlow(random(2) === 0)
    check(create(folder, log) === OK, "create")
    let e = openStore(folder, frames), n = 0
    if (random(2) === 0) waitForSyncs(e)
    for (let i = 0; i < keys / 2; i++) make(e, seed, ++n, keys)
    commit(e)
    simPlan(how === "cut" ? at : how === "fail" ? 0 : at + 1 + random(12), how === "cut" ? 0 : at)
    let status = OK, sure = Number(durableSeq(e)), open = false
    while (status === OK && n < changes) {
      open = checkpointIsOpen(e)
      status = make(e, seed, n + 1, keys)
      if (status === OK) { n++; if (random(group) === 0) status = commit(e) }
      sure = Number(durableSeq(e))
      if (status === OK && random(full) === 0) status = checkpoint(e)
    }
    if (status === OK) { last = commit(e); if (last === OK) { closeStore(e); break } } // this call is behind the end of the run
    check(commit(e) === IO_ERROR, "an error stays")
    sure = Math.max(sure, Number(durableSeq(e)))
    runs++; if (open) inside++
    closeStore(e); simCrash(); simPlan(0, 0)
    e = openStore(folder, frames)
    const seq = Number(lastSeq(e))
    check(storeStatus(e) === OK && seq >= sure && seq <= n + 1, `status ${storeStatus(e)}, ${seq} is there, ${sure} was confirmed, ${n} made`)
    if (seq < n) tail++
    if (failed === 0) compare(e, seed, keys)
    if (failed === 0) { for (let i = 0; i < 50; i++) make(e, seed, Number(lastSeq(e)) + 1, keys); check(commit(e) === OK, "it goes on"); compare(e, seed, keys) }
    closeStore(e)
  }
}
console.log(`steps: ${checks} checks, ${failed} failed, ${runs} runs that ended at a call, ${inside} with an open checkpoint, ${tail} times the last changes were gone`)
if (seeds >= 6 && every === 1 && (inside < 200 || tail < 100)) { console.log("FAILED: the hard cases are missing"); failed++ }
if (failed > 0) process.exit(1)
