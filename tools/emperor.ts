// emperor check <folder>          reads all of a database and says whether it is whole; writes nothing
// emperor backup <folder> <to>    copies it into an empty folder that is there, and checks the copy
//
// Ends with 0 when all is well, 1 when the database or the copy is not whole, 2 when it could not be done.
import { lastSeq, pageCount, storeStatus } from "../src/access.ts"
import { beginBackup, stepBackup } from "../src/backup.ts"
import { check } from "../src/verify.ts"
import { closeStore, openForReading, openStore } from "../src/store.ts"

const WHY = ["", "nothing is there", "wrong use", "a file cannot be read or written", "it is damaged", "", "too little memory",
  "there is a database already", "", "another program has it open: that one can make a backup itself", "", "", ""]
function bytes(path: string): Uint8Array { return new TextEncoder().encode(path) }
function stop(text: string, code: number): never { console.log(text); process.exit(code) }

function checkFolder(folder: string): void {
  // What the log changes has to fit into memory, and nobody says before how much that is.
  for (let frames = 2048; ; frames *= 2) {
    const e = openForReading(bytes(folder), frames), status = storeStatus(e)
    if (status === 6 && frames < 262144) { closeStore(e); continue }
    if (status !== 0) stop(`${folder}: ${WHY[status]}`, status === 4 ? 1 : 2)
    const found = check(e), after = storeStatus(e)
    if (after === 6 && frames < 262144) { closeStore(e); continue }
    if (found !== "" || after !== 0) stop(`${folder}: NOT WHOLE: ${found !== "" ? found : WHY[after]}`, 1)
    console.log(`${folder}: whole, ${pageCount(e)} pages, ${lastSeq(e)} transactions`)
    closeStore(e)
    return
  }
}

const [what, folder, to] = process.argv.slice(2)
if (what === "check" && folder !== undefined && to === undefined) checkFolder(folder)
else if (what === "backup" && folder !== undefined && to !== undefined) {
  const e = openStore(bytes(folder), 8192)
  if (storeStatus(e) !== 0) stop(`${folder}: ${WHY[storeStatus(e)]}`, storeStatus(e) === 4 ? 1 : 2)
  let status = beginBackup(e, bytes(to))
  if (status !== 0) stop(`${to}: ${WHY[status]}`, 2)
  while ((status = stepBackup(e, true)) === 11);
  if (status !== 0) stop(`no backup: ${WHY[status]}`, status === 4 ? 1 : 2)
  if (closeStore(e) !== 0) stop(`${folder}: the close failed`, 2)
  checkFolder(to)
} else stop("emperor check <folder>\nemperor backup <folder> <to>", 2)
