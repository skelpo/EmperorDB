#!/bin/bash
# nosync.sh <folder>: a copy of all engines in which a sync does nothing, to time everything else of a write.
set -eu
rm -rf "$1"; mkdir -p "$1/rust"; cp -R src bench blood package.json "$1/"; ln -s "$PWD/node_modules" "$1/node_modules"
cp -R rust/src rust/Cargo.toml rust/Cargo.lock "$1/rust/"
python3 - "$1" <<'P'
import sys
for f,a,b in [("src/disk.ts","return __platform__ === 0 ? fcntl(fd, F_FULLFSYNC, 0) !== -1 : fdatasync(fd) === 0","return fd >= 0"),("rust/src/disk.rs","{ fcntl(fd, 51, 0 as c_int) != -1 }","{ fd >= 0 }"),("blood/disk.blood","if std.os.target_os() == 1u8 { C.fcntl(fd, 51) != -1 } else { C.fdatasync(fd) != -1 }","fd >= 0")]:
    p=sys.argv[1]+"/"+f; s=open(p).read(); assert s.count(a)==1, a; open(p,"w").write(s.replace(a,b))
P
