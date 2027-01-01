//! Private ABI declarations from the EmperorDB 0.3 C header.
//! Opaque pointers are owned and released by the corresponding Rust handles.

pub enum Db {}
pub enum Scan {}
pub enum Table {}
pub enum Row {}
pub enum Query {}

extern "C" {
    pub fn emperor_open(folder: *const u8, folder_length: u32, memory_mb: u32, how: u32)
        -> *mut Db;
    pub fn emperor_status(db: *mut Db) -> i32;
    pub fn emperor_close(db: *mut Db) -> i32;
    pub fn emperor_begin(db: *mut Db) -> i32;
    pub fn emperor_end(db: *mut Db) -> i32;
    pub fn emperor_undo(db: *mut Db) -> i32;
    pub fn emperor_commit(db: *mut Db) -> i32;
    pub fn emperor_save_start(db: *mut Db) -> i32;
    pub fn emperor_save_done(db: *mut Db) -> i32;
    pub fn emperor_last_change(db: *mut Db) -> u64;
    pub fn emperor_safe_change(db: *mut Db) -> u64;
    pub fn emperor_checkpoint(db: *mut Db) -> i32;
    pub fn emperor_backup(db: *mut Db, folder: *const u8, folder_length: u32) -> i32;
    pub fn emperor_bucket(db: *mut Db, name: *const u8, name_length: u32) -> u32;
    pub fn emperor_put(
        db: *mut Db,
        bucket: u32,
        key: *const u8,
        key_length: u32,
        value: *const u8,
        value_length: u32,
    ) -> i32;
    pub fn emperor_delete(db: *mut Db, bucket: u32, key: *const u8, key_length: u32) -> i32;
    pub fn emperor_get(
        db: *mut Db,
        bucket: u32,
        key: *const u8,
        key_length: u32,
        out: *mut u8,
        out_length: u32,
    ) -> i32;
    pub fn emperor_scan_new(
        db: *mut Db,
        bucket: u32,
        from: *const u8,
        from_length: u32,
    ) -> *mut Scan;
    pub fn emperor_scan_next(scan: *mut Scan) -> i32;
    pub fn emperor_scan_key(scan: *mut Scan, out: *mut u8, out_length: u32) -> i32;
    pub fn emperor_scan_value(scan: *mut Scan, out: *mut u8, out_length: u32) -> i32;
    pub fn emperor_scan_free(scan: *mut Scan);
    pub fn emperor_table_open(
        db: *mut Db,
        name: *const u8,
        name_length: u32,
        description: *const u8,
        description_length: u32,
    ) -> *mut Table;
    pub fn emperor_table_status(table: *mut Table) -> i32;
    pub fn emperor_table_mistake(table: *mut Table) -> i32;
    pub fn emperor_table_tidy(table: *mut Table, most: u32) -> i32;
    pub fn emperor_table_rows(table: *mut Table) -> u64;
    pub fn emperor_delete_row(table: *mut Table, id: i64) -> i32;
    pub fn emperor_table_close(table: *mut Table);
    pub fn emperor_row_new(table: *mut Table) -> *mut Row;
    pub fn emperor_row_free(row: *mut Row);
    pub fn emperor_set_null(row: *mut Row, field: u32) -> i32;
    pub fn emperor_set_bool(row: *mut Row, field: u32, value: bool) -> i32;
    pub fn emperor_set_i32(row: *mut Row, field: u32, value: i32) -> i32;
    pub fn emperor_set_i64(row: *mut Row, field: u32, value: i64) -> i32;
    pub fn emperor_set_text(row: *mut Row, field: u32, value: *const u8, value_length: u32) -> i32;
    pub fn emperor_insert(row: *mut Row) -> i32;
    pub fn emperor_update(row: *mut Row) -> i32;
    pub fn emperor_read(row: *mut Row, id: i64) -> i32;
    pub fn emperor_row_id(row: *mut Row) -> i64;
    pub fn emperor_is_null(row: *mut Row, field: u32) -> bool;
    pub fn emperor_get_bool(row: *mut Row, field: u32) -> bool;
    pub fn emperor_get_i32(row: *mut Row, field: u32) -> i32;
    pub fn emperor_get_i64(row: *mut Row, field: u32) -> i64;
    pub fn emperor_get_text(row: *mut Row, field: u32, out: *mut u8, out_length: u32) -> i32;
    pub fn emperor_query_new(table: *mut Table, index: *const u8, index_length: u32) -> *mut Query;
    pub fn emperor_query_free(query: *mut Query);
    pub fn emperor_where_null(query: *mut Query) -> i32;
    pub fn emperor_where_bool(query: *mut Query, value: bool) -> i32;
    pub fn emperor_where_i32(query: *mut Query, value: i32) -> i32;
    pub fn emperor_where_i64(query: *mut Query, value: i64) -> i32;
    pub fn emperor_where_text(query: *mut Query, value: *const u8, value_length: u32) -> i32;
    pub fn emperor_where_from(query: *mut Query) -> i32;
    pub fn emperor_query_next(query: *mut Query, row: *mut Row) -> i32;
    pub fn emperor_where_until(query: *mut Query) -> i32;
    pub fn emperor_where_or(query: *mut Query) -> i32;
    pub fn emperor_match_null(query: *mut Query, any: u32, field: u32, is_null: bool) -> i32;
    pub fn emperor_match_bool(
        query: *mut Query,
        any: u32,
        field: u32,
        operation: u32,
        value: bool,
    ) -> i32;
    pub fn emperor_match_i32(
        query: *mut Query,
        any: u32,
        field: u32,
        operation: u32,
        value: i32,
    ) -> i32;
    pub fn emperor_match_i64(
        query: *mut Query,
        any: u32,
        field: u32,
        operation: u32,
        value: i64,
    ) -> i32;
    pub fn emperor_match_text(
        query: *mut Query,
        any: u32,
        field: u32,
        operation: u32,
        value: *const u8,
        value_length: u32,
    ) -> i32;
    pub fn emperor_query_order(query: *mut Query, fields: *const u8, fields_length: u32) -> i32;
    pub fn emperor_query_limit(query: *mut Query, skip: i64, most: i64) -> i32;
    pub fn emperor_query_count(query: *mut Query) -> i64;
    pub fn emperor_group_by(
        query: *mut Query,
        fields: *const u8,
        fields_length: u32,
        per: i64,
    ) -> i32;
    pub fn emperor_group_total(query: *mut Query, field: u32) -> i32;
    pub fn emperor_group_rows(query: *mut Query) -> i64;
    pub fn emperor_group_value(query: *mut Query, total: u32, what: u32) -> i64;
}
