# See bench.c.
import sys
from time import perf_counter_ns as now

sys.path.insert(0, __file__.rsplit("/", 1)[0] + "/../../examples/python")
from emperordb import CREATE, OK, b, get_text, lib, must, set_text

ROWS, READS, GROUP = 200_000, 300_000, 1000


def main():
    db = lib.emperor_open(*b(sys.argv[1]), 256, CREATE)
    must(lib.emperor_status(db))
    posts = lib.emperor_table_open(db, *b("posts"), *b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"))
    must(lib.emperor_table_status(posts))
    row = lib.emperor_row_new(posts)
    total = 0
    t = now()
    for i in range(1, ROWS + 1):
        if i % GROUP == 1:
            must(lib.emperor_begin(db))
        lib.emperor_row_clear(row)
        set_text(row, 1, f"post-{i}")
        set_text(row, 2, f"The title of post number {i}")
        must(lib.emperor_set_i32(row, 3, i * 7919 % 100003))
        must(lib.emperor_insert(row))
        if i % GROUP == 0:
            must(lib.emperor_end(db))
    must(lib.emperor_commit(db))
    insert = (now() - t) // ROWS
    t = now()
    for i in range(READS):
        must(lib.emperor_read(row, i * 7919 % ROWS + 1))
        total += len(get_text(row, 2)) + lib.emperor_get_i32(row, 3)
    read = (now() - t) // READS
    t = now()
    query = lib.emperor_query_new(posts, *b("views desc"))
    while lib.emperor_query_next(query, row) == OK:
        total += len(get_text(row, 2)) + lib.emperor_get_i32(row, 3)
    scan = (now() - t) // ROWS
    lib.emperor_query_free(query)
    print(f"insert {insert} read {read} scan {scan} sum {total}")
    lib.emperor_row_free(row)
    lib.emperor_table_close(posts)
    must(lib.emperor_close(db))


main()
