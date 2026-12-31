"""Benchmark one Django ORM client against fresh databases."""
import json
import math
import os
from pathlib import Path
import platform
from statistics import median
import sys
import tempfile
import time

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "sqlite-vfs"))
from bench_servers import mysql, postgres
from fixture import server

import django
from django.conf import settings
from django.db import connections, models, transaction

ROWS, ROUNDS, SAMPLES, WARMUP = 10000, 4, 40, 4
ENGINES = ["mysql", "postgres", "sqlite", "emperor"]


def configure(root, extension):
    if os.getenv("EMPEROR_LIB_DIR"):
        ENGINES.append("embedded")
        (root / "embedded").mkdir()
    settings.configure(INSTALLED_APPS=[], DATABASES={
        "default": {},
        "emperor": {"ENGINE": "emperordb_django", "NAME": root / "data/main.emperor",
                    "EMPEROR_EXTENSION": extension},
        "embedded": {"ENGINE": "emperordb_django", "NAME": root / "embedded/main.embedded.emperor",
                     "EMPEROR_EXTENSION": extension},
        "sqlite": {"ENGINE": "django.db.backends.sqlite3", "NAME": root / "plain.sqlite"},
        "mysql": {"ENGINE": "django.db.backends.mysql", "NAME": "app",
                  "USER": "root", "HOST": str(root / "m.sock")},
        "postgres": {"ENGINE": "django.db.backends.postgresql", "NAME": "postgres",
                     "USER": "postgres", "HOST": str(root)},
    })
    django.setup()

    class Post(models.Model):
        slug = models.SlugField(unique=True, db_index=False)
        views = models.IntegerField(default=0)
        title = models.CharField(max_length=128)

        class Meta:
            app_label = "demo"

    return Post


def seed(db, model):
    conn = connections[db]
    with conn.cursor() as cur:
        if conn.vendor == "sqlite":
            cur.execute("PRAGMA journal_mode=DELETE")
            cur.execute("PRAGMA synchronous=FULL")
            cur.execute("PRAGMA fullfsync=ON")
            for key, expected in [("journal_mode", "delete"), ("synchronous", 2), ("fullfsync", 1)]:
                cur.execute("PRAGMA " + key)
                if cur.fetchone() != (expected,):
                    raise RuntimeError(key)
            cur.execute("PRAGMA emperor_storage")
            if cur.fetchone() != (("sqlite_main_v1",) if db in ("emperor", "embedded") else None):
                raise RuntimeError("Unexpected SQLite storage")
        elif db == "mysql":
            cur.execute("SELECT @@innodb_flush_log_at_trx_commit")
            if cur.fetchone() != (1,):
                raise RuntimeError("MySQL commit mode")
        else:
            cur.execute("SHOW synchronous_commit")
            if cur.fetchone() != ("on",):
                raise RuntimeError("PostgreSQL commit mode")
    with conn.schema_editor() as editor:
        editor.create_model(model)
    model.objects.using(db).bulk_create(
        [model(id=i, slug=f"post-{i}", title=f"Title {i}") for i in range(1, ROWS + 1)], batch_size=200)
    return ".".join(map(str, conn.get_database_version()))


def measure(db, model, index, expected):
    posts = model.objects.using(db)
    batch = {}
    for op in ("slug", "list", "increment", "transaction20"):
        times = []
        for i in range(-WARMUP, SAMPLES):
            key = 1 + ((index * SAMPLES + i) * 7919) % (ROWS - 20)
            slug = f"post-{key}"
            start = time.perf_counter_ns()
            if op == "slug":
                result = posts.get(slug=slug)
            elif op == "list":
                result = list(posts.filter(pk__gte=key).order_by("pk")[:20])
            elif op == "increment":
                result = posts.filter(pk=key).update(views=models.F("views") + 1)
            else:
                result = 0
                with transaction.atomic(using=db):
                    for pk in range(key, key + 20):
                        result += posts.filter(pk=pk).update(views=models.F("views") + 1)
            ms = (time.perf_counter_ns() - start) / 1e6
            if op == "slug":
                ok = result.pk == key and result.views == expected[key]
            elif op == "list":
                ok = [r.pk for r in result] == list(range(key, key + 20))
            else:
                count = 1 if op == "increment" else 20
                ok = result == count
                for pk in range(key, key + count):
                    expected[pk] += 1
            if not ok:
                raise RuntimeError((db, op, key))
            if i >= 0:
                times.append(ms)
        batch[op] = times
    return batch


def run(root, executable, extension):
    model = configure(root, extension)
    samples = {db: [] for db in ENGINES}
    expected = {db: [0] * (ROWS + 1) for db in ENGINES}
    data = {"rows": ROWS, "django": django.get_version(), "python": platform.python_version(),
            "load_start": os.getloadavg(), "samples": samples}
    with mysql(root), postgres(root), server(executable, root / "data"):
        try:
            data["versions"] = {db: seed(db, model) for db in ENGINES}
            print(data["versions"], flush=True)
            for index in range(ROUNDS):
                for db in ENGINES[index:] + ENGINES[:index]:
                    batch = measure(db, model, index, expected[db])
                    samples[db].append(batch)
                    print(index + 1, db, {k: round(median(v), 3) for k, v in batch.items()}, flush=True)
            connections.close_all()
            for db in ENGINES:
                values = list(model.objects.using(db).order_by("pk").values_list("views", flat=True))
                if values != expected[db][1:]:
                    raise RuntimeError(f"{db} read-back failed")
        finally:
            connections.close_all()
    data["load_end"] = os.getloadavg()
    for op in samples["mysql"][0]:
        for db in ENGINES:
            times = sorted(x for batch in samples[db] for x in batch[op])
            p95 = times[math.ceil(0.95 * len(times)) - 1]
            print(f"{op:16} {db:10} median {median(times):7.3f} ms  p95 {p95:7.3f} ms")
    return data


if __name__ == "__main__":
    executable, extension, output = map(Path, sys.argv[1:])
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        result = run(Path(tmp).resolve(), executable, extension.resolve())
    output.write_text(json.dumps(result, indent=1) + "\n")
