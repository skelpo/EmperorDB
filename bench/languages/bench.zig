// See bench.c.
const std = @import("std");
const c = @cImport({
    @cInclude("emperordb.h");
    @cInclude("stdio.h");
    @cInclude("time.h");
});
fn must(status: i32) void {
    if (status != c.EMPEROR_OK) std.debug.panic("status {d}", .{status});
}
fn set(row: ?*c.emperor_row, field: u32, s: []const u8) void {
    must(c.emperor_set_text(row, field, s.ptr, @intCast(s.len)));
}
fn now() f64 {
    var t: c.struct_timespec = undefined;
    _ = c.clock_gettime(c.CLOCK_MONOTONIC, &t);
    return @as(f64, @floatFromInt(t.tv_sec)) * 1e9 + @as(f64, @floatFromInt(t.tv_nsec));
}
fn use(row: ?*c.emperor_row) u64 {
    var room: [256]u8 = undefined;
    const title = room[0..@intCast(c.emperor_get_text(row, 2, &room, room.len))];
    return title.len + @as(u64, @intCast(c.emperor_get_i32(row, 3)));
}
pub export fn main(_: c_int, argv: [*][*:0]const u8) c_int {
    const rows = 200000;
    const reads = 300000;
    const group = 1000;
    const folder = std.mem.span(argv[1]);
    const description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
    const db = c.emperor_open(folder.ptr, @intCast(folder.len), 256, c.EMPEROR_CREATE);
    must(c.emperor_status(db));
    const posts = c.emperor_table_open(db, "posts", 5, description, description.len);
    must(c.emperor_table_status(posts));
    const row = c.emperor_row_new(posts);
    var sum: u64 = 0;
    var room: [64]u8 = undefined;
    var t = now();
    var i: u64 = 1;
    while (i <= rows) : (i += 1) {
        if (i % group == 1) must(c.emperor_begin(db));
        c.emperor_row_clear(row);
        set(row, 1, std.fmt.bufPrint(&room, "post-{d}", .{i}) catch unreachable);
        set(row, 2, std.fmt.bufPrint(&room, "The title of post number {d}", .{i}) catch unreachable);
        must(c.emperor_set_i32(row, 3, @intCast(i * 7919 % 100003)));
        must(c.emperor_insert(row));
        if (i % group == 0) must(c.emperor_end(db));
    }
    must(c.emperor_commit(db));
    const insert = (now() - t) / rows;
    t = now();
    i = 0;
    while (i < reads) : (i += 1) {
        must(c.emperor_read(row, @intCast(i * 7919 % rows + 1)));
        sum += use(row);
    }
    const read = (now() - t) / reads;
    t = now();
    const all = c.emperor_query_new(posts, "views desc", 10);
    while (c.emperor_query_next(all, row) == c.EMPEROR_OK) sum += use(row);
    const scan = (now() - t) / rows;
    c.emperor_query_free(all);
    _ = c.printf("insert %.0f read %.0f scan %.0f sum %llu\n", insert, read, scan, sum);
    c.emperor_row_free(row);
    c.emperor_table_close(posts);
    must(c.emperor_close(db));
    return 0;
}
