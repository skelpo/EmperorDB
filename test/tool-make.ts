// tool-make.ts <folder> <rows>: a database with a table, for tool.ts. It ends without a close, as a program that was killed.
import { commit, create, openStore } from "../src/store.ts"
import { storeStatus } from "../src/access.ts"
import { openTable, tableStatus, layoutOfTable } from "../src/catalog.ts"
import { insertRow } from "../src/table.ts"
import { I64, newWriter, putI64, putText, startRow, TEXT } from "../src/row.ts"

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const folder = bytes(process.argv[2]), rows = Number(process.argv[3])
if (create(folder, 4096 * 1024) !== 0) process.exit(20)
const e = openStore(folder, 2000)
if (storeStatus(e) !== 0) process.exit(21)
const t = openTable(e, bytes("notes"), new Uint8Array([I64, 0, 2, ...bytes("id"), TEXT, 0, 4, ...bytes("text")]), 2, new Uint8Array([0, 0, 0, 0, 0, 0, 1, 2, 0, 1, ...bytes("up")]), 1)
if (tableStatus(t) !== 0) process.exit(22)
const b = new Uint8Array(40000), text = new Uint8Array(20000).fill(65)
for (let i = 0; i < rows; i++) {
  const w = newWriter(layoutOfTable(t), b)
  startRow(w, 0n)
  putI64(w, 0, BigInt(i))
  putText(w, 1, text, i % 20 === 0 ? 20000 : 100 + i % 300)
  if (insertRow(e, t, b, 0n) !== 0) process.exit(23)
  if (i % 100 === 99 && commit(e) !== 0) process.exit(24)
}
if (commit(e) !== 0) process.exit(25)
console.log("made")
if (process.argv[4] === "stay") setInterval(() => {}, 1000)
else process.exit(0)
