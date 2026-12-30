// See bench.c. Compiled by Perry, with the engine as a part of the program.
import * as emperor from "../../lib/emperordb.ts"

type Row = ReturnType<typeof emperor.emperor_row_new>
const encoder = new TextEncoder(), decoder = new TextDecoder(), room = new Uint8Array(4096)
const b = (s: string): Uint8Array => encoder.encode(s)
function must(status: number): void { if (status !== 0) throw new Error(`EmperorDB: status ${status}`) }
const text = (row: Row, field: number): string => decoder.decode(room.subarray(0, emperor.emperor_get_text(row, field, room)))

function main(): void {
  const ROWS = 200000, READS = 300000, GROUP = 1000
  const db = emperor.emperor_open(b(process.argv[2]), 256, emperor.EMPEROR_CREATE)
  must(emperor.emperor_status(db))
  const posts = emperor.emperor_table_open(db, b("posts"), b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"))
  must(emperor.emperor_table_status(posts))
  const row = emperor.emperor_row_new(posts)
  let sum = 0, t = performance.now()
  for (let i = 1; i <= ROWS; i++) {
    if (i % GROUP === 1) must(emperor.emperor_begin(db))
    emperor.emperor_row_clear(row)
    must(emperor.emperor_set_text(row, 1, b("post-" + i)))
    must(emperor.emperor_set_text(row, 2, b("The title of post number " + i)))
    must(emperor.emperor_set_i32(row, 3, i * 7919 % 100003))
    must(emperor.emperor_insert(row))
    if (i % GROUP === 0) must(emperor.emperor_end(db))
  }
  must(emperor.emperor_commit(db))
  const insert = (performance.now() - t) * 1e6 / ROWS
  t = performance.now()
  for (let i = 0; i < READS; i++) { must(emperor.emperor_read(row, BigInt(i * 7919 % ROWS + 1))); sum += text(row, 2).length + emperor.emperor_get_i32(row, 3) }
  const read = (performance.now() - t) * 1e6 / READS
  t = performance.now()
  const all = emperor.emperor_query_new(posts, b("views desc"))
  while (emperor.emperor_query_next(all, row) === 0) sum += text(row, 2).length + emperor.emperor_get_i32(row, 3)
  const scan = (performance.now() - t) * 1e6 / ROWS
  emperor.emperor_query_free(all)
  console.log(`insert ${insert.toFixed(0)} read ${read.toFixed(0)} scan ${scan.toFixed(0)} sum ${sum}`)
  emperor.emperor_row_free(row)
  emperor.emperor_table_close(posts)
  must(emperor.emperor_close(db))
}
main()
