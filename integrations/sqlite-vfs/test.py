"""Check the real storage bridge with a disposable server and SQLite connections."""
from contextlib import closing, nullcontext
from pathlib import Path
import os
import sqlite3
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from fixture import server


def load(so):
    with closing(sqlite3.connect(":memory:")) as loader:
        loader.enable_load_extension(True)
        loader.load_extension(str(Path(so).resolve()))


def connect(path):
    return sqlite3.connect(path, timeout=0.1, isolation_level=None)


if sys.argv[1] == "interrupt":
    load(sys.argv[2])
    db = connect(sys.argv[3])
    db.execute("PRAGMA cache_size=2")
    db.execute("BEGIN IMMEDIATE")
    db.execute("UPDATE test SET value=randomblob(8192)")
    # Leave a hot rollback journal after SQLite has spilled dirty pages.
    os._exit(77)

exe, so = sys.argv[1:3]
embedded = "--embedded" in sys.argv
def storage(folder):
    return nullcontext() if embedded else server(exe, folder)

load(so)
with tempfile.TemporaryDirectory() as root:
    folder = Path(root) / "db"
    if embedded: folder.mkdir()
    path = folder / ("main.embedded.emperor" if embedded else "main.emperor")
    with storage(folder):
        with closing(connect(path)) as db, closing(connect(path)) as peer:
            assert db.execute("PRAGMA emperor_storage").fetchone() == ("sqlite_main_v1",)
            db.execute("CREATE TABLE test (id INTEGER PRIMARY KEY, value BLOB)")
            db.execute("BEGIN")
            db.executemany("INSERT INTO test VALUES(?, ?)", ((i, bytes([i])*8192) for i in range(32)))
            db.execute("COMMIT")
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM test")
            assert peer.execute("SELECT COUNT(*) FROM test").fetchone() == (32,)
            try:
                peer.execute("BEGIN IMMEDIATE")
                raise AssertionError("Two simultaneous writers")
            except sqlite3.OperationalError as e:
                assert e.sqlite_errorcode == sqlite3.SQLITE_BUSY
            db.execute("ROLLBACK")
            try:
                db.execute("PRAGMA journal_mode=WAL")
                raise AssertionError("WAL was allowed")
            except sqlite3.OperationalError:
                pass
        p = subprocess.run([sys.executable, __file__, "interrupt", so, path])
        assert p.returncode == 77
        assert Path(str(path) + "-journal").stat().st_size > 4096
    if not embedded:
        try:
            connect(path)
            raise AssertionError("Opened without server")
        except sqlite3.OperationalError:
            pass
    with storage(folder), closing(connect(path)) as db:
        assert db.execute("SELECT * FROM test ORDER BY id").fetchall() == [(i, bytes([i])*8192) for i in range(32)]
        db.execute("DELETE FROM test WHERE id > 0")
        db.execute("VACUUM")
        db.execute("INSERT INTO test VALUES(1, zeroblob(12000))")
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert path.read_bytes() == b"EmperorDB VFS 1\n"
    ordinary = Path(root) / "ordinary.db"
    with closing(connect(ordinary)) as db:
        db.execute("CREATE TABLE normal (id INTEGER)")
    assert ordinary.read_bytes().startswith(b"SQLite format 3")
print("locking, interrupted transaction, reopen, VACUUM and SQLite isolation passed")
