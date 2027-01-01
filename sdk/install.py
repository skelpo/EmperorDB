"""Install the verified native release locally. No package manager or root access."""
import argparse
import hashlib
import io
from pathlib import Path
import platform
import shlex
import shutil
import subprocess
import tarfile
import tempfile

VERSION = "0.3.0"
RELEASE = f"https://github.com/skelpo/EmperorDB/releases/download/v{VERSION}"
TARGETS = {
    ("Darwin", "arm64"): ("darwin-arm64", "dylib", "41a9767213a0cafa89bc91bb8e0e7e98144439e7af260886f9fc644274faa7c2"),
    ("Linux", "x86_64"): ("linux-x64", "so", "87c4aa0fc9d5b0fabaa66ad29a46cb057700b7691088ed57fe5c616c2033cef2"),
}


def install(root, archive=None):
    target = TARGETS.get((platform.system(), platform.machine()))
    if target is None:
        raise SystemExit("Native releases support macOS ARM64 and Linux x86-64 only.")
    system, suffix, digest = target
    name = f"emperordb-{VERSION}-{system}"
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    lib = root / name
    shared = lib / f"libemperordb.{suffix}"
    cache = root / (name + ".tar.gz")
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        tmp = Path(tmp)
        source = archive or cache
        if not archive and not cache.exists():
            source = tmp / cache.name
            subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", str(source),
                            f"{RELEASE}/{cache.name}"], check=True)
        data = source.read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise SystemExit(f"SHA-256 mismatch for {source}. No files installed.")
        # Read exactly the bytes verified above. Only regular files are installed.
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
            for filename in ("emperordb.h", "libemperordb.a", shared.name, "LICENSE", "README.md"):
                entry = tar.getmember(f"{name}/{filename}")
                if not entry.isfile():
                    raise SystemExit(f"Invalid release entry {filename}")
                dest = tmp / name / filename
                dest.parent.mkdir(exist_ok=True)
                with tar.extractfile(entry) as src, dest.open("wb") as out:
                    shutil.copyfileobj(src, out)
                if lib.exists() and (lib / filename).read_bytes() != dest.read_bytes():
                    raise SystemExit(f"Existing library differs in {filename}. Use a fresh --prefix.")
        if not lib.exists():
            (tmp / name).rename(lib)
        if not cache.exists():
            (tmp / "verified").write_bytes(data)
            (tmp / "verified").replace(cache)
        env = tmp / "env.sh"
        env.write_text(f"export LIB={shlex.quote(str(lib))}\n"
                       'export EMPERORDB_LIB_DIR="$LIB"\n'
                       f'export EMPERORDB="$LIB/{shared.name}"\n')
        env.replace(root / "env.sh")
    print(f"Verified {name}. Activate in your shell with")
    print(". " + shlex.quote(str(root / "env.sh")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prefix", type=Path, default=Path("out/native"), help="installation directory")
    parser.add_argument("--archive", type=Path, help="use a downloaded release archive offline")
    args = parser.parse_args()
    install(args.prefix, args.archive)
