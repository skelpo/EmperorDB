# EmperorDB for Blood

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Give a Blood program one linear database owner

Link the native EmperorDB library into Blood. Build the package, save binary values and use a linear database handle for table updates and indexed reads.

You need Blood 0.0.28, a C compiler, ar and the native static archive. Run `sdk/blood/build.sh /path/to/package` to stage the bindings and libraries, then put your main function in the package.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
"$ROOT/sdk/blood/build.sh" emperor
cp "$ROOT/site/samples/cover.blood" emperor/
cd emperor
blood build emperor.main --opt 3 -o "$PWD/cover"
./cover
```

```blood
namespace emperor

pub fn main() fails { Error } {
    provide { Native } {
        let db = Database.open("data")?
        errdefer db.close()
        let title = std.bytes.of_str("Night skies")
        db.put("settings", "cover", title)?
        db.commit()?
        db.close()
    }
}
```

### Build the local package

The build script stages both static archives inside the Blood package and declares the native service symbols. Its C adapter converts Blood slices to checked 32-bit lengths. Application code passes byte slices and handles errors through fails.

A linear Database owns one current table, row buffer and query. Opening another table replaces that selection. Reset the row between writes. Use begin and finish for a transaction, undo on failure and commit before closing.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/check.blood) · [Blood guide](https://emperordb.dev/languages/blood/)

## Saving changes

For a background save, call `save_start` after a transaction. If it returns false, check `save_done` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" blood` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
