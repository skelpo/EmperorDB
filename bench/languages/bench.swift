// See bench.c.
import CEmperorDB

func must(_ status: Int32) { precondition(status == EMPEROR_OK, "EmperorDB: status \(status)") }
func size(_ s: String) -> UInt32 { UInt32(s.utf8.count) }
func set(_ row: OpaquePointer, _ field: UInt32, _ s: String) { must(emperor_set_text(row, field, s, size(s))) }
func text(_ row: OpaquePointer, _ field: UInt32) -> String {
  let n = emperor_get_text(row, field, nil, 0)
  return String(unsafeUninitializedCapacity: Int(n)) { Int(emperor_get_text(row, field, $0.baseAddress, UInt32(n))) }
}
func each(_ count: Int, _ work: () -> Void) -> Int {
  let d = ContinuousClock().measure(work).components
  return (Int(d.seconds) * 1_000_000_000 + Int(d.attoseconds / 1_000_000_000)) / count
}
func main() {
  let rows = 200_000, reads = 300_000, group = 1000
  let folder = CommandLine.arguments[1]
  let db = emperor_open(folder, size(folder), 256, UInt32(EMPEROR_CREATE))!
  must(emperor_status(db))
  let description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"
  let posts = emperor_table_open(db, "posts", 5, description, size(description))!
  must(emperor_table_status(posts))
  let row = emperor_row_new(posts)!
  var sum = 0
  let insert = each(rows) {
    for i in 1...rows {
      if i % group == 1 { must(emperor_begin(db)) }
      emperor_row_clear(row)
      set(row, 1, "post-\(i)")
      set(row, 2, "The title of post number \(i)")
      must(emperor_set_i32(row, 3, Int32(i * 7919 % 100_003)))
      must(emperor_insert(row))
      if i % group == 0 { must(emperor_end(db)) }
    }
    must(emperor_commit(db))
  }
  let read = each(reads) {
    for i in 0..<reads {
      must(emperor_read(row, Int64(i * 7919 % rows + 1)))
      sum += text(row, 2).utf8.count + Int(emperor_get_i32(row, 3))
    }
  }
  let scan = each(rows) {
    let all = emperor_query_new(posts, "views desc", 10)
    while emperor_query_next(all, row) == EMPEROR_OK { sum += text(row, 2).utf8.count + Int(emperor_get_i32(row, 3)) }
    emperor_query_free(all)
  }
  print("insert \(insert) read \(read) scan \(scan) sum \(sum)")
  emperor_row_free(row)
  emperor_table_close(posts)
  must(emperor_close(db))
}
main()
