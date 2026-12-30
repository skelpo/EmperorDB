// swiftc main.swift -I CEmperorDB -L <folder of the library> -Xlinker -rpath -Xlinker <the same> && ./main <folder for the database>
import CEmperorDB

func must(_ status: Int32) { precondition(status == EMPEROR_OK, "EmperorDB: status \(status)") }
func size(_ s: String) -> UInt32 { UInt32(s.utf8.count) }
func set(_ row: OpaquePointer, _ field: UInt32, _ s: String) { must(emperor_set_text(row, field, s, size(s))) }
func text(_ row: OpaquePointer, _ field: UInt32) -> String? {
  let n = emperor_get_text(row, field, nil, 0)
  if n < 0 { return nil }
  return String(unsafeUninitializedCapacity: Int(n)) { Int(emperor_get_text(row, field, $0.baseAddress, UInt32(n))) }
}

let folder = CommandLine.arguments[1]
let db = emperor_open(folder, size(folder), 0, UInt32(EMPEROR_CREATE))!
must(emperor_status(db))

// Keys and values
let settings = emperor_bucket(db, "settings", 8)
must(emperor_put(db, settings, "theme", 5, "dark", 4))
let theme = String(unsafeUninitializedCapacity: 32) { Int(emperor_get(db, settings, "theme", 5, $0.baseAddress, 32)) }
print("theme: \(theme)")

// A table
let description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"
let (slug, title, views, note): (UInt32, UInt32, UInt32, UInt32) = (1, 2, 3, 4)  // in the order of the description
let posts = emperor_table_open(db, "posts", 5, description, size(description))!
must(emperor_table_status(posts))
let row = emperor_row_new(posts)!

// Three rows as one change
must(emperor_begin(db))
for (s, t, v) in [("hello", "Hello", 0), ("second", "Second post", 0), ("third", "Third post", 7)] {
  emperor_row_clear(row)
  set(row, slug, s)
  set(row, title, t)
  must(emperor_set_i32(row, views, Int32(v)))
  must(emperor_insert(row))
}
must(emperor_end(db))
must(emperor_commit(db))

emperor_row_clear(row)
set(row, slug, "hello")
set(row, title, "Another")
if emperor_insert(row) == EMPEROR_EXISTS { print("the slug hello is taken") }

// By id, then by a unique index
must(emperor_read(row, 2))
print("2 \(text(row, title)!), \(emperor_get_i32(row, views)) views, \(text(row, note) ?? "no note")")
let bySlug = emperor_query_new(posts, "slug", 4)
must(emperor_where_text(bySlug, "hello", 5))
must(emperor_query_next(bySlug, row))
set(row, title, "Hello again")
must(emperor_set_i32(row, views, 10))
set(row, note, "pinned")
must(emperor_update(row))
must(emperor_read(row, emperor_row_id(row)))
print("hello: \(emperor_get_i32(row, views)) views, note: \(text(row, note)!)")
emperor_query_free(bySlug)

// In the order of an index
let top = emperor_query_new(posts, "views desc", 10)
var i = 1
while emperor_query_next(top, row) == EMPEROR_OK {
  print("\(i). \(text(row, title)!) (\(emperor_get_i32(row, views)))")
  i += 1
}
emperor_query_free(top)

must(emperor_delete_row(posts, 2))
print("\(emperor_table_rows(posts)) posts left")

emperor_row_free(row)
emperor_table_close(posts)
must(emperor_close(db))
