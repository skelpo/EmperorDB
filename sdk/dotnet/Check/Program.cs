using EmperorDB;

using var db = Database.Open("data");
var b = db.Bucket("settings");
b.Put("cover", "Night skies");
b.Put("blob", new byte[] {0, 255});
if (!b.Get("blob")!.SequenceEqual(new byte[] {0, 255})) throw new Exception();
var t = db.Table("posts", "id i64, slug text, views i32 = 0; unique slug");
t.BuildIndexes();
var id = t.Insert(new() { ["slug"] = "night", ["views"] = 7 });
db.Transaction(() => t.Update(id, new() { ["views"] = 9 }));
try {
    db.Transaction(() => { b.Put("cover", "broken"); t.Insert(new() { ["slug"] = "night" }); });
    throw new Exception();
} catch (DatabaseException e) when (e.Code == 7) {}
if ((int)t.Find("slug", "night").Single()["views"]! != 9 || (long)t.Get(id)!["id"]! != id || t.Sum("views") != 9)
    throw new Exception();
db.SaveStart();
db.Commit();
if (!db.SaveDone()) throw new Exception();
db.Backup("backup");
