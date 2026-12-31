"""Measure WordPress via HTTP and in a bootstrapped PHP process on disposable sites."""
import argparse
from contextlib import contextmanager, ExitStack
from http.client import HTTPConnection
import json
import math
import os
from pathlib import Path
import platform
import shutil
import socket
from statistics import median
import subprocess as sp
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
VFS = HERE.parent / "sqlite-vfs"
ENGINES = ["mysql", "sqlite", "emperor"]
sys.dont_write_bytecode = True
sys.path.insert(0, str(VFS))
from fixture import server
from bench_servers import free_port, mysql


def setup(args, root):
    if any((args.wp / f).exists() for f in ["wp-config.php", "wp-content/db.php"]):
        raise ValueError("Provide a clean WordPress download")
    flags = os.getenv("CPPFLAGS", "")
    if not flags and sys.platform == "darwin":
        flags = "-I" + sp.check_output(["brew", "--prefix", "sqlite"], text=True).strip() + "/include"
    sp.run([VFS / "build.sh", root], check=True, env=dict(os.environ, CPPFLAGS=flags+" -DEMPEROR_BENCH"))
    site = root / "site"
    (root / "plain").mkdir()
    if os.getenv("EMPEROR_LIB_DIR"):
        (root / "embedded").mkdir()
        ENGINES.append("embedded")
    shutil.copytree(args.wp, site)
    content = site / "wp-content"
    shutil.copytree(args.plugin, content / "plugins/sqlite-database-integration")
    shutil.copy(HERE / "db.php", content / "emperor.php")
    shutil.copy(HERE / "bench-db.php", content / "db.php")
    shutil.copy(HERE / "bench-config.php", site / "wp-config.php")


def php(root, db):
    return (["php", "-d", f"sqlite3.extension_dir={root}", "-d", "sendmail_path=/usr/bin/false",
             "-d", "opcache.enable_cli=1", "-d", "opcache.validate_timestamps=0"],
            dict(cwd=root / "site", env=dict(os.environ, WP_BENCH_DB=db)))


def phase(root, db, step, args, index=0):
    cmd, opts = php(root, db)
    raw = sp.check_output(cmd + [HERE / "bench.php", step, str(args.posts), str(index), str(args.samples)],
                          **opts, text=True)
    try:
        return json.loads(raw)
    except ValueError:
        raise RuntimeError(raw[:500]) from None


@contextmanager
def worker(root, db):
    port = free_port()
    cmd, opts = php(root, db)
    with (root / f"{db}.log").open("w") as log:
        proc = sp.Popen(cmd + ["-S", f"127.0.0.1:{port}"], **opts, stdout=log, stderr=log)
        try:
            for _ in range(100):
                with socket.socket() as sock:
                    if sock.connect_ex(("127.0.0.1", port)) == 0:
                        break
                time.sleep(0.05)
            else:
                raise RuntimeError("PHP startup failed")
            yield port
        except Exception:
            print(Path(log.name).read_text()[-1200:], file=sys.stderr)
            raise
        finally:
            proc.terminate()
            proc.wait(timeout=10)


def requests(port, args, index):
    results = {}
    for op in ("REST post", "REST list"):
        for i in range(-3, args.samples):
            n = abs(index * args.samples + i)
            if op == "REST post":
                ids = [101 + n * 37 % (args.posts - 1)]
                path = f"/{ids[0]}&_fields=id,title,content"
            else:
                page = 2 + n % (args.posts // 10 - 1)
                first = 100 + (page - 1) * 10
                ids = list(range(first, first + 10))
                path = f"&orderby=id&order=asc&page={page}&per_page=10&_fields=id,title"
            client = HTTPConnection("127.0.0.1", port, timeout=30)
            start = time.perf_counter_ns()
            client.request("GET", "/?rest_route=/wp/v2/posts" + path)
            response = client.getresponse()
            body = response.read()
            ms = (time.perf_counter_ns() - start) / 1e6
            client.close()
            if response.status != 200:
                raise RuntimeError(body[:400])
            rows = json.loads(body)
            if op == "REST post":
                if rows["content"]["rendered"].count("Sample content.") != 80:
                    raise ValueError("Wrong content")
                rows = [rows]
            if [(r["id"], r["title"]["rendered"]) for r in rows] != [(x, f"Post {x}") for x in ids]:
                raise ValueError(rows)
            if i >= 0:
                results.setdefault(op, []).append([ms])
    return results


def report(results):
    for op in results[ENGINES[0]][0]:
        for db in ENGINES:
            times, *counts = zip(*(row for batch in results[db] for row in batch[op]))
            p95 = sorted(times)[math.ceil(len(times) * .95) - 1]
            print(f"{op:18} {db:8} {median(times):8.3f} {p95:8.3f}", *map(median, counts))


def run(args, root):
    setup(args, root)
    data = {"posts": args.posts, "load_start": os.getloadavg(), "platform": platform.platform(),
            "versions": {}, "samples": {db: [] for db in ENGINES}}
    with mysql(root), server(args.server, root / "data"), ExitStack() as stack:
        ports = {}
        for db in ENGINES:
            version = phase(root, db, "install", args)
            print(db, version, flush=True)
            data["versions"][db] = version
            ports[db] = stack.enter_context(worker(root, db))
        for index in range(args.rounds):
            first = index % len(ENGINES)
            for db in ENGINES[first:] + ENGINES[:first]:
                batch = requests(ports[db], args, index)
                batch.update(phase(root, db, "measure", args, index))
                data["samples"][db].append(batch)
                print(index + 1, db, {k: round(median(x[0] for x in v), 3) for k, v in batch.items()}, flush=True)
        for db in ENGINES:
            if phase(root, db, "verify", args, args.rounds) is not True:
                raise ValueError(db)
    data["load_end"] = os.getloadavg()
    print("operation          database   p50 ms   p95 ms  SQL  RPC  block writes (medians)")
    report(data["samples"])
    args.output.write_text(json.dumps(data, indent=1) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("wp", "plugin", "server", "output"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--rounds", type=int, default=6)
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--posts", type=int, default=200)
    args = parser.parse_args()
    if args.posts < 20 or min(args.samples, args.rounds) < 1:
        parser.error("Use at least 20 posts and positive rounds and samples")
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        run(args, Path(tmp).resolve())
