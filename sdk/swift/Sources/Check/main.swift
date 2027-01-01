import EmperorDB
import Foundation

let db = try Database("data")
let b = try db.bucket("settings")
try b.put("cover", "Night skies")
try b.put("blob", Data([0, 255]))
guard try b.get("blob") == Data([0, 255]) else { fatalError() }
let t = try db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
try t.buildIndexes()
let id = try t.insert(["slug": .text("night"), "views": .i32(7)])
try db.transaction { try t.update(id, ["views": .i32(9)]) }
do {
  try db.transaction {
    try b.put("cover", "broken")
    try t.insert(["slug": .text("night")])
  }
  fatalError()
} catch let e as DatabaseError where e.code == 7 {}
guard let row = try t.get(id), try t.find("slug", equals: [.text("night")]) == [row],
  try t.sum("views") == 9
else { fatalError() }
_ = try db.saveStart()
try db.commit()
guard try db.saveDone() else { fatalError() }
try db.backup("backup")
try db.close()
