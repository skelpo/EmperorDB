# EmperorDB for Zig

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Control allocation for embedded data in Zig

Compile EmperorDB with Zig and a native archive. Choose the allocator for reads, use error unions and defer cleanup of queries and rows.

You need Zig 0.15.2 and the native static archive. Copy sdk/zig/emperordb.zig alongside your Zig source. Pass the library and header paths to the compiler.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
