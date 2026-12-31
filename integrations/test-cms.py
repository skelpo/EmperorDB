"""Use only a disposable Statamic site, installed as described in statamic/README.md."""
from pathlib import Path
from contextlib import nullcontext
import os
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(here / "sqlite-vfs"))
from fixture import server

if len(sys.argv) < 2:
    sys.exit('Usage: python3 test-cms.py EMPEROR_SERVER [STATAMIC_SITE] [--statamic-only]')
binary = Path(sys.argv[1])
site = Path(sys.argv[2]) if len(sys.argv) > 2 else None
with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
    for mode in (['server', 'embedded'] if os.getenv('EMPEROR_LIBRARY') else ['server']):
        print(mode, flush=True)
        directory = Path(tmp).resolve() / mode
        env = dict(os.environ, EMPEROR_MODE=mode, EMPEROR_DIRECTORY=str(directory), PAYLOAD_TELEMETRY_DISABLED="true")
        for step in ["seed", "verify"]:
            with server(binary, directory) if mode == "server" else nullcontext():
                if site:
                    result = subprocess.check_output(["php", here / "statamic/test.php", step],
                                                     cwd=site, env=env, text=True)
                    print(result, end='', flush=True)
                    if f"Statamic {step} passed" not in result:
                        raise RuntimeError("Statamic test failed")
                if "--statamic-only" not in sys.argv:
                    flags = ["--experimental-ffi"] if mode == "embedded" else []
                    subprocess.run(["node", *flags, "test.mjs", step], cwd=here / "payload", env=env, check=True)
