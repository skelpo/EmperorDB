import dev.emperordb.Database;

class Cover {
    public static void main(String[] args) {
        try (var db = new Database("data")) {
            var settings = db.bucket("settings");
            settings.put("cover", "Night skies");
            db.commit();
        }
    }
}
