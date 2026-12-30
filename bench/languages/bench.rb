# See bench.c.
require_relative "../../examples/ruby/emperordb"

ROWS, READS, GROUP = 200_000, 300_000, 1000
def now
  Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond)
end

db = E.emperor_open(*b(ARGV[0]), 256, CREATE)
must E.emperor_status(db)
posts = E.emperor_table_open(db, *b("posts"), *b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"))
must E.emperor_table_status(posts)
row = E.emperor_row_new(posts)
sum = 0
t = now
(1..ROWS).each do |i|
  must E.emperor_begin(db) if i % GROUP == 1
  E.emperor_row_clear(row)
  set_text(row, 1, "post-#{i}")
  set_text(row, 2, "The title of post number #{i}")
  must E.emperor_set_i32(row, 3, i * 7919 % 100_003)
  must E.emperor_insert(row)
  must E.emperor_end(db) if i % GROUP == 0
end
must E.emperor_commit(db)
insert = (now - t) / ROWS
t = now
READS.times do |i|
  must E.emperor_read(row, i * 7919 % ROWS + 1)
  sum += get_text(row, 2).size + E.emperor_get_i32(row, 3)
end
read = (now - t) / READS
t = now
all = E.emperor_query_new(posts, *b("views desc"))
sum += get_text(row, 2).size + E.emperor_get_i32(row, 3) while E.emperor_query_next(all, row) == OK
scan = (now - t) / ROWS
E.emperor_query_free(all)
puts "insert #{insert} read #{read} scan #{scan} sum #{sum}"
E.emperor_row_free(row)
E.emperor_table_close(posts)
must E.emperor_close(db)
