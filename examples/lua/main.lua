-- EMPERORDB=<the library: libemperordb.so or .dylib> luajit main.lua <folder for the database>
package.path = (arg[0]:match("^(.*)/[^/]*$") or ".") .. "/?.lua;" .. package.path
local E = require("emperordb")
local ffi, c, must, set_text, get_text, OK, EXISTS, CREATE = E.ffi, E.c, E.must, E.set_text, E.get_text, E.OK, E.EXISTS, E.CREATE

local db = c.emperor_open(arg[1], #arg[1], 0, CREATE)
must(c.emperor_status(db))

-- Keys and values
local settings = c.emperor_bucket(db, "settings", 8)
must(c.emperor_put(db, settings, "theme", 5, "dark", 4))
local theme = ffi.new("char[32]")
print("theme: " .. ffi.string(theme, c.emperor_get(db, settings, "theme", 5, theme, 32)))

-- A table
local description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"
local SLUG, TITLE, VIEWS, NOTE = 1, 2, 3, 4 -- in the order of the description
local posts = c.emperor_table_open(db, "posts", 5, description, #description)
must(c.emperor_table_status(posts))
local row = c.emperor_row_new(posts)

-- Three rows as one change
must(c.emperor_begin(db))
for _, p in ipairs({ { "hello", "Hello", 0 }, { "second", "Second post", 0 }, { "third", "Third post", 7 } }) do
  c.emperor_row_clear(row)
  set_text(row, SLUG, p[1])
  set_text(row, TITLE, p[2])
  must(c.emperor_set_i32(row, VIEWS, p[3]))
  must(c.emperor_insert(row))
end
must(c.emperor_end(db))
must(c.emperor_commit(db))

c.emperor_row_clear(row)
set_text(row, SLUG, "hello")
set_text(row, TITLE, "Another")
if c.emperor_insert(row) == EXISTS then print("the slug hello is taken") end

-- By id, then by a unique index
must(c.emperor_read(row, 2))
print(("2 %s, %d views, %s"):format(get_text(row, TITLE), c.emperor_get_i32(row, VIEWS), get_text(row, NOTE) or "no note"))
local by_slug = c.emperor_query_new(posts, "slug", 4)
must(c.emperor_where_text(by_slug, "hello", 5))
must(c.emperor_query_next(by_slug, row))
set_text(row, TITLE, "Hello again")
must(c.emperor_set_i32(row, VIEWS, 10))
set_text(row, NOTE, "pinned")
must(c.emperor_update(row))
must(c.emperor_read(row, c.emperor_row_id(row)))
print(("hello: %d views, note: %s"):format(c.emperor_get_i32(row, VIEWS), get_text(row, NOTE)))
c.emperor_query_free(by_slug)

-- In the order of an index
local top, i = c.emperor_query_new(posts, "views desc", 10), 1
while c.emperor_query_next(top, row) == OK do
  print(("%d. %s (%d)"):format(i, get_text(row, TITLE), c.emperor_get_i32(row, VIEWS)))
  i = i + 1
end
c.emperor_query_free(top)

must(c.emperor_delete_row(posts, 2))
print(tonumber(c.emperor_table_rows(posts)) .. " posts left")

c.emperor_row_free(row)
c.emperor_table_close(posts)
must(c.emperor_close(db))
