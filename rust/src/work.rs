//! The work of the benchmarks and of the comparison of files, as src/work.ts.
use crate::{bytes::*, cursor::*, engine::*, page::*, pool::*, store::*, tree::*};

pub unsafe fn row_key(i: u64, k: *mut u8) {
    let mut h = (i ^ (i >> 31)).wrapping_mul(0x9e3779b97f4a7c15);
    h = (h ^ (h >> 29)).wrapping_mul(0xbf58476d1ce4e5b9);
    w64(k, 0, h ^ (h >> 32));
    w64(k, 8, i);
}
/// `n` rows with keys of 16 and values of 100 bytes in random order.
pub unsafe fn fill_rows(e: &mut Engine, n: u32) -> i32 {
    let (k, v) = (array::<u8>(16), array::<u8>(100));
    fill(v, 7, 0, 100);
    for i in 0..n {
        row_key(i as u64, k);
        e.seq += 1;
        let status = insert(e, 0, k, 16, v, 100);
        if status != OK { return status }
    }
    free_array(k, 16);
    free_array(v, 100);
    OK
}
/// Reads `count` random rows of `n`; the sum of one byte of each.
pub unsafe fn read_rows(e: &mut Engine, n: u32, count: u32, seed: u32) -> u32 {
    let k = array::<u8>(16);
    let (mut x, mut sum) = (seed as u64, 0u32);
    for _ in 0..count {
        x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        row_key((x >> 20) % n as u64, k);
        let c = find(e, 0, k, 16);
        if c == 0 { return 0 }
        sum = sum.wrapping_add(at(e.mem, c + 20) as u32);
    }
    free_array(k, 16);
    sum
}
pub unsafe fn scan_rows(e: &mut Engine, c: &mut Cursor) -> u32 {
    let m = e.mem;
    seek(e, c, 0, std::ptr::null(), 0);
    let mut sum = 0u32;
    loop {
        let r = next(e, c);
        if r == 0 { return sum }
        sum = sum.wrapping_add(at(m, r + 4 + r16(m, r)) as u32);
    }
}
/// `steps` changes with keys and values of many sizes, more removed than added in every second part.
pub unsafe fn mixed_work(e: &mut Engine, steps: u32, seed: u32) -> i32 {
    let (k, v) = (array::<u8>(1024), array::<u8>(4096));
    let mut x = seed as u64;
    for i in 0..steps {
        x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let r = (x >> 33) as u32;
        let kn = if r & 15 == 0 { 700 + (r >> 4) % 325 } else { 2 + (r >> 4) % 60 };
        fill(k, 5, 0, kn);
        w16(k, kn - 2, (r >> 12) % 3000);
        let vn = if r & 0xf0000 == 0 { 3000 + (r >> 20) % 1097 } else { (r >> 20) % 300 };
        let grow = if (i / 2000) & 1 == 0 { 12 } else { 5 };
        e.seq += 1;
        if (r >> 8) & 15 < grow {
            fill(v, i as u8, 0, vn);
            let status = insert(e, 0, k, kn, v, vn);
            if status != OK { return status }
        } else {
            let status = remove(e, 0, k, kn);
            if status != OK && status != NOT_FOUND { return status }
        }
    }
    free_array(k, 1024);
    free_array(v, 4096);
    OK
}
/// The same on files: in three trees, with commits and with transactions, some of them taken back.
pub unsafe fn mixed_store(e: &mut Engine, steps: u32, seed: u32) -> i32 {
    let (k, v) = (array::<u8>(1024), array::<u8>(70000));
    let mut x = seed as u64;
    for i in 0..steps {
        x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let r = (x >> 33) as u32;
        let t = (r >> 4) % 3;
        let kn = if r & 15 == 0 { 700 + (r >> 4) % 325 } else { 2 + (r >> 4) % 60 };
        fill(k, 5, 0, kn);
        w16(k, kn - 2, (r >> 12) % 3000);
        let vn = if r & 0xf0000 != 0 { (r >> 20) % 300 } else if (r >> 20) & 3 == 0 { 4097 + (r >> 4) % 60000 } else { 3000 + (r >> 20) % 1097 };
        let grow = if (i / 2000) & 1 == 0 { 12 } else { 5 };
        if (r >> 8) & 15 < grow {
            fill(v, i as u8, 0, vn);
            let status = put(e, t, k, kn, v, vn, i as u64);
            if status != OK && status != TOO_LARGE { return status }
        } else {
            let status = del(e, t, k, kn, i as u64);
            if status != OK && status != NOT_FOUND && status != TOO_LARGE { return status }
        }
        let turn = (r >> 15) & 15;
        if if e.inside { turn < 2 } else { turn == 2 } {
            let status = if !e.inside { begin(e, i as u64) } else if turn == 0 { undo(e) } else { end(e) };
            if status != OK && status != TOO_LARGE { return status }
        }
        if !e.inside && (r >> 26 == 0 || i & 31 == 31) {
            let status = commit(e);
            if status != OK { return status }
        }
    }
    free_array(k, 1024);
    free_array(v, 70000);
    let status = if e.inside { end(e) } else { OK };
    if status == TOO_LARGE { OK } else { status }
}
/// Puts the rows `first` to `first + n`, with a commit after `group` of them.
pub unsafe fn write_rows(e: &mut Engine, first: u32, n: u32, group: u32) -> i32 {
    let (k, v) = (array::<u8>(16), array::<u8>(100));
    fill(v, 7, 0, 100);
    let mut left = group;
    for i in first..first + n {
        row_key(i as u64, k);
        let status = put(e, 0, k, 16, v, 100, i as u64);
        if status != OK { return status }
        left -= 1;
        if left == 0 {
            let status = commit(e);
            if status != OK { return status }
            left = group;
        }
    }
    free_array(k, 16);
    free_array(v, 100);
    commit(e)
}
/// One number for all bytes of all pages.
pub unsafe fn digest(e: &mut Engine) -> u32 {
    let mut crc = 0;
    for p in 1..e.pages {
        begin_operation(e);
        let g = fix(e, p);
        if g == 0 { return 0 }
        crc = crc32c(crc, e.mem, g + 4, g + PAGE);
    }
    crc
}
