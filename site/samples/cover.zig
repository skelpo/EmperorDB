const emperor = @import("emperordb.zig");

pub fn main() !void {
    var db = try emperor.Database.open("data");
    defer db.deinit();
    const settings = try db.bucket("settings");
    try settings.put("cover", "Night skies");
    try db.commit();
}
