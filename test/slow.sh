#!/bin/bash
# slow.sh <folder>: a copy of the sources whose disk writes 4 KB at a time with a pause after each,
# so that a kill also hits the middle of a write and the time between two writes.
set -eu
rm -rf "$1"; mkdir -p "$1"; cp -R src test package.json "$1/"; ln -s "$PWD/node_modules" "$1/node_modules"
python3 - "$1/src/disk.ts" <<'P'
import sys
p=sys.argv[1]; s=open(p).read()
def change(a,b):
    global s
    assert s.count(a)==1, a
    s=s.replace(a,b)
change("declare function lseek","declare function usleep(us: u32): i32\ndeclare function lseek")
change("    const put = pwrite(fd, b.subarray(from + done), BigInt(n - done), at + BigInt(done))","    const part: u32 = n - done < 4096 ? n - done : 4096\n    const put = pwrite(fd, b.subarray(from + done), BigInt(part), at + BigInt(done))\n    usleep(100)")
open(p,'w').write(s)
P
