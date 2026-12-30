# EMPERORDB=<the library: libemperordb.so or .dylib> ruby main.rb <folder for the database>
require_relative "emperordb"

db = E.emperor_open(*b(ARGV[0]), 0, CREATE)
must E.emperor_status(db)

# Keys and values
settings = E.emperor_bucket(db, *b("settings"))
must E.emperor_put(db, settings, *b("theme"), *b("dark"))
theme = "\0" * 32
n = E.emperor_get(db, settings, *b("theme"), theme, 32)
puts "theme: #{theme[0, n]}"

# A table
posts = E.emperor_table_open(db, *b("posts"), *b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"))
must E.emperor_table_status(posts)
SLUG, TITLE, VIEWS, NOTE = 1, 2, 3, 4 # in the order of the description
row = E.emperor_row_new(posts)

# Three rows as one change
must E.emperor_begin(db)
[["hello", "Hello", 0], ["second", "Second post", 0], ["third", "Third post", 7]].each do |slug, title, views|
  E.emperor_row_clear(row)
  set_text(row, SLUG, slug)
  set_text(row, TITLE, title)
  must E.emperor_set_i32(row, VIEWS, views)
  must E.emperor_insert(row)
end
must E.emperor_end(db)
must E.emperor_commit(db)

E.emperor_row_clear(row)
set_text(row, SLUG, "hello")
set_text(row, TITLE, "Another")
puts "the slug hello is taken" if E.emperor_insert(row) == EXISTS

# By id, then by a unique index
must E.emperor_read(row, 2)
puts "2 #{get_text(row, TITLE)}, #{E.emperor_get_i32(row, VIEWS)} views, #{get_text(row, NOTE) || "no note"}"
by_slug = E.emperor_query_new(posts, *b("slug"))
must E.emperor_where_text(by_slug, *b("hello"))
must E.emperor_query_next(by_slug, row)
set_text(row, TITLE, "Hello again")
must E.emperor_set_i32(row, VIEWS, 10)
set_text(row, NOTE, "pinned")
must E.emperor_update(row)
must E.emperor_read(row, E.emperor_row_id(row))
puts "hello: #{E.emperor_get_i32(row, VIEWS)} views, note: #{get_text(row, NOTE)}"
E.emperor_query_free(by_slug)

# In the order of an index
top = E.emperor_query_new(posts, *b("views desc"))
i = 0
puts "#{i += 1}. #{get_text(row, TITLE)} (#{E.emperor_get_i32(row, VIEWS)})" while E.emperor_query_next(top, row) == OK
E.emperor_query_free(top)

must E.emperor_delete_row(posts, 2)
puts "#{E.emperor_table_rows(posts)} posts left"

E.emperor_row_free(row)
E.emperor_table_close(posts)
must E.emperor_close(db)
