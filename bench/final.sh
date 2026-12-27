#!/bin/bash
# final.sh [rounds]: on the mini, after ./mini.sh. Both engines take turns, on files with the same bytes.
set -eu
export PATH=~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin-new TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1
R=${1:-5}; D=~/m7-perry/data/bench; O=out/final; rm -rf "$D" "$O"; mkdir -p "$D" "$O"
bench/nosync.sh out/nosync
(cd out/nosync && ~/m7-perry/bin-new/perry compile bench/store.ts -o store > store.log 2>&1) & p=$!
(cd out/nosync/rust && cargo build --release 2>&1 | grep -E "^error" -A6 || true) & q=$!
wait $p; wait $q
ts() { out/store "$@"; }; rs() { rust/target/release/store_tool "$@"; }
tn() { out/nosync/store "$@"; }; rn() { out/nosync/rust/target/release/store_tool "$@"; }
uptime
for s in ts rs; do mkdir "$D/$s"; $s fill "$D/$s" 1000000 4096 16384 | sed "s/^/$s /"; done
cmp "$D/ts/pages" "$D/rs/pages" && echo "same pages"
for r in $(seq "$R"); do
  for s in ts rs; do
    $s read "$D/$s" 1000000 300000 16384 >> "$O/$s.read256"
    $s read "$D/$s" 1000000 100000 2048 >> "$O/$s.read32"
  done
done
at=1000000
for r in $(seq "$R"); do
  for s in ts rs; do
    n=${s:0:1}n
    $s more "$D/$s" $at 250 1 16384 >> "$O/$s.sync1"
    $s more "$D/$s" $((at + 250)) 16000 64 16384 >> "$O/$s.sync64"
    $n more "$D/$s" $((at + 16250)) 40000 1 16384 >> "$O/$s.none1"
    $n more "$D/$s" $((at + 56250)) 200000 64 16384 >> "$O/$s.none64"
  done
  at=$((at + 256250))
done
cmp "$D/ts/pages" "$D/rs/pages" && echo "same pages after the writes"
python3 - "$O" <<'P'
import sys,statistics as st
o=sys.argv[1]
def load(s,f):
    d={}
    for l in open(f"{o}/{s}.{f}"):
        w=l.split()
        for i in range(0,len(w),2): d.setdefault(w[i],[]).append(float(w[i+1]))
    return d
print(f"{'':16}{'TS median':>12}{'Rust median':>12}{'ratio':>7}   lowest TS, Rust (ns)")
for f in ["read256","read32","sync1","sync64","none1","none64"]:
    a,b=load("ts",f),load("rs",f)
    for k in a: print(f"{f+' '+k:16}{st.median(a[k]):12.1f}{st.median(b[k]):12.1f}{st.median(a[k])/st.median(b[k]):7.3f}   {min(a[k]):.1f}, {min(b[k]):.1f}")
P
rm -rf "$D"; uptime
