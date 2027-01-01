import dev.emperordb.Database;
import java.util.*;
public class Check {
  public static void main(String[] args) {
    try (var db = new Database("data")) {
      var b = db.bucket("settings");
      b.put("cover", "Night skies");
      b.put("blob", new byte[] {0, -1});
      if (!Arrays.equals(b.get("blob"), new byte[] {0, -1}))
        throw new AssertionError();
      var t =
          db.table("posts", "id i64, slug text, views i32 = 0; unique slug");
      t.buildIndexes();
      long id = t.insert(Map.of("slug", "night", "views", 7));
      db.transaction(() -> {
        t.update(id, Map.of("views", 9));
        return null;
      });
      try {
        db.transaction(() -> {
          b.put("cover", "broken");
          return t.insert(Map.of("slug", "night"));
        });
        throw new AssertionError();
      } catch (Database.Failure e) {
        if (e.code != 7)
          throw e;
      }
      if (!t.find("slug", "night").equals(List.of(t.get(id))) ||
          t.sum("views") != 9)
        throw new AssertionError();
      db.saveStart();
      db.commit();
      if (!db.saveDone()) throw new AssertionError();
      db.backup("backup");
    }
  }
}
