using EmperorDB;

using var db = Database.Open("data");
var settings = db.Bucket("settings");
settings.Put("cover", "Night skies");
db.Commit();
