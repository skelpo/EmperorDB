// errors.ts: what the disk or another program does wrong, on the simulated disk: a database that is open already, a read
// that fails, and a full disk. An error is never told as "there is nothing", and what was confirmed is there afterwards.
import { DAMAGED, type Engine, IN_USE, IO_ERROR, NOT_FOUND, OK } from "../src/engine.ts"
import { checkpoint, closeStore, commit, create, del, openForReading, openStore, put } from "../src/store.ts"
import { cursorStatus, freeCursor, newCursor, next, seek } from "../src/cursor.ts"
import { treeProblem } from "../src/check.ts"
import { copyValueOut, durableSeq, lastSeq, rowCount, storeStatus } from "../src/access.ts"
import { find } from "../src/tree.ts"
import { simCrash, simFull, simPlan, simPlanReads, simReset, simRoom, simSize } from "../src/disk.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) }
}
const folder = new Uint8Array([100]), key = new Uint8Array(8), value = new Uint8Array(9000), out = new Uint8Array(9000)
const sizeOf = (i: number): number => i % 25 === 0 ? 9000 : 300
function set(i: number): void { key.fill(0); key[6] = i >> 8; key[7] = i & 255 }
function add(e: Engine, i: number): number { set(i); value.fill(i & 255, 0, sizeOf(i)); return put(e, 0, key, 8, value, sizeOf(i), 0n) }
/** Whether rows 0 to n - 1 are there and no others. */
function has(e: Engine, n: number): boolean {
  if (treeProblem(e) !== 0 || Number(rowCount(e, 0)) !== n) return false
  for (let i = 0; i < n; i++) {
    set(i)
    const at = find(e, 0, key, 8)
    if (at === 0 || !copyValueOut(e, at, out)) return false
    for (let j = 0; j < sizeOf(i); j += 99) if (out[j] !== (i & 255)) return false
  }
  return true
}
const ROWS = 7500 // more pages than the memory has
function filled(): void {
  simReset(5)
  check(create(folder, 4096 * 64) === OK, "create")
  const e = openStore(folder, 56)
  for (let i = 0; i < ROWS; i++) if (add(e, i) !== OK) check(false, "fill")
  check(closeStore(e) === OK, "close")
}

{ // one database, one user
  filled()
  const e = openStore(folder, 56), two = openStore(folder, 56)
  check(storeStatus(e) === OK && storeStatus(two) === IN_USE, `a second open gives ${storeStatus(two)}`)
  check(add(two, ROWS) === IN_USE && commit(two) === IN_USE, "and it can change nothing")
  check(create(folder, 4096 * 64) !== OK, "nor can it be made again")
  closeStore(two)
  const three = openStore(folder, 56)
  check(storeStatus(three) === IN_USE, "the close of the second one frees nothing")
  closeStore(three)
  check(add(e, ROWS) === OK && commit(e) === OK && has(e, ROWS + 1), "the first one goes on")
  closeStore(e)
  const four = openStore(folder, 56)
  check(storeStatus(four) === OK && has(four, ROWS + 1), "after its close another one can")
  simCrash()
  const five = openStore(folder, 56)
  check(storeStatus(five) === OK && has(five, ROWS + 1), "and after a crash")
  closeStore(five)
}

let readErrors = 0, openErrors = 0
{ // each read of an open and of some work fails once
  filled()
  for (let fail = 1; ; fail++) {
    simPlanReads(fail)
    let e = openStore(folder, 56)
    if (storeStatus(e) !== OK) {
      openErrors++
      check(storeStatus(e) === IO_ERROR, `open with read ${fail} failing gives ${storeStatus(e)}`)
    } else {
      let hit = false
      for (let i = 0; i < 40 && !hit; i++) { // rows far from each other
        set(i * 73 % ROWS)
        const at = find(e, 0, key, 8), whole = at !== 0 && copyValueOut(e, at, out)
        if (!whole) { hit = true; check(storeStatus(e) === IO_ERROR, `find with read ${fail} failing says that nothing is there, status ${storeStatus(e)}`) }
      }
      if (!hit) {
        const c = newCursor()
        let n = 0
        seek(e, c, 0, key, 0)
        while (next(e, c) !== 0) n++
        if (n !== ROWS) { hit = true; check(cursorStatus(c) === IO_ERROR && storeStatus(e) === IO_ERROR, `a cursor with read ${fail} failing ends after ${n} rows with ${cursorStatus(c)}, store ${storeStatus(e)}`) }
        freeCursor(c)
      }
      if (!hit) { set(7); const s = del(e, 1, key, 8, 0n); check(s === NOT_FOUND, "nothing in another tree") }
      if (!hit) { closeStore(e); break } // no read is left that could fail
      readErrors++
      check(add(e, ROWS) !== OK && commit(e) !== OK, "after an error it goes on")
    }
    closeStore(e)
    simPlanReads(0)
    if (fail % 40 !== 0) continue
    e = openStore(folder, 56)
    check(storeStatus(e) === OK && has(e, ROWS), "nothing is lost by a failed read")
    closeStore(e)
  }
  simPlanReads(0)
  check(openErrors >= 5 && readErrors >= 100, `the errors are missing: ${openErrors}, ${readErrors}`)
}

let lookErrors = 0
{ // opened for reading only, with a journal and a log, and each read fails once: it says so, or has everything
  simReset(5)
  check(create(folder, 4096 * 512) === OK, "create")
  let e = openStore(folder, 400)
  for (let n = 0; n < 900; n++) { add(e, n); if (n % 10 === 9) check(commit(e) === OK, "commit"); if (n === 700) check(checkpoint(e) === OK && simSize(1) > 20 * 16384, "pages in the journal") }
  simPlan(0, 1); closeStore(e); simPlan(0, 0) // the journal stays
  for (let fail = 1; failed === 0; fail++) {
    simPlanReads(fail)
    e = openForReading(folder, 1000)
    const status = storeStatus(e), all = status === OK && has(e, 900), after = storeStatus(e)
    closeStore(e); simPlanReads(0)
    if (all && after === OK) break // no read is left that could fail
    lookErrors++
    check((status === OK ? after : status) === IO_ERROR, `read ${fail} fails: ${status}, then ${after}`)
  }
  check(lookErrors > 20, `only ${lookErrors} reads failed`)
}

let writeErrors = 0
for (let fail = 1; ; fail++) { // each write and each sync of some work fails once, the next ones work again
  simReset(fail)
  check(create(folder, 4096 * 64) === OK, "create")
  let e = openStore(folder, 60), n = 0, status = OK
  simPlan(0, fail)
  while (status === OK && n < 1500) {
    status = add(e, n)
    if (status === OK) { n++; if (n % 10 === 0) status = commit(e) }
  }
  if (status === OK) { closeStore(e); break } // it made fewer calls than that
  writeErrors++
  check(status === IO_ERROR && add(e, n) === IO_ERROR && commit(e) === IO_ERROR, `call ${fail} fails, and the status is ${status}`)
  const safe = Number(durableSeq(e))
  closeStore(e)
  if (fail % 2 === 0) simCrash()
  e = openStore(folder, 60)
  const seq = Number(lastSeq(e))
  check(storeStatus(e) === OK && seq >= safe && seq <= n + 1 && has(e, seq), `after call ${fail} failed: status ${storeStatus(e)}, ${seq} rows, ${safe} confirmed`)
  closeStore(e)
  if (failed > 5) break
}
check(writeErrors >= 100, `only ${writeErrors} calls failed`)

let full = 0, fullOpens = 0, fullLooks = 0
for (let room = 0; room < 1_500_000; room += 7_919) { // the disk is full after some bytes more, and stays full
  simReset(room)
  check(create(folder, 4096 * 64) === OK, "create")
  let e = openStore(folder, 60), n = 0
  for (; n < 200; n++) add(e, n)
  check(commit(e) === OK, "commit")
  simFull(room)
  let status = OK
  while (status === OK && n < 5000) {
    status = add(e, n)
    if (status === OK) { n++; if (n % 10 === 0) status = commit(e) }
  }
  check(status === IO_ERROR && commit(e) === IO_ERROR, `a full disk gives ${status}`)
  full++
  const safe = Number(durableSeq(e))
  closeStore(e)
  if (room % 2 === 0) simCrash()
  e = openForReading(folder, 1000) // for that a full disk is enough
  const there = Number(lastSeq(e))
  check(storeStatus(e) === OK && there >= safe && has(e, there), `for reading on the full disk: status ${storeStatus(e)}, ${there} rows, ${safe} confirmed`)
  if (storeStatus(e) === OK) fullLooks++
  closeStore(e)
  e = openStore(folder, 60) // still full
  if (storeStatus(e) === OK) fullOpens++
  check(storeStatus(e) === OK || storeStatus(e) === IO_ERROR, `an open on the full disk gives ${storeStatus(e)}`)
  if (storeStatus(e) === OK) check(Number(lastSeq(e)) >= safe && has(e, Number(lastSeq(e))), "on the full disk the rows are others")
  closeStore(e)
  if (room % 3 === 0) simCrash()
  simRoom()
  e = openStore(folder, 60)
  const seq = Number(lastSeq(e))
  check(storeStatus(e) === OK && seq >= safe && seq <= n + 1 && has(e, seq), `with room again: status ${storeStatus(e)}, ${seq} rows, ${safe} confirmed, ${n} made`)
  check(add(e, seq) === OK && commit(e) === OK && has(e, seq + 1), "and it goes on")
  closeStore(e)
  if (failed > 5) break
}
simPlan(0, 0)
console.log(`errors: ${checks} checks, ${failed} failed; ${openErrors} opens and ${readErrors} times of work with a failed read, ${writeErrors} failed writes and syncs, ${full} times a full disk (${fullOpens} could be opened, ${fullLooks} for reading only), ${lookErrors} failed reads while opening for reading only`)
if (failed > 0) process.exit(1)
