// See bench.c. With invokeExact and memory that is used again, as a program that cares about speed does it; Kotlin has the same calls.
import java.lang.foreign.*;
import java.lang.invoke.MethodHandle;
import java.nio.file.Path;
import static java.lang.foreign.ValueLayout.*;
import static java.nio.charset.StandardCharsets.UTF_8;

public class Bench {
  static final SymbolLookup library = SymbolLookup.libraryLookup(Path.of(System.getenv("EMPERORDB")), Arena.global());
  static MethodHandle function(String name, MemoryLayout result, MemoryLayout... arguments) {
    return Linker.nativeLinker().downcallHandle(library.find("emperor_" + name).orElseThrow(), result == null ? FunctionDescriptor.ofVoid(arguments) : FunctionDescriptor.of(result, arguments));
  }
  static final MemoryLayout P = ADDRESS, I = JAVA_INT, L = JAVA_LONG;
  static final MethodHandle open = function("open", P, P, I, I, I), status = function("status", I, P), close = function("close", I, P), begin = function("begin", I, P), end = function("end", I, P), commit = function("commit", I, P),
    openTable = function("table_open", P, P, P, I, P, I), tableStatus = function("table_status", I, P), closeTable = function("table_close", null, P), newRow = function("row_new", P, P), freeRow = function("row_free", null, P), clear = function("row_clear", null, P),
    setInt = function("set_i32", I, P, I, I), setText = function("set_text", I, P, I, P, I), getInt = function("get_i32", I, P, I), getText = function("get_text", I, P, I, P, I), insert = function("insert", I, P), read = function("read", I, P, L),
    query = function("query_new", P, P, P, I), freeQuery = function("query_free", null, P), next = function("query_next", I, P, P);
  static final MemorySegment room = Arena.global().allocate(4096);
  static void must(int status) { if (status != 0) throw new RuntimeException("EmperorDB: status " + status); }
  static int put(String s) { byte[] b = s.getBytes(UTF_8); MemorySegment.copy(b, 0, room, JAVA_BYTE, 0, b.length); return b.length; }
  static void set(MemorySegment row, int field, String s) throws Throwable { int n = put(s); must((int) setText.invokeExact(row, field, room, n)); }
  static String text(MemorySegment row, int field) throws Throwable {
    var b = new byte[(int) getText.invokeExact(row, field, room, 4096)];
    MemorySegment.copy(room, JAVA_BYTE, 0, b, 0, b.length);
    return new String(b, UTF_8);
  }
  static final int ROWS = 200_000, READS = 300_000, GROUP = 1000;
  static long write(MemorySegment db, MemorySegment row) throws Throwable {
    long t = System.nanoTime();
    for (int i = 1; i <= ROWS; i++) {
      if (i % GROUP == 1) must((int) begin.invokeExact(db));
      clear.invokeExact(row);
      set(row, 1, "post-" + i);
      set(row, 2, "The title of post number " + i);
      must((int) setInt.invokeExact(row, 3, (int) (i * 7919L % 100003)));
      must((int) insert.invokeExact(row));
      if (i % GROUP == 0) must((int) end.invokeExact(db));
    }
    must((int) commit.invokeExact(db));
    return (System.nanoTime() - t) / ROWS;
  }
  static long sum = 0;
  static long byId(MemorySegment row) throws Throwable {
    long t = System.nanoTime();
    for (int i = 0; i < READS; i++) { must((int) read.invokeExact(row, i * 7919L % ROWS + 1)); sum += text(row, 2).length() + (int) getInt.invokeExact(row, 3); }
    return (System.nanoTime() - t) / READS;
  }
  static long byIndex(MemorySegment posts, MemorySegment row) throws Throwable {
    long t = System.nanoTime();
    int n = put("views desc");
    var all = (MemorySegment) query.invokeExact(posts, room, n);
    while ((int) next.invokeExact(all, row) == 0) sum += text(row, 2).length() + (int) getInt.invokeExact(row, 3);
    freeQuery.invokeExact(all);
    return (System.nanoTime() - t) / ROWS;
  }
  public static void main(String[] args) throws Throwable {
    int n = put(args[0]);
    var db = (MemorySegment) open.invokeExact(room, n, 256, 1);
    must((int) status.invokeExact(db));
    var name = Arena.global().allocateFrom("posts");
    n = put("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc");
    var posts = (MemorySegment) openTable.invokeExact(db, name, 5, room, n);
    must((int) tableStatus.invokeExact(posts));
    var row = (MemorySegment) newRow.invokeExact(posts);
    long a = write(db, row), b = byId(row), c = byIndex(posts, row);
    System.out.printf("insert %d read %d scan %d sum %d%n", a, b, c, sum);
    freeRow.invokeExact(row);
    closeTable.invokeExact(posts);
    must((int) close.invokeExact(db));
  }
}
