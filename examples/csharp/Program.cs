// EMPERORDB=<the library: libemperordb.so or .dylib> dotnet run -- <folder for the database>
using System.Text;
using static Emperor;

const uint SLUG = 1, TITLE = 2, VIEWS = 3, NOTE = 4; // in the order of the description

var folder = B(args[0]);
var db = open(folder, (uint)folder.Length, 0, CREATE);
Must(status(db));

// Keys and values
var settings = bucket(db, B("settings"), 8);
Must(put(db, settings, B("theme"), 5, B("dark"), 4));
var theme = new byte[32];
var length = get(db, settings, B("theme"), 5, theme, 32);
Console.WriteLine($"theme: {Encoding.UTF8.GetString(theme, 0, length)}");

// A table
var description = B("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc");
var posts = table_open(db, B("posts"), 5, description, (uint)description.Length);
Must(table_status(posts));
var row = row_new(posts);

// Three rows as one change
Must(begin(db));
foreach (var (slug, title, views) in new[] { ("hello", "Hello", 0), ("second", "Second post", 0), ("third", "Third post", 7) }) {
  row_clear(row);
  Set(row, SLUG, slug);
  Set(row, TITLE, title);
  Must(set_i32(row, VIEWS, views));
  Must(insert(row));
}
Must(end(db));
Must(commit(db));

row_clear(row);
Set(row, SLUG, "hello");
Set(row, TITLE, "Another");
if (insert(row) == EXISTS) Console.WriteLine("the slug hello is taken");

// By id, then by a unique index
Must(read(row, 2));
Console.WriteLine($"2 {Text(row, TITLE)}, {get_i32(row, VIEWS)} views, {Text(row, NOTE) ?? "no note"}");
var bySlug = Query(posts, "slug");
Must(where_text(bySlug, B("hello"), 5));
Must(query_next(bySlug, row));
Set(row, TITLE, "Hello again");
Must(set_i32(row, VIEWS, 10));
Set(row, NOTE, "pinned");
Must(update(row));
Must(read(row, row_id(row)));
Console.WriteLine($"hello: {get_i32(row, VIEWS)} views, note: {Text(row, NOTE)}");
query_free(bySlug);

// In the order of an index
var top = Query(posts, "views desc");
for (var i = 1; query_next(top, row) == OK; i++) Console.WriteLine($"{i}. {Text(row, TITLE)} ({get_i32(row, VIEWS)})");
query_free(top);

Must(delete_row(posts, 2));
Console.WriteLine($"{table_rows(posts)} posts left");

row_free(row);
table_close(posts);
Must(close(db));
