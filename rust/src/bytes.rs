//! Numbers in bytes, as src/bytes.ts. Nothing is checked, as in native TypeScript.
#[inline]
pub unsafe fn r16(b: *const u8, i: u32) -> u32 { u16::from_le((b.add(i as usize) as *const u16).read_unaligned()) as u32 }
#[inline]
pub unsafe fn r32(b: *const u8, i: u32) -> u32 { u32::from_le((b.add(i as usize) as *const u32).read_unaligned()) }
#[inline]
pub unsafe fn r64(b: *const u8, i: u32) -> u64 { u64::from_le((b.add(i as usize) as *const u64).read_unaligned()) }
#[inline]
pub unsafe fn be64(b: *const u8, i: u32) -> u64 { u64::from_be((b.add(i as usize) as *const u64).read_unaligned()) }
#[inline]
pub unsafe fn w16(b: *mut u8, i: u32, v: u32) { (b.add(i as usize) as *mut u16).write_unaligned((v as u16).to_le()) }
#[inline]
pub unsafe fn w32(b: *mut u8, i: u32, v: u32) { (b.add(i as usize) as *mut u32).write_unaligned(v.to_le()) }
#[inline]
pub unsafe fn w64(b: *mut u8, i: u32, v: u64) { (b.add(i as usize) as *mut u64).write_unaligned(v.to_le()) }
#[inline]
pub unsafe fn at(b: *const u8, i: u32) -> u8 { *b.add(i as usize) }
#[inline]
pub unsafe fn set(b: *mut u8, i: u32, v: u8) { *b.add(i as usize) = v }
#[inline]
pub unsafe fn fill(b: *mut u8, v: u8, from: u32, to: u32) { b.add(from as usize).write_bytes(v, (to - from) as usize) }
/// Between two arrays or two parts of one, as `set` of a typed array.
#[inline]
pub unsafe fn copy(to: *mut u8, ti: u32, from: *const u8, fi: u32, n: u32) {
    std::ptr::copy(from.add(fi as usize), to.add(ti as usize), n as usize)
}

/// The processor's CRC-32C, 8 bytes at a time, as `crc32c` of `@perryts/native`.
#[inline]
pub unsafe fn crc32c(crc: u32, b: *const u8, from: u32, to: u32) -> u32 {
    let (mut c, mut i) = (!crc, from);
    while i + 8 <= to { c = step8(c, r64(b, i)); i += 8 }
    if i + 4 <= to { c = step4(c, r32(b, i)); i += 4 }
    if i + 2 <= to { c = step2(c, r16(b, i) as u16); i += 2 }
    if i < to { c = step1(c, at(b, i)) }
    !c
}
#[cfg(target_arch = "aarch64")]
mod step {
    use std::arch::aarch64::*;
    #[target_feature(enable = "crc")] pub unsafe fn step8(c: u32, v: u64) -> u32 { __crc32cd(c, v) }
    #[target_feature(enable = "crc")] pub unsafe fn step4(c: u32, v: u32) -> u32 { __crc32cw(c, v) }
    #[target_feature(enable = "crc")] pub unsafe fn step2(c: u32, v: u16) -> u32 { __crc32ch(c, v) }
    #[target_feature(enable = "crc")] pub unsafe fn step1(c: u32, v: u8) -> u32 { __crc32cb(c, v) }
}
#[cfg(target_arch = "x86_64")]
mod step {
    use std::arch::x86_64::*;
    #[target_feature(enable = "sse4.2")] pub unsafe fn step8(c: u32, v: u64) -> u32 { _mm_crc32_u64(c as u64, v) as u32 }
    #[target_feature(enable = "sse4.2")] pub unsafe fn step4(c: u32, v: u32) -> u32 { _mm_crc32_u32(c, v) }
    #[target_feature(enable = "sse4.2")] pub unsafe fn step2(c: u32, v: u16) -> u32 { _mm_crc32_u16(c, v) }
    #[target_feature(enable = "sse4.2")] pub unsafe fn step1(c: u32, v: u8) -> u32 { _mm_crc32_u8(c, v) }
}
use step::*;
