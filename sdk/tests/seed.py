"""An existing table without a slug index, larger than one build step."""
from emperordb import Database

with Database("data") as db:
    posts = db.table("posts", "id i64, slug text, views i32 = 0")
    for i in range(1001):
        posts.insert(slug=str(i))
    db.commit()
