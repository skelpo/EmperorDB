// large.ts [every]: transactions that are larger than a record of the log, and values that are, on the simulated disk. They go to the
// pages at once, so a power cut at any call, or any call that fails, must leave all of one or nothing.
import { type Engine, IO_ERROR, OK, TOO_LARGE } from "../src/engine.ts"
import { begin, checkpoint, closeStore, commit, create, del, end, openStore, put, synced, undo, writeGroup } from "../src/store.ts"
import { checkpointCount, copyValueOut, durableSeq, isUnsynced, lastSeq, letOthersSync, rowCount, storeStatus, valueLength } from "../src/access.ts"
import { treeProblem } from "../src/check.ts"
import { find } from "../src/tree.ts"
import { beginCheckpoint } from "../src/checkpoint.ts"
import { syncLog } from "./large-inside.ts"
import { simCalls, simCrash, simPlan, simReset } from "../src/disk.ts"

const every = Number(process.argv[2] ?? 1), BLOCK = 4096, MB = 1 << 20
let checks = 0, failed = 0, x = 99
function check(ok: boolean, what: string): void { checks++; if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) } }
function random(n: number): number { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) % n }
const folder = new Uint8Array([100]), value = new Uint8Array(16 * MB + 1), got = new Uint8Array(16 * MB)
const keyOf = (i: number): Uint8Array => new Uint8Array([107, i >> 16, i >> 8, i & 255])
/** The first and the last four bytes say which value it is. */
function set(e: Engine, i: number, size: number, mark: number): number {
  const v = value.subarray(0, size)
  v.fill(mark & 255)
  if (size >= 8) { v[0] = mark >>> 8; v[size - 1] = mark >>> 8 }
  return put(e, 0, keyOf(i), 4, v, size, 0n)
}
/** Whether the row is there with this value; a size of -1: whether it is not there. */
function has(e: Engine, i: number, size: number, mark: number): boolean {
  const at = find(e, 0, keyOf(i), 4)
  if (at === 0 || size < 0) return at === 0 && size < 0
  if (valueLength(e, at) !== size || !copyValueOut(e, at, got)) return false
  for (let j = 1; j < size - 1; j++) if (got[j] !== (mark & 255)) return false
  return size < 8 || (got[0] === mark >>> 8 && got[size - 1] === mark >>> 8)
}
function start(frames: number, blocks = 256): Engine {
  simReset(3)
  check(create(folder, blocks * BLOCK) === OK, "create")
  return openStore(folder, frames)
}
type Model = Map<number, [size: number, mark: number]>
function right(e: Engine, model: Model, what: string): void {
  check(storeStatus(e) === OK && treeProblem(e) === 0 && Number(rowCount(e, 0)) === model.size, `${what}: status ${storeStatus(e)}, tree problem ${treeProblem(e)}, ${rowCount(e, 0)} rows of ${model.size}`)
  let wrong = 0
  for (const [k, [size, mark]] of model) if (!has(e, k, size, mark)) wrong++
  check(wrong === 0, `${what}: ${wrong} wrong rows`)
}

{ // much more than the log has room for, in one; then small ones go on, and all is there after a crash and after a close
  const e = start(2000), model: Model = new Map()
  for (let i = 0; i < 50; i++) { set(e, i, 100, i); model.set(i, [100, i]) }
  check(commit(e) === OK && begin(e, 0n) === OK, "begin")
  for (let i = 0; i < 3000; i++) { check(set(e, i, 3000, i + 1) === OK, "change " + i); model.set(i, [3000, i + 1]) }
  const before = Number(lastSeq(e))
  check(end(e) === OK && Number(lastSeq(e)) === before && commit(e) === OK && Number(durableSeq(e)) === before, "9 MB are one number, and durable")
  right(e, model, "9 MB in one")
  const checkpoints = checkpointCount(e)
  for (let i = 0; i < 20; i++) { check(begin(e, 0n) === OK && set(e, i, 50, i) === OK && end(e) === OK && commit(e) === OK, "small ones after it"); model.set(i, [50, i]) }
  check(checkpointCount(e) === checkpoints, "which go into the log again")
  simCrash()
  let f = openStore(folder, 2000)
  right(f, model, "after a crash")
  check(closeStore(f) === OK, "close")
  f = openStore(folder, 100)
  right(f, model, "after a close, in little memory")
  closeStore(f)
}
{ // taken back: many deletes, whose rows come back in another order than they came first, in memory that they nearly fill
  for (const frames of [400, 700, 1500]) for (const order of [1, -1, 7]) {
    const e = start(frames, 1024), model: Model = new Map(), rows = 20000
    for (let i = 0; i < rows; i++) { check(set(e, i, 60 + i % 200, i) === OK, "a row"); model.set(i, [60 + i % 200, i]) }
    check(commit(e) === OK && begin(e, 0n) === OK, "begin")
    let s = OK, n = 0
    for (; n < rows && s === OK; n++) s = del(e, 0, keyOf((n * order % rows + rows) % rows), 4, 0n)
    check(s === OK || s === TOO_LARGE, `${n} deleted: ${s}`)
    check(undo(e) === OK, `undo of ${n} deletes in ${frames} pages, order ${order}: ${storeStatus(e)}`)
    right(e, model, `${n} deletes taken back`)
    check(set(e, 1, 5, 5) === OK && commit(e) === OK, "work goes on")
    model.set(1, [5, 5])
    simCrash()
    const f = openStore(folder, frames)
    right(f, model, "and after a crash")
    closeStore(f)
  }
}
{ // too large for the memory: an answer, and nothing of it is there
  const e = start(300, 1024), model: Model = new Map()
  for (let i = 0; i < 200; i++) { set(e, i, 2000, i); model.set(i, [2000, i]) }
  begin(e, 0n)
  let s = OK, n = 0
  for (; s === OK && n < 100000; n++) s = set(e, n, 4000, 7)
  check(s === TOO_LARGE && n * 4000 > 300 * 16384 / 3, `refused after ${n} changes`)
  check(end(e) === TOO_LARGE, "end says it")
  right(e, model, "all taken back")
  closeStore(e)
}
{ // values larger than a record, alone and with others, replaced, taken back and deleted
  const e = start(3000), model: Model = new Map()
  for (const size of [262144, 262145, 524276, 524277, 600000, MB, 5 * MB + 3, 16 * MB]) { check(set(e, size % 1000, size, 3) === OK, "a value of " + size); model.set(size % 1000, [size, 3]) }
  right(e, model, "large values")
  const checkpoints = checkpointCount(e)
  check(begin(e, 0n) === OK && set(e, 700, 262144, 4) === OK && end(e) === OK && checkpointCount(e) === checkpoints, "256 KB go into the log")
  check(begin(e, 0n) === OK && set(e, 700, 262145, 4) === OK && end(e) === OK && checkpointCount(e) > checkpoints, "one byte more does not: older versions would take it for the end of the log")
  model.set(700, [262145, 4])
  check(put(e, 0, keyOf(5), 4, value, 16 * MB + 1, 0n) !== OK && storeStatus(e) === OK, "one that is too long")
  check(begin(e, 0n) === OK && set(e, 600000 % 1000, 2 * MB, 9) === OK && del(e, 0, keyOf(16 * MB % 1000), 4, 0n) === OK && undo(e) === OK, "taken back")
  right(e, model, "large values taken back")
  check(set(e, 600000 % 1000, 2 * MB, 9) === OK && del(e, 0, keyOf(16 * MB % 1000), 4, 0n) === OK && commit(e) === OK, "kept")
  model.set(600000 % 1000, [2 * MB, 9]); model.delete(16 * MB % 1000)
  simCrash()
  const f = openStore(folder, 3000)
  right(f, model, "large values after a crash")
  closeStore(f)
}
{ // little memory: a large value that cannot fit is refused, and one that fits only after a checkpoint is not
  const e = start(120, 1024)
  check(set(e, 1, 3 * MB, 1) === TOO_LARGE && storeStatus(e) === OK && has(e, 1, -1, 0), "3 MB in 2 MB")
  for (let round = 0; round < 40; round++) check(set(e, 2, 900000, round) === OK && set(e, 100 + round, 3000, 1) === OK, `900 KB in 2 MB, round ${round}`)
  check(has(e, 2, 900000, 39) && treeProblem(e) === 0, "the last one is there")
  closeStore(e)
}
{ // a value that goes into the log with others, but not into the least memory
  const e = start(56)
  check(set(e, 1, 500000, 1) === TOO_LARGE && storeStatus(e) === OK && set(e, 1, 262144, 1) === OK && has(e, 1, 262144, 1), "500 KB in 900 KB")
  closeStore(e)
}
{ // a checkpoint is open, and only its end makes room for all of the transaction
  const e = start(1000, 2048), model: Model = new Map()
  for (let i = 0; i < 1600; i++) { set(e, i, 3900, i); model.set(i, [3900, i]) }
  check(commit(e) === OK && beginCheckpoint(e, true) === OK && begin(e, 0n) === OK, "begin")
  for (let i = 0; i < 2300; i++) { check(set(e, 10000 + i, 3900, i) === OK, `change ${i} beside a checkpoint`); model.set(10000 + i, [3900, i]) }
  check(end(e) === OK, "end")
  right(e, model, "beside a checkpoint")
  simCrash()
  const f = openStore(folder, 1000)
  right(f, model, "and after a crash")
  closeStore(f)
}
{ // thousands of long values replaced and deleted at once: no page of theirs is lost, in the transaction, after an undo, and in recovery
  const e = start(2400, 1024), model: Model = new Map()
  for (let i = 0; i < 3000; i++) { check(set(e, i, 4097 + i % 900, i) === OK, "a long one"); model.set(i, [4097 + i % 900, i]) }
  for (const back of [true, false]) {
    check(checkpoint(e) === OK && begin(e, 0n) === OK, "begin")
    for (let i = 0; i < 2900; i++) check(del(e, 0, keyOf(i), 4, 0n) === OK, "delete a long one")
    check((back ? undo(e) : end(e)) === OK, "undo or end")
    if (!back) for (let i = 0; i < 2900; i++) model.delete(i)
    right(e, model, `2,900 long ones deleted, ${back ? "taken back" : "kept"}`)
  }
  check(commit(e) === OK, "commit")
  simCrash()
  const f = openStore(folder, 2400)
  right(f, model, "and after a crash")
  closeStore(f)
}
{ // others write and sync the groups, and one is under way while a large transaction ends
  const e = start(2000)
  letOthersSync(e)
  set(e, 1, 10, 1)
  check(writeGroup(e) === OK && isUnsynced(e), "a group is under way")
  const seq = lastSeq(e)
  begin(e, 0n)
  for (let i = 0; i < 400; i++) set(e, i + 10, 3000, i)
  check(end(e) === OK && durableSeq(e) === lastSeq(e), "it is durable with its end")
  check(synced(e, seq, true) === OK && durableSeq(e) === lastSeq(e), "the older sync takes nothing away")
  set(e, 2, 10, 2)
  check(writeGroup(e) === OK && isUnsynced(e), "the next group")
  check(synced(e, lastSeq(e), syncLog(e)) === OK, "synced")
  simCrash()
  const f = openStore(folder, 2000)
  check(has(f, 1, 10, 1) && has(f, 2, 10, 2) && has(f, 409, 3000, 399) && treeProblem(f) === 0, "all there after a crash")
  closeStore(f)
}
{ // others write the groups, and one that waits has nearly all of its room when a transaction begins that needs much
  for (const before of [3400, 3550, 3700, 3850, 4000, 4080]) {
    const e = start(2000, 2048), model: Model = new Map()
    letOthersSync(e)
    for (let i = 0; i < before; i++) { check(set(e, i % 700, 1000 - 64, i) === OK, "a small one"); model.set(i % 700, [936, i]) }
    check(begin(e, 0n) === OK, "begin")
    for (let i = 0; i < 500; i++) { check(set(e, 1000 + i, 1000, i) === OK, "a change"); model.set(1000 + i, [1000, i]) }
    check(end(e) === OK && (commit(e) === OK), "end")
    simCrash()
    const f = openStore(folder, 2000)
    right(f, model, `500 KB behind ${before} KB`)
    closeStore(f)
  }
}
// Every call in turn is the last one before the power goes, or fails; with a checkpoint open before it, or not.
let cuts = 0
for (const [frames, blocks, small, open] of [[300, 64, 3, false], [300, 1024, 230, true], [130, 64, 40, true]] as const) for (const fails of [false, true]) {
  const run = (at: number, seed: number): number => { // returns the calls that it took
    simReset(seed * 1000 + at * 2 + (fails ? 1 : 0)); create(folder, blocks * BLOCK)
    const e = openStore(folder, frames)
    for (let i = 0; i < small; i++) set(e, 1000 + i * 3, 3900, 1)
    commit(e)
    if (open) check(beginCheckpoint(e, true) === OK, "a checkpoint is open")
    set(e, 1, 100, 1)
    if (at > 0) simPlan(fails ? 0 : at, fails ? at : 0); else simPlan(0, 0)
    let s = begin(e, 0n)
    for (let i = 0; i < 180 && s === OK; i++) s = i % 9 === 8 ? del(e, 0, keyOf(1000 + (i % small) * 3), 4, 0n) === IO_ERROR ? IO_ERROR : OK : set(e, 2000 + i, 3500, 2)
    s = s === OK ? end(e) : s
    const told = s === OK
    if (told) { set(e, 1, 100, 3); s = commit(e) }
    const calls = simCalls()
    closeStore(e)
    simCrash(); simPlan(0, 0)
    const f = openStore(folder, frames)
    const all = has(f, 2000, 3500, 2), n = Number(rowCount(f, 0)), what = `${fails ? "failing" : "cut"} call ${at} of ${frames}/${blocks}/${small}`
    let there = 0
    for (let i = 0; i < 180; i++) if (i % 9 !== 8 && has(f, 2000 + i, 3500, 2)) there++
    check(storeStatus(f) === OK && treeProblem(f) === 0, `${what}: status ${storeStatus(f)}, tree problem ${treeProblem(f)}`)
    check(there === (all ? 160 : 0) && n >= (all ? 161 : small), `${what}: ${there} of 160, ${n} rows`)
    check(!told || all, `${what}: it was durable, and is gone`)
    check(s !== OK || has(f, 1, 100, 3), `${what}: the small one after it is gone`)
    check(!all || has(f, 1, 100, 1) || has(f, 1, 100, 3), `${what}: the small one before it is gone`)
    closeStore(f)
    cuts++
    return calls
  }
  const calls = run(0, 0)
  check(calls > (open ? 12 : 7), `${calls} calls`)
  for (let seed = 0; seed < 12; seed += every) for (let at = 1; at <= calls; at++) run(at, seed)
}
check(cuts > 600 / every, `${cuts} cuts`)
{ // random ones of all sizes against a model, with crashes
  let e = start(500, 512), model: Model = new Map(), safe: Model = new Map(), large = 0, refused = 0
  for (let t = 0; t < 400 && failed === 0; t++) {
    const inside: Model = new Map(model), many = 1 + random([5, 60, 3000][random(3)]), span = [300, 4000][random(2)], deletes = random(4)
    check(begin(e, 0n) === OK, "begin " + storeStatus(e))
    let s = OK, bytes = 0
    for (let j = 0; j < many && s === OK; j++) {
      const k = random(span), size = random(300) === 0 ? 300000 + random(600000) : random(40) === 0 ? 4097 + random(40000) : random(400)
      if (random(4) < deletes) { const d = del(e, 0, keyOf(k), 4, 0n); s = d === 1 ? OK : d; if (s === OK) inside.delete(k) }
      else { s = set(e, k, size, t); bytes += size; if (s === OK) inside.set(k, [size, t]) }
    }
    if (bytes > 524288) large++
    if (s !== OK) { refused++; check(s === TOO_LARGE && end(e) === TOO_LARGE, `refused: ${s}, ${storeStatus(e)}`) }
    else if (random(3) === 0) check(undo(e) === OK, "undo " + storeStatus(e))
    else { check(end(e) === OK, "end " + storeStatus(e)); model = inside }
    if (random(3) === 0) { check(commit(e) === OK, "commit"); safe = model }
    if (t % 20 === 19) right(e, model, "after " + t)
    if (t % 50 === 49) {
      check(commit(e) === OK, "commit"); safe = model
      simCrash(); e = openStore(folder, 900); right(e, safe, "after a crash at " + t); closeStore(e)
      e = openStore(folder, 500)
    }
  }
  check(large > 30 && refused < 200, `${large} large ones, ${refused} refused`)
  closeStore(e)
}
console.log(`large: ${checks} checks, ${cuts} cuts, ${failed} failed`)
if (failed > 0) process.exit(1)
