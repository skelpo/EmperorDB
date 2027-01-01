//! Embedded EmperorDB. Owners must not be copied. Close rows and tables
//! before their parent. Reads copy bytes into the caller's allocator.
const std = @import("std");
const c = @cImport({
    @cInclude("emperordb.h");
});
pub const Error = error{ NotFound, Invalid, Io, Damaged, Memory, Exists, TooLarge, InUse, Schema, IndexNotReady, ReadOnly, Closed, Native };
fn check(code: i32) Error!void {
    return switch (code) {
        0 => {},
        1 => error.NotFound,
        2 => error.Invalid,
        3 => error.Io,
        4 => error.Damaged,
        6 => error.Memory,
        7 => error.Exists,
        8 => error.TooLarge,
        9 => error.InUse,
        10 => error.Schema,
        11 => error.IndexNotReady,
        12 => error.ReadOnly,
        else => error.Native,
    };
}
fn found(code: i32) !bool {
    if (code == 1) return false;
    try check(code);
    return true;
}
fn len(v: []const u8) !u32 {
    return std.math.cast(u32, v.len) orelse error.TooLarge;
}

pub const Database = struct {
    h: ?*c.emperor_db,
    pub fn open(path: []const u8) !Database {
        return openWith(path, false, 0);
    }
    pub fn openWith(path: []const u8, read_only: bool, memory_mb: u32) !Database {
        const h = c.emperor_open(path.ptr, try len(path), memory_mb, if (read_only) 2 else 1);
        errdefer _ = c.emperor_close(h);
        try check(c.emperor_status(h));
        return .{ .h = h };
    }
    fn live(self: *Database) !*c.emperor_db {
        return self.h orelse error.Closed;
    }
    pub fn close(self: *Database) !void {
        const code = c.emperor_close(try self.live());
        if (code != 2) self.h = null;
        try check(code);
    }
    pub fn deinit(self: *Database) void {
        if (self.h != null) self.close() catch {};
    }
    pub fn commit(self: *Database) !void {
        try check(c.emperor_commit(try self.live()));
    }
    fn saved(code: i32) !bool {
        if (code == 11) return false;
        try check(code);
        return true;
    }
    pub fn saveStart(self: *Database) !bool {
        return saved(c.emperor_save_start(try self.live()));
    }
    pub fn saveDone(self: *Database) !bool {
        return saved(c.emperor_save_done(try self.live()));
    }
    pub fn checkpoint(self: *Database) !void {
        try check(c.emperor_checkpoint(try self.live()));
    }
    pub fn backup(self: *Database, path: []const u8) !void {
        try check(c.emperor_backup(try self.live(), path.ptr, try len(path)));
    }
    pub fn begin(self: *Database) !Transaction {
        try check(c.emperor_begin(try self.live()));
        return .{ .db = self };
    }
    pub fn bucket(self: *Database, name: []const u8) !Bucket {
        const id = c.emperor_bucket(try self.live(), name.ptr, try len(name));
        if (id == 0) return error.Invalid;
        return .{ .db = self, .id = id };
    }
    pub fn table(self: *Database, name: []const u8, schema: []const u8) !Table {
        const t = c.emperor_table_open(try self.live(), name.ptr, try len(name), schema.ptr, try len(schema));
        errdefer c.emperor_table_close(t);
        try check(c.emperor_table_status(t));
        return .{ .h = t };
    }
};

pub const Transaction = struct {
    db: *Database,
    active: bool = true,
    pub fn finish(self: *Transaction) !void {
        if (!self.active) return error.Closed;
        self.active = false;
        try check(c.emperor_end(try self.db.live()));
    }
    pub fn deinit(self: *Transaction) void {
        if (self.active) {
            if (self.db.h) |h| {
                _ = c.emperor_undo(h);
            }
            self.active = false;
        }
    }
};

pub const Bucket = struct {
    db: *Database,
    id: u32,
    pub fn put(self: Bucket, key: []const u8, v: []const u8) !void {
        try check(c.emperor_put(try self.db.live(), self.id, key.ptr, try len(key), v.ptr, try len(v)));
    }
    pub fn get(self: Bucket, allocator: std.mem.Allocator, key: []const u8) !?[]u8 {
        const h = try self.db.live();
        const n = c.emperor_get(h, self.id, key.ptr, try len(key), null, 0);
        if (n == -1) return null;
        if (n < 0) return error.Invalid;
        const v = try allocator.alloc(u8, @intCast(n));
        errdefer allocator.free(v);
        if (c.emperor_get(h, self.id, key.ptr, try len(key), v.ptr, @intCast(n)) != n) return error.Io;
        return v;
    }
    pub fn delete(self: Bucket, key: []const u8) !bool {
        return found(c.emperor_delete(try self.db.live(), self.id, key.ptr, try len(key)));
    }
};
pub const Value = union(enum) { null_value, boolean: bool, int32: i32, int64: i64, bytes: []const u8 };

pub const Table = struct {
    h: ?*c.emperor_table,
    fn live(self: Table) !*c.emperor_table {
        return self.h orelse error.Closed;
    }
    pub fn deinit(self: *Table) void {
        if (self.h) |h| c.emperor_table_close(h);
        self.h = null;
    }
    fn field(self: Table, key: []const u8) !u32 {
        const n = c.emperor_field(try self.live(), key.ptr, try len(key));
        if (n < 0) return error.Invalid;
        return @intCast(n);
    }
    fn write(self: Table, id: ?i64, fields: anytype) !i64 {
        const r = c.emperor_row_new(try self.live());
        defer c.emperor_row_free(r);
        if (id) |key| try check(c.emperor_set_i64(r, 0, key));
        inline for (std.meta.fields(@TypeOf(fields))) |f| {
            const i = try self.field(f.name);
            if (i == 0 and id != null) return error.Invalid;
            const v = @field(fields, f.name);
            try check(switch (f.type) {
                bool => c.emperor_set_bool(r, i, v),
                i64 => c.emperor_set_i64(r, i, v),
                i32, comptime_int => c.emperor_set_i32(r, i, v),
                @TypeOf(null) => c.emperor_set_null(r, i),
                else => blk: {
                    const s: []const u8 = v;
                    break :blk c.emperor_set_text(r, i, s.ptr, try len(s));
                },
            });
        }
        if (id) |key| {
            try check(c.emperor_update(r));
            return key;
        }
        try check(c.emperor_insert(r));
        return c.emperor_row_id(r);
    }
    pub fn insert(self: Table, fields: anytype) !i64 {
        return self.write(null, fields);
    }
    pub fn update(self: Table, id: i64, fields: anytype) !void {
        _ = try self.write(id, fields);
    }
    pub fn delete(self: Table, id: i64) !bool {
        return found(c.emperor_delete_row(try self.live(), id));
    }
    pub fn get(self: Table, id: i64) !?Row {
        const r = c.emperor_row_new(try self.live());
        const code = c.emperor_read(r, id);
        if (code != 0) {
            c.emperor_row_free(r);
            if (code == 1) return null;
            try check(code);
        }
        return Row{ .table = self, .h = r };
    }
    pub fn find(self: Table, index: []const u8, equals: []const Value) !Query {
        const q = c.emperor_query_new(try self.live(), index.ptr, try len(index));
        errdefer c.emperor_query_free(q);
        for (equals) |v| try check(switch (v) {
            .null_value => c.emperor_where_null(q),
            .boolean => |x| c.emperor_where_bool(q, x),
            .int32 => |x| c.emperor_where_i32(q, x),
            .int64 => |x| c.emperor_where_i64(q, x),
            .bytes => |x| c.emperor_where_text(q, x.ptr, try len(x)),
        });
        return .{ .table = self, .h = q };
    }
    pub fn buildIndexes(self: Table) !void {
        while (true) {
            const code = c.emperor_table_tidy(try self.live(), 1000);
            if (code != c.EMPEROR_MORE) return check(code);
        }
    }

    pub fn sum(self: Table, name: []const u8) !i64 {
        var query = try self.find("", &.{});
        defer query.deinit();
        try check(c.emperor_group_by(query.h, null, 0, 1));
        const i = c.emperor_group_total(query.h, try self.field(name));
        if (i < 0) return error.Invalid;
        var row = (try query.next()) orelse return 0;
        defer row.deinit();
        return c.emperor_group_value(query.h, @intCast(i), 0);
    }
};
pub const Query = struct {
    table: Table,
    h: ?*c.emperor_query,
    pub fn deinit(self: *Query) void {
        if (self.h) |h| c.emperor_query_free(h);
        self.h = null;
    }
    pub fn next(self: Query) !?Row {
        const q = self.h orelse return error.Closed;
        const r = c.emperor_row_new(try self.table.live());
        const code = c.emperor_query_next(q, r);
        if (code != 0) {
            c.emperor_row_free(r);
            if (code == 1) return null;
            try check(code);
        }
        return Row{ .table = self.table, .h = r };
    }
};
pub const Row = struct {
    table: Table,
    h: ?*c.emperor_row,
    pub fn deinit(self: *Row) void {
        if (self.h) |h| c.emperor_row_free(h);
        self.h = null;
    }
    pub fn id(self: Row) !i64 {
        return c.emperor_row_id(self.h orelse return error.Closed);
    }
    pub fn number(self: Row, comptime T: type, key: []const u8) !?T {
        const r = self.h orelse return error.Closed;
        const i = try self.table.field(key);
        if (c.emperor_is_null(r, i)) return null;
        return switch (T) {
            bool => c.emperor_get_bool(r, i),
            i32 => c.emperor_get_i32(r, i),
            i64 => c.emperor_get_i64(r, i),
            else => @compileError("Use i32, i64 or bool"),
        };
    }
    pub fn bytes(self: Row, allocator: std.mem.Allocator, key: []const u8) !?[]u8 {
        const r = self.h orelse return error.Closed;
        const i = try self.table.field(key);
        const n = c.emperor_get_text(r, i, null, 0);
        if (n == -1) return null;
        if (n < 0) return error.Invalid;
        const v = try allocator.alloc(u8, @intCast(n));
        errdefer allocator.free(v);
        if (c.emperor_get_text(r, i, v.ptr, @intCast(n)) != n) return error.Io;
        return v;
    }
};
