mod emperordb;
use emperordb::*;

fn main() {
    unsafe {
        let db = emperor_open("data".as_ptr(), 4, 0, CREATE);
        must(emperor_status(db));
        let settings = emperor_bucket(db, "settings".as_ptr(), 8);
        must(emperor_put(db, settings,
            "cover".as_ptr(), 5, "Night skies".as_ptr(), 11));
        must(emperor_commit(db));
        must(emperor_close(db));
    }
}
