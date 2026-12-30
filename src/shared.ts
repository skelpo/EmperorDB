// Many requests that share one sync. Regular TypeScript: it runs between the requests of a server.
import { currentLog, durableSeq, isUnsynced, lastSeq, letOthersSync, seenSeq, startSeeing, storeStatus } from "./access.ts"
import { beginBackup, stepBackup } from "./backup.ts"
import { BAD_ARGUMENT, type Engine, MORE, OK } from "./engine.ts"
import { closeStore, commit, synced, writeGroup } from "./store.ts"
import { LogSync } from "./sync.ts"

type Done = (status: number) => void
const PATIENCE = 0.25 // see `plan`

/** Knows what one request has seen and changed, so that it waits for the disk only if some of that is not safe yet. */
export class Request {
  private readonly e: Engine
  private readonly shared: Shared
  private seen = 0n

  constructor(e: Engine, shared: Shared) { this.e = e; this.shared = shared }

  /** All use of the engine by this request goes through here. `work` must not wait for anything. */
  run<T>(work: () => T): T {
    const outside = seenSeq(this.e)
    startSeeing(this.e, this.seen)
    try { return work() } finally {
      this.seen = seenSeq(this.e)
      if (outside > this.seen) startSeeing(this.e, outside)
    }
  }

  /** Resolves when nothing that this request has seen or changed can be lost any more, with OK or the error. */
  saved(): Promise<number> { return this.shared.until(this.seen) }
}

/**
 * A request makes its changes without waiting in between, then waits for `saved`, then answers. All requests that the
 * server has at hand get their turn before the sync, so the more there are, the less each pays for it. While the disk
 * works, the server goes on with other requests; what they change goes to the next sync.
 */
export class Shared {
  private readonly e: Engine
  private readonly sync: LogSync
  private waiting: Done[] = [] // for the next sync
  private flight: Done[] | null = null // for the one under way
  private flightSeq = 0n // the last change it covers
  private started = 0 // when the last sync began, in ms
  private expected = 0 // how many the next one is for, if all come back whom the last one kept waiting
  private deadline = 0 // no longer than until then
  private timer: ReturnType<typeof setTimeout> | null = null
  private planned = false
  private closed = false

  constructor(e: Engine, folder: string) {
    this.e = e
    this.sync = new LogSync(folder)
    letOthersSync(e)
  }

  /**
   * Resolves when no change made so far can be lost any more, with OK or the error. A request that only reads waits for
   * it too: what it has seen may be the change of another that is not safe yet, and nobody may be told of that one.
   * A `request` waits only if it has to.
   */
  saved(): Promise<number> { return this.until(lastSeq(this.e)) }

  /** For one request, or anything else that waits on its own. */
  request(): Request { return new Request(this.e, this) }

  /** Resolves when change `last` and all before it are safe. */
  until(last: bigint): Promise<number> {
    if (this.closed) return Promise.resolve(BAD_ARGUMENT)
    if (durableSeq(this.e) >= last) return Promise.resolve(storeStatus(this.e))
    return new Promise(done => {
      if (this.flight !== null && this.flightSeq >= last) this.flight.push(done)
      else {
        this.waiting.push(done)
        if (this.flight === null) this.plan()
      }
    })
  }

  /**
   * Copies the database into another folder, which must be there and have no database, while requests go on. Resolves with OK
   * when the copy is whole and safe; it has everything from before this call. Anything else: there is no copy.
   */
  async backup(folder: Uint8Array): Promise<number> {
    if (this.closed) return BAD_ARGUMENT
    let status = beginBackup(this.e, folder)
    if (status !== OK) return status
    do {
      await new Promise(done => setTimeout(done, 1)) // requests first; without a pause it would only ask whether the disk is done
      if (this.closed) return BAD_ARGUMENT
      status = stepBackup(this.e, false)
    } while (status === MORE)
    return status
  }

  /** Tells all who wait, and closes the database. */
  close(): number {
    if (this.closed) return BAD_ARGUMENT
    const all = [...this.flight ?? [], ...this.waiting], status = commit(this.e)
    this.flight = null
    this.waiting = []
    this.closed = true
    this.sync.close()
    for (const done of all) done(status)
    return closeStore(this.e)
  }

  /**
   * Starts the next sync after the requests at hand. Those who have just been told often come back at once with their
   * next change. A sync that began without them would make them wait for all of it and then for one more, so it waits for
   * them, at most a part of what the last sync took. Whoever comes alone does not wait.
   */
  private plan(): void {
    if (this.planned) return
    const left = this.waiting.length >= this.expected ? 0 : this.deadline - performance.now()
    if (left > 0) { this.timer ??= setTimeout(() => this.begin(), left); return }
    this.stopTimer()
    this.planned = true
    setImmediate(() => this.begin())
  }

  private stopTimer(): void { if (this.timer !== null) clearTimeout(this.timer); this.timer = null }

  private begin(): void {
    this.planned = false
    this.timer = null
    if (this.closed || this.waiting.length === 0) return
    const all = this.waiting, status = writeGroup(this.e)
    this.waiting = []
    if (!isUnsynced(this.e)) { // an error, or a checkpoint, which has waited itself
      for (const done of all) done(status)
      return
    }
    this.flight = all
    this.flightSeq = lastSeq(this.e)
    this.started = performance.now()
    this.sync.start(currentLog(this.e), ok => this.landed(ok))
  }

  private landed(ok: boolean): void {
    if (this.closed) return
    const all = this.flight!, status = synced(this.e, this.flightSeq, ok), now = performance.now()
    this.flight = null
    this.expected = all.length + this.waiting.length
    this.deadline = now + (now - this.started) * PATIENCE
    if (this.waiting.length > 0) this.plan()
    for (const done of all) done(status)
  }
}
