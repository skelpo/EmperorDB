using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

/// <summary>The library as it is in emperordb.h, and four small helpers. EMPERORDB says where the library is.</summary>
static class Emperor {
  public const int OK = 0, NOT_FOUND = 1, EXISTS = 7;
  public const uint CREATE = 1;

  public static void Must(int status) { if (status != OK) throw new Exception($"EmperorDB: status {status}"); }
  public static byte[] B(string s) => Encoding.UTF8.GetBytes(s);
  public static void Set(nint row, uint field, string s) { var b = B(s); Must(set_text(row, field, b, (uint)b.Length)); }
  public static string? Text(nint row, uint field) {
    var n = get_text(row, field, null, 0);
    if (n < 0) return null;
    var b = new byte[n];
    get_text(row, field, b, (uint)n);
    return Encoding.UTF8.GetString(b);
  }
  public static nint Query(nint table, string index) { var b = B(index); return query_new(table, b, (uint)b.Length); }

  static Emperor() => NativeLibrary.SetDllImportResolver(Assembly.GetExecutingAssembly(), (name, _, _) => name == L && Environment.GetEnvironmentVariable("EMPERORDB") is { } path ? NativeLibrary.Load(path) : 0);
  const string L = "emperordb", E = "emperor_";
  [DllImport(L, EntryPoint = E + "open")] public static extern nint open(byte[] folder, uint length, uint memoryMb, uint how);
  [DllImport(L, EntryPoint = E + "status")] public static extern int status(nint db);
  [DllImport(L, EntryPoint = E + "close")] public static extern int close(nint db);
  [DllImport(L, EntryPoint = E + "begin")] public static extern int begin(nint db);
  [DllImport(L, EntryPoint = E + "end")] public static extern int end(nint db);
  [DllImport(L, EntryPoint = E + "commit")] public static extern int commit(nint db);
  [DllImport(L, EntryPoint = E + "bucket")] public static extern uint bucket(nint db, byte[] name, uint length);
  [DllImport(L, EntryPoint = E + "put")] public static extern int put(nint db, uint bucket, byte[] key, uint keyLength, byte[] value, uint valueLength);
  [DllImport(L, EntryPoint = E + "get")] public static extern int get(nint db, uint bucket, byte[] key, uint keyLength, byte[] room, uint size);
  [DllImport(L, EntryPoint = E + "table_open")] public static extern nint table_open(nint db, byte[] name, uint length, byte[] description, uint descriptionLength);
  [DllImport(L, EntryPoint = E + "table_status")] public static extern int table_status(nint table);
  [DllImport(L, EntryPoint = E + "table_rows")] public static extern ulong table_rows(nint table);
  [DllImport(L, EntryPoint = E + "table_close")] public static extern void table_close(nint table);
  [DllImport(L, EntryPoint = E + "delete_row")] public static extern int delete_row(nint table, long id);
  [DllImport(L, EntryPoint = E + "row_new")] public static extern nint row_new(nint table);
  [DllImport(L, EntryPoint = E + "row_free")] public static extern void row_free(nint row);
  [DllImport(L, EntryPoint = E + "row_clear")] public static extern void row_clear(nint row);
  [DllImport(L, EntryPoint = E + "row_id")] public static extern long row_id(nint row);
  [DllImport(L, EntryPoint = E + "set_i32")] public static extern int set_i32(nint row, uint field, int value);
  [DllImport(L, EntryPoint = E + "set_text")] public static extern int set_text(nint row, uint field, byte[] value, uint length);
  [DllImport(L, EntryPoint = E + "get_i32")] public static extern int get_i32(nint row, uint field);
  [DllImport(L, EntryPoint = E + "get_text")] public static extern int get_text(nint row, uint field, byte[]? room, uint size);
  [DllImport(L, EntryPoint = E + "insert")] public static extern int insert(nint row);
  [DllImport(L, EntryPoint = E + "update")] public static extern int update(nint row);
  [DllImport(L, EntryPoint = E + "read")] public static extern int read(nint row, long id);
  [DllImport(L, EntryPoint = E + "query_new")] public static extern nint query_new(nint table, byte[] index, uint length);
  [DllImport(L, EntryPoint = E + "query_free")] public static extern void query_free(nint query);
  [DllImport(L, EntryPoint = E + "where_text")] public static extern int where_text(nint query, byte[] value, uint length);
  [DllImport(L, EntryPoint = E + "query_next")] public static extern int query_next(nint query, nint row);
}
