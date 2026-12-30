// rustc -O --edition 2021 main.rs -L <folder of the library> -l emperordb && ./main <folder for the database>
mod emperordb;
use emperordb::*;

// The fields in the order of the description
const SLUG: u32 = 1;
const TITLE: u32 = 2;
const VIEWS: u32 = 3;
const NOTE: u32 = 4;

fn main() {
    let folder = std::env::args().nth(1).expect("the folder for the database");
    unsafe {
        let db = emperor_open(folder.as_ptr(), folder.len() as u32, 0, CREATE);
        must(emperor_status(db));

        // Keys and values
        let settings = emperor_bucket(db, "settings".as_ptr(), 8);
        must(emperor_put(db, settings, "theme".as_ptr(), 5, "dark".as_ptr(), 4));
        let mut theme = [0u8; 32];
        let n = emperor_get(db, settings, "theme".as_ptr(), 5, theme.as_mut_ptr(), 32);
        println!("theme: {}", std::str::from_utf8(&theme[..n as usize]).unwrap());

        // A table
        let description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
        let posts = emperor_table_open(db, "posts".as_ptr(), 5, description.as_ptr(), description.len() as u32);
        must(emperor_table_status(posts));
        let row = emperor_row_new(posts);

        // Three rows as one change
        must(emperor_begin(db));
        for (slug, title, views) in [("hello", "Hello", 0), ("second", "Second post", 0), ("third", "Third post", 7)] {
            emperor_row_clear(row);
            set(row, SLUG, slug);
            set(row, TITLE, title);
            must(emperor_set_i32(row, VIEWS, views));
            must(emperor_insert(row));
        }
        must(emperor_end(db));
        must(emperor_commit(db));

        emperor_row_clear(row);
        set(row, SLUG, "hello");
        set(row, TITLE, "Another");
        if emperor_insert(row) == EXISTS {
            println!("the slug hello is taken");
        }

        // By id, then by a unique index
        must(emperor_read(row, 2));
        println!("2 {}, {} views, {}", text(row, TITLE).unwrap(), emperor_get_i32(row, VIEWS), text(row, NOTE).unwrap_or("no note".into()));
        let by_slug = emperor_query_new(posts, "slug".as_ptr(), 4);
        must(emperor_where_text(by_slug, "hello".as_ptr(), 5));
        must(emperor_query_next(by_slug, row));
        set(row, TITLE, "Hello again");
        must(emperor_set_i32(row, VIEWS, 10));
        set(row, NOTE, "pinned");
        must(emperor_update(row));
        must(emperor_read(row, emperor_row_id(row)));
        println!("hello: {} views, note: {}", emperor_get_i32(row, VIEWS), text(row, NOTE).unwrap());
        emperor_query_free(by_slug);

        // In the order of an index
        let top = emperor_query_new(posts, "views desc".as_ptr(), 10);
        let mut i = 1;
        while emperor_query_next(top, row) == 0 {
            println!("{i}. {} ({})", text(row, TITLE).unwrap(), emperor_get_i32(row, VIEWS));
            i += 1;
        }
        emperor_query_free(top);

        must(emperor_delete_row(posts, 2));
        println!("{} posts left", emperor_table_rows(posts));

        emperor_row_free(row);
        emperor_table_close(posts);
        must(emperor_close(db));
    }
}
