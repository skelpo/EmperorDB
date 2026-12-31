#!/bin/bash
# slow.sh <folder>: a copy of the sources whose disk writes 4 KB at a time with a pause after each,
# so that a kill also hits the middle of a write and the time between two writes.
set -eu; . "$(dirname "$0")/../lib/system.sh"
rm -rf "$1"; mkdir -p "$1"; cp -R src test package.json "$1/"; link_to "$PWD/node_modules" "$1/node_modules"
"$py" - "$1/src/disk.ts" <<'P'
import sys
p=sys.argv[1]; s=open(p,encoding="utf-8",newline="").read()
def change(a,b):
    global s
    assert s.count(a)==1, a
    s=s.replace(a,b)
change("declare function lseek","declare function usleep(us: u32): i32\ndeclare function lseek")
change("    const put = pwrite(fd, b.subarray(from + done), BigInt(n - done), at + BigInt(done))","    const part: u32 = n - done < 4096 ? n - done : 4096\n    const put = pwrite(fd, b.subarray(from + done), BigInt(part), at + BigInt(done))\n    usleep(100)")
change("    if (WriteFile(BigInt(fd), b.subarray(from + done), n - done, null, place) === 0) break","    const part: u32 = n - done < 4096 ? n - done : 4096\n    if (WriteFile(BigInt(fd), b.subarray(from + done), part, null, place) === 0) break\n    pause()")
# Sleep of Windows takes a millisecond or more; its clock counts 10 million times a second.
change("function writeWide","declare function QueryPerformanceCounter(n: BigInt64Array): i32\nfunction pause(): void {\n  using t = alloc(i64, 1)\n  QueryPerformanceCounter(t)\n  const end = t[0] + 1000n\n  while (t[0] < end) QueryPerformanceCounter(t)\n}\nfunction writeWide")
open(p,'w',encoding='utf-8',newline='').write(s)
P
