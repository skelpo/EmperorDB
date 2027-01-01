//! Serialize embedded database access on Tokio's blocking workers.
use super::{invalid, Bucket, Store, DELETE, GET, MAX_VALUE, PUT};
use emperordb::Database;
use std::{
    io,
    path::Path,
    sync::{Arc, Mutex},
};

impl Bucket {
    pub fn embedded(directory: impl AsRef<Path>, name: &str) -> io::Result<Self> {
        let db = Database::open(directory).map_err(io::Error::other)?;
        db.bucket(name).map_err(io::Error::other)?;
        db.commit().map_err(io::Error::other)?;
        Ok(Self(Arc::new(Store {
            local: Some(Mutex::new(db)),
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
            let db = store
                .local
                .as_ref()
                .unwrap()
                .lock()
                .map_err(|_| invalid("poisoned handle"))?;
            let bucket = db.bucket(&store.name).map_err(io::Error::other)?;
            match op {
                GET => {
                    let bytes = bucket.get(k).map_err(io::Error::other)?;
                    if bytes.as_ref().is_some_and(|b| b.len() > MAX_VALUE) {
                        return Err(invalid("value exceeds one MiB"));
                    }
                    return Ok(bytes);
                }
                PUT => bucket.put(k, v).map_err(io::Error::other)?,
                DELETE => {
                    if !bucket.delete(k).map_err(io::Error::other)? {
                        return Ok(None);
                    }
                }
                _ => return Err(invalid("unknown bucket operation")),
            }
            db.commit().map_err(io::Error::other)?;
            Ok(Some(Vec::new()))
        })
        .await?
    }
}
