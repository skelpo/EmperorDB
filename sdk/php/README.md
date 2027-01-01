# EmperorDB for PHP

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Read native tables in a PHP worker

Use EmperorDB from PHP 8.2 with FFI. Save binary strings, query associative records and choose between a single embedded worker and a database server.

You need PHP 8.2 or later with FFI enabled and the shared library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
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
