#!/bin/bash
# others.sh <library folder> <LMDB source> <SQLite source> <empty folder> [rounds]: EmperorDB through its C interface, LMDB and
# SQLite take turns: keys and values (others.c), then a table with two indexes (tables.c). Prints the medians in nanoseconds.
# LMDB is libraries/liblmdb of its source, SQLite the amalgamation. On macOS LMDB gets F_FULLFSYNC, as the other two have it:
# without that its commits would not wait for the disk.
set -eu
lib=$(cd "$1" && pwd); L=$(cd "$2" && pwd); S=$(cd "$3" && pwd); R=${5:-3}; mkdir -p "$4"; W=$(cd "$4" && pwd); cd "$(dirname "$0")"; D=$W
mkdir -p "$D/build"; B=$D/build
if [ "$(uname)" = Darwin ]; then
  cpu=-mcpu=apple-m1
  sed -E 's/^(# *define[[:space:]]+MDB_FDATASYNC)[[:space:]]+fsync$/\1(fd) (fcntl(fd, F_FULLFSYNC, 0) == -1)/' "$L/mdb.c" > "$B/mdb.c"
  [ "$(grep -c 'F_FULLFSYNC' "$B/mdb.c")" -ge 1 ] || { echo "the sync of LMDB was not changed"; exit 1; }
else cpu=-march=x86-64-v3; cp "$L/mdb.c" "$B/mdb.c"; fi
cc -O2 $cpu -I"$L" -c "$B/mdb.c" -o "$B/mdb.o" & cc -O2 $cpu -I"$L" -c "$L/midl.c" -o "$B/midl.o" &
cc -O2 $cpu -DSQLITE_THREADSAFE=0 -c "$S/sqlite3.c" -o "$B/sqlite3.o" & wait
cc -O2 $cpu -I"$L" -I"$S" others.c "$B/mdb.o" "$B/midl.o" "$B/sqlite3.o" "$lib/libemperordb.a" -lm -lpthread -ldl -o "$B/others"
cc -O2 $cpu -I"$S" tables.c "$B/sqlite3.o" "$lib/libemperordb.a" -lm -lpthread -ldl -o "$B/tables"
rest() { [ "${REST:-15}" = 0 ] && return; sync; sleep "${REST:-15}"; } # a disk goes on working after a run that wrote much, and the next one would pay for it; 0 for files in memory
cc -O2 peak.c -o "$B/peak"
turn() { rm -rf "${D:?}/db"; mkdir "$D/db"; rest; "$B/peak" "$D/peak" "$B/$1" "$2" "$D/db" >> "$D/$1-$2.txt"; echo "peak_mb $(cat "$D/peak")" >> "$D/$1-$2.txt"; rm "$D/peak"; rm -rf "${D:?}/db"; }
rm -f "$D"/*.txt; uptime
for r in $(seq "$R"); do for w in emperor lmdb sqlite; do turn others $w; done; for w in emperor sqlite; do turn tables $w; done; done
uptime
python3 - "$D" <<'P'
import sys, statistics as st, os
def load(f):
    d = {}
    for l in open(os.path.join(sys.argv[1], f)):
        k, v = l.split(); d.setdefault(k, []).append(float(v))
    return d
for name, who in (("others", ("emperor", "lmdb", "sqlite")), ("tables", ("emperor", "sqlite"))):
    d = [load(f"{name}-{w}.txt") for w in who]
    print(f"{name:14}" + "".join(f"{w:>14}" for w in who))
    for k in d[0]:
        if k == "sum":
            print("same rows" if len({v for x in d for v in x[k]}) == 1 else "DIFFERENT ROWS"); continue
        print(f"{k:14}" + "".join(f"{st.median(x[k]):14.1f}" for x in d))
P
rm -rf "$B"
