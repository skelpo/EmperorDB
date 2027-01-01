# EmperorDB for Rust

The `emperordb` crate embeds the same Perry-compiled engine that ships with EmperorDB. Cargo links the native static library into your binary. The SDK handles the C interface, memory ownership and cleanup. Application code uses Rust types and `Result`.

## Install

Download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) for your target and unpack it. Point Cargo at the directory containing `libemperordb.a`. You can use the release without installing Perry.

```sh
export EMPERORDB_LIB_DIR=/absolute/path/to/extracted-library
cargo add emperordb --git https://github.com/skelpo/EmperorDB
```

The SDK is available from Git. Keep the environment variable set when building. For a local checkout, `cargo add --path /path/to/EmperorDB/sdk/rust` uses the same variable or defaults to the repository's `out/lib` directory.

## Save a setting

```rust
use emperordb::{Database, Result};

fn main() -> Result<()> {
    let db = Database::open("data")?;
    let settings = db.bucket("settings")?;
    settings.put("cover", "Night skies")?;
    db.commit()?;
    assert_eq!(settings.get_text("cover")?.as_deref(), Some("Night skies"));
    Ok(())
}
```

Keys and values can be binary. `get` returns `Result<Option<Vec<u8>>>`. A missing key yields `Ok(None)` and an empty value yields `Ok(Some(vec![]))`. Use `get_text` for UTF-8. Iterate over `settings.scan(b"")?` for all entries, or pass an inclusive lower bound. `delete` returns whether the key existed.

## Write and query records

Open tables and buckets before starting a transaction. This example uses a fresh directory.

```rust
use emperordb::{fields, Database, Op, Result};

fn main() -> Result<()> {
    let db = Database::open("blog")?;
    let settings = db.bucket("settings")?;
    let posts = db.table(
        "posts",
        "id i64, slug text, author text, views i32 = 0; unique slug; index views desc",
    )?;

    let id = db.transaction(|| {
        let id = posts.insert(fields! {
            "slug" => "night-skies", "author" => "Ada", "views" => 12,
        })?;
        settings.put("featured", id.to_string())?;
        Ok(id)
    })?;
    db.commit()?;

    for row in posts.query("views desc")?.filter("views", Op::Ge, 10)?.page(0, 5)?.rows() {
        let row = row?;
        println!("{} {:?}", row.id, row.text("slug")?);
    }

    let groups = posts.query("")?.group_by(&["author"], &["views"])?;
    assert_eq!(groups[0].totals["views"].sum, 12);
    assert_eq!(posts.query("slug")?.eq("night-skies")?.first()?.unwrap().id, id);
    Ok(())
}
```

- `get(id)` and `first()` return an optional owned row. Read fields with `text`, `bytes`, `bool`, `i32` or `i64`. Null returns `None`. A missing name or type mismatch returns an error.
- `update(id, fields! { "views" => 13 })` changes just the named fields. Use `Value::Null` for a nullable field. Matching a duplicate unique key returns `Error::Exists`.
- `query("")` walks rows in primary key order. Select a named index for `eq` or a range. Supply `until` before `from` for inclusive bounds in index order. `count` ignores pagination.
- Returning an error or unwinding a panic rolls back the transaction. Call `commit` after success to wait for durable storage. Dropping the database closes it. Use `close()` to handle a close error explicitly.

For background writes, call `save_start()?` and check `save_done()?` periodically while the result is `Poll::Pending`. These calls do not register an async waker. Changes made during a save require another save. Compare `safe_change()` with the `last_change()` captured after a write to check its durability.

## Ownership and deployment

The database owns the native handle. Tables and buckets borrow it, and query iterators borrow their table. Returned rows and byte vectors remain valid after closing. Use `Database::open_with` with `Options` for read-only access, opening an existing folder or changing the memory budget. `backup` writes a verified copy to a new folder.

Calls are synchronous. `Database` is `Send` and requires exclusive access across threads. The [Axum integration](https://github.com/skelpo/EmperorDB/tree/main/integrations/axum) uses a mutex and Tokio blocking workers. This SDK runs embedded. For multiple processes, see the [standalone server](https://emperordb.dev/server/).

## Test from the repository root

```sh
cargo test --manifest-path sdk/rust/Cargo.toml
cargo doc --no-deps --manifest-path sdk/rust/Cargo.toml --open
cargo run --locked --manifest-path examples/rust/Cargo.toml --bin posts -- fresh-data
```
