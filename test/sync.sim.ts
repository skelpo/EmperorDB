// Syncs on the simulated disk that take some turns. It takes the place of src/sync.ts.
import { diskSync } from "./disk.ts"

let turns = 1, held: (() => void) | null = null
/** How many turns of the event loop a sync takes. -1: until `simLand` or for ever. */
export function simTurns(n: number): void { turns = n }
/** Ends a sync that is held. */
export function simLand(): void {
  const land = held
  held = null
  land!()
}

export class LogSync {
  private closed = false
  static open = 0
  static busy = 0
  constructor(folder: string) { LogSync.open++ }
  start(log: number, done: (ok: boolean) => void): void {
    if (this.closed || LogSync.busy++ > 0) throw new Error("two syncs at once, or one after the end")
    // The disk is asked at the end: until then nothing is certain.
    const land = (): void => { LogSync.busy--; done(diskSync(2 + log)) }
    if (turns < 0) { held = land; return }
    let left = turns
    const wait = (): void => { if (left-- > 0) setImmediate(wait); else land() }
    wait()
  }
  close(): void { this.closed = true; LogSync.open-- }
}
