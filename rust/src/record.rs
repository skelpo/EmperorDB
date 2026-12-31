//! The log's file header and records, as src/record.ts.
use crate::{bytes::*, page::TREES};

pub const BLOCK: u32 = 4096;
pub const RECORD_HEADER: u32 = 48;
pub const CHANGE_HEADER: u32 = 12;
pub const MAX_TRANSACTION: u32 = 1 << 19;
pub const PUT: u8 = 1;
pub const DELETE: u8 = 2;
pub const FIRST_OF_GROUP: u32 = 1;
pub const MAX_KEY: u32 = 1024;
pub const MAX_INLINE: u32 = 4096;
pub const MAX_VALUE: u32 = 1 << 24;
pub const MAX_LOGGED: u32 = 1 << 18;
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
pub unsafe fn add_change(b: *mut u8, from: u32, t: u32, op: u8, k: *const u8, kn: u32, v: *const u8, vn: u32) -> u32 {
    w32(b, from, t);
    set(b, from + 4, op);
    set(b, from + 5, 0);
    w16(b, from + 6, kn);
    w32(b, from + 8, vn);
    copy(b, from + CHANGE_HEADER, k, 0, kn);
    copy(b, from + CHANGE_HEADER + kn, v, 0, vn);
    from + CHANGE_HEADER + kn + vn
}
pub unsafe fn finish_record(b: *mut u8, from: u32, end: u32, seed: u32, flags: u32, seq: u64, time: u64) {
    set(b, from, VERSION);
    set(b, from + 1, TRANSACTION);
    w16(b, from + 2, flags);
    w32(b, from + 4, end - from - RECORD_HEADER);
    w32(b, from + 8, 0);
    w64(b, from + 16, seq);
    w64(b, from + 24, 0);
    w64(b, from + 32, time);
    w64(b, from + 40, 0);
    w32(b, from + 12, record_crc(b, from, end, seed));
}
#[allow(clippy::too_many_arguments)]
pub unsafe fn write_record(b: *mut u8, from: u32, seed: u32, flags: u32, seq: u64, time: u64, t: u32, op: u8,
    k: *const u8, kn: u32, v: *const u8, vn: u32) -> u32 {
    let end = add_change(b, from + RECORD_HEADER, t, op, k, kn, v, vn);
    finish_record(b, from, end, seed, flags, seq, time);
    end
}
pub unsafe fn claimed_length(b: *const u8, from: u32) -> u32 { RECORD_HEADER + r32(b, from + 4).min(MAX_TRANSACTION) }
pub unsafe fn change_end(b: *const u8, from: u32, limit: u32) -> u32 {
    if from + CHANGE_HEADER > limit { return 0 }
    let (op, kn, vn) = (at(b, from + 4), r16(b, from + 6), r32(b, from + 8));
    if r32(b, from) >= TREES || kn == 0 || kn > MAX_KEY || vn > MAX_LOGGED || (op != PUT && (op != DELETE || vn != 0)) { return 0 }
    let end = from + CHANGE_HEADER + kn + vn;
    if end <= limit { end } else { 0 }
}
pub unsafe fn record_end(b: *const u8, from: u32, limit: u32, seed: u32) -> u32 {
    if from + RECORD_HEADER > limit || at(b, from) != VERSION || at(b, from + 1) != TRANSACTION { return 0 }
    let length = r32(b, from + 4);
    if length == 0 || length > MAX_TRANSACTION { return 0 }
    let end = from + RECORD_HEADER + length;
    if end > limit || r32(b, from + 12) != record_crc(b, from, end, seed) { return 0 }
    let mut c = from + RECORD_HEADER;
    while c != 0 && c < end { c = change_end(b, c, end) }
    c
}
pub unsafe fn pad_group(b: *mut u8, end: u32) -> u32 {
    let next = (end + BLOCK - 1) & BLOCK.wrapping_neg();
    fill(b, 0, end, next);
    next
}
