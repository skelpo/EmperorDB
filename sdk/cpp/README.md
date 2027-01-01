# EmperorDB for C++

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Own database resources with RAII

Link EmperorDB into a C++20 application with a header-only wrapper. Manage native handles with RAII and read owned values with std::optional and std::variant.

You need A C++20 compiler and the native static archive. Add sdk/cpp with add_subdirectory in CMake and link EmperorDB::EmperorDB.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
c++ -std=c++20 -I"$LIB" -I"$ROOT/sdk/cpp/include" \
  "$ROOT/site/samples/cover.cpp" "$LIB/libemperordb.a" -pthread -o cover
./cover
```

```cpp
#include <emperordb.hpp>

int main() {
    emperor::Database db("data");
    auto settings = db.bucket("settings");
    settings.put("cover", "Night skies");
    db.commit();
}
```

### Use the wrapper from CMake

Add sdk/cpp with add_subdirectory and link EmperorDB::EmperorDB. Configure CMake with EMPERORDB_LIB_DIR in the environment. The header accepts string views on writes and returns owned strings on reads, including embedded zero bytes.

Database and child objects share ownership. Call close explicitly to observe storage errors. Use a transaction lambda to roll back on exceptions and store named fields as variants with explicit integer sizes.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/cpp.cpp) · [C++ guide](https://emperordb.dev/languages/cpp/)

## Saving changes

For a background save, call `save_start` after a transaction. If it returns false, check `save_done` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" cpp` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
