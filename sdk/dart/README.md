# EmperorDB for Dart

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Use a native store in a Dart desktop application

Connect Dart to the native EmperorDB library through dart:ffi. Read Uint8List payloads, update typed map fields and use synchronous transactions.

You need Dart 3.3 or later and the shared library. Add sdk/dart as a local path dependency in pubspec.yaml.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
