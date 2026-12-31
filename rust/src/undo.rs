//! What a transaction changed, as src/undo.ts.
use crate::{bytes::*, engine::*, long::free_old, page::*, record::*, tree::*};
const ENTRY: u32 = 8;

const MOST_UNDO: u32 = 1 << 30;

pub unsafe fn undo_has_room(e: &mut Engine, kn: u32) -> bool {
    if e.undo_end + kn + MAX_INLINE + ENTRY > e.undo_room {
        if e.undo_room >= MOST_UNDO { return false }
        let large = array(2 * e.undo_room);
        std::ptr::copy_nonoverlapping(e.undo, large, e.undo_end as usize);
        free_array(e.undo, e.undo_room);
        e.undo = large;
        e.undo_room *= 2;
    }
    true
}
pub unsafe fn shrink_undo(e: &mut Engine) {
    if e.undo_room > GROUP {
        free_array(e.undo, e.undo_room);
        e.undo = array(GROUP);
        e.undo_room = GROUP;
    }
    if e.old_room > FIRST_OLD {
        free_array(e.old, 4 * e.old_room);
        e.old = array(4 * FIRST_OLD);
        e.old_room = FIRST_OLD;
    }
}
pub unsafe fn take_back(e: &mut Engine) -> i32 {
    let b = e.undo;
    e.old_count = 0;
    while e.undo_end > 0 {
        let i = e.undo_end - ENTRY;
        let (kn, vn) = (r16(b, i), r16(b, i + 2));
        let (k, v) = (i - (vn & SIZE) - kn, i - (vn & SIZE));
        e.undo_end = k;
        let had = r32(b, i + 4);
        let t = had >> 1;
        let (kp, vp) = (b.add(k as usize), b.add(v as usize));
        let status = if had & 1 == 1 { put_cell(e, t, kp, kn, vp, vn) } else { remove(e, t, kp, kn) };
        if status != OK { return status }
    }
    let freed = free_old(e);
    if freed != OK { return freed }
    for frame in 1..e.taken {
        if *e.dirty.add(frame as usize) != 0 && r64(e.mem, frame * PAGE + 8) > e.seq { w64(e.mem, frame * PAGE + 8, e.seq) }
    }
    OK
}
