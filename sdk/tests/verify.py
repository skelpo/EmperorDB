"""Reopen another SDK's files using the same Perry library through Python."""

from emperordb import Database
from pathlib import Path
import sys

migrated = len(sys.argv) > 1

assert Path("backup").is_dir()
for path in ("data", "backup"):
    with Database(path, read_only=True) as db:
        b = db.bucket("settings")
        assert b["cover"] == b"Night skies" and b["blob"] == b"\0\xff"
        assert b.get("missing") is None
        posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
        assert len(posts) == (1002 if migrated else 1)
        assert posts.find("slug", "night") == [dict(id=len(posts), slug="night", views=9)]
        if migrated:
            for i in (0, 999, 1000):
                assert posts.find("slug", str(i)) == [dict(id=i+1, slug=str(i), views=0)]
        assert posts.sum("views") == 9
