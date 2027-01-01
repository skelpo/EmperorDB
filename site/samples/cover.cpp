#include <emperordb.hpp>

int main() {
    emperor::Database db("data");
    auto settings = db.bucket("settings");
    settings.put("cover", "Night skies");
    db.commit();
}
