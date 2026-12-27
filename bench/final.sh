#!/bin/bash
# final.sh [rounds]: on the mini, after ./mini.sh. The three engines take turns, on files with the same bytes.
set -eu
export PATH=~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin-new-2 TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1 BLOOD=$HOME/m7-perry/blood/blood BLOOD_HOME_DIR=$HOME/m7-perry/blood-home
R=${1:-5}; D=~/m7-perry/data/bench; O=out/final; rm -rf "$D" "$O"; mkdir -p "$D" "$O"
bench/nosync.sh out/nosync
(cd out/nosync && ~/m7-perry/bin-new-2/perry compile bench/store.ts -o store > store.log 2>&1) & p=$!
(cd out/nosync/rust && cargo build --release 2>&1 | grep -E "^error" -A6 || true) & q=$!
blood/build.sh out/nosync/blood "$PWD/out/nosync/tool" > out/nosync/blood.log & b=$!
wait $p; wait $q; wait $b
ts() { out/store "$@"; }; rs() { rust/target/release/store_tool "$@"; }
tn() { out/nosync/store "$@"; }; rn() { out/nosync/rust/target/release/store_tool "$@"; }
bl() { out/blood "$@"; }; bn() { out/nosync/tool "$@"; }
uptime
for s in ts rs bl; do mkdir "$D/$s"; $s fill "$D/$s" 1000000 4096 16384 | sed "s/^/$s /"; done
cmp "$D/ts/pages" "$D/rs/pages" && cmp "$D/ts/pages" "$D/bl/pages" && echo "same pages"
for r in $(seq "$R"); do
  for s in ts rs bl; do
    $s read "$D/$s" 1000000 300000 16384 >> "$O/$s.read256"
    $s read "$D/$s" 1000000 100000 2048 >> "$O/$s.read32"
  done
done
at=1000000
for r in $(seq "$R"); do
  for s in ts rs bl; do
    n=${s:0:1}n
    $s more "$D/$s" $at 250 1 16384 >> "$O/$s.sync1"
    $s more "$D/$s" $((at + 250)) 16000 64 16384 >> "$O/$s.sync64"
    $n more "$D/$s" $((at + 16250)) 40000 1 16384 >> "$O/$s.none1"
    $n more "$D/$s" $((at + 56250)) 200000 64 16384 >> "$O/$s.none64"
  done
  at=$((at + 256250))
done
cmp "$D/ts/pages" "$D/rs/pages" && cmp "$D/ts/pages" "$D/bl/pages" && echo "same pages after the writes"
python3 - "$O" <<'P'
import sys,statistics as st
o=sys.argv[1]
def load(s,f):
    d={}
    for l in open(f"{o}/{s}.{f}"):
        w=l.split()
        for i in range(0,len(w),2): d.setdefault(w[i],[]).append(float(w[i+1]))
    return d
print(f"{'median, ns':16}{'TS':>11}{'Rust':>11}{'Blood':>11}{'TS/Rust':>9}{'TS/Blood':>9}   lowest TS, Rust, Blood")
for f in ["read256","read32","sync1","sync64","none1","none64"]:
    d=[load(s,f) for s in ("ts","rs","bl")]
    for k in d[0]:
        m=[st.median(x[k]) for x in d]
        print(f"{f+' '+k:16}{m[0]:11.1f}{m[1]:11.1f}{m[2]:11.1f}{m[0]/m[1]:9.3f}{m[0]/m[2]:9.3f}   "+", ".join(f"{min(x[k]):.1f}" for x in d))
P
rm -rf "$D"; uptime
