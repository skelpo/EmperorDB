// perry compile main.ts -o main && ./main <folder for the database>
// Compiled by Perry the engine becomes a part of the program: no library, and nothing between the two languages. With Node.js,
// Bun or Deno use js/emperordb.mjs, as in ../javascript.
import * as emperor from "../../lib/emperordb.ts"

type Row = ReturnType<typeof emperor.emperor_row_new>
const encoder = new TextEncoder(), decoder = new TextDecoder(), room = new Uint8Array(4096)
const b = (s: string): Uint8Array => encoder.encode(s)
function must(status: number): void { if (status !== emperor.EMPEROR_OK) throw new Error(`EmperorDB: status ${status}`) }
function text(row: Row, field: number): string | null { // of up to 4,096 bytes
  const n = emperor.emperor_get_text(row, field, room)
  return n < 0 ? null : decoder.decode(room.subarray(0, n))
}

const db = emperor.emperor_open(b(process.argv[2]), 0, emperor.EMPEROR_CREATE)
must(emperor.emperor_status(db))

// Keys and values
const settings = emperor.emperor_bucket(db, b("settings"))
must(emperor.emperor_put(db, settings, b("theme"), b("dark")))
console.log("theme:", decoder.decode(room.subarray(0, emperor.emperor_get(db, settings, b("theme"), room))))

// A table
const posts = emperor.emperor_table_open(db, b("posts"), b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"))
must(emperor.emperor_table_status(posts))
const SLUG = 1, TITLE = 2, VIEWS = 3, NOTE = 4 // in the order of the description
const row = emperor.emperor_row_new(posts)

// Three rows as one change
must(emperor.emperor_begin(db))
for (const [slug, title, views] of [["hello", "Hello", 0], ["second", "Second post", 0], ["third", "Third post", 7]] as [string, string, number][]) {
  emperor.emperor_row_clear(row)
  must(emperor.emperor_set_text(row, SLUG, b(slug)))
  must(emperor.emperor_set_text(row, TITLE, b(title)))
  must(emperor.emperor_set_i32(row, VIEWS, views))
  must(emperor.emperor_insert(row))
}
must(emperor.emperor_end(db))
must(emperor.emperor_commit(db))

emperor.emperor_row_clear(row)
must(emperor.emperor_set_text(row, SLUG, b("hello")))
must(emperor.emperor_set_text(row, TITLE, b("Another")))
if (emperor.emperor_insert(row) === emperor.EMPEROR_EXISTS) console.log("the slug hello is taken")

// By id, then by a unique index
must(emperor.emperor_read(row, 2n))
console.log(`2 ${text(row, TITLE)}, ${emperor.emperor_get_i32(row, VIEWS)} views, ${text(row, NOTE) ?? "no note"}`)
const bySlug = emperor.emperor_query_new(posts, b("slug"))
must(emperor.emperor_where_text(bySlug, b("hello")))
must(emperor.emperor_query_next(bySlug, row))
must(emperor.emperor_set_text(row, TITLE, b("Hello again")))
must(emperor.emperor_set_i32(row, VIEWS, 10))
must(emperor.emperor_set_text(row, NOTE, b("pinned")))
must(emperor.emperor_update(row))
must(emperor.emperor_read(row, emperor.emperor_row_id(row)))
console.log(`hello: ${emperor.emperor_get_i32(row, VIEWS)} views, note: ${text(row, NOTE)}`)
emperor.emperor_query_free(bySlug)

// In the order of an index
const top = emperor.emperor_query_new(posts, b("views desc"))
for (let i = 1; emperor.emperor_query_next(top, row) === emperor.EMPEROR_OK; i++) console.log(`${i}. ${text(row, TITLE)} (${emperor.emperor_get_i32(row, VIEWS)})`)
emperor.emperor_query_free(top)

must(emperor.emperor_delete_row(posts, 2n))
console.log(`${emperor.emperor_table_rows(posts)} posts left`)

emperor.emperor_row_free(row)
emperor.emperor_table_close(posts)
must(emperor.emperor_close(db))
