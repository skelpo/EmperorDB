const db = @import("emperordb.zig");
const std = @import("std");
pub fn main() !void {
    var d = try db.Database.open("data");
    defer d.deinit();
    const a = std.heap.page_allocator;
    const b = try d.bucket("settings");
    try b.put("cover", "Night skies");
    try b.put("blob", "\x00\xff");
    const blob = (try b.get(a, "blob")).?;
    defer a.free(blob);
    try std.testing.expectEqualStrings("\x00\xff", blob);
    var t = try d.table("posts", "id i64, slug text, views i32 = 0; unique slug");
    defer t.deinit();
    try t.buildIndexes();
    const id = try t.insert(.{ .slug = "night", .views = 7 });
    {
        var tx = try d.begin();
        defer tx.deinit();
        try t.update(id, .{ .views = 9 });
        try tx.finish();
    }
    {
        var tx = try d.begin();
        defer tx.deinit();
        try b.put("cover", "broken");
        try std.testing.expectError(error.Exists, t.insert(.{ .slug = "night" }));
    }
    var q = try t.find("slug", &.{.{ .bytes = "night" }});
    defer q.deinit();
    var r = (try q.next()).?;
    defer r.deinit();
    try std.testing.expect((try r.number(i32, "views")).? == 9);
    var record = (try t.get(id)).?;
    defer record.deinit();
    const text = (try record.bytes(a, "slug")).?;
    defer a.free(text);
    try std.testing.expectEqualStrings("night", text);
    try std.testing.expect(try t.sum("views") == 9);
    _ = try d.saveStart();
    try d.commit();
    try std.testing.expect(try d.saveDone());
    try d.backup("backup");
}
