# EmperorDB for LuaJIT

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Persist binary Lua strings with LuaJIT

Load the EmperorDB LuaJIT module and native library. Use binary strings, table records, indexed reads and protected transaction calls.

You need LuaJIT with its FFI module and the shared library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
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
