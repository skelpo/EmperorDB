//! The B+ tree, as src/tree.ts.
use crate::{bytes::*, engine::*, long::*, page::*, pool::*, record::MAX_INLINE};

pub const FOUND: u32 = 0x10000;
const SPARSE: u32 = (PAGE - PAGE_HEADER) / 4;

pub unsafe fn compare(a: *const u8, ai: u32, an: u32, b: *const u8, bi: u32, bn: u32) -> i32 {
    let n = if an < bn { an } else { bn };
    let mut i = 0;
    while i + 8 <= n {
        let (x, y) = (be64(a, ai + i), be64(b, bi + i));
        if x != y { return if x < y { -1 } else { 1 } }
        i += 8;
    }
    while i < n {
        let (x, y) = (at(a, ai + i), at(b, bi + i));
        if x != y { return x as i32 - y as i32 }
        i += 1;
    }
    an as i32 - bn as i32
}
pub unsafe fn cell_at(m: *const u8, g: u32, i: u32) -> u32 { g + r16(m, g + PAGE_HEADER + 2 * i) }
pub unsafe fn cell_size(m: *const u8, c: u32) -> u32 { 4 + r16(m, c) + (r16(m, c + 2) & SIZE) }

pub unsafe fn search(m: *const u8, g: u32, k: *const u8, kn: u32) -> u32 {
    let (mut lo, mut hi) = (0, r16(m, g + 18));
    while lo < hi {
        let mid = (lo + hi) >> 1;
        let c = cell_at(m, g, mid);
        let d = compare(m, c + 4, r16(m, c), k, 0, kn);
        if d < 0 { lo = mid + 1 } else if d > 0 { hi = mid } else { return mid + FOUND }
    }
    lo
}
pub unsafe fn child_slot(m: *const u8, g: u32, k: *const u8, kn: u32) -> u32 {
    let i = search(m, g, k, kn);
    if i >= FOUND { i - FOUND } else { i - 1 }
}
pub unsafe fn child_page(m: *const u8, g: u32, i: u32) -> u32 {
    let c = cell_at(m, g, i);
    r32(m, c + 4 + r16(m, c))
}
unsafe fn leaf_for(e: &mut Engine, t: u32, k: *const u8, kn: u32) -> u32 {
    let m = e.mem;
    let mut g = fix(e, *e.root(t));
    let mut depth = *e.height(t);
    while depth > 1 {
        if g == 0 { return 0 }
        g = fix(e, child_page(m, g, child_slot(m, g, k, kn)));
        depth -= 1;
    }
    g
}
unsafe fn descend(e: &mut Engine, t: u32, k: *const u8, kn: u32) -> u32 {
    let (m, path, slot, last) = (e.mem, e.path, e.slot, *e.height(t) - 1);
    let mut number = *e.root(t);
    let mut g = fix(e, number);
    for depth in 0..last {
        if g == 0 { return 0 }
        let i = child_slot(m, g, k, kn);
        *path.add(depth as usize) = number;
        *slot.add(depth as usize) = i;
        number = child_page(m, g, i);
        g = fix(e, number);
    }
    *path.add(last as usize) = number;
    g
}
pub unsafe fn find(e: &mut Engine, t: u32, k: *const u8, kn: u32) -> u32 {
    if *e.root(t) == NO_PAGE {
        see(e, *e.emptied_by(t));
        return 0;
    }
    begin_operation(e);
    let g = leaf_for(e, t, k, kn);
    if g == 0 { return 0 }
    let i = search(e.mem, g, k, kn);
    if i >= FOUND { cell_at(e.mem, g, i - FOUND) } else { 0 }
}
unsafe fn free_bytes(m: *const u8, g: u32) -> u32 { r16(m, g + 20) - (PAGE_HEADER + 2 * r16(m, g + 18)) + r16(m, g + 22) }
unsafe fn remove_cell(m: *mut u8, g: u32, i: u32) {
    let (n, slot) = (r16(m, g + 18), g + PAGE_HEADER + 2 * i);
    w16(m, g + 22, r16(m, g + 22) + cell_size(m, cell_at(m, g, i)));
    copy(m, slot, m, slot + 2, 2 * (n - i - 1));
    w16(m, g + 18, n - 1);
}
unsafe fn clear_cells(m: *mut u8, g: u32) {
    fill(m, 0, g + PAGE_HEADER, g + PAGE);
    w16(m, g + 18, 0);
    w16(m, g + 20, PAGE);
    w16(m, g + 22, 0);
}
unsafe fn copy_cell(m: *mut u8, g: u32, i: u32, from: *const u8, c: u32) {
    let kn = r16(from, c);
    add_cell(m, g, i, from, c + 4, kn, from, c + 4 + kn, r16(from, c + 2));
}
unsafe fn compact(e: &mut Engine, g: u32) {
    let (m, tmp, n) = (e.mem, e.tmp, r16(e.mem, g + 18));
    copy(tmp, 0, m, g, PAGE);
    clear_cells(m, g);
    for i in 0..n { copy_cell(m, g, i, tmp, cell_at(tmp, 0, i)) }
}
unsafe fn insert_cell(e: &mut Engine, g: u32, i: u32, k: *const u8, kn: u32, v: *const u8, vn: u32) -> bool {
    let (m, need) = (e.mem, 6 + kn + (vn & SIZE));
    if free_bytes(m, g) < need { return false }
    if r16(m, g + 20) < PAGE_HEADER + 2 * r16(m, g + 18) + need { compact(e, g) }
    add_cell(m, g, i, k, 0, kn, v, 0, vn);
    true
}
#[allow(clippy::too_many_arguments)]
unsafe fn split(e: &mut Engine, g: u32, new: u32, k: *const u8, kn: u32, v: *const u8, vn: u32, sep: *mut u8, end: bool) -> u32 {
    let (m, tmp, kind, n) = (e.mem, e.tmp, at(e.mem, g + 16), r16(e.mem, g + 18));
    let h = new_page(e, kind);
    if h == 0 { return 0 }
    copy(tmp, 0, m, g, PAGE);
    let total = PAGE - PAGE_HEADER - free_bytes(tmp, 0) + 6 + kn + (vn & SIZE);
    clear_cells(m, g);
    let (mut used, mut sn, mut to, mut first) = (0, 0, g, 0);
    for i in 0..=n {
        let c = if i == new { 0 } else { cell_at(tmp, 0, if i < new { i } else { i - 1 }) };
        if to == g && (if end { i == n } else { 2 * used >= total }) {
            to = h;
            first = i;
            sn = if c == 0 { kn } else { r16(tmp, c) };
            if c == 0 { copy(sep, 0, k, 0, kn) } else { copy(sep, 0, tmp, c + 4, sn) }
            if kind == INNER {
                if c == 0 { add_cell(m, h, 0, k, 0, 0, v, 0, vn) } else { add_cell(m, h, 0, tmp, 0, 0, tmp, c + 4 + sn, 4) }
                continue;
            }
        }
        if c == 0 {
            add_cell(m, to, i - first, k, 0, kn, v, 0, vn);
            used += 6 + kn + (vn & SIZE);
        } else {
            copy_cell(m, to, i - first, tmp, c);
            used += 2 + cell_size(tmp, c);
        }
    }
    w32(e.child, 0, r32(m, h + 4));
    sn
}
unsafe fn is_last(e: &mut Engine, t: u32) -> bool {
    for depth in 0..(*e.height(t) - 1) as usize {
        let g = fix(e, *e.path.add(depth));
        if *e.slot.add(depth) + 1 != r16(e.mem, g + 18) { return false }
    }
    true
}
unsafe fn save_old(e: &mut Engine, t: u32, k: *const u8, kn: u32, c: u32) {
    let (m, b, from) = (e.mem, e.undo, e.undo_end);
    let vn = if c == 0 { 0 } else { r16(m, c + 2) };
    let size = vn & SIZE;
    let i = from + kn + size;
    copy(b, from, k, 0, kn);
    if size > 0 { copy(b, from + kn, m, c + 4 + kn, size) }
    w16(b, i, kn);
    w16(b, i + 2, vn);
    w32(b, i + 4, 2 * t + if c == 0 { 0 } else { 1 });
    e.undo_end = i + 8;
}
unsafe fn plant(e: &mut Engine, t: u32) -> bool {
    let g = new_page(e, LEAF);
    if g == 0 { return false }
    *e.root(t) = r32(e.mem, g + 4);
    *e.height(t) = 1;
    true
}
pub unsafe fn insert(e: &mut Engine, t: u32, k: *const u8, kn: u32, v: *const u8, vn: u32) -> i32 {
    if vn <= MAX_INLINE { return put_cell(e, t, k, kn, v, vn) }
    if write_long(e, v, vn) { put_cell(e, t, k, kn, e.long, LONG + long_cell(vn)) } else { e.status }
}
pub unsafe fn put_cell(e: &mut Engine, t: u32, k: *const u8, kn: u32, v: *const u8, vn: u32) -> i32 {
    begin_operation(e);
    if *e.root(t) == NO_PAGE && !plant(e, t) { return e.status }
    let (m, path, slot, child) = (e.mem, e.path, e.slot, e.child);
    let mut g = descend(e, t, k, kn);
    if g == 0 { return e.status }
    touch(e, g);
    *e.change_count(t) += 1;
    let mut i = search(m, g, k, kn);
    if e.saving { save_old(e, t, k, kn, if i >= FOUND { cell_at(m, g, i - FOUND) } else { 0 }) }
    if i >= FOUND {
        i -= FOUND;
        let c = cell_at(m, g, i);
        leave_old(e, c);
        if r16(m, c + 2) == vn {
            copy(m, c + 4 + kn, v, 0, vn & SIZE);
            return OK;
        }
        remove_cell(m, g, i);
    } else { *e.row_count(t) += 1 }
    if insert_cell(e, g, i, k, kn, v, vn) { return OK }

    let (mut sep, mut before) = (e.upper, e.lower);
    let end = i == r16(m, g + 18) && is_last(e, t);
    let mut sn = split(e, g, i, k, kn, v, vn, sep, end);
    if sn == 0 { return e.status }
    let mut depth = *e.height(t) - 1;
    while depth > 0 {
        depth -= 1;
        g = fix(e, *path.add(depth as usize));
        if g == 0 { return e.status }
        touch(e, g);
        let s = *slot.add(depth as usize) + 1;
        if insert_cell(e, g, s, sep, sn, child, 4) { return OK }
        std::mem::swap(&mut sep, &mut before);
        sn = split(e, g, s, before, sn, child, 4, sep, end);
        if sn == 0 { return e.status }
    }
    let (old, right, r) = (*e.root(t), r32(child, 0), new_page(e, INNER));
    if r == 0 { return e.status }
    w32(child, 0, old);
    add_cell(m, r, 0, sep, 0, 0, child, 0, 4);
    w32(child, 0, right);
    add_cell(m, r, 1, sep, 0, sn, child, 0, 4);
    *e.root(t) = r32(m, r + 4);
    *e.height(t) += 1;
    OK
}
unsafe fn merge(e: &mut Engine, g: u32, h: u32, parent: u32, right: u32) -> bool {
    let (m, n, count) = (e.mem, r16(e.mem, g + 18), r16(e.mem, h + 18));
    let s = cell_at(m, parent, right);
    let sn = if at(m, h + 16) == INNER { r16(m, s) } else { 0 };
    let need = PAGE - PAGE_HEADER - free_bytes(m, h) + sn;
    if free_bytes(m, g) < need { return false }
    touch(e, g);
    if r16(m, g + 20) < PAGE_HEADER + 2 * n + need { compact(e, g) }
    for i in 0..count {
        let c = cell_at(m, h, i);
        if i == 0 && sn > 0 { add_cell(m, g, n, m, s + 4, sn, m, c + 4, 4) } else { copy_cell(m, g, n + i, m, c) }
    }
    true
}
pub unsafe fn remove(e: &mut Engine, t: u32, k: *const u8, kn: u32) -> i32 {
    if *e.root(t) == NO_PAGE {
        see(e, *e.emptied_by(t));
        return NOT_FOUND;
    }
    begin_operation(e);
    let (m, path, slot) = (e.mem, e.path, e.slot);
    let mut g = descend(e, t, k, kn);
    if g == 0 { return e.status }
    let i = search(m, g, k, kn);
    if i < FOUND { return NOT_FOUND }
    if e.saving { save_old(e, t, k, kn, cell_at(m, g, i - FOUND)) }
    leave_old(e, cell_at(m, g, i - FOUND));
    touch(e, g);
    *e.change_count(t) += 1;
    *e.row_count(t) -= 1;
    remove_cell(m, g, i - FOUND);
    let mut depth = *e.height(t) - 1;
    while depth > 0 {
        if PAGE - PAGE_HEADER - free_bytes(m, g) >= SPARSE { return OK }
        depth -= 1;
        let parent = fix(e, *path.add(depth as usize));
        if parent == 0 { return e.status }
        let (n, i) = (r16(m, parent + 18), *slot.add(depth as usize));
        if n < 2 { return OK }
        let right = if i + 1 < n { i + 1 } else { i };
        let other = fix(e, child_page(m, parent, if right == i { i - 1 } else { right }));
        if other == 0 { return e.status }
        let from = if right == i { g } else { other };
        if !merge(e, if right == i { other } else { g }, from, parent, right) { return OK }
        drop_page(e, from);
        touch(e, parent);
        remove_cell(m, parent, right);
        g = parent;
    }
    while *e.height(t) > 1 {
        g = fix(e, *e.root(t));
        if g == 0 { return e.status }
        if r16(m, g + 18) > 1 { return OK }
        *e.root(t) = child_page(m, g, 0);
        *e.height(t) -= 1;
        drop_page(e, g);
    }
    if *e.row_count(t) == 0 {
        g = fix(e, *e.root(t));
        if g == 0 { return e.status }
        *e.root(t) = NO_PAGE;
        *e.height(t) = 0;
        drop_page(e, g);
        *e.emptied_by(t) = e.seq;
    }
    OK
}
