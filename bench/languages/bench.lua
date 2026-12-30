-- See bench.c.
package.path = (arg[0]:match("^(.*)/[^/]*$") or ".") .. "/../../examples/lua/?.lua;" .. package.path
local E = require("emperordb")
local ffi, c, must, set_text, get_text = E.ffi, E.c, E.must, E.set_text, E.get_text
ffi.cdef("typedef struct { long s, ns; } bench_time; int clock_gettime(int, bench_time *);")
local clock, time = ffi.os == "OSX" and 6 or 1, ffi.new("bench_time")
local function now() ffi.C.clock_gettime(clock, time); return tonumber(time.s) * 1e9 + tonumber(time.ns) end
local ROWS, READS, GROUP = 200000, 300000, 1000

local db = c.emperor_open(arg[1], #arg[1], 256, E.CREATE)
must(c.emperor_status(db))
local description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"
local posts = c.emperor_table_open(db, "posts", 5, description, #description)
must(c.emperor_table_status(posts))
local row, sum = c.emperor_row_new(posts), 0
local t = now()
for i = 1, ROWS do
  if i % GROUP == 1 then must(c.emperor_begin(db)) end
  c.emperor_row_clear(row)
  set_text(row, 1, "post-" .. i)
  set_text(row, 2, "The title of post number " .. i)
  must(c.emperor_set_i32(row, 3, i * 7919 % 100003))
  must(c.emperor_insert(row))
  if i % GROUP == 0 then must(c.emperor_end(db)) end
end
must(c.emperor_commit(db))
local insert = (now() - t) / ROWS
t = now()
for i = 0, READS - 1 do
  must(c.emperor_read(row, i * 7919 % ROWS + 1))
  sum = sum + #get_text(row, 2) + c.emperor_get_i32(row, 3)
end
local read = (now() - t) / READS
t = now()
local all = c.emperor_query_new(posts, "views desc", 10)
while c.emperor_query_next(all, row) == 0 do sum = sum + #get_text(row, 2) + c.emperor_get_i32(row, 3) end
local scan = (now() - t) / ROWS
c.emperor_query_free(all)
print(("insert %.0f read %.0f scan %.0f sum %.0f"):format(insert, read, scan, sum))
c.emperor_row_free(row)
c.emperor_table_close(posts)
must(c.emperor_close(db))
