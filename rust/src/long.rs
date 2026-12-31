//! Values that are too long for a cell, as src/long.ts.
use crate::{bytes::*, engine::*, page::*, pool::*};
pub const IN_PAGE: u32 = PAGE - PAGE_HEADER;
pub const EIGHTH: u32 = IN_PAGE / 8;

fn eighths(vn: u32) -> u32 { (vn % IN_PAGE).div_ceil(EIGHTH) }
pub fn pages_of(vn: u32) -> u32 { vn / IN_PAGE + if eighths(vn) > 6 { 1 } else { 0 } }
pub fn pieces_of(vn: u32) -> u32 {
    let n = eighths(vn);
    if n > 6 { 0 } else { n }
}
pub fn long_cell(vn: u32) -> u32 { LONG_CELL + 4 * pieces_of(vn).count_ones() }
pub fn all_slots(kind: u32) -> u8 { ((1u32 << (8 >> kind)) - 1) as u8 }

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
    let mut piece = if vn > LONG + LONG_CELL { r32(m, v + 12) } else { 0 };
    let two = if vn > LONG + LONG_CELL + 4 { r32(m, v + 16) } else { 0 };
    for _ in 0..pages_of(size) {
        begin_operation(e);
        let g = fix(e, page);
        if g == 0 { return false }
        let n = IN_PAGE.min(size - i);
        copy(out, i, m, g + PAGE_HEADER, n);
        page = r32(m, g + 24);
        i += n;
    }
    for kind in (0..3).rev() {
        if pieces_of(size) >> kind & 1 == 0 { continue }
        begin_operation(e);
        let g = fix(e, piece >> 3);
        if g == 0 { return false }
        let n = (EIGHTH << kind).min(size - i);
        copy(out, i, m, g + PAGE_HEADER + (piece & 7) * (EIGHTH << kind), n);
        i += n;
        piece = two;
    }
    true
}
unsafe fn put_into_list(e: &mut Engine, g: u32, kind: u32) -> bool {
    let (m, next, number) = (e.mem, e.with_room[kind as usize], r32(e.mem, g + 4));
    if next != NO_PAGE {
        let h = fix(e, next);
        if h == 0 { return false }
        touch(e, h);
        w32(m, h + 28, number);
    }
    w32(m, g + 24, next);
    w32(m, g + 28, NO_PAGE);
    e.with_room[kind as usize] = number;
    true
}
unsafe fn take_from_list(e: &mut Engine, g: u32, kind: u32) -> bool {
    let (m, next, before) = (e.mem, r32(e.mem, g + 24), r32(e.mem, g + 28));
    if next != NO_PAGE {
        let h = fix(e, next);
        if h == 0 { return false }
        touch(e, h);
        w32(m, h + 28, before);
    }
    if before == NO_PAGE { e.with_room[kind as usize] = next } else {
        let h = fix(e, before);
        if h == 0 { return false }
        touch(e, h);
        w32(m, h + 24, next);
    }
    w32(m, g + 24, NO_PAGE);
    w32(m, g + 28, NO_PAGE);
    true
}
unsafe fn write_piece(e: &mut Engine, kind: u32, v: *const u8, from: u32, n: u32) -> u32 {
    let (m, first) = (e.mem, e.with_room[kind as usize]);
    let g;
    if first == NO_PAGE {
        g = new_page(e, SHARED);
        if g == 0 { return 0 }
        set(m, g + 19, kind as u8);
        if !put_into_list(e, g, kind) { return 0 }
    } else {
        g = fix(e, first);
        if g == 0 { return 0 }
        touch(e, g);
    }
    let slot = at(m, g + 18).trailing_ones();
    let used = at(m, g + 18) | 1 << slot;
    set(m, g + 18, used);
    if used == all_slots(kind) && !take_from_list(e, g, kind) { return 0 }
    copy(m, g + PAGE_HEADER + slot * (EIGHTH << kind), v, from, n);
    r32(m, g + 4) * 8 + slot
}
unsafe fn free_piece(e: &mut Engine, piece: u32) -> bool {
    begin_operation(e);
    let (m, g) = (e.mem, fix(e, piece >> 3));
    if g == 0 { return false }
    touch(e, g);
    let (kind, was) = (at(m, g + 19) as u32, at(m, g + 18));
    let left = was & !(1 << (piece & 7));
    set(m, g + 18, left);
    if left == 0 {
        if !take_from_list(e, g, kind) { return false }
        drop_page(e, g);
        return true;
    }
    was != all_slots(kind) || put_into_list(e, g, kind)
}
pub unsafe fn write_long(e: &mut Engine, v: *const u8, vn: u32) -> bool {
    let (m, long, mut last, mut i) = (e.mem, e.long, 0, 0);
    w32(long, 0, vn);
    w32(long, 4, NO_PAGE);
    for _ in 0..pages_of(vn) {
        let g = new_page(e, VALUE);
        if g == 0 { return false }
        let (number, n) = (r32(m, g + 4), IN_PAGE.min(vn - i));
        if last == 0 { w32(long, 4, number) } else { w32(m, last + 24, number) }
        copy(m, g + PAGE_HEADER, v, i, n);
        last = g;
        i += n;
    }
    w32(long, 8, if last == 0 { NO_PAGE } else { r32(m, last + 4) });
    let mut to = LONG_CELL;
    for kind in (0..3).rev() {
        if pieces_of(vn) >> kind & 1 == 0 { continue }
        let n = (EIGHTH << kind).min(vn - i);
        let piece = write_piece(e, kind, v, i, n);
        if piece == 0 { return false }
        w32(long, to, piece);
        to += 4;
        i += n;
    }
    true
}
pub unsafe fn leave_old(e: &mut Engine, c: u32) {
    let (m, vn) = (e.mem, r16(e.mem, c + 2));
    if vn < LONG { return }
    if e.old_count == e.old_room {
        let large = array(8 * e.old_room);
        std::ptr::copy_nonoverlapping(e.old, large, 4 * e.old_room as usize);
        free_array(e.old, 4 * e.old_room);
        e.old = large;
        e.old_room *= 2;
    }
    let (v, old) = (c + 4 + r16(m, c), e.old.add(4 * e.old_count as usize));
    *old = r32(m, v + 4);
    *old.add(1) = r32(m, v + 8);
    *old.add(2) = if vn > LONG + LONG_CELL { r32(m, v + 12) } else { 0 };
    *old.add(3) = if vn > LONG + LONG_CELL + 4 { r32(m, v + 16) } else { 0 };
    e.old_pages += if *old != NO_PAGE { 1 } else { 0 } + if *old.add(2) != 0 { 3 } else { 0 } + if *old.add(3) != 0 { 3 } else { 0 };
    e.old_count += 1;
}
pub unsafe fn free_old(e: &mut Engine) -> i32 {
    for i in 0..e.old_count as usize {
        let old = e.old.add(4 * i);
        if *old != NO_PAGE {
            begin_operation(e);
            let g = fix(e, *old.add(1));
            if g == 0 { return e.status }
            touch(e, g);
            w32(e.mem, g + 24, e.free_page);
            e.free_page = *old;
        }
        if *old.add(2) != 0 && !free_piece(e, *old.add(2)) { return e.status }
        if *old.add(3) != 0 && !free_piece(e, *old.add(3)) { return e.status }
    }
    e.old_count = 0;
    e.old_pages = 0;
    OK
}
