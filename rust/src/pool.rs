//! Pages in memory, as src/pool.ts.
use crate::{bytes::*, checkpoint::keep_frozen, engine::*, file::load_page, page::*};

pub unsafe fn begin_operation(e: &mut Engine) {
    e.operation = e.operation.wrapping_add(1);
    if e.operation == 0 { e.operation = 1 }
}
#[inline(always)]
pub unsafe fn fixed(e: &mut Engine, number: u32) -> u32 {
    let frame = *e.table.add(number as usize);
    *e.stamp.add(frame as usize) = e.operation;
    frame * PAGE
}
#[inline(always)] // without it LLVM stopped inlining when the store came, and a scan took 17 ns a row, not 9
pub unsafe fn fix(e: &mut Engine, number: u32) -> u32 {
    let mut g = fixed(e, number);
    if g == 0 { g = load(e, number) }
    if g != 0 { see(e, r64(e.mem, g + 8)) }
    g
}
#[inline(always)]
pub fn see(e: &mut Engine, seq: u64) { if seq > e.seen { e.seen = seq } }
unsafe fn load(e: &mut Engine, number: u32) -> u32 {
    let frame = take_frame(e);
    if frame == 0 { return 0 }
    let status = load_page(e, number, frame * PAGE);
    if status != OK {
        e.status = status;
        return 0;
    }
    settle(e, number, frame);
    frame * PAGE
}
unsafe fn settle(e: &mut Engine, number: u32, frame: u32) {
    *e.table.add(number as usize) = frame;
    *e.owner.add(frame as usize) = number;
    *e.stamp.add(frame as usize) = e.operation;
    *e.dirty.add(frame as usize) = 0;
}
unsafe fn take_frame(e: &mut Engine) -> u32 {
    if e.taken < e.frames {
        e.taken += 1;
        return e.taken - 1;
    }
    let (stamp, dirty) = (e.stamp, e.dirty);
    let mut left = 2 * e.frames;
    while left > 0 {
        left -= 1;
        let frame = e.hand;
        e.hand = if frame + 1 == e.frames { 1 } else { frame + 1 };
        let s = stamp.add(frame as usize);
        if *dirty.add(frame as usize) != 0 || *s == e.operation { continue }
        if *s != 0 {
            *s = 0;
            continue;
        }
        *e.table.add(*e.owner.add(frame as usize) as usize) = 0;
        return frame;
    }
    e.status = TOO_SMALL;
    0
}
pub unsafe fn touch(e: &mut Engine, g: u32) {
    let d = e.dirty.add((g / PAGE) as usize);
    if *d & 1 == 0 {
        if *d == 0 { e.dirty_count += 1 }
        if e.phase != 0 { keep_frozen(e, g / PAGE) }
        *d |= 1;
    }
    w64(e.mem, g + 8, e.seq);
    see(e, e.seq);
}
pub unsafe fn new_page(e: &mut Engine, kind: u8) -> u32 {
    let mut number = e.free_page;
    let g = if number != NO_PAGE {
        let g = fix(e, number);
        if g == 0 { return 0 }
        e.free_page = r32(e.mem, g + 24);
        g
    } else {
        number = e.pages;
        if number == e.capacity { grow_table(e, 2 * number) }
        let frame = take_frame(e);
        if frame == 0 { return 0 }
        settle(e, number, frame);
        e.pages += 1;
        frame * PAGE
    };
    touch(e, g);
    init_page(e.mem, g, number, kind);
    w64(e.mem, g + 8, e.seq);
    g
}
pub unsafe fn drop_page(e: &mut Engine, g: u32) {
    let number = r32(e.mem, g + 4);
    e.dropped += 1;
    touch(e, g);
    init_page(e.mem, g, number, FREE);
    w64(e.mem, g + 8, e.seq);
    w32(e.mem, g + 24, e.free_page);
    e.free_page = number;
}
pub unsafe fn grow_table(e: &mut Engine, capacity: u32) {
    let table = array::<u32>(capacity);
    std::ptr::copy_nonoverlapping(e.table, table, e.capacity as usize);
    free_array(e.table, e.capacity);
    e.table = table;
    e.capacity = capacity;
}
