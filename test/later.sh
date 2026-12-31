#!/bin/bash
# later.sh <folder>: a copy of the sources in which a group of changes gets to its place in the log only with the sync. A kill then
# loses what a power failure would lose, and so finds an answer that came before the sync. The size that a log had stands with it.
set -eu
rm -rf "$1"; mkdir -p "$1"; cp -R src lib server js test package.json "$1/"; ln -s "$PWD/node_modules" "$1/node_modules"
python3 - "$1" <<'P'
import sys
def change(p,a,b):
    s=open(p).read(); assert s.count(a)==1, a; open(p,'w').write(s.replace(a,b))
d=sys.argv[1]+"/src/"
change(d+"store.ts","  if (!diskWrite(logOf(e, e.generation), e.group!, 0, size, BigInt(e.logEnd)))","  if (!diskLater(logOf(e, e.generation), e.group!, size, BigInt(e.logEnd)))")
change(d+"store.ts",'} from "./disk.ts"',', diskLater } from "./disk.ts"')
change(d+"disk.ts",'import { alloc, free, i32, ','import { r64, w64 } from "./bytes.ts"\nimport { alloc, free, i32, ')
change(d+"disk.ts","export function diskSize(fd: i32): i64 { return IS_WINDOWS ? sizeWide(fd) : lseek(fd, 0n, 2) }","export function diskSize(fd: i32): i64 {\n  const n: i64 = IS_WINDOWS ? sizeWide(fd) : lseek(fd, 0n, 2)\n  return n < NOTE ? n : diskRealSize(fd)\n}\nfunction diskRealSize(fd: i32): i64 {\n  using b = alloc(u8, 24)\n  return diskRead(fd, b, 0, 24, NOTE) === 24 ? BigInt.asIntN(64, r64(b, 16)) : 0n\n}")
change(d+"disk.ts","export function diskSync(","""// The bytes wait 1 GB behind the log, and where they belong at 2 GB.
const ASIDE: i64 = 1073741824n, NOTE: i64 = 2147483648n
export function diskLater(fd: i32, b: Uint8Array, n: u32, at: i64): boolean {
  using note = alloc(u8, 24)
  const size: i64 = diskSize(fd)
  w64(note, 16, BigInt.asUintN(64, size))
  w64(note, 0, BigInt.asUintN(64, at))
  w64(note, 8, 0n)
  if (!diskWrite(fd, note, 0, 24, NOTE)) return false // the size first: the file is about to grow
  w64(note, 8, BigInt(n))
  return diskWrite(fd, b, 0, n, ASIDE) && diskWrite(fd, note, 0, 24, NOTE)
}
function bringLater(fd: i32): boolean {
  using note = alloc(u8, 16)
  if (diskRead(fd, note, 0, 16, NOTE) !== 16) return true
  const n: u32 = Number(r64(note, 8))
  if (n === 0) return true
  using b = alloc(u8, n)
  if (diskRead(fd, b, 0, n, ASIDE) !== Number(n) || !diskWrite(fd, b, 0, n, BigInt.asIntN(64, r64(note, 0)))) return false
  note.fill(0)
  return diskWrite(fd, note, 0, 16, NOTE)
}
export function diskSync(fd: i32): boolean { return bringLater(fd) && diskSyncNow(fd) }
function diskSyncNow(""")
P
