//! Reading rows in the order of their keys, as src/cursor.ts.
use crate::{bytes::*, engine::*, pool::*, tree::*};

pub struct Cursor { path: [u32; MAX_DEPTH as usize], slot: [u32; MAX_DEPTH as usize], tree: u32, leaf: u32, changes: u64, pub status: i32 }

pub fn new_cursor() -> Box<Cursor> { Box::new(Cursor { path: [0; 16], slot: [0; 16], tree: 0, leaf: 0, changes: 0, status: OK }) }

const EMPTY: i32 = -1;
pub unsafe fn seek(e: &mut Engine, c: &mut Cursor, t: u32, k: *const u8, kn: u32) {
    begin_operation(e);
    let (m, path, slot, leaf) = (e.mem, c.path.as_mut_ptr(), c.slot.as_mut_ptr(), (*e.height(t)).wrapping_sub(1));
    c.tree = t;
    c.leaf = leaf;
    c.changes = *e.change_count(t);
    c.status = OK;
    let mut number = *e.root(t);
    if number == NO_PAGE {
        c.status = EMPTY;
        return;
    }
    for depth in 0..=leaf {
        let g = fix(e, number);
        if g == 0 {
            c.status = e.status;
            return;
        }
        *path.add(depth as usize) = number;
        if depth == leaf {
            let i = if kn == 0 { 0 } else { search(m, g, k, kn) };
            *slot.add(depth as usize) = if i >= FOUND { i - FOUND } else { i };
        } else {
            let i = if kn == 0 { 0 } else { child_slot(m, g, k, kn) };
            *slot.add(depth as usize) = i;
            number = child_page(m, g, i);
        }
    }
}
pub unsafe fn next(e: &mut Engine, c: &mut Cursor) -> u32 {
    if c.status != OK && c.status != EMPTY { return 0 }
    if c.changes != *e.change_count(c.tree) {
        c.status = CHANGED;
        return 0;
    }
    if c.status == EMPTY { return 0 }
    let (m, leaf) = (e.mem, c.leaf);
    loop {
        let g = fix(e, *c.path.as_ptr().add(leaf as usize));
        if g == 0 { break }
        let slot = c.slot.as_mut_ptr().add(leaf as usize);
        let i = *slot;
        if i < r16(m, g + 18) {
            *slot = i + 1;
            return cell_at(m, g, i);
        }
        if !next_leaf(e, c) { break }
    }
    c.status = e.status;
    0
}
unsafe fn next_leaf(e: &mut Engine, c: &mut Cursor) -> bool {
    begin_operation(e);
    let (m, path, slot) = (e.mem, c.path.as_mut_ptr(), c.slot.as_mut_ptr());
    let mut depth = c.leaf;
    while depth > 0 {
        depth -= 1;
        let mut g = fix(e, *path.add(depth as usize));
        if g == 0 { return false }
        let s = slot.add(depth as usize);
        if *s + 1 >= r16(m, g + 18) { continue }
        *s += 1;
        while depth < c.leaf {
            let number = child_page(m, g, *slot.add(depth as usize));
            depth += 1;
            *path.add(depth as usize) = number;
            *slot.add(depth as usize) = 0;
            if depth == c.leaf { return true }
            g = fix(e, number);
            if g == 0 { return false }
        }
    }
    false
}
