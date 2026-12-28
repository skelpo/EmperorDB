// Many requests that share one sync, on the simulated disk.
import { BAD_ARGUMENT, type Engine, IO_ERROR, OK } from "../src/engine.ts"
import { begin, closeStore, create, end, openStore, put } from "../src/store.ts"
import { durableSeq, lastSeq, storeStatus } from "../src/access.ts"
import { Shared } from "../src/shared.ts"
import { find } from "../src/tree.ts"
import { simCalls, simCrash, simPlan, simReset } from "../src/disk.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; if (failed < 20) console.log("FAILED " + what) }
}
const folder = new Uint8Array([100]), value = new Uint8Array(100)
const keyOf = (i: number): Uint8Array => new Uint8Array([107, i >> 8, i & 255])
function start(): Engine {
  simReset(3)
  check(create(folder, 256 * 4096) === OK, "create")
  return openStore(folder, 200)
}
const set = (e: Engine, i: number): number => put(e, 0, keyOf(i), 3, value, 100, 0n)
const has = (e: Engine, i: number): boolean => find(e, 0, keyOf(i), 3) !== 0
const turn = (): Promise<void> => new Promise(done => setImmediate(() => done()))

{ // forty requests of one moment: one write and one sync, and nobody hears before it
  const e = start(), s = new Shared(e)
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
  const e = start(), s = new Shared(e)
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
  const e = start(), s = new Shared(e)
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
  const e = start(), s = new Shared(e)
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
  const e = start(), s = new Shared(e)
  set(e, 1)
  begin(e, 0n)
  set(e, 2)
  check(await s.saved() === BAD_ARGUMENT, "refused while a transaction is open")
  check(end(e) === OK && await s.saved() === OK && durableSeq(e) === lastSeq(e), "afterwards it works")
  closeStore(e)
}
{ // closing with somebody waiting: told first, and the turn that was planned finds nothing to do
  const e = start(), s = new Shared(e)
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
console.log(`shared: ${checks} checks, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
