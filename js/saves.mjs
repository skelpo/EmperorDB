// Many who wait for the disk share one sync, and the program goes on while the disk works.
import { MORE } from "./values.mjs"

const soon = globalThis.setImmediate ?? (work => setTimeout(work, 0))
const PATIENCE = 0.25 // see `plan`

export class Saves {
  #c
  #db
  #waiting = [] // for the next sync
  #flight = null // for the one under way
  #flightTo = 0n // the last change that it covers
  #started = 0 // when it began, in ms
  #expected = 0 // how many the next one is for, if all come back whom the last one kept waiting
  #deadline = 0 // no longer than until then
  #timer = null
  #planned = false
  constructor(c, db) { this.#c = c; this.#db = db }

  /** Resolves with the status when everything up to now is safe, or cannot be any more. */
  now() {
    const last = BigInt(this.#c.last_change(this.#db))
    if (BigInt(this.#c.safe_change(this.#db)) >= last) return Promise.resolve(this.#c.status(this.#db))
    return new Promise(done => {
      if (this.#flight !== null && this.#flightTo >= last) this.#flight.push(done)
      else {
        this.#waiting.push(done)
        if (this.#flight === null) this.#plan()
      }
    })
  }

  /** The database was closed with this status, which has saved everything or nothing more. */
  end(status) {
    clearTimeout(this.#timer)
    this.#db = null
    for (const done of [...this.#flight ?? [], ...this.#waiting]) done(status)
    this.#flight = null
    this.#waiting = []
  }

  /**
   * Starts the next sync after the requests at hand. Those who have just been told often come back at once with their next
   * change, so it waits for them, at most a part of what the last sync took. Whoever comes alone does not wait.
   */
  #plan() {
    if (this.#planned) return
    const left = this.#waiting.length >= this.#expected ? 0 : this.#deadline - performance.now()
    if (left > 0) { this.#timer ??= setTimeout(() => this.#begin(), left); return }
    clearTimeout(this.#timer)
    this.#timer = null
    this.#planned = true
    soon(() => this.#begin())
  }

  #begin() {
    this.#planned = false
    this.#timer = null
    if (this.#db === null || this.#waiting.length === 0) return
    const all = this.#waiting, status = this.#c.save_start(this.#db)
    this.#waiting = []
    if (status !== MORE) { for (const done of all) done(status); return }
    this.#flight = all
    this.#flightTo = BigInt(this.#c.last_change(this.#db))
    this.#started = performance.now()
    soon(() => this.#look())
  }

  /** Asks whether the disk is done: some disks take 0.1 ms, others 5. */
  #look() {
    if (this.#db === null) return
    const status = this.#c.save_done(this.#db), now = performance.now()
    if (status === MORE) {
      if (now - this.#started < 1) soon(() => this.#look()); else setTimeout(() => this.#look(), 1)
      return
    }
    const all = this.#flight
    this.#flight = null
    this.#expected = all.length + this.#waiting.length
    this.#deadline = now + (now - this.#started) * PATIENCE
    if (this.#waiting.length > 0) this.#plan()
    for (const done of all) done(status)
  }
}
