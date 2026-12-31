"use native"
// What large.ts does behind the engine.
import { diskSync } from "../src/disk.ts"
import type { Engine } from "../src/engine.ts"

/** The sync that follows `writeGroup`. */
export function syncLog(e: Engine): boolean { return diskSync(e.groupLog === 0 ? e.logFile0 : e.logFile1) }
