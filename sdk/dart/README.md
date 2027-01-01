# EmperorDB for Dart

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Use a native store in a Dart desktop application

Connect Dart to the native EmperorDB library through dart:ffi. Read Uint8List payloads, update typed map fields and use synchronous transactions.

You need Dart 3.3 or later and the shared library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
mkdir -p example
cp -R "$ROOT/sdk/dart/lib" .
cp "$ROOT/sdk/dart/pubspec.yaml" .
cp "$ROOT/site/samples/cover.dart" example/cover.dart
dart pub get --offline
dart run example/cover.dart
```

```dart
import 'package:emperordb/emperordb.dart';

void main() {
  final db = Database.open('data');
  try {
    final settings = db.bucket('settings');
    settings.put('cover', 'Night skies');
    db.commit();
  } finally {
    db.close();
  }
}
```

### Keep the database on one isolate

Use sdk/dart as a local path dependency. Open the database inside its owning isolate. Send copied byte arrays or maps to other isolates. This avoids sharing a native pointer between independent workers.

Use Uint8List for binary values. Keep transaction callbacks synchronous and place close in finally. The current native releases cover desktop macOS on Apple silicon and Linux x86-64. Mobile Flutter builds need a matching native library.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/dart/example/check.dart) · [Dart guide](https://emperordb.dev/languages/dart/)

## Saving changes

For a background save, call `saveStart` after a transaction. If it returns false, check `saveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" dart` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
