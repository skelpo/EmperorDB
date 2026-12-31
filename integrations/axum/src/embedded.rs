//! Enable the embedded Cargo feature and link libedb_http and libemperordb.
use super::{invalid, Bucket, Store, GET, MAX_VALUE};
use std::{
    ffi::c_void,
    io,
    path::Path,
    sync::{Arc, Mutex},
};

#[link(name = "edb_http", kind = "static")]
#[link(name = "emperordb", kind = "static")]
extern "C" {
    fn edb_open(dir: *const u8, dn: usize, name: *const u8, nn: usize) -> *mut c_void;
    fn edb_close(db: *mut c_void);
    fn edb_call(
        db: *mut c_void,
        op: u8,
        k: *const u8,
        kn: usize,
        v: *const u8,
        vn: usize,
        out: *mut u8,
        n: usize,
    ) -> i32;
}

pub(super) struct Handle(*mut c_void);
// The engine allows transfer between threads with exclusive access. No
// references to borrowed slices survive the call, and only the owner closes.
unsafe impl Send for Handle {}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { edb_close(self.0) }
    }
}

impl Bucket {
    pub fn embedded(directory: impl AsRef<Path>, name: &str) -> io::Result<Self> {
        let dir = directory.as_ref().as_os_str().as_encoded_bytes();
        let db = unsafe { edb_open(dir.as_ptr(), dir.len(), name.as_ptr(), name.len()) };
        if db.is_null() {
            return Err(io::Error::other("cannot open embedded bucket"));
        }
        Ok(Self(Arc::new(Store {
            local: Some(Mutex::new(Handle(db))),
            path: Default::default(),
            name: name.into(),
            slots: Vec::new(),
            next: 0.into(),
        })))
    }

    pub(super) async fn local_call(
        &self,
        op: u8,
        key: &str,
        value: &[u8],
    ) -> io::Result<Option<Vec<u8>>> {
        let store = self.0.clone();
        let k = key.to_owned();
        let v = value.to_vec();
        tokio::task::spawn_blocking(move || {
            let handle = store
                .local
                .as_ref()
                .unwrap()
                .lock()
                .map_err(|_| invalid("poisoned handle"))?;
            let mut out = vec![0; if op == GET { 4096 } else { 0 }];
            loop {
                let n = unsafe {
                    edb_call(
                        handle.0,
                        op,
                        k.as_ptr(),
                        k.len(),
                        v.as_ptr(),
                        v.len(),
                        out.as_mut_ptr(),
                        out.len(),
                    )
                };
                if n == -1 {
                    return Ok(None);
                }
                if n < 0 || n as usize > MAX_VALUE {
                    return Err(invalid("embedded bucket operation failed"));
                }
                if n as usize <= out.len() {
                    out.truncate(n as usize);
                    return Ok(Some(out));
                }
                out.resize(n as usize, 0);
            }
        })
        .await?
    }
}
