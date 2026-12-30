//! Pages of the file `pages`, as src/page.ts.
use crate::bytes::*;

pub const PAGE: u32 = 16384;
pub const PAGE_HEADER: u32 = 32;
pub const META: u8 = 1;
pub const LEAF: u8 = 2;
pub const INNER: u8 = 3;
pub const FREE: u8 = 4;
pub const VALUE: u8 = 5;
pub const SHARED: u8 = 6;
pub const LONG: u32 = 0x8000;
pub const LONG_CELL: u32 = 12;
pub const SIZE: u32 = 0x7fff;
pub const TREES: u32 = 1000;
pub const TREE_LIST: u32 = 64;
pub const WITH_ROOM: u32 = TREE_LIST + 16 * TREES;
const VERSION: u8 = 2;
const MAGIC: u64 = 0x5345474150474e45; // ENGPAGES

pub unsafe fn init_page(b: *mut u8, g: u32, number: u32, kind: u8) {
    fill(b, 0, g, g + PAGE);
    w32(b, g + 4, number);
    set(b, g + 16, kind);
    set(b, g + 17, VERSION);
    w16(b, g + 20, PAGE);
}
pub unsafe fn page_crc(b: *const u8, g: u32) -> u32 { crc32c(0, b, g + 4, g + PAGE) }
pub unsafe fn seal_page(b: *mut u8, g: u32) { w32(b, g, page_crc(b, g)) }
pub unsafe fn page_is_whole(b: *const u8, g: u32, number: u32) -> bool {
    r32(b, g) == page_crc(b, g) && r32(b, g + 4) == number && at(b, g + 17) == VERSION
}
#[allow(clippy::too_many_arguments)]
pub unsafe fn add_cell(b: *mut u8, g: u32, slot_at: u32, k: *const u8, ki: u32, kn: u32, v: *const u8, vi: u32, vn: u32) {
    let (size, n) = (vn & SIZE, r16(b, g + 18));
    let cell = r16(b, g + 20) - (4 + kn + size);
    let (c, slot) = (g + cell, g + PAGE_HEADER + 2 * slot_at);
    w16(b, c, kn);
    w16(b, c + 2, vn);
    copy(b, c + 4, k, ki, kn);
    copy(b, c + 4 + kn, v, vi, size);
    copy(b, slot + 2, b, slot, 2 * (n - slot_at));
    w16(b, slot, cell);
    w16(b, g + 18, n + 1);
    w16(b, g + 20, cell);
}
pub unsafe fn write_meta(b: *mut u8, g: u32, checkpoint: u64, generation: u64, pages: u32, free: u32) {
    init_page(b, g, 0, META);
    w64(b, g + 8, checkpoint);
    w64(b, g + 32, MAGIC);
    w64(b, g + 40, checkpoint);
    w64(b, g + 48, generation);
    w32(b, g + 56, pages);
    w32(b, g + 60, free);
}
pub unsafe fn set_tree(b: *mut u8, g: u32, t: u32, root: u32, height: u32, rows: u64) {
    let i = g + TREE_LIST + 16 * t;
    w32(b, i, root);
    w32(b, i + 4, height);
    w64(b, i + 8, rows);
}
pub unsafe fn set_with_room(b: *mut u8, g: u32, kind: u32, page: u32) { w32(b, g + WITH_ROOM + 4 * kind, page) }
pub unsafe fn meta_is_whole(b: *const u8, g: u32) -> bool {
    page_is_whole(b, g, 0) && at(b, g + 16) == META && r64(b, g + 32) == MAGIC
}
