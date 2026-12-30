import java.lang.foreign.*
import java.lang.foreign.ValueLayout.*
import java.lang.invoke.MethodHandle
import java.nio.file.Path

const val OK = 0
const val EXISTS = 7
const val CREATE = 1

/** The library: `emperor("put", db, bucket, "key", "value")`. A String becomes its bytes and their number: two arguments. */
class Emperor(path: String) {
  private val library = SymbolLookup.libraryLookup(Path.of(path), Arena.global())
  private val known = HashMap<String, MethodHandle>()
  private val results = mapOf("open" to ADDRESS, "table_open" to ADDRESS, "row_new" to ADDRESS, "query_new" to ADDRESS, "table_rows" to JAVA_LONG, "row_id" to JAVA_LONG)
  private val nothing = setOf("table_close", "row_free", "row_clear", "query_free")

  operator fun invoke(name: String, vararg arguments: Any): Any? = Arena.ofConfined().use { arena ->
    val all = arguments.flatMap { a -> if (a is String) a.toByteArray().let { listOf(arena.allocateFrom(JAVA_BYTE, *it), it.size) } else listOf(a) }
    val handle = known.getOrPut(name) {
      val kinds = all.map { if (it is Int) JAVA_INT else if (it is Long) JAVA_LONG else ADDRESS }.toTypedArray<MemoryLayout>()
      val type = if (name in nothing) FunctionDescriptor.ofVoid(*kinds) else FunctionDescriptor.of(results[name] ?: JAVA_INT, *kinds)
      Linker.nativeLinker().downcallHandle(library.find("emperor_$name").orElseThrow(), type)
    }
    handle.invokeWithArguments(all)
  }
  fun must(name: String, vararg arguments: Any) { val status = invoke(name, *arguments); check(status == OK) { "EmperorDB: $name: status $status" } }
  fun open(name: String, vararg arguments: Any) = invoke(name, *arguments) as MemorySegment

  /** What a call copies into a buffer; null when it returns -1. */
  fun text(name: String, vararg arguments: Any): String? = Arena.ofConfined().use { arena ->
    val n = invoke(name, *arguments, MemorySegment.NULL, 0) as Int
    if (n < 0) return null
    val out = arena.allocate(n + 1L)
    invoke(name, *arguments, out, n)
    String(out.asSlice(0, n.toLong()).toArray(JAVA_BYTE))
  }
}
