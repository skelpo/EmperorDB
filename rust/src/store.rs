//! Changes that last, as src/store.ts.
use crate::{bytes::*, checkpoint::*, disk::*, engine::*, journal::*, long::*, page::*, pool::*, record::*, tree::*, undo::*};

const PAGES: usize = 0;
const JOURNAL: usize = 1;
const LOG_0: usize = 2;
const LOG_1: usize = 3;
const NAMES: [&str; 4] = ["/pages\0", "/journal\0", "/log-0\0", "/log-1\0"];
const MOST_PAGES: u32 = 1 << 22;
const P: i64 = PAGE as i64;

unsafe fn open_file(folder: &str, file: usize, create: bool) -> i32 {
    let path = format!("{folder}{}", NAMES[file]);
    if create { disk_create(path.as_ptr()) } else { disk_open(path.as_ptr()) }
}
unsafe fn sync_folder(folder: &str) -> bool { disk_sync_folder(format!("{folder}\0").as_ptr()) }

pub unsafe fn create(folder: &str, log_size: u32) -> i32 {
    if log_size < 2 * BLOCK || log_size % BLOCK != 0 { return BAD_ARGUMENT }
    let mut buffer = vec![0u8; GROUP as usize];
    let b = buffer.as_mut_ptr();
    let old = open_file(folder, PAGES, false);
    if old >= 0 {
        let whole = disk_read(old, b, 0, PAGE, 0) == PAGE as i32 && meta_is_whole(b, 0);
        disk_close(old);
        if whole { return EXISTS }
    }
    let there = open_file(folder, JOURNAL, false);
    if there >= 0 {
        let used = disk_read(there, b, 0, PAGE, 0) != 0;
        disk_close(there);
        if used { return EXISTS }
    }
    for file in LOG_0..=LOG_1 {
        let log = open_file(folder, file, false);
        if log < 0 { continue }
        let used = disk_read(log, b, 0, BLOCK, 0) == BLOCK as i32 && log_header_is_whole(b) && r64(b, 16) > 1;
        disk_close(log);
        if used { return EXISTS }
    }
    fill(b, 0, 0, PAGE);
    for file in LOG_0..=LOG_1 {
        let fd = open_file(folder, file, true);
        if fd < 0 { return IO_ERROR }
        let (mut ok, mut from) = (true, 0);
        while from < log_size && ok {
            ok = disk_write(fd, b, 0, if log_size - from < GROUP { log_size - from } else { GROUP }, from as i64);
            from += GROUP;
        }
        if file == LOG_1 && ok {
            write_log_header(b, 1, 1);
            ok = disk_write(fd, b, 0, BLOCK, 0);
        }
        ok = ok && disk_sync(fd);
        disk_close(fd);
        if !ok { return IO_ERROR }
    }
    let (journal, pages) = (open_file(folder, JOURNAL, true), open_file(folder, PAGES, true));
    let mut ok = journal >= 0 && pages >= 0 && disk_sync(journal) && sync_folder(folder);
    write_meta(b, 0, 0, 1, 1, NO_PAGE);
    seal_page(b, 0);
    ok = ok && disk_write(pages, b, 0, PAGE, 0) && disk_sync(pages);
    if journal >= 0 { disk_close(journal) }
    if pages >= 0 { disk_close(pages) }
    if ok { OK } else { IO_ERROR }
}
pub unsafe fn open_store(folder: &str, frames: u32) -> Box<Engine> {
    let mut e = new_engine(frames);
    if frames < LEAST_FRAMES {
        e.status = BAD_ARGUMENT;
        return e;
    }
    e.pages_file = open_file(folder, PAGES, false);
    e.journal_file = open_file(folder, JOURNAL, false);
    e.log_file_0 = open_file(folder, LOG_0, false);
    e.log_file_1 = open_file(folder, LOG_1, false);
    if e.pages_file < 0 || e.journal_file < 0 || e.log_file_0 < 0 || e.log_file_1 < 0 { e.status = IO_ERROR }
    if e.status == OK { e.status = apply_journal(&mut e) }
    if e.status == OK { e.status = read_meta(&mut e) }
    if e.status == OK { e.status = replay(&mut e) }
    if e.status == OK && other_log_goes_on(&mut e) && begin_checkpoint(&mut e, false) == OK && finish_checkpoint(&mut e) == OK { e.status = replay(&mut e) }
    if e.status == OK {
        e.generation += 2;
        if begin_checkpoint(&mut e, true) == OK {
            e.head_is_safe = disk_sync(log_of(&e, e.generation));
            if e.head_is_safe { finish_checkpoint(&mut e); } else { e.status = IO_ERROR }
        }
    }
    e
}
pub unsafe fn close_store(mut e: Box<Engine>) -> i32 {
    if e.inside { undo(&mut e); }
    let status = commit(&mut e);
    if let Some(job) = e.syncing.take() { let _ = job.join(); }
    if status == OK && e.phase == 0 { disk_empty(e.journal_file); }
    for fd in [e.pages_file, e.journal_file, e.log_file_0, e.log_file_1] { if fd >= 0 { disk_close(fd) } }
    status
}
fn fail(e: &mut Engine, status: i32) -> i32 {
    e.status = status;
    status
}
fn memory_is_short(e: &Engine, vn: u32) -> bool {
    let pages = if vn <= MAX_INLINE { 0 } else { pages_of(vn) };
    (e.dirty_count + e.old_pages).min(e.pages) + if e.inside { e.dropped } else { 0 } + pages + FRAMES_OF_ONE >= e.frames
}
unsafe fn prepare(e: &mut Engine, size: u32, vn: u32) -> i32 {
    if e.status != OK { return e.status }
    if e.phase != 0 {
        if e.owed >= STEP { step_checkpoint(e); }
        if e.phase != 0 && (e.dirty_count >= e.most_dirty || memory_is_short(e, vn)) { finish_checkpoint(e); }
        if e.status != OK { return e.status }
    }
    if e.dirty_count >= e.most_dirty || memory_is_short(e, vn) { return checkpoint(e) }
    if e.group_end + size > if e.shared { GROUP_ROOM } else { GROUP } { return commit(e) }
    if e.phase != 0 || e.dirty_count < e.many_dirty { return OK }
    if e.group_end == 0 { return begin_checkpoint(e, true) }
    if e.shared || e.unsynced { OK } else { commit(e) }
}
#[allow(clippy::too_many_arguments)]
unsafe fn record(e: &mut Engine, t: u32, op: u8, time: u64, k: *const u8, kn: u32, v: *const u8, vn: u32) {
    let flags = if e.group_end == 0 { FIRST_OF_GROUP } else { 0 };
    e.group_end = write_record(e.group, e.group_end, e.seed, flags, e.seq, time, t, op, k, kn, v, vn);
}
pub unsafe fn begin(e: &mut Engine, time: u64) -> i32 {
    if e.status != OK { return e.status }
    if e.inside { return BAD_ARGUMENT }
    let status = prepare(e, RECORD_HEADER + MAX_TRANSACTION, 0);
    if status != OK { return status }
    e.inside = true;
    e.saving = true;
    e.refused = OK;
    e.time = time;
    e.change_end = e.group_end + RECORD_HEADER;
    e.undo_end = 0;
    e.unlogged = false;
    e.dropped = 0;
    OK
}
unsafe fn change_has_room(e: &mut Engine, kn: u32, vn: u32) -> bool {
    if memory_is_short(e, vn) && e.phase != 0 { finish_checkpoint(e); }
    !memory_is_short(e, vn) && undo_has_room(e, kn)
}
unsafe fn change_inside(e: &mut Engine, t: u32, op: u8, k: *const u8, kn: u32, v: *const u8, vn: u32) -> i32 {
    if e.status != OK { return e.status }
    if e.refused != OK { return e.refused }
    let (from, first) = (e.change_end, e.group_end + RECORD_HEADER);
    if !change_has_room(e, kn, vn) {
        if e.status != OK { return e.status }
        e.refused = TOO_LARGE;
        return TOO_LARGE;
    }
    if from == first { e.seq += 1 }
    let status = if op == PUT { insert(e, t, k, kn, v, vn) } else { remove(e, t, k, kn) };
    if status == NOT_FOUND {
        if from == first { e.seq -= 1 }
        return NOT_FOUND;
    }
    if status != OK { return fail(e, status) }
    if vn > MAX_LOGGED || from + CHANGE_HEADER + kn + vn > first + MAX_TRANSACTION { e.unlogged = true }
    if !e.unlogged { e.change_end = add_change(e.group, from, t, op, k, kn, v, vn) } else if from == first { e.change_end = from + 1 }
    OK
}
pub unsafe fn end(e: &mut Engine) -> i32 {
    if !e.inside { return BAD_ARGUMENT }
    let refused = e.refused;
    if e.status != OK || refused != OK {
        let status = undo(e);
        return if status == OK { refused } else { status };
    }
    e.inside = false;
    e.saving = false;
    if e.change_end == e.group_end + RECORD_HEADER { return OK }
    let status = free_old(e);
    if status != OK { return fail(e, status) }
    shrink_undo(e);
    if e.unlogged { return checkpoint(e) }
    finish_record(e.group, e.group_end, e.change_end, e.seed, if e.group_end == 0 { FIRST_OF_GROUP } else { 0 }, e.seq, e.time);
    e.group_end = e.change_end;
    OK
}
pub unsafe fn undo(e: &mut Engine) -> i32 {
    if !e.inside { return BAD_ARGUMENT }
    e.inside = false;
    e.saving = false;
    if e.status != OK { return e.status }
    if e.change_end == e.group_end + RECORD_HEADER { return OK }
    e.seq -= 1;
    let status = take_back(e);
    shrink_undo(e);
    if status == OK { OK } else { fail(e, if status == NOT_FOUND { DAMAGED } else { status }) }
}
fn bad_change(e: &mut Engine) -> i32 {
    if e.inside && e.refused == OK { e.refused = BAD_ARGUMENT }
    BAD_ARGUMENT
}
pub unsafe fn put(e: &mut Engine, t: u32, k: *const u8, kn: u32, v: *const u8, vn: u32, time: u64) -> i32 {
    if t >= TREES || kn == 0 || kn > MAX_KEY || vn > MAX_VALUE { return bad_change(e) }
    if e.inside { return change_inside(e, t, PUT, k, kn, v, vn) }
    let large = vn > MAX_LOGGED;
    let mut status = prepare(e, RECORD_HEADER + if large { MAX_TRANSACTION } else { CHANGE_HEADER + kn + vn }, vn);
    if status != OK { return status }
    if large {
        status = begin(e, time);
        if status != OK { return status }
        change_inside(e, t, PUT, k, kn, v, vn);
        return end(e);
    }
    e.seq += 1;
    status = insert(e, t, k, kn, v, vn);
    if status == OK { status = free_old(e) }
    if status != OK { return fail(e, status) }
    record(e, t, PUT, time, k, kn, v, vn);
    OK
}
pub unsafe fn del(e: &mut Engine, t: u32, k: *const u8, kn: u32, time: u64) -> i32 {
    if t >= TREES || kn == 0 || kn > MAX_KEY { return bad_change(e) }
    if e.inside { return change_inside(e, t, DELETE, k, kn, k, 0) }
    let mut status = prepare(e, RECORD_HEADER + CHANGE_HEADER + kn, 0);
    if status != OK { return status }
    e.seq += 1;
    status = remove(e, t, k, kn);
    if status == NOT_FOUND {
        e.seq -= 1;
        return NOT_FOUND;
    }
    if status == OK { status = free_old(e) }
    if status != OK { return fail(e, status) }
    record(e, t, DELETE, time, k, kn, k, 0);
    OK
}
/// Writes the group to the log. When `unsynced` is set afterwards, the caller syncs `group_log` and says so with `synced`.
pub unsafe fn write_group(e: &mut Engine) -> i32 {
    if e.status != OK { return e.status }
    if e.inside || e.unsynced { return BAD_ARGUMENT }
    if e.group_end == 0 { return OK }
    let size = pad_group(e.group, e.group_end);
    if size > e.log_size - e.log_end { return checkpoint(e) }
    e.group_log = log_of(e, e.generation);
    if !disk_write(e.group_log, e.group, 0, size, e.log_end as i64) { return fail(e, IO_ERROR) }
    e.log_end += size;
    e.group_end = 0;
    e.unsynced = true;
    if e.phase == 0 { return if e.dirty_count >= e.many_dirty || 4 * e.log_end >= 3 * e.log_size { begin_checkpoint(e, true) } else { OK } }
    owe_for_log(e, size);
    if e.owed >= STEP { step_checkpoint(e) } else { OK }
}
pub fn synced(e: &mut Engine, seq: u64, ok: bool) -> i32 {
    e.unsynced = false;
    if e.status != OK { return e.status }
    if !ok { return fail(e, IO_ERROR) }
    if e.group_log == log_of(e, e.generation) { e.head_is_safe = true }
    if seq > e.durable { e.durable = seq }
    OK
}
pub unsafe fn commit(e: &mut Engine) -> i32 {
    if e.unsynced { return if e.status != OK || (e.durable == e.seq && !e.inside) { e.status } else { checkpoint(e) } }
    let status = write_group(e);
    if status != OK || !e.unsynced { return status }
    let ok = disk_sync(e.group_log);
    synced(e, e.seq, ok)
}
pub unsafe fn checkpoint(e: &mut Engine) -> i32 {
    if e.status != OK { return e.status }
    if e.inside { return BAD_ARGUMENT }
    if e.phase != 0 && finish_checkpoint(e) != OK { return e.status }
    if begin_checkpoint(e, true) != OK { return e.status }
    finish_checkpoint(e)
}
unsafe fn apply_journal(e: &mut Engine) -> i32 {
    let b = e.group;
    let got = disk_read(e.journal_file, b, 0, PAGE, 0);
    if got < 0 { return IO_ERROR }
    if got < PAGE as i32 { return OK }
    let count = claimed_count(b);
    if count == 0 || count > MOST_PAGES { return OK }
    let header = journal_header_size(count);
    let mut buffer = vec![0u8; header as usize];
    let list = buffer.as_mut_ptr();
    let all = disk_read(e.journal_file, list, 0, header, 0);
    if all < 0 { return IO_ERROR }
    if all < header as i32 || !journal_header_is_whole(list, count) { return OK }
    for writing in [false, true] {
        for i in 0..count {
            let p = entry_page(list, i);
            let n = disk_read(e.journal_file, b, 0, PAGE, header as i64 + i as i64 * P);
            if n < 0 { return IO_ERROR }
            if n < PAGE as i32 || !page_is_whole(b, 0, p) || r32(b, 0) != entry_crc(list, i) { return if writing { IO_ERROR } else { OK } }
            if writing && !disk_write(e.pages_file, b, 0, PAGE, p as i64 * P) { return IO_ERROR }
        }
    }
    if disk_sync(e.pages_file) { OK } else { IO_ERROR }
}
unsafe fn read_meta(e: &mut Engine) -> i32 {
    let b = e.tmp;
    let got = disk_read(e.pages_file, b, 0, PAGE, 0);
    if got < 0 { return IO_ERROR }
    if got < PAGE as i32 || !meta_is_whole(b, 0) { return DAMAGED }
    e.seq = r64(b, 40);
    e.pages = r32(b, 56);
    e.free_page = r32(b, 60);
    for t in 0..TREES {
        let i = TREE_LIST + 16 * t;
        *e.root(t) = r32(b, i);
        *e.height(t) = r32(b, i + 4);
        *e.row_count(t) = r64(b, i + 8);
    }
    for kind in 0..3 { e.with_room[kind as usize] = r32(b, WITH_ROOM + 4 * kind) }
    start_log(e, r64(b, 48));
    let mut capacity = e.capacity;
    while capacity <= e.pages { capacity *= 2 }
    if capacity != e.capacity { grow_table(e, capacity) }
    OK
}
unsafe fn other_log_goes_on(e: &mut Engine) -> bool {
    let (b, next) = (e.group, e.generation + 1);
    let got = disk_read(log_of(e, next), b, 0, BLOCK, 0);
    if got < 0 { e.status = IO_ERROR }
    got == BLOCK as i32 && log_header_is_whole(b) && r64(b, 16) == next && r64(b, 24) == e.seq + 1
}
unsafe fn replay(e: &mut Engine) -> i32 {
    let (log, b) = (log_of(e, e.generation), e.group);
    let size = disk_size(log);
    if size < 0 { return IO_ERROR }
    e.log_size = size as u32;
    let head = disk_read(log, b, 0, BLOCK, 0);
    if head < 0 { return IO_ERROR }
    if head != BLOCK as i32 || !log_header_is_whole(b) || r64(b, 16) != e.generation || r64(b, 24) != e.seq + 1 { return DAMAGED }
    let (mut base, mut have, mut i, mut first) = (BLOCK, 0, 0, true);
    loop {
        if base + have < e.log_size && (i + RECORD_HEADER > have || i + claimed_length(b, i) > have) {
            base += i & BLOCK.wrapping_neg();
            i &= BLOCK - 1;
            let got = disk_read(log, b, 0, GROUP, base as i64);
            if got < 0 { return IO_ERROR }
            have = got as u32;
        }
        let end = record_end(b, i, have, e.seed);
        if end == 0 || r64(b, i + 16) != e.seq + 1 || (r16(b, i + 2) & FIRST_OF_GROUP != 0) != first {
            if first { break }
            i = (i + BLOCK - 1) & BLOCK.wrapping_neg();
            first = true;
            continue;
        }
        first = false;
        e.seq += 1;
        let mut c = i + RECORD_HEADER;
        while c < end {
            let (t, kn, vn, k) = (r32(b, c), r16(b, c + 6), r32(b, c + 8), b.add((c + CHANGE_HEADER) as usize));
            let status = if at(b, c + 4) == PUT { insert(e, t, k, kn, k.add(kn as usize), vn) } else { remove(e, t, k, kn) };
            if status != OK { return if status == NOT_FOUND { DAMAGED } else { status } }
            c = change_end(b, c, end);
        }
        if free_old(e) != OK { return e.status }
        i = end;
    }
    let mut from = base + i;
    while from < e.log_size {
        let got = disk_read(log, b, 0, GROUP, from as i64);
        if got < 0 { return IO_ERROR }
        if got == 0 { break }
        let (got, mut i) = (got as u32, 0);
        while i < got {
            if at(b, i) == 1 && r16(b, i + 2) & FIRST_OF_GROUP != 0 {
                if i > 0 && i + claimed_length(b, i) > got { break }
                if record_end(b, i, got, e.seed) != 0 { return DAMAGED }
            }
            i += BLOCK;
        }
        from += i;
    }
    OK
}
