// kill-catalog.ts <folder> <seed> <confirmed>: as kill-child.ts, with a table whose fields and indexes change all the time.
import { closeStore, create, openStore } from "../src/store.ts"
import { lastSeq, storeStatus } from "../src/access.ts"
import { changeForever, verifyChanged } from "./kill-changes.ts"
import { tell } from "./kill-work.ts"

const [path, seed, confirmed] = process.argv.slice(2)
const folder = new Uint8Array(path.length)
for (let i = 0; i < path.length; i++) folder[i] = path.charCodeAt(i)
const made = create(folder, 16 * 4096) // a small log, so that checkpoints are frequent
if (made !== 0 && (made !== 7 || confirmed === "new")) process.exit(20 + made)
const e = openStore(folder, 256)
if (storeStatus(e) !== 0) process.exit(30 + storeStatus(e))
const two = openStore(folder, 56)
if (storeStatus(two) !== 9) process.exit(41) // IN_USE
closeStore(two)
if (confirmed !== "new" && lastSeq(e) < BigInt(confirmed)) process.exit(40)
const wrong = verifyChanged(e, Number(seed))
if (wrong !== 0) process.exit(50 + wrong)
tell(new Uint8Array(8), 1n << 62n) // checked
process.exit(60 + changeForever(e, Number(seed)))
