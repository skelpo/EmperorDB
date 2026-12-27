//! The header of the file `journal`, as src/journal.ts.
use crate::bytes::*;
use crate::page::PAGE;

const VERSION: u32 = 1;
const MAGIC: u64 = 0x004c4e524a474e45; // ENGJRNL
const ENTRIES: u32 = 32;

pub fn journal_header_size(count: u32) -> u32 { (ENTRIES + 8 * count + PAGE - 1) & PAGE.wrapping_neg() }
pub unsafe fn init_journal(b: *mut u8, count: u32, checkpoint: u64) {
    fill(b, 0, 0, journal_header_size(count));
    w32(b, 4, VERSION);
    w64(b, 8, MAGIC);
    w32(b, 16, count);
    w64(b, 24, checkpoint);
}
pub unsafe fn set_entry(b: *mut u8, i: u32, number: u32, crc: u32) {
    w32(b, ENTRIES + 8 * i, number);
    w32(b, ENTRIES + 8 * i + 4, crc);
}
pub unsafe fn entry_page(b: *const u8, i: u32) -> u32 { r32(b, ENTRIES + 8 * i) }
pub unsafe fn entry_crc(b: *const u8, i: u32) -> u32 { r32(b, ENTRIES + 8 * i + 4) }
pub unsafe fn seal_journal(b: *mut u8, count: u32) { w32(b, 0, crc32c(0, b, 4, journal_header_size(count))) }
pub unsafe fn claimed_count(b: *const u8) -> u32 {
    if r32(b, 4) == VERSION && r64(b, 8) == MAGIC { r32(b, 16) } else { 0 }
}
pub unsafe fn journal_header_is_whole(b: *const u8, count: u32) -> bool {
    claimed_count(b) == count && r32(b, 0) == crc32c(0, b, 4, journal_header_size(count))
}
