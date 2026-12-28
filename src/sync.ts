// Syncs that leave the thread free. The tests put sync.sim.ts in the place of this file.
import { closeSync, fdatasync, openSync } from "node:fs"

/** The two logs of a database, opened once more: they stay open for a sync that is under way when the database closes. */
export class LogSync {
  private readonly files: number[]
  private busy = false
  private closed = false

  constructor(folder: string) { this.files = ["log-0", "log-1"].map(name => openSync(`${folder}/${name}`, "r+")) }

  /** Calls `done` when the disk has everything that was written to the log before, or could not take it. One at a time. */
  start(log: number, done: (ok: boolean) => void): void {
    this.busy = true
    fdatasync(this.files[log], error => {
      this.busy = false
      if (this.closed) this.closeFiles()
      done(error === null)
    })
  }

  close(): void {
    this.closed = true
    if (!this.busy) this.closeFiles()
  }

  private closeFiles(): void { for (const file of this.files) closeSync(file) }
}
