// See bench.c, and Bench.java: invokeExact on handles that are constants, and memory that is used again.
import java.lang.foreign.*
import java.lang.foreign.ValueLayout.*
import java.lang.invoke.MethodHandle
import java.nio.file.Path

private val library = SymbolLookup.libraryLookup(Path.of(System.getenv("EMPERORDB")), Arena.global())
private fun function(name: String, result: MemoryLayout?, vararg arguments: MemoryLayout): MethodHandle =
  Linker.nativeLinker().downcallHandle(library.find("emperor_$name").orElseThrow(), if (result == null) FunctionDescriptor.ofVoid(*arguments) else FunctionDescriptor.of(result, *arguments))
private val P = ADDRESS
private val I = JAVA_INT
private val L = JAVA_LONG
private val open = function("open", P, P, I, I, I)
private val status = function("status", I, P)
private val close = function("close", I, P)
private val begin = function("begin", I, P)
private val end = function("end", I, P)
private val commit = function("commit", I, P)
private val openTable = function("table_open", P, P, P, I, P, I)
private val tableStatus = function("table_status", I, P)
private val closeTable = function("table_close", null, P)
private val newRow = function("row_new", P, P)
private val freeRow = function("row_free", null, P)
private val clear = function("row_clear", null, P)
private val setInt = function("set_i32", I, P, I, I)
private val setText = function("set_text", I, P, I, P, I)
private val getInt = function("get_i32", I, P, I)
private val getText = function("get_text", I, P, I, P, I)
private val insert = function("insert", I, P)
private val read = function("read", I, P, L)
private val query = function("query_new", P, P, P, I)
private val freeQuery = function("query_free", null, P)
private val next = function("query_next", I, P, P)
private val room: MemorySegment = Arena.global().allocate(4096)
private const val ROWS = 200_000
private const val READS = 300_000
private const val GROUP = 1000

private fun must(status: Int) = check(status == 0) { "EmperorDB: status $status" }
private fun put(s: String): Int { val b = s.toByteArray(); MemorySegment.copy(b, 0, room, JAVA_BYTE, 0, b.size); return b.size }
private fun set(row: MemorySegment, field: Int, s: String) { val n = put(s); must(setText.invokeExact(row, field, room, n) as Int) }
private fun text(row: MemorySegment, field: Int): String {
  val b = ByteArray(getText.invokeExact(row, field, room, 4096) as Int)
  MemorySegment.copy(room, JAVA_BYTE, 0, b, 0, b.size)
  return String(b)
}
private fun use(row: MemorySegment): Long = text(row, 2).length.toLong() + (getInt.invokeExact(row, 3) as Int)
private fun write(db: MemorySegment, row: MemorySegment): Long {
  val t = System.nanoTime()
  for (i in 1..ROWS) {
    if (i % GROUP == 1) must(begin.invokeExact(db) as Int)
    clear.invokeExact(row)
    set(row, 1, "post-$i")
    set(row, 2, "The title of post number $i")
    must(setInt.invokeExact(row, 3, (i * 7919L % 100003).toInt()) as Int)
    must(insert.invokeExact(row) as Int)
    if (i % GROUP == 0) must(end.invokeExact(db) as Int)
  }
  must(commit.invokeExact(db) as Int)
  return (System.nanoTime() - t) / ROWS
}
private var sum = 0L
private fun byId(row: MemorySegment): Long {
  val t = System.nanoTime()
  for (i in 0 until READS) { must(read.invokeExact(row, i * 7919L % ROWS + 1) as Int); sum += use(row) }
  return (System.nanoTime() - t) / READS
}
private fun byIndex(posts: MemorySegment, row: MemorySegment): Long {
  val t = System.nanoTime()
  val n = put("views desc")
  val all = query.invokeExact(posts, room, n) as MemorySegment
  while (next.invokeExact(all, row) as Int == 0) sum += use(row)
  freeQuery.invokeExact(all)
  return (System.nanoTime() - t) / ROWS
}
fun main(args: Array<String>) {
  var n = put(args[0])
  val db = open.invokeExact(room, n, 256, 1) as MemorySegment
  must(status.invokeExact(db) as Int)
  val name = Arena.global().allocateFrom("posts")
  n = put("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")
  val posts = openTable.invokeExact(db, name, 5, room, n) as MemorySegment
  must(tableStatus.invokeExact(posts) as Int)
  val row = newRow.invokeExact(posts) as MemorySegment
  val a = write(db, row); val b = byId(row); val c = byIndex(posts, row)
  println("insert $a read $b scan $c sum $sum")
  freeRow.invokeExact(row)
  closeTable.invokeExact(posts)
  must(close.invokeExact(db) as Int)
}
