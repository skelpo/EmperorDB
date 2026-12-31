"""Export a consistent SQLite copy through the EmperorDB VFS."""
from contextlib import closing
from pathlib import Path
import os
import sqlite3
import sys


def export(extension, source, target):
    reserved = ("main.emperor", "main.embedded.emperor")
    if source.name not in reserved or not source.is_file() or target.name in reserved:
        raise ValueError("Use an existing main.emperor and an unused ordinary SQLite filename")
    with closing(sqlite3.connect(":memory:")) as loader:
        loader.enable_load_extension(True)
        loader.load_extension(str(extension.resolve()))
    uri = source.resolve().as_uri() + "?mode=rw&vfs=emperor"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        if db.execute("PRAGMA emperor_storage").fetchone() != ("sqlite_main_v1",):
            raise RuntimeError("Storage adapter unavailable")
        os.close(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        try:
            with closing(sqlite3.connect(target)) as backup:
                db.backup(backup)
                if backup.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise RuntimeError("Export failed integrity check")
        except BaseException:
            target.unlink(missing_ok=True)
            raise


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: python3 export.py emperor.so /path/to/main.emperor new-file.sqlite")
    export(*map(Path, sys.argv[1:]))
