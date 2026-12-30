//! The files of the system, as src/disk.ts: the same calls of the C library.
use std::ffi::{c_char, c_int, c_void};
extern "C" {
    fn open(path: *const c_char, flags: c_int, ...) -> c_int;
    fn creat(path: *const c_char, mode: c_int) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn pread(fd: c_int, b: *mut c_void, n: usize, at: i64) -> isize;
    fn pwrite(fd: c_int, b: *const c_void, n: usize, at: i64) -> isize;
    fn ftruncate(fd: c_int, n: i64) -> c_int;
    fn lseek(fd: c_int, at: i64, from: c_int) -> i64;
    #[cfg(target_os = "macos")]
    fn fcntl(fd: c_int, command: c_int, ...) -> c_int;
    #[cfg(target_os = "linux")]
    fn fdatasync(fd: c_int) -> c_int;
}
const READ_WRITE: c_int = 2;

pub unsafe fn disk_open(path: *const u8) -> i32 { open(path as *const c_char, READ_WRITE, 0 as c_int) }
pub unsafe fn disk_create(path: *const u8) -> i32 {
    let fd = creat(path as *const c_char, 0o644);
    if fd < 0 || close(fd) != 0 { return -1 }
    disk_open(path)
}
pub unsafe fn disk_empty(fd: i32) -> bool { ftruncate(fd, 0) == 0 }
pub unsafe fn disk_close(fd: i32) { close(fd); }
pub unsafe fn disk_size(fd: i32) -> i64 { lseek(fd, 0, 2) }
pub unsafe fn disk_read(fd: i32, b: *mut u8, from: u32, n: u32, at: i64) -> i32 {
    let mut done = 0;
    while done < n {
        let got = pread(fd, b.add((from + done) as usize) as *mut c_void, (n - done) as usize, at + done as i64);
        if got < 0 { return -1 }
        if got == 0 { break }
        done += got as u32;
    }
    done as i32
}
pub unsafe fn disk_write(fd: i32, b: *const u8, from: u32, n: u32, at: i64) -> bool {
    let mut done = 0;
    while done < n {
        let put = pwrite(fd, b.add((from + done) as usize) as *const c_void, (n - done) as usize, at + done as i64);
        if put <= 0 { return false }
        done += put as u32;
    }
    true
}
#[cfg(target_os = "macos")]
pub unsafe fn disk_sync(fd: i32) -> bool { fcntl(fd, 51, 0 as c_int) != -1 }
#[cfg(target_os = "linux")]
pub unsafe fn disk_sync(fd: i32) -> bool { fdatasync(fd) != -1 }
pub unsafe fn disk_sync_folder(path: *const u8) -> bool {
    let fd = open(path as *const c_char, 0, 0 as c_int);
    if fd < 0 { return false }
    let ok = disk_sync(fd);
    close(fd) == 0 && ok
}
