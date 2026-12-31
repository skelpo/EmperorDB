"""Run inside test.sh's disposable copy and exercise repeated PHP requests."""
import json
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.request import urlopen


with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    address = "127.0.0.1:" + str(sock.getsockname()[1])

with open(Path(sys.argv[1]) / "http.log", "w") as log:
    php = subprocess.Popen(
        ["php", "-d", "sqlite3.extension_dir=" + sys.argv[1], "-d", "sendmail_path=/usr/bin/false", "-S", address],
        stdout=log, stderr=log,
    )
    try:
        for _ in range(100):
            if php.poll() is not None:
                raise RuntimeError("PHP HTTP server failed")
            try:
                with socket.create_connection(("127.0.0.1", int(address.split(":")[1])), 1):
                    break
            except OSError:
                time.sleep(0.05)
        for _ in range(2):
            with urlopen("http://" + address + "/?rest_route=/wp/v2/posts&search=Gr%C3%BC%C3%9Fe", timeout=30) as reply:
                posts = json.load(reply)
                assert posts[0]["title"]["rendered"] == "Grüße 🌍", posts
        print("WordPress REST API passed")
    except Exception:
        print(Path(log.name).read_text(), file=sys.stderr)
        raise
    finally:
        php.terminate()
        php.wait(timeout=10)
