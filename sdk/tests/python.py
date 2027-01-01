from emperordb import Database, Error

with Database("data") as db:
    b = db.bucket("settings")
    b["cover"] = "Night skies"
    b["empty"] = b""
    b["blob"] = b"\0\xff"
    assert b["blob"] == b"\0\xff"
    assert b.get("empty") == b""
    assert b.delete("empty") and not b.delete("empty")
    assert b.items()[0] == (b"blob", b"\0\xff")
    posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
    posts.build_indexes()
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
    for bad in (i + 2**64, i - 2**64, 2**63, -2**63 - 1, True, 1.0):
        for action in (posts.get, posts.delete, lambda n: posts.update(n, views=1)):
            try:
                action(bad)
            except (TypeError, OverflowError):
                continue
            raise AssertionError(bad)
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
