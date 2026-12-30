// See bench.c.
#![allow(dead_code)]
#[path = "../../examples/rust/emperordb.rs"]
mod emperordb;
use emperordb::*;
use std::time::Instant;

fn main() {
    const ROWS: i64 = 200_000;
    const READS: i64 = 300_000;
    const GROUP: i64 = 1000;
    let folder = std::env::args().nth(1).unwrap();
    let description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
    unsafe {
        let db = emperor_open(folder.as_ptr(), folder.len() as u32, 256, CREATE);
        must(emperor_status(db));
        let posts = emperor_table_open(db, "posts".as_ptr(), 5, description.as_ptr(), description.len() as u32);
        must(emperor_table_status(posts));
        let row = emperor_row_new(posts);
        let mut sum = 0u64;
        let t = Instant::now();
        for i in 1..=ROWS {
            if i % GROUP == 1 {
                must(emperor_begin(db));
            }
            emperor_row_clear(row);
            set(row, 1, &format!("post-{i}"));
            set(row, 2, &format!("The title of post number {i}"));
            must(emperor_set_i32(row, 3, (i * 7919 % 100_003) as i32));
            must(emperor_insert(row));
            if i % GROUP == 0 {
                must(emperor_end(db));
            }
        }
        must(emperor_commit(db));
        let insert = t.elapsed().as_nanos() as f64 / ROWS as f64;
        let t = Instant::now();
        for i in 0..READS {
            must(emperor_read(row, i * 7919 % ROWS + 1));
            sum += text(row, 2).unwrap().len() as u64 + emperor_get_i32(row, 3) as u64;
        }
        let read = t.elapsed().as_nanos() as f64 / READS as f64;
        let t = Instant::now();
        let all = emperor_query_new(posts, "views desc".as_ptr(), 10);
        while emperor_query_next(all, row) == 0 {
            sum += text(row, 2).unwrap().len() as u64 + emperor_get_i32(row, 3) as u64;
        }
        let scan = t.elapsed().as_nanos() as f64 / ROWS as f64;
        emperor_query_free(all);
        println!("insert {insert:.0} read {read:.0} scan {scan:.0} sum {sum}");
        emperor_row_free(row);
        emperor_table_close(posts);
        must(emperor_close(db));
    }
}
