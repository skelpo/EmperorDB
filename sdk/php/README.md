# EmperorDB for PHP

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Read native tables in a PHP worker

Use EmperorDB from PHP 8.2 with FFI. Save binary strings, query associative records and choose between a single embedded worker and a database server.

You need PHP 8.2 or later with FFI enabled and the shared library. Use sdk/php as a Composer path repository for skelpo/emperordb. Enable the FFI extension in the worker.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
php -d ffi.enable=1 "$ROOT/site/samples/cover.php"
```

```php
<?php
require getenv('ROOT').'/sdk/php/src/Database.php';

$db = new EmperorDB\Database('data');
try {
    $settings = $db->bucket('settings');
    $settings->put('cover', 'Night skies');
    $db->commit();
} finally {
    $db->close();
}
```

### Choose the lifetime of the writer

The SDK suits a CLI command or a long-running worker that owns its database folder. Multiple PHP-FPM workers cannot all open the same folder for writing. For shared access use a server integration such as the Statamic adapter.

The example loads the local PHP source. Composer users can add sdk/php as a path repository and require skelpo/emperordb. Table reads return associative arrays. Throwing inside a transaction rolls back its changes.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/php.php) · [PHP guide](https://emperordb.dev/languages/php/)

## Saving changes

For a background save, call `saveStart` after a transaction. If it returns false, check `saveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" php` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
