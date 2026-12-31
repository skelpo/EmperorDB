"""Cross-framework smoke tests and a loopback latency benchmark. No existing data needed."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack
from http.client import HTTPConnection
import json
import math
from pathlib import Path
import socket
from statistics import median
import subprocess as sp
import sys
import tempfile
import time

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "out/frameworks"
sys.path.insert(0, str(HERE / "sqlite-vfs"))
from fixture import server

PROGRAMS = {
    "axum": OUT / "target/release/examples/demo",
    "gin": OUT / "gin-demo",
    "blood": OUT / "blood-demo",
}


@contextmanager
def app(program, directory, bucket):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    proc = sp.Popen([program, directory, bucket, str(port)])
    try:
        for _ in range(200):
            if proc.poll() is not None:
                raise RuntimeError(f"{program} failed to start")
            with socket.socket() as sock:
                if not sock.connect_ex(("127.0.0.1", port)):
                    break
            time.sleep(.025)
        else:
            raise TimeoutError(program)
        yield port
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def call(client, method, key, expected, body=b"", want=b""):
    start = time.perf_counter_ns()
    client.request(method, "/items/" + key, body=body)
    response = client.getresponse()
    result = response.read()
    ms = (time.perf_counter_ns() - start) / 1e6
    if response.status != expected or (expected == 200 and result != want):
        raise AssertionError((client.port, method, key, response.status, expected, len(result), len(want)))
    return ms


def request(port, *args, **kwargs):
    client = HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        return call(client, *args, **kwargs)
    finally:
        client.close()


def native_apps(stack, root):
    local = {}
    for name in PROGRAMS:
        binary = OUT / (name + "-embedded")
        directory = root / (name + "-local")
        value = bytes(range(256)) * 1024
        with app(binary, directory, "shared") as port:
            request(port, "GET", "missing", 404)
            request(port, "PUT", "invalid.key", 400, b"example")
            request(port, "PUT", "empty", 204)
            request(port, "GET", "empty", 200)
            request(port, "PUT", "binary", 204, value)
            def concurrent(i):
                key = "test-" + str(i)
                request(port, "PUT", key, 204, key.encode())
                request(port, "GET", key, 200, want=key.encode())
            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(concurrent, range(16)))
        # The process was terminated immediately after the acknowledged writes.
        port = local[name + "-embedded"] = stack.enter_context(app(binary, directory, "shared"))
        request(port, "GET", "binary", 200, want=value)
        request(port, "DELETE", "binary", 204)
        request(port, "DELETE", "binary", 404)
        for i in range(16):
            key = "test-" + str(i)
            request(port, "GET", key, 200, want=key.encode())
        print(name, "embedded restart and CRUD passed", flush=True)
    return local


def exercise(binary, directory, ports, output, controls):
    data = bytes(range(256)) * 1024
    with server(binary, directory):
        for i, port in enumerate(ports):
            print("Testing", list(PROGRAMS)[i], flush=True)
            peer = ports[(i + 1) % len(ports)]
            request(port, "GET", "missing", 404)
            request(port, "DELETE", "missing", 404)
            request(port, "PUT", "bad.key", 400, b"invalid")
            request(port, "PUT", "a" * 97, 400, b"invalid")
            request(port, "PUT", "test", 204, b"")
            request(peer, "GET", "test", 200, want=b"")
            request(port, "PUT", "test", 204, data)
            request(peer, "GET", "test", 200, want=data)
            request(port, "DELETE", "test", 204)
            request(peer, "GET", "test", 404)
        def concurrent(i):
            body = f"article {i} 🌍".encode()
            request(ports[i % 3], "PUT", f"id-{i}", 204, body)
            request(ports[(i + 1) % 3], "GET", f"id-{i}", 200, want=body)
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(concurrent, range(48)))
    # Empty every pooled connection while down. An interrupted write is
    # never retried automatically by an adapter.
    for port in ports:
        for _ in range(5):
            request(port, "GET", "id-1", 503)
    with server(binary, directory):
        for i in range(48):
            request(ports[(i + 2) % 3], "GET", f"id-{i}", 200, want=f"article {i} 🌍".encode())
        with app(PROGRAMS["gin"], directory, "separate") as other:
            request(other, "GET", "id-1", 404)
        if output:
            results = measure(dict(zip(PROGRAMS, ports)) | controls)
            output.write_text(json.dumps(results, indent=1) + "\n")
    print("Cross-language CRUD, binary values, concurrent requests, outage and restart passed", flush=True)


def measure(ports):
    batches = {name: [] for name in ports}
    payload = bytes(range(256)) * 4
    for name in ports:
        if name in ("blood", "axum"):
            continue  # These apps share Gin's EmperorDB bucket.
        for i in range(100):
            request(ports[name], "PUT", f"read-{i}", 204, payload)
    peers = {"gin": "axum", "axum": "blood", "blood": "gin"}
    for r in range(len(ports) if len(ports) >= 6 else 6):
        names = list(ports)
        start = r % len(names)
        for name in names[start:] + names[:start]:
            client = HTTPConnection("127.0.0.1", ports[name], timeout=10)
            try:
                reads, writes = [], []
                for n in range(-10, 100):
                    ms = call(client, "GET", f"read-{n % 100}", 200, want=payload)
                    if n >= 0:
                        reads.append(ms)
                for n in range(-3, 20):
                    value = bytes([r * 24 + n + 3]) + payload[1:]
                    ms = call(client, "PUT", f"write-{name}", 204, value)
                    if n >= 0:
                        writes.append(ms)
                request(ports[peers.get(name, name)], "GET", f"write-{name}", 200, want=value)
                batches[name].append({"GET": reads, "PUT": writes})
            finally:
                client.close()
    for name, rounds in batches.items():
        for op in ("GET", "PUT"):
            values = sorted(x for batch in rounds for x in batch[op])
            print(f"{name} {op} n={len(values)} median={median(values):.3f} ms p95={values[math.ceil(.95*len(values))-1]:.3f} ms")
    return batches


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server", type=Path)
    parser.add_argument("--bench", type=Path)
    parser.add_argument("--embedded", action="store_true", help="test and compare in-process apps too")
    parser.add_argument("--sql", action="store_true", help="also measure the Gin SQL controls")
    args = parser.parse_args()
    if args.sql and not args.bench:
        parser.error("--sql needs --bench FILE")
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp, ExitStack() as stack:
        directory = Path(tmp).resolve() / "data"
        ports = [stack.enter_context(app(program, directory, "shared")) for program in PROGRAMS.values()]
        controls = native_apps(stack, directory.parent) if args.embedded else {}
        if args.sql:
            from bench_servers import mysql, postgres
            stack.enter_context(mysql(directory.parent))
            stack.enter_context(postgres(directory.parent))
            for db in ("mysql", "postgres", "sqlite3"):
                controls[db] = stack.enter_context(app(OUT / "gin-compare", directory.parent, db))
        exercise(args.server, directory, ports, args.bench, controls)
