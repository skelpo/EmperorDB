# EmperorDB for Axum

A native, asynchronous bucket client and a mountable Axum 0.8 router. Use the local standalone EmperorDB 0.3.0 server. In your app's Cargo.toml add the local package alongside Axum and Tokio.

```toml
[dependencies]
emperordb-axum = { path = "../integrations/axum" }
axum = "0.8"
tokio = { version = "1", features = ["full"] }
```

```rust
use emperordb_axum::{routes, Bucket};
use axum::Router;

fn app() -> std::io::Result<Router> {
    let store = Bucket::new("/srv/data", "notes", 4)?;
    Ok(Router::new().nest("/items", routes(store)))
}
```

For custom endpoints, supply a cloned bucket through `Router::with_state` and extract `State<Bucket>`. Await `bucket.get(key)` for `Option<Vec<u8>>`, `bucket.put(key, bytes)` to replace a value or `bucket.delete(key)` to check whether the key existed. Each operation returns an I/O result. Clones share a bounded set of lazy Unix connections. A timeout (five seconds) or cancelled operation drops the in-use connection. An interrupted write may have committed.

Run `cargo test` or `cargo run --release --example demo -- /srv/data notes 8081`. See [shared behavior and tests](../HTTP.md). Apply the app's authorization before exposing these routes.

## Embedded mode

The optional Cargo feature `embedded` provides `Bucket::embedded(directory, name)`. The adapter calls the [safe Rust SDK](../../sdk/rust) on Tokio blocking workers. Set `EMPERORDB_LIB_DIR` to the extracted library directory when building with this feature. See the [build and test instructions](../HTTP.md#embedded-builds).
