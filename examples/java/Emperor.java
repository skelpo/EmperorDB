import java.lang.foreign.*;
import java.lang.invoke.MethodHandle;
import java.nio.file.Path;
import static java.lang.foreign.ValueLayout.*;
import static java.nio.charset.StandardCharsets.UTF_8;

/** The library as it is in emperordb.h. EMPERORDB says where the library is. */
class Emperor {
  static final int OK = 0, EXISTS = 7, CREATE = 1;

  /** A function of the library. */
  record Function(MethodHandle handle) {
    /** A String as an argument becomes its bytes and their number: two arguments. */
    Object call(Object... arguments) {
      try (var arena = Arena.ofConfined()) {
        var all = new java.util.ArrayList<Object>();
        for (var a : arguments) {
          if (a instanceof String s) {
            byte[] raw = s.getBytes(UTF_8);
            all.add(arena.allocateFrom(JAVA_BYTE, raw));
            all.add(raw.length);
          } else all.add(a);
        }
        return handle.invokeWithArguments(all);
      } catch (Throwable e) { throw new RuntimeException(e); }
    }
    int number(Object... arguments) { return (int) call(arguments); }
    MemorySegment address(Object... arguments) { return (MemorySegment) call(arguments); }
    void must(Object... arguments) {
      int status = number(arguments);
      if (status != OK) throw new RuntimeException("EmperorDB: status " + status);
    }
  }
  static final SymbolLookup library = SymbolLookup.libraryLookup(Path.of(System.getenv("EMPERORDB")), Arena.global());
  static Function function(String name, MemoryLayout result, MemoryLayout... arguments) {
    var type = result == null ? FunctionDescriptor.ofVoid(arguments) : FunctionDescriptor.of(result, arguments);
    return new Function(Linker.nativeLinker().downcallHandle(library.find("emperor_" + name).orElseThrow(), type));
  }
  static String text(MemorySegment row, int field) {
    try (var arena = Arena.ofConfined()) {
      int n = getText.number(row, field, MemorySegment.NULL, 0);
      if (n < 0) return null;
      var out = arena.allocate(n + 1);
      getText.number(row, field, out, n);
      return new String(out.asSlice(0, n).toArray(JAVA_BYTE), UTF_8);
    }
  }

  private static final MemoryLayout P = ADDRESS, I = JAVA_INT, L = JAVA_LONG;
  static final Function open = function("open", P, P, I, I, I);
  static final Function status = function("status", I, P);
  static final Function close = function("close", I, P);
  static final Function begin = function("begin", I, P);
  static final Function end = function("end", I, P);
  static final Function commit = function("commit", I, P);
  static final Function bucket = function("bucket", I, P, P, I);
  static final Function put = function("put", I, P, I, P, I, P, I);
  static final Function get = function("get", I, P, I, P, I, P, I);
  static final Function openTable = function("table_open", P, P, P, I, P, I);
  static final Function tableStatus = function("table_status", I, P);
  static final Function closeTable = function("table_close", null, P);
  static final Function rows = function("table_rows", L, P);
  static final Function delete = function("delete_row", I, P, L);
  static final Function newRow = function("row_new", P, P);
  static final Function freeRow = function("row_free", null, P);
  static final Function clear = function("row_clear", null, P);
  static final Function rowId = function("row_id", L, P);
  static final Function setInt = function("set_i32", I, P, I, I);
  static final Function setText = function("set_text", I, P, I, P, I);
  static final Function getInt = function("get_i32", I, P, I);
  static final Function insert = function("insert", I, P);
  static final Function update = function("update", I, P);
  static final Function read = function("read", I, P, L);
  static final Function query = function("query_new", P, P, P, I);
  static final Function freeQuery = function("query_free", null, P);
  static final Function where = function("where_text", I, P, P, I);
  static final Function next = function("query_next", I, P, P);
  static final Function getText = function("get_text", I, P, I, P, I);
}
