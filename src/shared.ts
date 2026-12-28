// Many requests that share one sync. Regular TypeScript: it runs between the requests of a server.
import { durableSeq, lastSeq, storeStatus } from "./access.ts"
import { BAD_ARGUMENT, type Engine } from "./engine.ts"
import { closeStore, commit } from "./store.ts"

/**
 * A request makes its changes without waiting in between, then waits for `saved`, then answers. All requests that the
 * server has at hand get their turn before the sync, so the more there are, the less each pays for it.
 */
export class Shared {
  private readonly e: Engine
  private waiting: ((status: number) => void)[] = []
  private closed = false

  constructor(e: Engine) { this.e = e }

  /**
   * Resolves when no change made so far can be lost any more, with OK or the error. A request that only reads waits for
   * it too: what it has seen may be the change of another that is not safe yet, and nobody may be told of that one.
   */
  saved(): Promise<number> {
    if (this.closed) return Promise.resolve(BAD_ARGUMENT)
    if (durableSeq(this.e) === lastSeq(this.e)) return Promise.resolve(storeStatus(this.e))
    return new Promise(done => {
      if (this.waiting.push(done) === 1) setImmediate(() => this.sync())
    })
  }

  /** Tells all who wait, and closes the database. */
  close(): number {
    if (this.closed) return BAD_ARGUMENT
    this.sync()
    this.closed = true
    return closeStore(this.e)
  }

  private sync(): void {
    if (this.closed || this.waiting.length === 0) return
    const all = this.waiting
    this.waiting = []
    const status = commit(this.e)
    for (const done of all) done(status)
  }
}
