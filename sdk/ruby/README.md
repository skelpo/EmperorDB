# EmperorDB for Ruby

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Give a Ruby script a persistent key/value store

Use the EmperorDB Ruby gem from source with Fiddle. Work with binary strings, symbol-keyed row hashes and transaction blocks.

You need Ruby 2.6 or later with Fiddle and the shared library. Add sdk/ruby as a path dependency in your Gemfile or include sdk/ruby/lib on the Ruby load path.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
