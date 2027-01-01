# EmperorDB @VERSION@ native library

This archive includes `emperordb.h` and the native libraries for the target in its filename. Compile with the extracted directory on your include path. Link the static library or make the shared library available to the loader.

For the Rust crate set `EMPERORDB_LIB_DIR` to the extracted folder before building. Dynamic SDKs use `EMPERORDB` for the full path of the shared library. Check the [language guides](https://emperordb.dev/languages/) for specific toolchains and platform requirements.

One process owns a writable folder. For shared access use the [matching server release](https://github.com/skelpo/EmperorDB/releases/tag/v@VERSION@). The file format can change before 1.0. Keep verified backups.

[Guide for this version](https://github.com/skelpo/EmperorDB/blob/v@VERSION@/docs/guide.md) · [C interface](https://github.com/skelpo/EmperorDB/blob/v@VERSION@/include/emperordb.h)
