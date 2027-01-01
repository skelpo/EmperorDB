# EmperorDB SDKs

Choose your language to see installation, a short write and a complete record example. The embedded SDKs call the same Perry-compiled engine. The file format is shared across languages for a given engine version.

- [TypeScript](https://emperordb.dev/languages/typescript/) · [npm](https://github.com/skelpo/EmperorDB/tree/main/js) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/examples/typescript/main.ts)
- [JavaScript](https://emperordb.dev/languages/javascript/) · [npm](https://github.com/skelpo/EmperorDB/tree/main/js) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/examples/javascript/main.mjs)
- [Rust](https://emperordb.dev/languages/rust/) · [crates.io](https://github.com/skelpo/EmperorDB/tree/main/sdk/rust) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/examples/rust/main.rs)
- [Go](https://emperordb.dev/languages/go/) · [Go module](https://github.com/skelpo/EmperorDB/tree/main/sdk/go) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/go/cmd/check/main.go)
- [Python](https://emperordb.dev/languages/python/) · [pip · local](https://github.com/skelpo/EmperorDB/tree/main/sdk/python) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/python.py)
- [C++](https://emperordb.dev/languages/cpp/) · [C++20 header](https://github.com/skelpo/EmperorDB/tree/main/sdk/cpp) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/cpp.cpp)
- [Blood](https://emperordb.dev/languages/blood/) · [Blood package](https://github.com/skelpo/EmperorDB/tree/main/sdk/blood) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/check.blood)
- [C](https://emperordb.dev/languages/c/) · [C ABI](https://github.com/skelpo/EmperorDB/tree/main/include) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/examples/c/main.c)
- [C#](https://emperordb.dev/languages/csharp/) · [.NET project](https://github.com/skelpo/EmperorDB/tree/main/sdk/dotnet) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/dotnet/Check/Program.cs)
- [Java](https://emperordb.dev/languages/java/) · [JVM JAR](https://github.com/skelpo/EmperorDB/tree/main/sdk/jvm) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/Check.java)
- [Kotlin](https://emperordb.dev/languages/kotlin/) · [Kotlin/JVM](https://github.com/skelpo/EmperorDB/tree/main/sdk/jvm) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/Check.kt)
- [Swift](https://emperordb.dev/languages/swift/) · [SwiftPM](https://github.com/skelpo/EmperorDB/tree/main/sdk/swift) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/swift/Sources/Check/main.swift)
- [PHP](https://emperordb.dev/languages/php/) · [Composer · path](https://github.com/skelpo/EmperorDB/tree/main/sdk/php) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/php.php)
- [Dart](https://emperordb.dev/languages/dart/) · [Dart package](https://github.com/skelpo/EmperorDB/tree/main/sdk/dart) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/dart/example/check.dart)
- [Ruby](https://emperordb.dev/languages/ruby/) · [Local gem](https://github.com/skelpo/EmperorDB/tree/main/sdk/ruby) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/ruby.rb)
- [Zig](https://emperordb.dev/languages/zig/) · [Zig module](https://github.com/skelpo/EmperorDB/tree/main/sdk/zig) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/zig/check.zig)
- [LuaJIT](https://emperordb.dev/languages/lua/) · [Lua module](https://github.com/skelpo/EmperorDB/tree/main/sdk/lua) · [Record example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/lua.lua)

## Choose a package

JavaScript and TypeScript use npm. Rust uses [crates.io](https://crates.io/crates/emperordb). C uses the release header. The remaining packages are available from this repository and have not been published to language registries. Java and Kotlin share one JAR. The new SDKs are experimental and embedded. They provide synchronous calls and can also start a background disk sync.

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Use the database

- Open one writer per folder. Serialize access to the database and all its children. Individual language guides explain thread and lifetime constraints.
- Use buckets for binary values and tables for records with named fields. The new SDKs cover inserts, partial updates, deletion, reads by id, indexed retrieval and numeric sums. Their query APIs differ. See each linked record example.
- Group related changes in a transaction, then commit to wait for durable storage. Close the writer before opening the same folder from another process or with [the standalone server](https://emperordb.dev/server/).
- Use a fresh directory for a backup. Keep the matching engine version for both the original and the copy. The format can change before 1.0.
- The [framework adapters](../integrations) have separate server clients. Installing an embedded SDK does not add a remote client.

## Verify the bindings

Run `sdk/test.sh /path/to/library python go cpp` for a subset or omit the names to run the full suite. Use Python 3.10+ and the listed toolchains. The Rust suite uses Cargo. The other record programs run twice, once from an empty folder and once on 1,001 existing rows without an index. Python reopens both the database and backup read-only and checks the index, binary settings and row values. When a C compiler is available an independent C program also verifies the migrated backup. Tests cover a successful update and rollback after a duplicate key. The full suite was run on macOS ARM64 with the 0.3.0 engine and a current Perry build.

Run `node site/check-samples.mjs /path/to/library` to test the setup instructions and reopen each resulting database. Set `BLOOD` to a compiler path for the SDK suite, or put `blood` on PATH for both checks.

## Maintain the bindings

Run `python3 sdk/generate.py` after changing the C interface and review the generated files. It emits only private FFI declarations. All public APIs are implemented in their own languages. Regenerate the SDK guides with `node site/sdk-docs.mjs`. The two independent benchmark engines live outside this directory.
