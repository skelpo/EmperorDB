# EmperorDB for Python

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Persist Python dictionaries and indexed records

Use the EmperorDB Python SDK for local storage with context managers, binary keys, typed rows and filtered queries. Install from source with pip.

You need Python 3.10 or later and the shared native library. In your virtual environment, run `python3 -m pip install ./sdk/python` from the checkout.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
