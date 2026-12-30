// long-sim.ts: long.ts on the simulated disk, for Node and for the planted mistakes.
import { simReset } from "../src/disk.ts"
simReset(1)
await import("./long.ts")
