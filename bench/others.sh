#!/bin/bash
# others.sh <folder with the source of LMDB> <folder with the amalgamation of SQLite>: on the mini.
set -eu
D=~/m7-perry/data/others; rm -rf "$D"; mkdir -p "$D/lmdb" "$D/sqlite" "$D/src" out
sed -E 's/^(# *define[[:space:]]+MDB_FDATASYNC)[[:space:]]+fsync$/\1(fd) (fcntl(fd, F_FULLFSYNC, 0) == -1)/' "$1/mdb.c" > "$D/src/mdb.c"
[ "$(grep -c 'F_FULLFSYNC' "$D/src/mdb.c")" -ge 1 ] || { echo "the sync of LMDB was not changed"; exit 1; }
clang -O2 -mcpu=apple-m1 -I"$1" -c "$D/src/mdb.c" -o "$D/src/mdb.o" & clang -O2 -mcpu=apple-m1 -I"$1" -c "$1/midl.c" -o "$D/src/midl.o" &
clang -O2 -mcpu=apple-m1 -DSQLITE_THREADSAFE=0 -c "$2/sqlite3.c" -o "$D/src/sqlite3.o" & clang -O2 -mcpu=apple-m1 -I"$1" -I"$2" -c bench/others.c -o "$D/src/others.o" &
wait
clang "$D"/src/*.o -o out/others
for w in lmdb sqlite; do echo "== $w"; out/others $w "$D/$w"; done
rm -rf "$D"
