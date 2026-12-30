// zig build-exe main.zig -lc -I../../include -L<folder of the library> -lemperordb && ./main <folder for the database>
const std = @import("std");
const c = @cImport({
    @cInclude("emperordb.h");
    @cInclude("stdio.h"); // for printf: the one of Zig is another in every version
});

// The fields in the order of the description
const slug = 1;
const title = 2;
const views = 3;
const note = 4;

fn must(status: i32) !void {
    if (status != c.EMPEROR_OK) {
        std.debug.print("EmperorDB: status {d}\n", .{status});
        return error.EmperorDB;
    }
}
fn len(s: []const u8) u32 {
    return @intCast(s.len);
}
fn set(row: ?*c.emperor_row, field: u32, s: []const u8) !void {
    try must(c.emperor_set_text(row, field, s.ptr, len(s)));
}
/// The text of a field, in `room` and with a 0 at its end for printf; null when there is none.
fn text(row: ?*c.emperor_row, field: u32, room: []u8) ?[*]const u8 {
    const n = c.emperor_get_text(row, field, room.ptr, len(room) - 1);
    if (n < 0) return null;
    room[@intCast(n)] = 0;
    return room.ptr;
}

pub export fn main(argc: c_int, argv: [*][*:0]const u8) c_int {
    if (argc < 2) return 2;
    run(std.mem.span(argv[1])) catch return 1;
    return 0;
}
fn run(folder: []const u8) !void {
    var room: [256]u8 = undefined;
    var more: [256]u8 = undefined;

    const db = c.emperor_open(folder.ptr, len(folder), 0, c.EMPEROR_CREATE);
    try must(c.emperor_status(db));

    // Keys and values
    const settings = c.emperor_bucket(db, "settings", 8);
    try must(c.emperor_put(db, settings, "theme", 5, "dark", 4));
    const n = c.emperor_get(db, settings, "theme", 5, &room, room.len);
    _ = c.printf("theme: %.*s\n", n, &room);

    // A table
    const description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
    const posts = c.emperor_table_open(db, "posts", 5, description, description.len);
    try must(c.emperor_table_status(posts));
    const row = c.emperor_row_new(posts);

    // Three rows as one change
    try must(c.emperor_begin(db));
    const Post = struct { slug: []const u8, title: []const u8, views: i32 };
    for ([_]Post{ .{ .slug = "hello", .title = "Hello", .views = 0 }, .{ .slug = "second", .title = "Second post", .views = 0 }, .{ .slug = "third", .title = "Third post", .views = 7 } }) |p| {
        c.emperor_row_clear(row);
        try set(row, slug, p.slug);
        try set(row, title, p.title);
        try must(c.emperor_set_i32(row, views, p.views));
        try must(c.emperor_insert(row));
    }
    try must(c.emperor_end(db));
    try must(c.emperor_commit(db));

    c.emperor_row_clear(row);
    try set(row, slug, "hello");
    try set(row, title, "Another");
    if (c.emperor_insert(row) == c.EMPEROR_EXISTS) {
        _ = c.printf("the slug hello is taken\n");
    }

    // By id, then by a unique index
    try must(c.emperor_read(row, 2));
    _ = c.printf("2 %s, %d views, %s\n", text(row, title, &room).?, c.emperor_get_i32(row, views), text(row, note, &more) orelse "no note");
    const by_slug = c.emperor_query_new(posts, "slug", 4);
    try must(c.emperor_where_text(by_slug, "hello", 5));
    try must(c.emperor_query_next(by_slug, row));
    try set(row, title, "Hello again");
    try must(c.emperor_set_i32(row, views, 10));
    try set(row, note, "pinned");
    try must(c.emperor_update(row));
    try must(c.emperor_read(row, c.emperor_row_id(row)));
    _ = c.printf("hello: %d views, note: %s\n", c.emperor_get_i32(row, views), text(row, note, &room).?);
    c.emperor_query_free(by_slug);

    // In the order of an index
    const top = c.emperor_query_new(posts, "views desc", 10);
    var i: u32 = 1;
    while (c.emperor_query_next(top, row) == c.EMPEROR_OK) : (i += 1) {
        _ = c.printf("%u. %s (%d)\n", i, text(row, title, &room).?, c.emperor_get_i32(row, views));
    }
    c.emperor_query_free(top);

    try must(c.emperor_delete_row(posts, 2));
    _ = c.printf("%llu posts left\n", c.emperor_table_rows(posts));

    c.emperor_row_free(row);
    c.emperor_table_close(posts);
    try must(c.emperor_close(db));
}
