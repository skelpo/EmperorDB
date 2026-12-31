// kill-child.ts <folder> <seed> <confirmed>: opens the database, checks it, then writes until kill.ts kills it.
import { closeStore, create, openForReading, openStore } from "../src/store.ts"
import { lastSeq, storeStatus } from "../src/access.ts"
import { tell, verify, writeForever } from "./kill-work.ts"

const [path, seed, confirmed] = process.argv.slice(2)
const folder = new Uint8Array(path.length)
for (let i = 0; i < path.length; i++) folder[i] = path.charCodeAt(i)
let there = -1n, none = false
if (confirmed !== "new") { // first for reading only: what the kill left must be whole already, and stay as it is
  const look = openForReading(folder, 256), beside = openForReading(folder, 56)
  // A kill in the middle of `create` leaves no database: then nothing was confirmed, and `create` can make one.
  none = storeStatus(look) !== 0
  if (none && confirmed !== "0") process.exit(70 + storeStatus(look))
  if (!none && storeStatus(beside) !== 0 && storeStatus(beside) !== 6) process.exit(42) // 6: 56 pages are too few for what the log changes
  const writer = openStore(folder, 56)
  if (!none && storeStatus(writer) !== 9) process.exit(43) // IN_USE
  closeStore(writer)
  if (!none) there = lastSeq(look)
  if (!none && (there < BigInt(confirmed) || verify(look, Number(seed)) !== 0)) process.exit(44)
  if (closeStore(look) !== 0 && !none) process.exit(45)
  closeStore(beside)
}
const made = create(folder, 16 * 4096) // a small log, so that checkpoints are frequent
if (made !== 0 && (made !== 7 || confirmed === "new")) process.exit(20 + made)
if (none && made !== 0) process.exit(47)
const e = openStore(folder, 160)
if (storeStatus(e) !== 0) process.exit(30 + storeStatus(e))
if (there >= 0n && lastSeq(e) !== there) process.exit(46)
const two = openStore(folder, 56)
if (storeStatus(two) !== 9) process.exit(41) // IN_USE
closeStore(two)
if (confirmed !== "new" && lastSeq(e) < BigInt(confirmed)) process.exit(40)
const wrong = verify(e, Number(seed))
if (wrong !== 0) process.exit(50 + wrong)
tell(new Uint8Array(8), 1n << 62n) // checked
process.exit(60 + writeForever(e, Number(seed)))
