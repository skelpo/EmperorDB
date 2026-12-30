//! Reading rows in the order of their keys, as src/cursor.ts.
use crate::{bytes::*, engine::*, pool::*, tree::*};

pub struct Cursor {
    path: [u32; MAX_DEPTH as usize], slot: [u32; MAX_DEPTH as usize],
    inner: u32, page: u32, row: u32, tree: u32, changes: u64, pub status: i32,
}

pub fn new_cursor() -> Box<Cursor> {
    Box::new(Cursor { path: [0; 16], slot: [0; 16], inner: 0, page: NO_PAGE, row: 0, tree: 0, changes: 0, status: EMPTY })
}

const EMPTY: i32 = -1;
pub unsafe fn seek(e: &mut Engine, c: &mut Cursor, t: u32, k: *const u8, kn: u32) {
    begin_operation(e);
    let (m, height) = (e.mem, *e.height(t));
    c.tree = t;
    c.changes = *e.change_count(t);
    let mut number = *e.root(t);
    if number == NO_PAGE {
        see(e, *e.emptied_by(t));
        return stop(c, EMPTY);
    }
    c.status = OK;
    c.inner = height - 1;
    for depth in 0..height - 1 {
        let g = fix(e, number);
        if g == 0 { return stop(c, e.status) }
        let i = if kn == 0 { 0 } else { child_slot(m, g, k, kn) };
        *c.path.as_mut_ptr().add(depth as usize) = number;
        *c.slot.as_mut_ptr().add(depth as usize) = i;
        number = child_page(m, g, i);
    }
    let g = fix(e, number);
    if g == 0 { return stop(c, e.status) }
    let i = if kn == 0 { 0 } else { search(m, g, k, kn) };
    c.page = number;
    c.row = if i >= FOUND { i - FOUND } else { i };
}
fn stop(c: &mut Cursor, status: i32) {
    c.status = status;
    c.page = NO_PAGE;
}
#[inline(always)]
pub unsafe fn next(e: &mut Engine, c: &mut Cursor) -> u32 {
    if c.changes == *e.change_count(c.tree) {
        let (g, i) = (fixed(e, c.page), c.row);
        if i < r16(e.mem, g + 18) {
            c.row = i + 1;
            return cell_at(e.mem, g, i);
        }
    }
    next_of_any(e, c)
}
#[inline(never)]
unsafe fn next_of_any(e: &mut Engine, c: &mut Cursor) -> u32 {
    if c.status != OK && c.status != EMPTY { return 0 }
    if c.changes != *e.change_count(c.tree) {
        stop(c, CHANGED);
        return 0;
    }
    if c.status == EMPTY { return 0 }
    loop {
        let (g, i) = (fix(e, c.page), c.row);
        if g == 0 { break }
        if i < r16(e.mem, g + 18) {
            c.row = i + 1;
            return cell_at(e.mem, g, i);
        }
        if !next_leaf(e, c) { break }
    }
    if e.status != OK { stop(c, e.status) }
    0
}
unsafe fn next_leaf(e: &mut Engine, c: &mut Cursor) -> bool {
    begin_operation(e);
    let (m, path, slot) = (e.mem, c.path.as_mut_ptr(), c.slot.as_mut_ptr());
    let mut depth = c.inner;
    while depth > 0 {
        depth -= 1;
        let mut g = fix(e, *path.add(depth as usize));
        if g == 0 { return false }
        let s = slot.add(depth as usize);
        if *s + 1 >= r16(m, g + 18) { continue }
        *s += 1;
        let mut number = child_page(m, g, *s);
        depth += 1;
        while depth < c.inner {
            g = fix(e, number);
            if g == 0 { return false }
            *path.add(depth as usize) = number;
            *slot.add(depth as usize) = 0;
            number = child_page(m, g, 0);
            depth += 1;
        }
        c.page = number;
        c.row = 0;
        return true;
    }
    false
}
