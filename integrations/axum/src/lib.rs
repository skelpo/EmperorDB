//! Axum integration for a native EmperorDB 0.3.0 bucket.
#[cfg(feature = "embedded")]
mod embedded;
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    routing::get,
    Router,
};
use std::{io, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
    sync::Mutex,
    time::timeout,
};

pub const MAX_VALUE: usize = 1 << 20;
const OPEN: u8 = 9;
const PUT: u8 = 10;
const DELETE: u8 = 11;
const GET: u8 = 12;

struct Connection {
    stream: UnixStream,
    seq: u32,
    handle: [u8; 4],
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn short(buf: &mut Vec<u8>, data: &[u8]) -> io::Result<()> {
    let len = u16::try_from(data.len()).map_err(|_| invalid("name or key too long"))?;
    buf.extend(len.to_le_bytes());
    buf.extend(data);
    Ok(())
}

impl Connection {
    async fn connect(store: &Store) -> io::Result<Self> {
        let mut stream = UnixStream::connect(&store.path).await?;
        let mut greeting = [0; 8];
        stream.read_exact(&mut greeting).await?;
        if &greeting != b"EMPEROR\x01" {
            return Err(invalid("unsupported EmperorDB server protocol"));
        }
        let mut c = Self {
            stream,
            seq: 0,
            handle: [0; 4],
        };
        let mut frame = vec![0; 9];
        short(&mut frame, store.name.as_bytes())?;
        c.handle = c
            .ask(OPEN, frame)
            .await?
            .and_then(|v| v.try_into().ok())
            .ok_or_else(|| invalid("invalid bucket number"))?;
        Ok(c)
    }

    async fn ask(&mut self, op: u8, mut frame: Vec<u8>) -> io::Result<Option<Vec<u8>>> {
        self.seq = self.seq.wrapping_add(1);
        let len = (frame.len() - 4) as u32;
        frame[..4].copy_from_slice(&len.to_le_bytes());
        frame[4..8].copy_from_slice(&self.seq.to_le_bytes());
        frame[8] = op;
        self.stream.write_all(&frame).await?;
        let size = self.stream.read_u32_le().await?;
        let seq = self.stream.read_u32_le().await?;
        let status = self.stream.read_u8().await?;
        if !(5..=1 << 24).contains(&size) || self.seq != seq {
            return Err(invalid("invalid EmperorDB response header"));
        }
        let mut response = vec![0; size as usize - 5];
        self.stream.read_exact(&mut response).await?;
        match status {
            0 => Ok(Some(response)),
            1 if matches!(op, GET | DELETE) => Ok(None),
            _ => Err(io::Error::other(format!(
                "EmperorDB operation {op} returned status {status}"
            ))),
        }
    }
}

struct Store {
    #[cfg(feature = "embedded")]
    local: Option<std::sync::Mutex<emperordb::Database>>,
    path: PathBuf,
    name: String,
    slots: Vec<Mutex<Option<Connection>>>,
    next: std::sync::atomic::AtomicUsize,
}

/// Clones share a bounded set of connections, opened on demand.
#[derive(Clone)]
pub struct Bucket(Arc<Store>);

impl Bucket {
    pub fn new(directory: impl Into<PathBuf>, name: &str, connections: usize) -> io::Result<Self> {
        let directory = directory.into();
        if directory.as_os_str().is_empty()
            || name.is_empty()
            || name.len() > 65535
            || !(1..=128).contains(&connections)
        {
            return Err(invalid("invalid EmperorDB bucket configuration"));
        }
        Ok(Self(Arc::new(Store {
            #[cfg(feature = "embedded")]
            local: None,
            path: directory.join("socket"),
            name: name.into(),
            slots: (0..connections).map(|_| Mutex::new(None)).collect(),
            next: 0.into(),
        })))
    }

    async fn call(&self, op: u8, key: &str, value: &[u8]) -> io::Result<Option<Vec<u8>>> {
        if value.len() > MAX_VALUE {
            return Err(invalid("value exceeds one MiB"));
        }
        #[cfg(feature = "embedded")]
        if self.0.local.is_some() {
            return self.local_call(op, key, value).await;
        }
        let mut frame = vec![0; 13];
        short(&mut frame, key.as_bytes())?;
        if op == PUT {
            frame.extend((value.len() as u32).to_le_bytes());
            frame.extend(value);
        }
        let store = &self.0;
        let index = store
            .next
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            % store.slots.len();
        timeout(Duration::from_secs(5), async {
            let mut slot = store.slots[index].lock().await;
            // Taking ownership ensures cancellation drops a partially consumed
            // socket. Never retry a write with an unknown outcome.
            let mut c = match slot.take() {
                Some(c) => c,
                None => Connection::connect(store).await?,
            };
            frame[9..13].copy_from_slice(&c.handle);
            let result = c.ask(op, frame).await?;
            *slot = Some(c);
            Ok(result)
        })
        .await?
    }

    pub async fn get(&self, key: &str) -> io::Result<Option<Vec<u8>>> {
        self.call(GET, key, &[]).await
    }

    pub async fn put(&self, key: &str, value: &[u8]) -> io::Result<()> {
        self.call(PUT, key, value).await.map(|_| ())
    }

    pub async fn delete(&self, key: &str) -> io::Result<bool> {
        self.call(DELETE, key, &[]).await.map(|r| r.is_some())
    }
}

/// Mount with Router::nest under your chosen prefix and authorization layer.
pub fn routes(bucket: Bucket) -> Router {
    Router::new()
        .route("/{key}", get(read).put(write).delete(remove))
        .layer(DefaultBodyLimit::max(MAX_VALUE))
        .with_state(bucket)
}

fn validate(key: &str) -> Result<(), StatusCode> {
    if (1..=96).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        Ok(())
    } else {
        Err(StatusCode::BAD_REQUEST)
    }
}

async fn read(
    State(bucket): State<Bucket>,
    Path(key): Path<String>,
) -> Result<Vec<u8>, StatusCode> {
    validate(&key)?;
    bucket
        .get(&key)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .ok_or(StatusCode::NOT_FOUND)
}

async fn write(
    State(bucket): State<Bucket>,
    Path(key): Path<String>,
    body: Bytes,
) -> Result<StatusCode, StatusCode> {
    validate(&key)?;
    bucket
        .put(&key, &body)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    State(bucket): State<Bucket>,
    Path(key): Path<String>,
) -> Result<StatusCode, StatusCode> {
    validate(&key)?;
    if bucket
        .delete(&key)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn malformed_response_is_rejected() {
        let (client, mut server) = UnixStream::pair().unwrap();
        let mut connection = Connection {
            stream: client,
            seq: 0,
            handle: [0; 4],
        };
        let peer = tokio::spawn(async move {
            let mut request = [0; 9];
            server.read_exact(&mut request).await.unwrap();
            // The declared response length omits the status byte.
            server
                .write_all(&[4, 0, 0, 0, 1, 0, 0, 0, 0])
                .await
                .unwrap();
        });
        let err = connection.ask(GET, vec![0; 9]).await.unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        peer.await.unwrap();
    }

    #[tokio::test]
    async fn rejects_oversized_input_before_connecting() {
        let bucket = Bucket::new("/unused", "example", 1).unwrap();
        let err = bucket
            .put("key", &vec![0; MAX_VALUE + 1])
            .await
            .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(validate("key-0_A").is_ok());
        assert!(validate("x.y").is_err());
    }
}
