//! A checkpoint in small steps, as src/checkpoint.ts: the same writes at the same places.
use crate::{bytes::*, disk::*, engine::*, journal::*, page::*, record::*};

const CHANGED_PAGE: u8 = 1;
const FROZEN: u8 = 2;
const SAVED: u8 = 4;

const TO_JOURNAL: u32 = 1;
const SEAL: u32 = 2;
const SEALED: u32 = 3;
const TO_PAGES: u32 = 4;
const PLACED: u32 = 5;

pub const STEP: u32 = GROUP / PAGE;
const PACE: u32 = 6;
const LOG_PACE: u32 = 3;
const P: i64 = PAGE as i64;

pub fn log_of(e: &Engine, generation: u64) -> i32 { if generation & 1 == 0 { e.log_file_0 } else { e.log_file_1 } }
fn fail(e: &mut Engine) -> i32 {
    e.status = IO_ERROR;
    IO_ERROR
}
pub unsafe fn start_log(e: &mut Engine, generation: u64) {
    e.generation = generation;
    e.seed = generation_seed(generation);
    e.log_end = BLOCK;
}
pub unsafe fn begin_checkpoint(e: &mut Engine, new_log: bool) -> i32 {
    let (b, generation, count) = (e.gather, e.generation + 1, e.dirty_count + 1);
    if new_log {
        write_log_header(b, generation, e.seq + 1);
        if !disk_write(log_of(e, generation), b, 0, BLOCK, 0) { return fail(e) }
    }
    write_meta(b, 0, e.seq, generation, e.pages, e.free_page);
    for t in 0..TREES { set_tree(b, 0, t, *e.root(t), *e.height(t), *e.row_count(t)) }
    for kind in 0..3 { set_with_room(b, 0, kind, e.with_room[kind as usize]) }
    seal_page(b, 0);
    init_journal(e.list, count, e.seq);
    set_entry(e.list, 0, 0, r32(b, 0));
    for frame in 1..e.taken as usize { if *e.dirty.add(frame) != 0 { *e.dirty.add(frame) = FROZEN } }
    e.phase = TO_JOURNAL;
    e.frozen_seq = e.seq;
    e.frozen_pages = e.pages;
    e.frozen_count = count;
    e.scan = 1;
    e.entry = 1;
    e.gathered = PAGE;
    e.journal_at = journal_header_size(count) as i64;
    e.placed = 0;
    e.owed = 0;
    e.head_is_safe = false;
    e.group_end = 0;
    start_log(e, generation);
    OK
}
pub unsafe fn keep_frozen(e: &mut Engine, frame: u32) {
    e.owed += PACE;
    if *e.dirty.add(frame as usize) == FROZEN { save(e, frame) }
}
unsafe fn save(e: &mut Engine, frame: u32) {
    let g = frame * PAGE;
    seal_page(e.mem, g);
    set_entry(e.list, e.entry, r32(e.mem, g + 4), r32(e.mem, g));
    e.entry += 1;
    if e.gathered == GROUP { flush(e) }
    copy(e.gather, e.gathered, e.mem, g, PAGE);
    e.gathered += PAGE;
    *e.dirty.add(frame as usize) = SAVED;
}
unsafe fn flush(e: &mut Engine) {
    if !disk_write(e.journal_file, e.gather, 0, e.gathered, e.journal_at) { e.status = IO_ERROR }
    e.journal_at += e.gathered as i64;
    e.gathered = 0;
}
pub fn owe_for_log(e: &mut Engine, size: u32) {
    let share = (LOG_PACE as f64 * e.frozen_count as f64 * (size / 4096) as f64 / (e.log_size / 4096) as f64) as u32;
    e.owed += share.max(STEP / 2);
}
pub unsafe fn step_checkpoint(e: &mut Engine) -> i32 {
    while e.owed >= STEP && e.phase != 0 && e.status == OK {
        e.owed -= STEP;
        if !step(e, false) { e.owed = 0 }
    }
    e.status
}
pub unsafe fn finish_checkpoint(e: &mut Engine) -> i32 {
    while e.phase != 0 && e.status == OK { step(e, true); }
    e.status
}
fn sync_on_a_thread(fd: i32) -> std::thread::JoinHandle<bool> { std::thread::spawn(move || unsafe { disk_sync(fd) }) }

unsafe fn step(e: &mut Engine, at_once: bool) -> bool {
    if e.phase == TO_JOURNAL {
        let mut left = STEP;
        while left > 0 && e.scan < e.frozen_pages {
            let frame = *e.table.add(e.scan as usize);
            e.scan += 1;
            if frame == 0 || *e.dirty.add(frame as usize) != FROZEN { continue }
            save(e, frame);
            left -= 1;
        }
        if e.scan == e.frozen_pages {
            flush(e);
            e.phase = SEAL;
        }
        return true;
    }
    if e.phase == SEAL {
        if !e.head_is_safe {
            if !at_once { return false }
            if !disk_sync(log_of(e, e.generation)) { fail(e); return false }
            e.head_is_safe = true;
        }
        seal_journal(e.list, e.frozen_count);
        if !disk_write(e.journal_file, e.list, 0, journal_header_size(e.frozen_count), 0) { fail(e); return false }
        e.syncing = Some(sync_on_a_thread(e.journal_file));
        e.phase = SEALED;
        return false;
    }
    if e.phase == TO_PAGES {
        place(e);
        if e.placed < e.frozen_count || e.status != OK { return true }
        e.syncing = Some(sync_on_a_thread(e.pages_file));
        e.phase = PLACED;
        return false;
    }
    if !at_once && !e.waits && !e.syncing.as_ref().unwrap().is_finished() { return false }
    let ok = e.syncing.take().unwrap().join().unwrap_or(false);
    if !ok { fail(e); return false }
    if e.phase == SEALED { e.phase = TO_PAGES } else { close(e) }
    true
}
unsafe fn place(e: &mut Engine) {
    let (b, list, n) = (e.gather, e.list, (e.frozen_count - e.placed).min(STEP));
    let at = journal_header_size(e.frozen_count) as i64 + e.placed as i64 * P;
    if disk_read(e.journal_file, b, 0, n * PAGE, at) != (n * PAGE) as i32 { fail(e); return }
    let mut from = 0;
    while from < n {
        let first = entry_page(list, e.placed + from);
        let mut to = from + 1;
        while to < n && entry_page(list, e.placed + to) == first + to - from { to += 1 }
        if !disk_write(e.pages_file, b, from * PAGE, (to - from) * PAGE, first as i64 * P) { fail(e); return }
        from = to;
    }
    e.placed += n;
}
unsafe fn close(e: &mut Engine) {
    let mut count = 0;
    for frame in 1..e.taken as usize {
        let d = e.dirty.add(frame);
        *d &= CHANGED_PAGE;
        count += *d as u32;
    }
    e.dirty_count = count;
    e.phase = 0;
    if e.frozen_seq > e.durable { e.durable = e.frozen_seq }
    e.checkpoints += 1;
}
