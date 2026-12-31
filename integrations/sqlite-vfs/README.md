# SQLite storage adapter for EmperorDB

A prototype SQLite [virtual file system](https://www.sqlite.org/vfs.html) shared by the [WordPress drop-in](../wordpress) and [Django backend](../django). Build it with `./build.sh /absolute/path/to/output`. It compiles against sqlite3ext.h and uses SQLite's extension API. For nonstandard header locations set `CPPFLAGS=-I/path/to/headers`.

## Layout

Run the [0.3.0 server](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) in a dedicated folder. SQLite connects to the server's Unix socket in that folder. Each SQL connection gets its own socket. The adapter implements just the local greeting, bucket, read, write and transaction messages of the [server protocol](https://github.com/skelpo/EmperorDB/blob/main/server/PROTOCOL.md).

- Loading the extension registers a process-wide VFS named `emperor` and makes it the default so PDO can use it. It delegates other filenames to the previous VFS. Reserve the exact basename `main.emperor` for this adapter. Use one database per server folder.
- The main database lives in the `sqlite_main_v1` bucket. Four-byte little-endian key zero holds the logical byte length. Keys starting at one hold 4,096-byte blocks. A server transaction writes each block and length together. Shrinking updates the length. Old blocks remain allocated and are overwritten on reuse.
- SQLite's Unix VFS locks the 16-byte marker and maintains the on-disk rollback journal beside it. SQLite provides SQL transaction semantics across multiple EmperorDB writes. No WAL, mmap, remote sockets or concurrent writers. Do not mount the directory on multiple hosts or change the bucket directly.
- A server failure can leave an interrupted operation. Preserve the journal and allow SQLite to recover before retrying. This prototype has no production durability certification. Test with disposable data.

## Test and export

Use Python with loadable SQLite extensions enabled.

    python3 test.py /path/to/emperordb-server /path/to/emperor.so
    python3 export.py /path/to/emperor.so /private/data/main.emperor /private/backup.sqlite

The test starts a temporary server, checks reader/writer isolation, interrupts a writer after dirty pages spill, restarts the server, checks rollback and runs VACUUM and integrity checks. The export command uses SQLite's backup API and refuses to overwrite an existing file. For `main.emperor`, keep the server running during export. For `main.embedded.emperor`, stop the application first so the export process can open the engine. The result is a conventional SQLite database that can be inspected without the extension.

## Embedded storage

For one process, set `EMPEROR_LIB_DIR` to the absolute directory containing the 0.3.0 C header and static library before building the VFS. Keep it set when running the benchmark to include both modes.

    export EMPEROR_LIB_DIR=/path/to/extracted-library
    integrations/sqlite-vfs/build.sh out/sqlite-vfs

Create a private empty directory. Set the SQLite filename to the absolute path of `main.embedded.emperor` inside it. Keep `main.emperor` for the standalone server. Never mix these filenames in the same directory. The embedded VFS shares a locked engine between connections in one process. Do not fork with open connections or share the directory with another process. Use the server for multi-worker sites. Both modes use SQLite for SQL, locking and journaling. Each block change and its length commit together. The 1 GiB limit and prototype restrictions apply to both.
