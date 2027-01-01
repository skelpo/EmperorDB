package dev.emperordb;

import static java.nio.charset.StandardCharsets.UTF_8;

import java.lang.foreign.MemorySegment;
import java.util.*;
import java.util.function.Supplier;

/**
 * Embedded database confined to its opening thread. Close using
 * try-with-resources.
 */
public final class Database implements AutoCloseable {
  public static final class Failure extends RuntimeException {
    public final int code;
    Failure(int code) {
      super("EmperorDB status " + code);
      this.code = code;
    }
  }
  static void check(int status) {
    if (status != 0)
      throw new Failure(status);
  }
  private final Thread owner = Thread.currentThread();
  private MemorySegment handle;
  private final List<MemorySegment> tables = new ArrayList<>();
  private boolean active;

  public Database(String folder) { this(folder, false, 0); }
  public Database(String folder, boolean readOnly, int memoryMB) {
    handle = Native.open.ptr(folder, memoryMB, readOnly ? 2 : 1);
    int code = Native.status.code(handle);
    if (code != 0) {
      Native.close.call(handle);
      throw new Failure(code);
    }
  }
  private MemorySegment live() {
    if (owner != Thread.currentThread() || handle == null)
      throw new IllegalStateException("Closed database or wrong thread");
    return handle;
  }
  @Override
  public void close() {
    if (handle == null)
      return;
    if (active)
      throw new IllegalStateException("Active transaction");
    var db = live();
    for (var t : tables)
      Native.table_close.call(t);
    tables.clear();
    handle = null;
    Native.close.check(db);
  }
  public void commit() { Native.commit.check(live()); }
  private static boolean saved(int code) {
    if (code == 11) return false;
    check(code);
    return true;
  }
  public boolean saveStart() { return saved(Native.save_start.code(live())); }
  public boolean saveDone() { return saved(Native.save_done.code(live())); }
  public void checkpoint() { Native.checkpoint.check(live()); }
  public void backup(String folder) { Native.backup.check(live(), folder); }
  public <T> T transaction(Supplier<T> work) {
    Native.begin.check(live());
    active = true;
    boolean success = false;
    try {
      var result = work.get();
      success = true;
      return result;
    } finally {
      active = false;
      (success ? Native.end : Native.undo).check(live());
    }
  }
  public Bucket bucket(String name) {
    int id = Native.bucket.code(live(), name);
    if (id == 0)
      throw new Failure(2);
    return new Bucket(id);
  }
  public final class Bucket {
    private final int id;
    private Bucket(int id) { this.id = id; }
    public byte[] get(String key) { return Native.get.bytes(live(), id, key); }
    public String getText(String key) {
      var bytes = get(key);
      return bytes == null ? null : new String(bytes, UTF_8);
    }
    public void put(String key, byte[] value) {
      Native.put.check(live(), id, key, value);
    }
    public void put(String key, String value) {
      put(key, value.getBytes(UTF_8));
    }
    public boolean delete(String key) {
      return Native.delete.found(live(), id, key);
    }
  }
  public Table table(String name, String definition) {
    var t = Native.table_open.ptr(live(), name, definition);
    try {
      Native.table_status.check(t);
      var result = new Table(t, definition);
      tables.add(t);
      return result;
    } catch (RuntimeException | Error e) {
      Native.table_close.call(t);
      throw e;
    }
  }

  public final class Table {
    private final MemorySegment handle;
    private record Column(int field, String kind) {}
    private final Map<String, Column> columns = new LinkedHashMap<>();
    private Table(MemorySegment table, String schema) {
      handle = table;
      String decl = schema.replaceAll("'(?:''|[^'])*'", "").split(";")[0];
      for (String col : decl.split(",")) {
        String[] parts = col.trim().split("[\\s=]+");
        columns.put(parts[0], new Column(columns.size(), parts[1]));
      }
    }
    private MemorySegment table() {
      live();
      return handle;
    }
    private Column field(String key) {
      var column = columns.get(key);
      if (column == null)
        throw new IllegalArgumentException(key);
      return column;
    }
    private void set(MemorySegment row, Map<String, ?> values, boolean update) {
      values.forEach((name, value) -> {
        var column = field(name);
        int f = column.field;
        if (update && f == 0)
          throw new Failure(2);
        switch (value) {
        case null -> Native.set_null.check(row, f);
        case String s -> Native.set_text.check(row, f, s);
        case byte[] b -> Native.set_text.check(row, f, b);
        case Integer i -> Native.set_i32.check(row, f, i);
        case Long l -> Native.set_i64.check(row, f, l);
        case Boolean b -> Native.set_bool.check(row, f, b);
        default -> throw new IllegalArgumentException(name);
        }
      });
    }
    private Map<String, Object> snapshot(MemorySegment r) {
      Map<String, Object> result = new LinkedHashMap<>();
      columns.forEach((key, col) -> {
        int i = col.field;
        Object value =
            (boolean)Native.is_null.call(r, i) ? null : switch (col.kind) {
              case "i64" -> Native.get_i64.call(r, i);
              case "i32" -> Native.get_i32.call(r, i);
              case "bool" -> Native.get_bool.call(r, i);
              case "text" -> new String(Native.get_text.bytes(r, i), UTF_8);
              default -> Native.get_text.bytes(r, i);
            };
        result.put(key, value);
      });
      return result;
    }
    private final class Row implements AutoCloseable {
      private final MemorySegment r = Native.row_new.ptr(table());
      @Override
      public void close() {
        Native.row_free.call(r);
      }
    }
    public long insert(Map<String, ?> fields) {
      try (var row = new Row()) {
        set(row.r, fields, false);
        Native.insert.check(row.r);
        return (long)Native.row_id.call(row.r);
      }
    }
    public void update(long id, Map<String, ?> fields) {
      try (var row = new Row()) {
        Native.set_i64.check(row.r, 0, id);
        set(row.r, fields, true);
        Native.update.check(row.r);
      }
    }
    public boolean delete(long id) {
      return Native.delete_row.found(table(), id);
    }
    public Map<String, Object> get(long id) {
      try (var row = new Row()) {
        return Native.read.found(row.r, id) ? snapshot(row.r) : null;
      }
    }
    public List<Map<String, Object>> find(String index, Object... equals) {
      var q = Native.query_new.ptr(table(), index);
      try (var row = new Row()) {
        for (Object value : equals) {
          switch (value) {
          case null -> Native.where_null.check(q);
          case String s -> Native.where_text.check(q, s);
          case byte[] b -> Native.where_text.check(q, b);
          case Integer i -> Native.where_i32.check(q, i);
          case Long l -> Native.where_i64.check(q, l);
          case Boolean b -> Native.where_bool.check(q, b);
          default -> throw new IllegalArgumentException("Invalid index value");
          }
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        while (Native.query_next.found(q, row.r))
          rows.add(snapshot(row.r));
        return rows;
      } finally {
        Native.query_free.call(q);
      }
    }
    public void buildIndexes() {
      int code;
      do {
        code = Native.table_tidy.code(table(), 1000);
      } while (code == 11);
      check(code);
    }

    public long sum(String name) {
      var q = Native.query_new.ptr(table(), "");
      try (var row = new Row()) {
        Native.group_by.check(q, "", 1L);
        int n = Native.group_total.code(q, field(name).field);
        if (n < 0)
          throw new Failure(2);
        return Native.query_next.found(q, row.r)
            ? (long)Native.group_value.call(q, n, 0)
            : 0;
      } finally {
        Native.query_free.call(q);
      }
    }
  }
}
