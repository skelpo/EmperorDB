//! Values that are too long for a cell, as src/long.ts.
use crate::{bytes::*, engine::*, page::*, pool::*};
pub const IN_PAGE: u32 = PAGE - PAGE_HEADER;

pub fn pages_of(vn: u32) -> u32 { vn.div_ceil(IN_PAGE) }
pub unsafe fn value_size(m: *const u8, c: u32) -> u32 {
    let vn = r16(m, c + 2);
    if vn < LONG { vn } else { r32(m, c + 4 + r16(m, c)) }
}
pub unsafe fn read_value(e: &mut Engine, c: u32, out: *mut u8) -> bool {
    let (m, vn, v) = (e.mem, r16(e.mem, c + 2), c + 4 + r16(e.mem, c));
    if vn < LONG {
        copy(out, 0, m, v, vn);
        return true;
    }
    let (size, mut page, mut i) = (r32(m, v), r32(m, v + 4), 0);
    while i < size {
        begin_operation(e);
        let g = fix(e, page);
        if g == 0 { return false }
        copy(out, i, m, g + PAGE_HEADER, IN_PAGE.min(size - i));
        page = r32(m, g + 24);
        i += IN_PAGE;
    }
    true
}
pub unsafe fn write_long(e: &mut Engine, v: *const u8, vn: u32) -> bool {
    let (m, long, mut last, mut i) = (e.mem, e.long, 0, 0);
    w32(long, 0, vn);
    while i < vn {
        let g = new_page(e, VALUE);
        if g == 0 { return false }
        let number = r32(m, g + 4);
        if last == 0 { w32(long, 4, number) } else { w32(m, last + 24, number) }
        copy(m, g + PAGE_HEADER, v, i, IN_PAGE.min(vn - i));
        last = g;
        i += IN_PAGE;
    }
    w32(long, 8, r32(m, last + 4));
    true
}
pub unsafe fn leave_old(e: &mut Engine, c: u32) {
    let m = e.mem;
    if r16(m, c + 2) < LONG { return }
    let (v, n) = (c + 4 + r16(m, c), e.old_count);
    *e.old.add(2 * n as usize) = r32(m, v + 4);
    *e.old.add(2 * n as usize + 1) = r32(m, v + 8);
    e.old_count = n + 1;
}
pub unsafe fn free_old(e: &mut Engine) -> i32 {
    for i in 0..e.old_count as usize {
        begin_operation(e);
        let g = fix(e, *e.old.add(2 * i + 1));
        if g == 0 { return e.status }
        w32(e.mem, g + 24, e.free_page);
        touch(e, g);
        e.free_page = *e.old.add(2 * i);
    }
    e.old_count = 0;
    OK
}
