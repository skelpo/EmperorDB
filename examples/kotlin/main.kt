// kotlinc main.kt emperor.kt -include-runtime -jvm-target 22 -d main.jar
// EMPERORDB=<the library: libemperordb.so or .dylib> java --enable-native-access=ALL-UNNAMED -cp main.jar MainKt <folder for the database>   (Java 22 or later)

fun main(args: Array<String>) {
  val emperor = Emperor(System.getenv("EMPERORDB"))
  val db = emperor.open("open", args[0], 0, CREATE)
  emperor.must("status", db)

  // Keys and values
  val settings = emperor("bucket", db, "settings") as Int
  emperor.must("put", db, settings, "theme", "dark")
  println("theme: ${emperor.text("get", db, settings, "theme")}")

  // A table
  val posts = emperor.open("table_open", db, "posts", "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")
  emperor.must("table_status", posts)
  val slug = 1; val title = 2; val views = 3; val note = 4 // in the order of the description
  val row = emperor.open("row_new", posts)

  // Three rows as one change
  emperor.must("begin", db)
  for ((s, t, v) in listOf(Triple("hello", "Hello", 0), Triple("second", "Second post", 0), Triple("third", "Third post", 7))) {
    emperor("row_clear", row)
    emperor.must("set_text", row, slug, s)
    emperor.must("set_text", row, title, t)
    emperor.must("set_i32", row, views, v)
    emperor.must("insert", row)
  }
  emperor.must("end", db)
  emperor.must("commit", db)

  emperor("row_clear", row)
  emperor.must("set_text", row, slug, "hello")
  emperor.must("set_text", row, title, "Another")
  if (emperor("insert", row) == EXISTS) println("the slug hello is taken")

  // By id, then by a unique index
  emperor.must("read", row, 2L)
  println("2 ${emperor.text("get_text", row, title)}, ${emperor("get_i32", row, views)} views, ${emperor.text("get_text", row, note) ?: "no note"}")
  val bySlug = emperor.open("query_new", posts, "slug")
  emperor.must("where_text", bySlug, "hello")
  emperor.must("query_next", bySlug, row)
  emperor.must("set_text", row, title, "Hello again")
  emperor.must("set_i32", row, views, 10)
  emperor.must("set_text", row, note, "pinned")
  emperor.must("update", row)
  emperor.must("read", row, emperor("row_id", row)!!)
  println("hello: ${emperor("get_i32", row, views)} views, note: ${emperor.text("get_text", row, note)}")
  emperor("query_free", bySlug)

  // In the order of an index
  val top = emperor.open("query_new", posts, "views desc")
  var i = 1
  while (emperor("query_next", top, row) == OK) println("${i++}. ${emperor.text("get_text", row, title)} (${emperor("get_i32", row, views)})")
  emperor("query_free", top)

  emperor.must("delete_row", posts, 2L)
  println("${emperor("table_rows", posts)} posts left")

  emperor("row_free", row)
  emperor("table_close", posts)
  emperor.must("close", db)
}
