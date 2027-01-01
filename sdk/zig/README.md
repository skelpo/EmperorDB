# EmperorDB for Zig

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Control allocation for embedded data in Zig

Compile EmperorDB with Zig and a native archive. Choose the allocator for reads, use error unions and defer cleanup of queries and rows.

You need Zig 0.15.2 and the native static archive.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
cp "$ROOT/sdk/zig/emperordb.zig" "$ROOT/site/samples/cover.zig" .
if [ "$(uname)" = Darwin ]; then
  zig build-exe cover.zig -target aarch64-macos.15.0 -lc -I"$LIB" "$LIB/libemperordb.a"
else
  zig build-exe cover.zig -lc -I"$LIB" "$LIB/libemperordb.a"
fi
./cover
```

```zig
const emperor = @import("emperordb.zig");

pub fn main() !void {
    var db = try emperor.Database.open("data");
    defer db.deinit();
    const settings = try db.bucket("settings");
    try settings.put("cover", "Night skies");
    try db.commit();
}
```

### Make buffer ownership explicit

Supply an allocator to bucket.get or row.bytes and free returned slices with that allocator. A missing key yields null. The SDK maps native failures to Zig error values so callers can distinguish duplicate keys and read-only writes.

Pass an anonymous struct to insert or update. Use defer as you acquire resources so rows and queries close before the table and database. Keep owners in place and avoid copying them. Defer transaction cleanup so an unfinished group rolls back.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/zig/check.zig) · [Zig guide](https://emperordb.dev/languages/zig/)

## Saving changes

For a background save, call `saveStart` after a transaction. If it returns false, check `saveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" zig` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
