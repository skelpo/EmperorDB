import EmperorDB

let db = try Database("data")
let settings = try db.bucket("settings")
try settings.put("cover", "Night skies")
try db.commit()
try db.close()
