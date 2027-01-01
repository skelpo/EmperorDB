import dev.emperordb.Database

fun main() {
    Database("data").use { db ->
        val settings = db.bucket("settings")
        settings.put("cover", "Night skies")
        db.commit()
    }
}
