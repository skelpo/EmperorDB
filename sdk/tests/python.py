from emperordb import Database, Error
import sys

with Database("data") as db:
    b = db.bucket("settings")
    if len(sys.argv) > 1:
        b["seed"] = b"\xff\0"
        db.commit()
        sys.exit()
    assert b["seed"] == b"\xff\0"
    b["cover"] = "Night skies"
    b["empty"] = b""
    b["blob"] = b"\0\xff"
    assert b.get("empty") == b""
    assert b.delete("empty") and not b.delete("empty")
    assert b.items()[0] == (b"blob", b"\0\xff")
    posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
    with db.transaction():
        i = posts.insert(slug="night", views=7)
        posts.update(i, views=9)
    try:
        with db.transaction():
            b["cover"] = "broken"
            posts.insert(slug="night")
    except Error as e:
        assert e.code == 7
    else:
        raise AssertionError
    assert b.get_text("cover") == "Night skies"
    assert posts.find("slug", "night") == [posts.get(i)]
    assert posts.sum("views") == 9
    assert posts.count(filters=[("views", ">=", 9)]) == 1
    assert posts.delete(posts.insert(slug="extra"))
    db.save_start()

    db.commit()
    assert db.save_done()
    db.backup("backup")
try:
    b.get("cover")
except RuntimeError:
    pass
else:
    raise AssertionError
