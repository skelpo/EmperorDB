# EmperorDB for Swift

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Persist Swift values in a native macOS app

Use the EmperorDB Swift package on Apple silicon. Store Foundation Data, map typed rows to Swift values and handle failed writes with throws.

You need Swift 5.9 or later and a matching native static archive. Add sdk/swift as a local SwiftPM package and use the EmperorDB product with the include and linker flags shown below.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
cp -R "$ROOT/sdk/swift/Sources" .
cp "$ROOT/sdk/swift/Package.swift" .
cp "$ROOT/site/samples/cover.swift" Sources/Check/main.swift
swift run -Xcc "-I$LIB" -Xlinker "$LIB/libemperordb.a" Check
```

```swift
import EmperorDB

let db = try Database("data")
let settings = try db.bucket("settings")
try settings.put("cover", "Night skies")
try db.commit()
try db.close()
```

### Pass Data without converting to text

The bucket overloads accept String or Foundation Data. A get operation returns optional Data, which distinguishes an absent key from an empty value. Fields use an enum for booleans, integers, text, bytes and null.

Add sdk/swift as a local SwiftPM dependency and select the EmperorDB product for your target. Use the header directory and archive shown above when linking. These instructions target a desktop application. The release does not include iOS binaries.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/swift/Sources/Check/main.swift) · [Swift guide](https://emperordb.dev/languages/swift/)

## Saving changes

For a background save, call `saveStart` after a transaction. If it returns false, check `saveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" swift` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
