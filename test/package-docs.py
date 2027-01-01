"""Read the actual packed READMEs. Relative links must resolve inside the archive."""
import posixpath
import re
import sys
import tarfile
from pathlib import Path

archives = list(Path(sys.argv[1]).glob("*gz"))
assert any(p.suffix == ".tgz" for p in archives)
assert any(p.suffix == ".gz" for p in archives)
for archive in archives:
    with tarfile.open(archive, "r:gz") as tar:
        names = set(tar.getnames())
        readme, = [name for name in names if name.count("/") == 1 and name.endswith("/README.md")]
        md = tar.extractfile(readme).read().decode()
        assert "@VERSION@" not in md and "Development branch" not in md
        for href in re.findall(r"\]\(([^)]+)\)", md):
            if href.startswith(("https://", "#")):
                continue
            path = posixpath.join(posixpath.dirname(readme), href.split("#")[0])
            assert posixpath.normpath(path) in names, (archive, href)
        print("Verified", readme, "in", archive.name)
