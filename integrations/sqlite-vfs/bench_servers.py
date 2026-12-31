"""Temporary database servers shared by the framework benchmarks."""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import socket
import subprocess as sp
import sys

APP = Path(__file__).resolve().parents[2] / "app"


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@contextmanager
def mysql(root):
    prefix = Path(shutil.which("mysqld")).resolve().parents[1]
    (root / "bin-mysql").symlink_to(prefix)
    env = dict(os.environ, DB=str(root), MYSQL_SOCKET_ONLY="1", MEMORY="64", FULLSYNC="")
    if sys.platform == "darwin":
        lib = root / "fullsync.dylib"
        sp.run(["cc", "-dynamiclib", "-O2", APP / "fullsync.c", "-o", lib], check=True)
        env["FULLSYNC"] = str(lib)
    try:
        sp.run([APP / "servers.sh", "start", "mysql"], env=env, check=True)
        yield
    finally:
        sp.run([APP / "servers.sh", "stop", "mysql"], env=env, check=True)


@contextmanager
def postgres(root):
    data = root / "pg"
    sp.run(["initdb", "-D", data, "-U", "postgres", "--auth=trust", "--locale=C", "--encoding=UTF8"],
           check=True, stdout=sp.DEVNULL)
    options = f"-k {root} -c listen_addresses= -c shared_buffers=64MB -c synchronous_commit=on"
    if sys.platform == "darwin":
        options += " -c wal_sync_method=fsync_writethrough"
    ctl = ["pg_ctl", "-D", data, "-w"]
    try:
        sp.run(ctl + ["-l", root / "pg.log", "-o", options, "start"], check=True)
        yield
    finally:
        if (data / "postmaster.pid").exists():
            sp.run(ctl + ["-m", "fast", "stop"], check=True)
