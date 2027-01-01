"""Reopen another SDK's files using the same Perry library through Python."""

from emperordb import Database
from pathlib import Path

assert Path("backup").is_dir()
for path in ("data", "backup"):
    with Database(path, read_only=True) as db:
        b = db.bucket("settings")
        assert b["cover"] == b"Night skies" and b["blob"] == b"\0\xff"
        assert b.get("missing") is None
        posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
        assert posts.find() == [dict(id=1, slug="night", views=9)]
        assert posts.sum("views") == 9
