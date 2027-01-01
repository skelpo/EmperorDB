use crate::{check, ffi, found, len, Database, Error, Result};

/// Named binary key/value store. The number belongs to this database only.
#[derive(Clone, Copy)]
pub struct Bucket<'db> {
    db: &'db Database,
    id: u32,
}

impl Database {
    /// Open a bucket, creating it when permitted.
    pub fn bucket(&self, name: &str) -> Result<Bucket<'_>> {
        if name.is_empty() || name.len() > 255 {
            return Err(Error::BadArgument);
        }
        // SAFETY: name is live for this call and its length fits in u32.
        let id = unsafe { ffi::emperor_bucket(self.raw, name.as_ptr(), name.len() as u32) };
        if id == 0 {
            self.status()?;
            return Err(if self.read_only {
                Error::NotFound
            } else {
                Error::BadArgument
            });
        }
        Ok(Bucket { db: self, id })
    }
}
fn key_len(key: &[u8]) -> Result<u32> {
    if !(1..=1024).contains(&key.len()) {
        return Err(Error::BadArgument);
    }
    Ok(key.len() as u32)
}

// SAFETY: a bucket borrows its owner and carries only an engine-issued id.
// Input slices stay live for the call and the engine copies their contents.
impl<'db> Bucket<'db> {
    pub fn put(&self, key: impl AsRef<[u8]>, value: impl AsRef<[u8]>) -> Result<()> {
        let (key, value) = (key.as_ref(), value.as_ref());
        check(unsafe {
            ffi::emperor_put(
                self.db.raw,
                self.id,
                key.as_ptr(),
                key_len(key)?,
                value.as_ptr(),
                len(value)?,
            )
        })
    }
    pub fn get(&self, key: impl AsRef<[u8]>) -> Result<Option<Vec<u8>>> {
        let key = key.as_ref();
        let size = key_len(key)?;
        self.db.bytes(|ptr, n| unsafe {
            ffi::emperor_get(self.db.raw, self.id, key.as_ptr(), size, ptr, n)
        })
    }
    pub fn get_text(&self, key: impl AsRef<[u8]>) -> Result<Option<String>> {
        self.get(key)?
            .map(String::from_utf8)
            .transpose()
            .map_err(|_| Error::InvalidUtf8)
    }
    /// Return false if the key was absent.
    pub fn delete(&self, key: impl AsRef<[u8]>) -> Result<bool> {
        let key = key.as_ref();
        found(unsafe { ffi::emperor_delete(self.db.raw, self.id, key.as_ptr(), key_len(key)?) })
    }
    /// Iterate in unsigned byte order, starting at an inclusive lower bound.
    /// Pass an empty slice to start at the beginning.
    pub fn scan(&self, from: impl AsRef<[u8]>) -> Result<Scan<'db>> {
        let from = from.as_ref();
        if from.len() > 1024 {
            return Err(Error::BadArgument);
        }
        let raw = unsafe { ffi::emperor_scan_new(self.db.raw, self.id, from.as_ptr(), len(from)?) };
        Ok(Scan {
            db: self.db,
            raw,
            done: false,
        })
    }
}

/// A live scan. Edits between steps can affect subsequent items.
pub struct Scan<'db> {
    db: &'db Database,
    raw: *mut ffi::Scan,
    done: bool,
}

impl Iterator for Scan<'_> {
    type Item = Result<(Vec<u8>, Vec<u8>)>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        self.done = true;
        // SAFETY: the scan owns its cursor and borrows the database. The
        // engine writes at most the length passed by Database::bytes.
        match found(unsafe { ffi::emperor_scan_next(self.raw) }) {
            Ok(false) => return None,
            Err(e) => return Some(Err(e)),
            Ok(true) => {}
        }
        let read = |f: unsafe extern "C" fn(*mut ffi::Scan, *mut u8, u32) -> i32| {
            self.db
                .bytes(|p, n| unsafe { f(self.raw, p, n) })?
                .ok_or(Error::NotFound)
        };
        let pair =
            read(ffi::emperor_scan_key).and_then(|k| Ok((k, read(ffi::emperor_scan_value)?)));
        self.done = pair.is_err();
        Some(pair)
    }
}
impl std::iter::FusedIterator for Scan<'_> {}
impl Drop for Scan<'_> {
    fn drop(&mut self) {
        // SAFETY: the only owner of the cursor.
        unsafe { ffi::emperor_scan_free(self.raw) }
    }
}
