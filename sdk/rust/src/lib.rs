//! Safe embedded access to the Perry-compiled EmperorDB library.
//!
//! `Database` can move between threads. Use a mutex to share it. Child
//! handles borrow their owner, and values read from the engine are owned.
//!
//! ```no_run
//! use emperordb::{Database, Result};
//! fn main() -> Result<()> {
//!     let db = Database::open("data")?;
//!     let settings = db.bucket("settings")?;
//!     settings.put("cover", "Night skies")?;
//!     db.commit()?;
//!     assert_eq!(settings.get_text("cover")?.as_deref(), Some("Night skies"));
//!     Ok(())
//! }
//! ```
//!
//! ```compile_fail
//! use emperordb::Database;
//! let db = Database::open("data").unwrap();
//! let bucket = db.bucket("settings").unwrap();
//! drop(db);
//! bucket.get("key").unwrap();
//! ```

//! ```compile_fail
//! fn assert_sync<T: Sync>() {}
//! assert_sync::<emperordb::Database>();
//! ```

mod bucket;
mod ffi;
mod table;

pub use bucket::{Bucket, Scan};
pub use table::{Group, Op, Query, Row, Rows, Table, Total, Value};

use std::{fmt, path::Path, task::Poll};

pub type Result<T> = std::result::Result<T, Error>;

/// Native status codes plus errors detected by the Rust binding.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Error {
    NotFound,
    BadArgument,
    Io,
    Damaged,
    TooSmall,
    Exists,
    TooLarge,
    InUse,
    OtherTable,
    IndexNotReady,
    ReadOnly,
    InvalidUtf8,
    InvalidSchema(usize),
    UnknownField(String),
    WrongType(String),
    Unknown(i32),
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        use Error::*;
        f.write_str("EmperorDB: ")?;
        f.write_str(match self {
            NotFound => "not found",
            BadArgument => "invalid argument or operation",
            Io => "I/O error",
            Damaged => "damaged database",
            TooSmall => "insufficient database memory",
            Exists => "duplicate id or unique key",
            TooLarge => "size limit exceeded",
            InUse => "database or table already open",
            OtherTable => "incompatible table definition",
            IndexNotReady => "index is still building",
            ReadOnly => "read-only database",
            InvalidUtf8 => "expected UTF-8",
            InvalidSchema(at) => return write!(f, "invalid table definition at byte {at}"),
            UnknownField(name) => return write!(f, "unknown field {name:?}"),
            WrongType(name) => return write!(f, "wrong type for field {name:?}"),
            Unknown(n) => return write!(f, "native status {n}"),
        })
    }
}
impl std::error::Error for Error {}

fn check(code: i32) -> Result<()> {
    use Error::*;
    Err(match code {
        0 => return Ok(()),
        1 => NotFound,
        2 => BadArgument,
        3 => Io,
        4 => Damaged,
        6 => TooSmall,
        7 => Exists,
        8 => TooLarge,
        9 => InUse,
        10 => OtherTable,
        11 => IndexNotReady,
        12 => ReadOnly,
        n => Unknown(n),
    })
}
fn save_status(code: i32) -> Result<Poll<()>> {
    match code {
        11 => Ok(Poll::Pending),
        _ => check(code).map(Poll::Ready),
    }
}
fn found(code: i32) -> Result<bool> {
    if code == 1 {
        return Ok(false);
    }
    check(code)?;
    Ok(true)
}
fn len(data: &[u8]) -> Result<u32> {
    u32::try_from(data.len()).map_err(|_| Error::TooLarge)
}
fn path_bytes(path: &Path) -> Result<&[u8]> {
    let path = path.to_str().ok_or(Error::InvalidUtf8)?;
    if path.is_empty() || path.contains('\0') {
        return Err(Error::BadArgument);
    }
    Ok(path.as_bytes())
}

/// How to open a folder. The default allows creation.
#[derive(Clone, Copy, Debug, Default)]
pub enum Mode {
    #[default]
    Create,
    Existing,
    ReadOnly,
}

/// Options for `Database::open_with`. Zero selects the library's memory default.
#[derive(Clone, Copy, Debug, Default)]
pub struct Options {
    pub mode: Mode,
    pub memory_mb: u32,
}

/// Owns the native database. Drop closes it, but only explicit `commit` or
/// `close` can report a disk error to the caller.
pub struct Database {
    raw: *mut ffi::Db,
    read_only: bool,
}

// SAFETY: the C contract permits sequential access from different threads.
// The raw pointer prevents Sync. All children borrow &Database, so they
// cannot cross threads or survive moving or closing the database.
unsafe impl Send for Database {}

impl Database {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Self::open_with(path, Options::default())
    }
    pub fn open_with(path: impl AsRef<Path>, options: Options) -> Result<Self> {
        let path = path_bytes(path.as_ref())?;
        let how = match options.mode {
            Mode::Existing => 0,
            Mode::Create => 1,
            Mode::ReadOnly => 2,
        };
        // SAFETY: the library copies the path and returns an owned non-null
        // handle even on errors. Drop also closes a failed open.
        let raw = unsafe { ffi::emperor_open(path.as_ptr(), len(path)?, options.memory_mb, how) };
        let db = Self {
            raw,
            read_only: how == 2,
        };
        db.status()?;
        Ok(db)
    }

    // SAFETY for calls below: self owns one live handle, is not Sync, and no
    // references into native storage are exposed across calls.
    fn status(&self) -> Result<()> {
        check(unsafe { ffi::emperor_status(self.raw) })
    }
    fn failed(&self) -> Error {
        self.status().err().unwrap_or(Error::BadArgument)
    }

    /// Wait for all prior changes to reach stable storage.
    pub fn commit(&self) -> Result<()> {
        check(unsafe { ffi::emperor_commit(self.raw) })
    }
    /// Start a background save, or keep the current one running. Pending
    /// means the caller should check `save_done` later. Writes made after a
    /// save starts need another save. This method does not register a waker.
    pub fn save_start(&self) -> Result<Poll<()>> {
        save_status(unsafe { ffi::emperor_save_start(self.raw) })
    }

    /// Check the current save without waiting or registering a waker.
    pub fn save_done(&self) -> Result<Poll<()>> {
        save_status(unsafe { ffi::emperor_save_done(self.raw) })
    }

    /// Sequence number of the latest change.
    pub fn last_change(&self) -> u64 {
        unsafe { ffi::emperor_last_change(self.raw) }
    }

    /// All changes up to and including this number are durable.
    pub fn safe_change(&self) -> u64 {
        unsafe { ffi::emperor_safe_change(self.raw) }
    }

    pub fn checkpoint(&self) -> Result<()> {
        check(unsafe { ffi::emperor_checkpoint(self.raw) })
    }
    /// Copy the database into a new folder, verifying the pages.
    pub fn backup(&self, path: impl AsRef<Path>) -> Result<()> {
        let path = path_bytes(path.as_ref())?;
        check(unsafe { ffi::emperor_backup(self.raw, path.as_ptr(), len(path)?) })
    }
    /// Close once and report the native close status.
    pub fn close(self) -> Result<()> {
        let db = std::mem::ManuallyDrop::new(self);
        check(unsafe { ffi::emperor_close(db.raw) })
    }

    /// Group changes to already-open buckets and tables. An error or unwind
    /// rolls back the changes. After success use `commit` for durability.
    pub fn transaction<T>(&self, work: impl FnOnce() -> Result<T>) -> Result<T> {
        struct Undo<'a>(&'a Database);
        impl Drop for Undo<'_> {
            fn drop(&mut self) {
                // SAFETY: created only after begin succeeds. No nested begin
                // can succeed and the raw transaction API is private.
                unsafe {
                    ffi::emperor_undo(self.0.raw);
                }
            }
        }
        check(unsafe { ffi::emperor_begin(self.raw) })?;
        let guard = Undo(self);
        let result = work();
        std::mem::forget(guard);
        // end closes the group even if a native change has failed.
        check(unsafe {
            if result.is_ok() {
                ffi::emperor_end(self.raw)
            } else {
                ffi::emperor_undo(self.raw)
            }
        })?;
        result
    }

    // Read a C length-prefixed result without exposing uninitialized bytes.
    // Retry large values once. Neither call can invoke user code.
    fn bytes(&self, mut read: impl FnMut(*mut u8, u32) -> i32) -> Result<Option<Vec<u8>>> {
        let mut buf = [0; 256];
        let n = read(buf.as_mut_ptr(), buf.len() as u32);
        if n == -1 {
            return Ok(None);
        }
        if n < 0 {
            return Err(self.failed());
        }
        if n as usize <= buf.len() {
            return Ok(Some(buf[..n as usize].to_vec()));
        }
        let mut bytes = vec![0; n as usize];
        if read(bytes.as_mut_ptr(), n as u32) != n {
            return Err(self.failed());
        }
        Ok(Some(bytes))
    }
}
impl Drop for Database {
    fn drop(&mut self) {
        // SAFETY: unique owner, all live borrowed handles have been released.
        unsafe {
            ffi::emperor_close(self.raw);
        }
    }
}
