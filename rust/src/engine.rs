//! The state of one open database, as src/engine.ts. Plain memory, no checks.
use crate::{journal::journal_header_size, page::{LONG_CELL, PAGE, TREES}};
use std::alloc::{alloc_zeroed, dealloc, Layout};

pub const OK: i32 = 0;
pub const NOT_FOUND: i32 = 1;
pub const BAD_ARGUMENT: i32 = 2;
pub const IO_ERROR: i32 = 3;
pub const DAMAGED: i32 = 4;
pub const CHANGED: i32 = 5;
pub const TOO_SMALL: i32 = 6;
pub const EXISTS: i32 = 7;
pub const TOO_LARGE: i32 = 8;
pub const LEAST_FRAMES: u32 = 56;
pub const FRAMES_OF_ONE: u32 = 32;
pub const GROUP: u32 = 1 << 20;
pub const GROUP_ROOM: u32 = 4 << 20;
pub const MAX_DEPTH: u32 = 16;
pub const NO_PAGE: u32 = 0;
pub const FIRST_OLD: u32 = 1024;

/// A zeroed array whose length its owner knows.
pub unsafe fn array<T>(n: u32) -> *mut T { alloc_zeroed(Layout::array::<T>(n as usize).unwrap()) as *mut T }
pub unsafe fn free_array<T>(p: *mut T, n: u32) { dealloc(p as *mut u8, Layout::array::<T>(n as usize).unwrap()) }

pub struct Engine {
    pub mem: *mut u8,
    pub tmp: *mut u8,
    pub table: *mut u32,
    pub owner: *mut u32,
    pub stamp: *mut u32,
    pub dirty: *mut u8,
    pub frames: u32,
    pub taken: u32,
    pub hand: u32,
    pub dirty_count: u32, pub dropped: u32,
    pub most_dirty: u32,
    pub many_dirty: u32,
    pub operation: u32,
    pub capacity: u32,

    pub roots: *mut u32,
    pub heights: *mut u32,
    pub rows: *mut u64,
    pub changes: *mut u64,
    pub pages: u32,
    pub free_page: u32,
    pub path: *mut u32,
    pub slot: *mut u32,
    pub upper: *mut u8,
    pub lower: *mut u8,
    pub child: *mut u8,
    pub long: *mut u8,
    pub old: *mut u32,
    pub old_count: u32, pub old_room: u32,
    pub old_pages: u32,
    pub with_room: [u32; 3],

    pub seq: u64,
    pub status: i32,
    pub pages_file: i32,
    pub journal_file: i32,
    pub log_file_0: i32,
    pub log_file_1: i32,
    pub group: *mut u8,
    pub group_end: u32,
    pub inside: bool,
    pub refused: i32,
    pub time: u64,
    pub change_end: u32, pub unlogged: bool,
    pub saving: bool,
    pub undo: *mut u8,
    pub undo_end: u32, pub undo_room: u32,
    pub list: *mut u8,
    pub generation: u64,
    pub seed: u32,
    pub log_end: u32,
    pub log_size: u32,
    pub durable: u64,
    pub seen: u64,
    pub emptied: *mut u64,
    pub shared: bool,
    pub unsynced: bool,
    pub group_log: i32,
    pub waits: bool,
    pub checkpoints: u32,

    pub phase: u32,
    pub frozen_seq: u64,
    pub frozen_pages: u32,
    pub frozen_count: u32,
    pub scan: u32,
    pub entry: u32,
    pub gather: *mut u8,
    pub gathered: u32,
    pub journal_at: i64,
    pub placed: u32,
    pub owed: u32,
    pub head_is_safe: bool,
    pub syncing: Option<std::thread::JoinHandle<bool>>,
}

pub unsafe fn new_engine(frames: u32) -> Box<Engine> {
    let all = frames + 1;
    let most_dirty = all - (all / 2).min((all / 4).max(4096));
    Box::new(Engine {
        mem: array((frames + 1) * PAGE), tmp: array(PAGE), table: array(64), owner: array(frames + 1), stamp: array(frames + 1),
        dirty: array(frames + 1), frames: frames + 1, taken: 1, hand: 1, dirty_count: 0, dropped: 0, most_dirty, many_dirty: 2 * most_dirty / 3, operation: 1, capacity: 64,
        roots: array(TREES), heights: array(TREES), rows: array(TREES), changes: array(TREES), pages: 1, free_page: NO_PAGE,
        path: array(MAX_DEPTH), slot: array(MAX_DEPTH), upper: array(1024), lower: array(1024), child: array(4),
        long: array(LONG_CELL + 8), old: array(4 * FIRST_OLD), old_room: FIRST_OLD, old_count: 0, old_pages: 0, with_room: [NO_PAGE; 3],
        seq: 0, status: OK, pages_file: -1, journal_file: -1, log_file_0: -1, log_file_1: -1, group: array(GROUP_ROOM), group_end: 0,
        inside: false, refused: OK, time: 0, change_end: 0, unlogged: false, saving: false, undo: array(GROUP), undo_room: GROUP, undo_end: 0,
        list: array(journal_header_size(frames + 1)), generation: 0, seed: 0, log_end: 0, log_size: 0, durable: 0, seen: 0, emptied: array(TREES), shared: false, unsynced: false, group_log: -1, waits: false, checkpoints: 0,
        phase: 0, frozen_seq: 0, frozen_pages: 0, frozen_count: 0, scan: 0, entry: 0, gather: array(GROUP), gathered: 0, journal_at: 0,
        placed: 0, owed: 0, head_is_safe: false, syncing: None,
    })
}
impl Engine {
    #[inline(always)]
    pub unsafe fn emptied_by(&self, t: u32) -> &mut u64 { &mut *self.emptied.add(t as usize) }
    #[inline(always)]
    pub unsafe fn root(&self, t: u32) -> &mut u32 { &mut *self.roots.add(t as usize) }
    #[inline(always)]
    pub unsafe fn height(&self, t: u32) -> &mut u32 { &mut *self.heights.add(t as usize) }
    #[inline(always)]
    pub unsafe fn row_count(&self, t: u32) -> &mut u64 { &mut *self.rows.add(t as usize) }
    #[inline(always)]
    pub unsafe fn change_count(&self, t: u32) -> &mut u64 { &mut *self.changes.add(t as usize) }
}
impl Drop for Engine {
    fn drop(&mut self) {
        unsafe {
            free_array(self.mem, self.frames * PAGE);
            free_array(self.tmp, PAGE);
            free_array(self.table, self.capacity);
            free_array(self.owner, self.frames);
            free_array(self.stamp, self.frames);
            free_array(self.dirty, self.frames);
            free_array(self.roots, TREES);
            free_array(self.heights, TREES);
            free_array(self.rows, TREES);
            free_array(self.changes, TREES);
            free_array(self.emptied, TREES);
            free_array(self.path, MAX_DEPTH);
            free_array(self.slot, MAX_DEPTH);
            free_array(self.upper, 1024);
            free_array(self.lower, 1024);
            free_array(self.child, 4);
            free_array(self.long, LONG_CELL + 8);
            free_array(self.old, 4 * self.old_room);
            free_array(self.group, GROUP_ROOM);
            free_array(self.undo, self.undo_room);
            free_array(self.gather, GROUP);
            free_array(self.list, journal_header_size(self.frames));
        }
    }
}
