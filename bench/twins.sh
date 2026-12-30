#!/bin/bash
# twins.sh [rounds]: the engine in TypeScript and the same one in Rust and in Blood take turns, on files with the same bytes, called
# directly without the C interface. PERRY is the compiler, DATA a folder on a real disk; without BLOOD that engine is left out.
set -eu
cd "$(dirname "$0")/.."; E=$PWD; : "${PERRY:?}" "${DATA:?}"; mkdir -p out
cpu=x86-64-v3; [ "$(uname)" = Darwin ] && cpu=apple-m1
export RUSTFLAGS=-Ctarget-cpu=$cpu; who="ts rs"; [ -n "${BLOOD:-}" ] && who="ts rs bl"
R=${1:-5}; D=$DATA/twins; O=out/twins-bench; rm -rf "${D:?}" "${O:?}"; mkdir -p "$D" "$O"
bench/nosync.sh out/nosync
"$PERRY" compile bench/store.ts -o out/store > out/store.log 2>&1 & p=$!
(cd out/nosync && "$PERRY" compile bench/store.ts -o store > store.log 2>&1) & q=$!
for d in rust out/nosync/rust; do (cd $d && cargo build --release 2>&1 | grep -E "^error" -A6 || true); done
if [ -n "${BLOOD:-}" ]; then blood/build.sh blood "$E/out/blood" > out/blood.log; blood/build.sh out/nosync/blood "$E/out/nosync/tool" > out/nosync/blood.log; fi
wait $p; wait $q
ts() { out/store "$@"; }; rs() { rust/target/release/store_tool "$@"; }
tn() { out/nosync/store "$@"; }; rn() { out/nosync/rust/target/release/store_tool "$@"; }
bl() { out/blood "$@"; }; bn() { out/nosync/tool "$@"; }
rest() { [ "${REST:-15}" = 0 ] && return; sync; sleep "${REST:-15}"; } # a disk goes on working after a run that wrote much, and the next one would pay for it; 0 for files in memory
uptime
for s in $who; do rest; mkdir "$D/$s"; $s fill "$D/$s" 1000000 4096 16384 | sed "s/^/$s /"; done
for s in $who; do cmp "$D/ts/pages" "$D/$s/pages"; done; echo "same pages"
for r in $(seq "$R"); do
  for s in $who; do
    $s read "$D/$s" 1000000 300000 16384 >> "$O/$s.read256"
    $s read "$D/$s" 1000000 100000 2048 >> "$O/$s.read32"
  done
done
at=1000000
for r in $(seq "$R"); do
  for s in $who; do
    n=${s:0:1}n; rest
    $s more "$D/$s" $at 250 1 16384 >> "$O/$s.sync1"
    $s more "$D/$s" $((at + 250)) 16000 64 16384 >> "$O/$s.sync64"
    $n more "$D/$s" $((at + 16250)) 40000 1 16384 >> "$O/$s.none1"
    $n more "$D/$s" $((at + 56250)) 200000 64 16384 >> "$O/$s.none64"
  done
  at=$((at + 256250))
done
for s in $who; do cmp "$D/ts/pages" "$D/$s/pages"; done; echo "same pages after the writes"
python3 - "$O" $who <<'P'
import sys,statistics as st
o=sys.argv[1]
def load(s,f):
    d={}
    for l in open(f"{o}/{s}.{f}"):
        w=l.split()
        for i in range(0,len(w),2): d.setdefault(w[i],[]).append(float(w[i+1]))
    return d
who=sys.argv[2:]; names={"ts":"TypeScript","rs":"Rust","bl":"Blood"}
print(f"{'median, ns':16}"+"".join(f"{names[w]:>12}" for w in who)+"".join(f"{'TS/'+names[w]:>10}" for w in who[1:]))
for f in ["read256","read32","sync1","sync64","none1","none64"]:
    d=[load(s,f) for s in who]
    for k in d[0]:
        m=[st.median(x[k]) for x in d]
        print(f"{f+' '+k:16}"+"".join(f"{x:12.1f}" for x in m)+"".join(f"{m[0]/x:10.3f}" for x in m[1:]))
P
rm -rf "${D:?}"; uptime
