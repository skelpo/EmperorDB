"""Regression cases separate from the runnable Python record demo."""
from emperordb import Database, Error


def rejected(work):
    try:
        work()
    except (TypeError, OverflowError):
        return
    raise AssertionError("invalid input accepted")


rejected(lambda: Database("bounds", memory_mb=2**32))
with Database("bounds") as db:
    t = db.table("posts", "id i64, slug text")
    i = t.insert(slug="same")
    t.insert(slug="same")
    for bad in (i + 2**64, i - 2**64, 2**63, -2**63 - 1, True, 1.0):
        for action in (t.get, t.delete, lambda n: t.update(n, slug="wrong")):
            rejected(lambda: action(bad))
    for bad in (0, -1, 2**32, True):
        rejected(lambda: t.tidy(bad))
    for bad in (-1, 2**63, False):
        rejected(lambda: t.find(limit=bad))
        rejected(lambda: t.find(offset=bad))
    assert t.get(i)["slug"] == "same"
    db.commit()

with Database("bounds") as db:
    t = db.table("posts", "id i64, slug text; unique slug")
    try:
        t.build_indexes()
    except Error as error:
        assert error.code == 7
    else:
        raise AssertionError("created a unique index over duplicate keys")
    assert len(t) == 2 and t.get(i)["slug"] == "same"
