#include <cassert>
#include <emperordb.hpp>
using namespace std::string_view_literals;

int main() {
  emperor::Database db("data");
  auto b = db.bucket("settings");
  b.put("cover", "Night skies");
  b.put("blob", "\0\xff"sv);
  assert(b.get("blob") == "\0\xff"sv);
  auto t = db.table("posts", "id i64, slug text, views i32 = 0; unique slug");
  t.build_indexes();
  auto id = t.insert({{"slug", "night"}, {"views", 7}});
  db.transaction([&] { t.update(id, {{"views", 9}}); });
  try {
    db.transaction([&] {
      b.put("cover", "broken");
      t.insert({{"slug", "night"}});
    });
    return 1;
  } catch (const emperor::Error &e) {
    assert(e.code == 7);
  }
  assert(t.find("slug", {"night"}).at(0) == t.get(id).value());
  assert(t.sum("views") == 9);
  db.save_start();
  db.commit();
  assert(db.save_done());
  db.backup("backup");
  db.close();
}
