# EmperorDB for Python

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Persist Python dictionaries and indexed records

Use the EmperorDB Python SDK for local storage with context managers, binary keys, typed rows and filtered queries. Install from source with pip.

You need Python 3.10 or later and the shared native library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
python3 -m venv .venv
.venv/bin/python -m pip install "$ROOT/sdk/python"
.venv/bin/python "$ROOT/site/samples/cover.py"
```

```python
from emperordb import Database

with Database("data") as db:
    settings = db.bucket("settings")
    settings["cover"] = "Night skies"
    db.commit()
```

### Treat a bucket like a mapping

A missing subscript raises KeyError. Use get for optional bytes or get_text to decode a UTF-8 value. The database context manager closes the native handle. A separate transaction context rolls back when the block raises an exception.

Store records in tables to query by an index, apply filters and return dictionaries. The find method materializes its results, so use limit and offset for large sets. Keep each connection on its opening thread.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/python.py) · [Python guide](https://emperordb.dev/languages/python/)

## Saving changes

For a background save, call `save_start` after a transaction. If it returns false, check `save_done` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" python` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
