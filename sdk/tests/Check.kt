import dev.emperordb.Database

fun main() {
    Database("data").use { db ->
        val b = db.bucket("settings")
        b.put("cover", "Night skies")
        b.put("blob", byteArrayOf(0, -1))
        check(b.get("blob").contentEquals(byteArrayOf(0, -1)))
        val t = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
        t.buildIndexes()
        val id = t.insert(mapOf("slug" to "night", "views" to 7))
        db.transaction { t.update(id, mapOf("views" to 9)) }
        try {
            db.transaction {
                b.put("cover", "broken")
                t.insert(mapOf("slug" to "night"))
            }
            error("Expected duplicate key")
        } catch (e: Database.Failure) { check(e.code == 7) }
        check(t.find("slug", "night") == listOf(t.get(id)) && t.sum("views") == 9L)
        db.saveStart()
        db.commit()
        check(db.saveDone())
        db.backup("backup")
    }
}
