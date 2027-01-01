# EmperorDB for Ruby

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Give a Ruby script a persistent key/value store

Use the EmperorDB Ruby gem from source with Fiddle. Work with binary strings, symbol-keyed row hashes and transaction blocks.

You need Ruby 2.6 or later with Fiddle and the shared library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
ruby -I"$ROOT/sdk/ruby/lib" "$ROOT/site/samples/cover.rb"
```

```ruby
require "emperordb"

EmperorDB.open("data") do |db|
  settings = db.bucket("settings")
  settings["cover"] = "Night skies"
  db.commit
end
```

### Use blocks for cleanup

EmperorDB.open closes the handle at block exit. A separate transaction block groups changes. If a duplicate index value raises EmperorDB::Error, inspect its code and let the block unwind to roll back.

Bucket reads return binary strings or nil. Table snapshots use symbol keys and decode text fields as UTF-8. Use the local gem path in Bundler for a project. Keep operations on the thread that opened the database.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/ruby.rb) · [Ruby guide](https://emperordb.dev/languages/ruby/)

## Saving changes

For a background save, call `save_start` after a transaction. If it returns false, check `save_done` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" ruby` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
