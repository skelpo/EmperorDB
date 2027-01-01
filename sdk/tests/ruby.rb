require "emperordb"
EmperorDB.open("data") do |db|
  b = db.bucket("settings")
  b["cover"] = "Night skies"
  b["blob"] = "\0\xff".b
  raise unless b["blob"] == "\0\xff".b
  t = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
  t.build_indexes
  id = t.insert(slug: "night", views: 7)
  db.transaction { t.update(id, views: 9) }
  begin
    db.transaction { b["cover"] = "broken"; t.insert(slug: "night") }
    raise
  rescue EmperorDB::Error => e
    raise unless e.code == 7
  end
  raise unless t.find("slug", "night") == [t.get(id)] && t.sum(:views) == 9
  begin
    t.delete(id + 2**64)
    raise
  rescue RangeError
  end
  db.save_start
  db.commit
  raise unless db.save_done
  db.backup("backup")
end
