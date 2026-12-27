//! The log's file header and records, as src/record.ts.
use crate::bytes::*;

pub const BLOCK: u32 = 4096;
pub const RECORD_HEADER: u32 = 60;
pub const PUT: u8 = 1;
pub const DELETE: u8 = 2;
pub const FIRST_OF_GROUP: u32 = 1;
pub const MAX_KEY: u32 = 1024;
pub const MAX_VALUE: u32 = 4096;
const VERSION: u8 = 1;
const TRANSACTION: u8 = 1;
const MAGIC: u64 = 0x0000474f4c474e45; // ENGLOG

pub unsafe fn write_log_header(b: *mut u8, generation: u64, first: u64) {
    fill(b, 0, 0, BLOCK);
    w32(b, 4, VERSION as u32);
    w64(b, 8, MAGIC);
    w64(b, 16, generation);
    w64(b, 24, first);
    w32(b, 0, crc32c(0, b, 4, BLOCK));
}
pub unsafe fn log_header_is_whole(b: *const u8) -> bool {
    r32(b, 0) == crc32c(0, b, 4, BLOCK) && r32(b, 4) == VERSION as u32 && r64(b, 8) == MAGIC
}
pub unsafe fn generation_seed(generation: u64) -> u32 { crc32c(0, generation.to_le_bytes().as_ptr(), 0, 8) }
unsafe fn record_crc(b: *const u8, from: u32, end: u32, seed: u32) -> u32 {
    crc32c(crc32c(seed, b, from, from + 12), b, from + 16, end)
}
#[allow(clippy::too_many_arguments)]
pub unsafe fn write_record(b: *mut u8, from: u32, seed: u32, flags: u32, seq: u64, time: u64, op: u8,
    k: *const u8, kn: u32, v: *const u8, vn: u32) -> u32 {
    let end = from + RECORD_HEADER + kn + vn;
    set(b, from, VERSION);
    set(b, from + 1, TRANSACTION);
    w16(b, from + 2, flags);
    w32(b, from + 4, 12 + kn + vn);
    w32(b, from + 8, 0);
    w64(b, from + 16, seq);
    w64(b, from + 24, 0);
    w64(b, from + 32, time);
    w64(b, from + 40, 0);
    w32(b, from + 48, 0);
    set(b, from + 52, op);
    set(b, from + 53, 0);
    w16(b, from + 54, kn);
    w32(b, from + 56, vn);
    copy(b, from + RECORD_HEADER, k, 0, kn);
    copy(b, from + RECORD_HEADER + kn, v, 0, vn);
    w32(b, from + 12, record_crc(b, from, end, seed));
    end
}
pub unsafe fn record_end(b: *const u8, from: u32, limit: u32, seed: u32) -> u32 {
    if from + RECORD_HEADER > limit || at(b, from) != VERSION || at(b, from + 1) != TRANSACTION { return 0 }
    let (length, kn, vn, op) = (r32(b, from + 4), r16(b, from + 54), r32(b, from + 56), at(b, from + 52));
    if kn == 0 || kn > MAX_KEY || vn > MAX_VALUE || length != 12 + kn + vn { return 0 }
    let end = from + 48 + length;
    if end > limit || r32(b, from + 12) != record_crc(b, from, end, seed) { return 0 }
    if op == PUT || (op == DELETE && vn == 0) { end } else { 0 }
}
pub unsafe fn pad_group(b: *mut u8, end: u32) -> u32 {
    let next = (end + BLOCK - 1) & BLOCK.wrapping_neg();
    fill(b, 0, end, next);
    next
}
