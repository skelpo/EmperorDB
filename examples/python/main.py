# EMPERORDB=<the library: libemperordb.so or .dylib> python3 main.py <folder for the database>
import sys

from emperordb import CREATE, EXISTS, OK, b, create_string_buffer, get_text, lib, must, set_text

db = lib.emperor_open(*b(sys.argv[1]), 0, CREATE)
must(lib.emperor_status(db))

# Keys and values
settings = lib.emperor_bucket(db, *b("settings"))
must(lib.emperor_put(db, settings, *b("theme"), *b("dark")))
theme = create_string_buffer(32)
n = lib.emperor_get(db, settings, *b("theme"), theme, 32)
print("theme:", theme.raw[:n].decode())

# A table
posts = lib.emperor_table_open(db, *b("posts"), *b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"))
must(lib.emperor_table_status(posts))
ID, SLUG, TITLE, VIEWS, NOTE = range(5)  # in the order of the description
row = lib.emperor_row_new(posts)

# Three rows as one change
must(lib.emperor_begin(db))
for slug, title, views in [("hello", "Hello", 0), ("second", "Second post", 0), ("third", "Third post", 7)]:
    lib.emperor_row_clear(row)
    set_text(row, SLUG, slug)
    set_text(row, TITLE, title)
    must(lib.emperor_set_i32(row, VIEWS, views))
    must(lib.emperor_insert(row))
must(lib.emperor_end(db))
must(lib.emperor_commit(db))

lib.emperor_row_clear(row)
set_text(row, SLUG, "hello")
set_text(row, TITLE, "Another")
if lib.emperor_insert(row) == EXISTS:
    print("the slug hello is taken")

# By id, then by a unique index
must(lib.emperor_read(row, 2))
print(f"2 {get_text(row, TITLE)}, {lib.emperor_get_i32(row, VIEWS)} views, {get_text(row, NOTE) or 'no note'}")
by_slug = lib.emperor_query_new(posts, *b("slug"))
must(lib.emperor_where_text(by_slug, *b("hello")))
must(lib.emperor_query_next(by_slug, row))
set_text(row, TITLE, "Hello again")
must(lib.emperor_set_i32(row, VIEWS, 10))
set_text(row, NOTE, "pinned")
must(lib.emperor_update(row))
must(lib.emperor_read(row, lib.emperor_row_id(row)))
print(f"hello: {lib.emperor_get_i32(row, VIEWS)} views, note: {get_text(row, NOTE)}")
lib.emperor_query_free(by_slug)

# In the order of an index
top = lib.emperor_query_new(posts, *b("views desc"))
i = 1
while lib.emperor_query_next(top, row) == OK:
    print(f"{i}. {get_text(row, TITLE)} ({lib.emperor_get_i32(row, VIEWS)})")
    i += 1
lib.emperor_query_free(top)

must(lib.emperor_delete_row(posts, 2))
print(lib.emperor_table_rows(posts), "posts left")

lib.emperor_row_free(row)
lib.emperor_table_close(posts)
must(lib.emperor_close(db))
