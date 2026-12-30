//! The library as it is in emperordb.h, and three small helpers.
use std::ffi::c_void;

#[rustfmt::skip]
extern "C" {
    pub fn emperor_open(folder: *const u8, length: u32, memory_mb: u32, how: u32) -> *mut c_void;
    pub fn emperor_status(db: *mut c_void) -> i32;
    pub fn emperor_close(db: *mut c_void) -> i32;
    pub fn emperor_begin(db: *mut c_void) -> i32;
    pub fn emperor_end(db: *mut c_void) -> i32;
    pub fn emperor_commit(db: *mut c_void) -> i32;
    pub fn emperor_bucket(db: *mut c_void, name: *const u8, length: u32) -> u32;
    pub fn emperor_put(db: *mut c_void, bucket: u32, key: *const u8, key_length: u32, value: *const u8, value_length: u32) -> i32;
    pub fn emperor_get(db: *mut c_void, bucket: u32, key: *const u8, key_length: u32, out: *mut u8, room: u32) -> i32;
    pub fn emperor_table_open(db: *mut c_void, name: *const u8, length: u32, description: *const u8, description_length: u32) -> *mut c_void;
    pub fn emperor_table_status(table: *mut c_void) -> i32;
    pub fn emperor_table_rows(table: *mut c_void) -> u64;
    pub fn emperor_table_close(table: *mut c_void);
    pub fn emperor_delete_row(table: *mut c_void, id: i64) -> i32;
    pub fn emperor_row_new(table: *mut c_void) -> *mut c_void;
    pub fn emperor_row_free(row: *mut c_void);
    pub fn emperor_row_clear(row: *mut c_void);
    pub fn emperor_row_id(row: *mut c_void) -> i64;
    pub fn emperor_set_i32(row: *mut c_void, field: u32, value: i32) -> i32;
    pub fn emperor_set_text(row: *mut c_void, field: u32, value: *const u8, length: u32) -> i32;
    pub fn emperor_insert(row: *mut c_void) -> i32;
    pub fn emperor_update(row: *mut c_void) -> i32;
    pub fn emperor_read(row: *mut c_void, id: i64) -> i32;
    pub fn emperor_get_i32(row: *mut c_void, field: u32) -> i32;
    pub fn emperor_get_text(row: *mut c_void, field: u32, out: *mut u8, room: u32) -> i32;
    pub fn emperor_query_new(table: *mut c_void, index: *const u8, length: u32) -> *mut c_void;
    pub fn emperor_query_free(query: *mut c_void);
    pub fn emperor_where_text(query: *mut c_void, value: *const u8, length: u32) -> i32;
    pub fn emperor_query_next(query: *mut c_void, row: *mut c_void) -> i32;
}

pub const EXISTS: i32 = 7;
pub const CREATE: u32 = 1;

pub fn must(status: i32) {
    assert_eq!(status, 0, "EmperorDB: status {status}");
}
pub unsafe fn set(row: *mut c_void, field: u32, text: &str) {
    must(emperor_set_text(row, field, text.as_ptr(), text.len() as u32));
}
pub unsafe fn text(row: *mut c_void, field: u32) -> Option<String> {
    let n = emperor_get_text(row, field, std::ptr::null_mut(), 0);
    if n < 0 {
        return None;
    }
    let mut out = vec![0; n as usize];
    emperor_get_text(row, field, out.as_mut_ptr(), n as u32);
    String::from_utf8(out).ok()
}
