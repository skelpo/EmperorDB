// EMPERORDB=<the library: libemperordb.so or .dylib> java --enable-native-access=ALL-UNNAMED Main.java <folder for the database>   (Java 22 or later)
import java.lang.foreign.Arena;
import static java.lang.foreign.ValueLayout.JAVA_BYTE;
import static java.nio.charset.StandardCharsets.UTF_8;

public class Main {
  static final int SLUG = 1, TITLE = 2, VIEWS = 3, NOTE = 4; // in the order of the description

  public static void main(String[] args) {
    var db = Emperor.open.address(args[0], 0, Emperor.CREATE);
    Emperor.status.must(db);

    // Keys and values
    int settings = Emperor.bucket.number(db, "settings");
    Emperor.put.must(db, settings, "theme", "dark");
    try (var arena = Arena.ofConfined()) {
      var theme = arena.allocate(32);
      int n = Emperor.get.number(db, settings, "theme", theme, 32);
      System.out.println("theme: " + new String(theme.asSlice(0, n).toArray(JAVA_BYTE), UTF_8));
    }

    // A table
    var posts = Emperor.openTable.address(db, "posts", "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc");
    Emperor.tableStatus.must(posts);
    var row = Emperor.newRow.address(posts);

    // Three rows as one change
    record Post(String slug, String title, int views) {}
    Emperor.begin.must(db);
    for (var p : new Post[] {new Post("hello", "Hello", 0), new Post("second", "Second post", 0), new Post("third", "Third post", 7)}) {
      Emperor.clear.call(row);
      Emperor.setText.must(row, SLUG, p.slug);
      Emperor.setText.must(row, TITLE, p.title);
      Emperor.setInt.must(row, VIEWS, p.views);
      Emperor.insert.must(row);
    }
    Emperor.end.must(db);
    Emperor.commit.must(db);

    Emperor.clear.call(row);
    Emperor.setText.must(row, SLUG, "hello");
    Emperor.setText.must(row, TITLE, "Another");
    if (Emperor.insert.number(row) == Emperor.EXISTS) System.out.println("the slug hello is taken");

    // By id, then by a unique index
    Emperor.read.must(row, 2L);
    var note = Emperor.text(row, NOTE);
    System.out.printf("2 %s, %d views, %s%n", Emperor.text(row, TITLE), Emperor.getInt.number(row, VIEWS), note == null ? "no note" : note);
    var bySlug = Emperor.query.address(posts, "slug");
    Emperor.where.must(bySlug, "hello");
    Emperor.next.must(bySlug, row);
    Emperor.setText.must(row, TITLE, "Hello again");
    Emperor.setInt.must(row, VIEWS, 10);
    Emperor.setText.must(row, NOTE, "pinned");
    Emperor.update.must(row);
    Emperor.read.must(row, Emperor.rowId.call(row));
    System.out.printf("hello: %d views, note: %s%n", Emperor.getInt.number(row, VIEWS), Emperor.text(row, NOTE));
    Emperor.freeQuery.call(bySlug);

    // In the order of an index
    var top = Emperor.query.address(posts, "views desc");
    for (int i = 1; Emperor.next.number(top, row) == Emperor.OK; i++) System.out.printf("%d. %s (%d)%n", i, Emperor.text(row, TITLE), Emperor.getInt.number(row, VIEWS));
    Emperor.freeQuery.call(top);

    Emperor.delete.must(posts, 2L);
    System.out.println(Emperor.rows.call(posts) + " posts left");

    Emperor.freeRow.call(row);
    Emperor.closeTable.call(posts);
    Emperor.close.must(db);
  }
}
