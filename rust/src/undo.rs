//! What a transaction changed, as src/undo.ts.
use crate::{bytes::*, engine::*, page::*, record::*, tree::*};
const ENTRY: u32 = 8;

pub fn undo_has_room(e: &Engine, kn: u32) -> bool { e.undo_end + kn + MAX_VALUE + ENTRY <= GROUP }
pub unsafe fn take_back(e: &mut Engine) -> i32 {
    let b = e.undo;
    while e.undo_end > 0 {
        let i = e.undo_end - ENTRY;
        let (kn, vn) = (r16(b, i), r16(b, i + 2));
        let (k, v) = (i - vn - kn, i - vn);
        e.undo_end = k;
        let had = r32(b, i + 4);
        let t = had >> 1;
        let (kp, vp) = (b.add(k as usize), b.add(v as usize));
        let status = if had & 1 == 1 { insert(e, t, kp, kn, vp, vn) } else { remove(e, t, kp, kn) };
        if status != OK { return status }
    }
    for frame in 1..e.taken {
        if *e.dirty.add(frame as usize) != 0 && r64(e.mem, frame * PAGE + 8) > e.seq { w64(e.mem, frame * PAGE + 8, e.seq) }
    }
    OK
}
