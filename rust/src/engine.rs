//! The state of one open database, as src/engine.ts. Plain memory, no checks.
use crate::page::PAGE;
use std::alloc::{alloc_zeroed, dealloc, Layout};

pub const OK: i32 = 0;
pub const NOT_FOUND: i32 = 1;
pub const BAD_ARGUMENT: i32 = 2;
pub const IO_ERROR: i32 = 3;
pub const DAMAGED: i32 = 4;
pub const CHANGED: i32 = 5;
pub const MAX_DEPTH: u32 = 16;
pub const NO_PAGE: u32 = 0;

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
    pub dirty_count: u32,
    pub operation: u32,
    pub capacity: u32,

    pub root: u32,
    pub height: u32,
    pub pages: u32,
    pub free_page: u32,
    pub rows: u64,
    pub changes: u64,
    pub path: *mut u32,
    pub slot: *mut u32,
    pub upper: *mut u8,
    pub lower: *mut u8,
    pub child: *mut u8,

    pub seq: u64,
    pub status: i32,
    pub pages_file: i32,
}

pub unsafe fn new_engine(frames: u32) -> Box<Engine> {
    Box::new(Engine {
        mem: array((frames + 1) * PAGE), tmp: array(PAGE), table: array(64), owner: array(frames + 1), stamp: array(frames + 1),
        dirty: array(frames + 1), frames: frames + 1, taken: 1, hand: 1, dirty_count: 0, operation: 1, capacity: 64,
        root: 0, height: 0, pages: 1, free_page: NO_PAGE, rows: 0, changes: 0,
        path: array(MAX_DEPTH), slot: array(MAX_DEPTH), upper: array(1024), lower: array(1024), child: array(4),
        seq: 0, status: OK, pages_file: -1,
    })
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
            free_array(self.path, MAX_DEPTH);
            free_array(self.slot, MAX_DEPTH);
            free_array(self.upper, 1024);
            free_array(self.lower, 1024);
            free_array(self.child, 4);
        }
    }
}
