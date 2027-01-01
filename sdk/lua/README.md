# EmperorDB for LuaJIT

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Persist binary Lua strings with LuaJIT

Load the EmperorDB LuaJIT module and native library. Use binary strings, table records, indexed reads and protected transaction calls.

You need LuaJIT with its FFI module and the shared library. Add sdk/lua/?.lua to LUA_PATH. Use LuaJIT to load the FFI module.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
LUA_PATH="$ROOT/sdk/lua/?.lua;;" luajit "$ROOT/site/samples/cover.lua"
```

```lua
local emperor = require("emperordb")

local db = emperor.open("data")
local settings = db:bucket("settings")
settings:put("cover", "Night skies")
db:commit()
db:close()
```

### Use the LuaJIT FFI module

The package loads C declarations internally and passes Lua strings with explicit lengths. Binary data can contain zero bytes. Standard PUC Lua does not provide the LuaJIT FFI interface required by this module.

Use colon syntax for database methods. Table reads keep 64-bit values as cdata to avoid losing precision. Use the module’s null sentinel to distinguish a null field from an omitted key. Close the database explicitly.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/lua.lua) · [LuaJIT guide](https://emperordb.dev/languages/lua/)

## Saving changes

For a background save, call `save_start` after a transaction. If it returns false, check `save_done` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" lua` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
