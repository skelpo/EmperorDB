from contextlib import contextmanager
from pathlib import Path
import subprocess
import time


@contextmanager
def server(executable, path):
    proc = subprocess.Popen([str(Path(executable).resolve()), str(path), "--memory", "64"])
    try:
        for _ in range(300):
            if proc.poll() is not None:
                raise RuntimeError("EmperorDB exited during startup")
            if (path / "socket").is_socket():
                break
            time.sleep(0.05)
        else:
            raise TimeoutError("EmperorDB did not start")
        yield proc
    finally:
        proc.terminate()
        proc.wait(timeout=30)
