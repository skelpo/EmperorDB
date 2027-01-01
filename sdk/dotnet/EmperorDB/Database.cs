using System.Text;
using System.Text.RegularExpressions;
using static EmperorDB.Native;
using static System.Text.Encoding;
namespace EmperorDB;

public sealed class DatabaseException(int code) : Exception($"EmperorDB status {code}")
{
    public int Code { get; } = code;
}

public sealed class Database : IDisposable
{
    private nint handle;
    private readonly Thread owner = Thread.CurrentThread;
    private readonly List<nint> tables = new();
    private bool active;
    internal static void Check(int status)
    {
        if (status != 0) throw new DatabaseException(status);
    }
    private static bool Found(int status)
    {
        if (status == 1) return false;
        Check(status);
        return true;
    }
    private static byte[]? Bytes(Func<byte[], uint, int> read)
    {
        int n = read([], 0);
        if (n == -1) return null;
        if (n < 0) throw new DatabaseException(2);
        byte[] v = new byte[n];
        if (read(v, (uint)n) != n) throw new DatabaseException(3);
        return v;
    }
    private nint Live
    {
        get
        {
            ObjectDisposedException.ThrowIf(handle == 0, this);
            if (Thread.CurrentThread != owner) throw new InvalidOperationException("Use the owning thread");
            return handle;
        }
    }
    private Database(string folder, bool readOnly, uint memoryMB)
    {
        var path = UTF8.GetBytes(folder);
        handle = open(path, (uint)path.Length, memoryMB, readOnly ? 2u : 1u);
        var code = status(handle);
        if (code != 0) { close(handle); handle = 0; throw new DatabaseException(code); }
    }
    public static Database Open(string folder, bool readOnly = false, uint memoryMB = 0) => new(folder, readOnly, memoryMB);
    public void Dispose()
    {
        if (handle == 0) return;
        if (active) throw new InvalidOperationException("Transaction is active");
        var db = Live;
        foreach (var t in tables) table_close(t);
        tables.Clear();
        handle = 0;
        Check(close(db));
    }
    public void Commit() => Check(commit(Live));
    private static bool Saved(int code)
    {
        if (code == 11) return false;
        Check(code);
        return true;
    }
    public bool SaveStart() => Saved(save_start(Live));
    public bool SaveDone() => Saved(save_done(Live));
    public void Checkpoint() => Check(checkpoint(Live));
    public void Backup(string folder)
    {
        var path = UTF8.GetBytes(folder);
        Check(backup(Live, path, (uint)path.Length));
    }
    public void Transaction(Action work)
    {
        Check(begin(Live)); active = true;
        try { work(); }
        catch { Check(undo(Live)); throw; }
        finally { active = false; }
        Check(end(Live));
    }
    public BucketStore Bucket(string name)
    {
        var n = UTF8.GetBytes(name);
        uint id = bucket(Live, n, (uint)n.Length);
        if (id == 0) throw new DatabaseException(2);
        return new BucketStore(this, id);
    }
    public sealed class BucketStore
    {
        readonly Database db;
        readonly uint id;
        internal BucketStore(Database db, uint id) { this.db = db; this.id = id; }
        public void Put(string key, string value) => Put(key, UTF8.GetBytes(value));
        public void Put(string key, byte[] value)
        {
            var k = UTF8.GetBytes(key);
            Check(put(db.Live, id, k, (uint)k.Length, value, (uint)value.Length));
        }
        public byte[]? Get(string key)
        {
            var k = UTF8.GetBytes(key);
            return Bytes((v, n) => Native.get(db.Live, id, k, (uint)k.Length, v, n));
        }
        public bool Delete(string key)
        {
            var k = UTF8.GetBytes(key);
            return Found(delete(db.Live, id, k, (uint)k.Length));
        }
    }
    public RecordTable Table(string name, string schema)
    {
        var n = UTF8.GetBytes(name);
        var s = UTF8.GetBytes(schema);
        var t = table_open(Live, n, (uint)n.Length, s, (uint)s.Length);
        try
        {
            Check(table_status(t));
            var obj = new RecordTable(this, t, schema);
            tables.Add(t);
            return obj;
        }
        catch { table_close(t); throw; }
    }
    public sealed class RecordTable
    {
        private readonly Database db;
        private readonly nint table;
        private readonly Dictionary<string, (uint Index, string Kind)> fields = new();
        internal RecordTable(Database db, nint table, string schema)
        {
            this.db = db; this.table = table;
            var cols = Regex.Replace(schema, "'(?:''|[^'])*'", "").Split(';')[0];
            foreach (var col in cols.Split(','))
            {
                var parts = Regex.Split(col.Trim(), @"[\s=]+");
                fields.Add(parts[0], ((uint)fields.Count, parts[1]));
            }
        }
        private nint Handle { get { _ = db.Live; return table; } }
        private T Row<T>(Func<nint, T> fn)
        {
            var r = row_new(Handle);
            try { return fn(r); } finally { row_free(r); }
        }
        private void Set(nint r, Dictionary<string, object?> values, bool updating = false)
        {
            foreach (var (name, value) in values)
            {
                var (i, _) = fields[name];
                if (updating && i == 0) throw new DatabaseException(2);
                object? v = value is string s ? UTF8.GetBytes(s) : value;
                Check(v switch
                {
                    null => set_null(r, i),
                    int x => set_i32(r, i, x),
                    long x => set_i64(r, i, x),
                    bool x => set_bool(r, i, (byte)(x ? 1 : 0)),
                    byte[] b => set_text(r, i, b, (uint)b.Length),
                    _ => throw new ArgumentException(name)
                });
            }
        }
        private Dictionary<string, object?> Snapshot(nint r)
        {
            var result = new Dictionary<string, object?>();
            foreach (var (name, (i, kind)) in fields)
            {
                result[name] = is_null(r, i) != 0 ? null : kind switch
                {
                    "bool" => get_bool(r, i) != 0,
                    "i32" => get_i32(r, i),
                    "i64" => get_i64(r, i),
                    "text" => UTF8.GetString(Bytes((v, n) => get_text(r, i, v, n))!),
                    _ => Bytes((v, n) => get_text(r, i, v, n))
                };
            }
            return result;
        }
        public long Insert(Dictionary<string, object?> fields) => Row(r =>
        {
            Set(r, fields); Check(insert(r)); return row_id(r);
        });
        public void Update(long id, Dictionary<string, object?> fields) => Row(r =>
        {
            Check(set_i64(r, 0, id)); Set(r, fields, true); Check(update(r)); return id;
        });
        public bool Delete(long id) => Found(delete_row(Handle, id));
        public Dictionary<string, object?>? Get(long id) => Row(r => Found(read(r, id)) ? Snapshot(r) : null);
        public List<Dictionary<string, object?>> Find(string index = "", params object?[] equals)
        {
            var key = UTF8.GetBytes(index);
            var q = query_new(Handle, key, (uint)key.Length);
            try
            {
                foreach (var value in equals)
                {
                    object? v = value is string s ? UTF8.GetBytes(s) : value;
                    Check(v switch
                    {
                        null => where_null(q),
                        int x => where_i32(q, x),
                        long x => where_i64(q, x),
                        bool x => where_bool(q, (byte)(x ? 1 : 0)),
                        byte[] b => where_text(q, b, (uint)b.Length),
                        _ => throw new ArgumentException(index)
                    });
                }
                return Row(r =>
                {
                    var rows = new List<Dictionary<string, object?>>();
                    while (Found(query_next(q, r))) rows.Add(Snapshot(r));
                    return rows;
                });
            }
            finally { query_free(q); }
        }
        public void BuildIndexes()
        {
            int code;
            do { code = table_tidy(Handle, 1000); } while (code == 11);
            Check(code);
        }

        public long Sum(string field)
        {
            var q = query_new(Handle, [], 0);
            try
            {
                Check(group_by(q, [], 0, 1));
                var i = group_total(q, fields[field].Index);
                if (i < 0) throw new DatabaseException(2);
                return Row(r => Found(query_next(q, r)) ? group_value(q, (uint)i, 0) : 0);
            }
            finally { query_free(q); }
        }
    }
}
