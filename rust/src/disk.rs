//! The files of the system, as src/disk.ts: the same calls of the C library.
#[cfg(windows)]
pub use of_windows::*;
#[cfg(not(windows))]
pub use of_unix::*;

/// The standard library has what src/disk.ts calls there. A handle goes as an i32, as in it.
#[cfg(windows)]
mod of_windows {
    use std::{ffi::{c_char, CStr}, fs::{File, OpenOptions}, io::ErrorKind, mem::ManuallyDrop};
    use std::os::windows::{fs::{FileExt, OpenOptionsExt}, io::{FromRawHandle, IntoRawHandle}};

    unsafe fn name<'a>(path: *const u8) -> &'a str { CStr::from_ptr(path as *const c_char).to_str().unwrap_or("?") }
    unsafe fn file(fd: i32) -> ManuallyDrop<File> { ManuallyDrop::new(File::from_raw_handle(fd as isize as *mut _)) }
    fn number(file: std::io::Result<File>) -> i32 { file.map_or(-1, |f| f.into_raw_handle() as isize as i32) }

    pub unsafe fn disk_open(path: *const u8) -> i32 { number(OpenOptions::new().read(true).write(true).open(name(path))) }
    pub unsafe fn disk_create(path: *const u8) -> i32 { number(OpenOptions::new().read(true).write(true).create(true).truncate(true).open(name(path))) }
    pub unsafe fn disk_empty(fd: i32) -> bool { file(fd).set_len(0).is_ok() }
    pub unsafe fn disk_close(fd: i32) { drop(ManuallyDrop::into_inner(file(fd))) }
    pub unsafe fn disk_size(fd: i32) -> i64 { file(fd).metadata().map_or(-1, |m| m.len() as i64) }
    pub unsafe fn disk_read(fd: i32, b: *mut u8, from: u32, n: u32, at: i64) -> i32 {
        let (file, b) = (file(fd), std::slice::from_raw_parts_mut(b.add(from as usize), n as usize));
        let mut done = 0;
        while done < b.len() {
            match file.seek_read(&mut b[done..], at as u64 + done as u64) {
                Ok(0) => break,
                Ok(got) => done += got,
                Err(e) if e.kind() == ErrorKind::UnexpectedEof => break,
                Err(_) => return -1,
            }
        }
        done as i32
    }
    pub unsafe fn disk_write(fd: i32, b: *const u8, from: u32, n: u32, at: i64) -> bool {
        let (file, b) = (file(fd), std::slice::from_raw_parts(b.add(from as usize), n as usize));
        let mut done = 0;
        while done < b.len() {
            match file.seek_write(&b[done..], at as u64 + done as u64) {
                Ok(put) if put > 0 => done += put,
                _ => return false,
            }
        }
        true
    }
    pub unsafe fn disk_sync(fd: i32) -> bool { file(fd).sync_data().is_ok() }
    pub unsafe fn disk_sync_folder(path: *const u8) -> bool {
        // FILE_ADD_SUBDIRECTORY and FILE_FLAG_BACKUP_SEMANTICS
        OpenOptions::new().access_mode(4).custom_flags(0x0200_0000).open(name(path)).and_then(|f| f.sync_data()).is_ok()
    }
}

#[cfg(not(windows))]
mod of_unix {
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
}
