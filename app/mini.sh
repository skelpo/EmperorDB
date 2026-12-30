#!/bin/bash
# app/mini.sh [groups] [revisions] [requests]: on the mini, the app on EmperorDB, compiled by Perry, on SQLite in Node.js, and in Rust:
# the same data, the same requests, the same bytes in the answers; without and with the app's cache, which the Rust one does not have.
set -u
HOST=${MINI:?set MINI to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" "G=${1:-200} R=${2:-3} N=${3:-5000} bash -s" <<'E'
cd ~/m7-perry/engine; P=$HOME/m7-perry/bin-main; D=$HOME/m7-perry/data/app$$; mkdir -p out; rm -rf "${D:?}"; mkdir -p $D
export PATH=~/nodebin:~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH TMPDIR=$HOME/m7-perry/tmp CLOCK="2026-12-28 12:00:00"
PERRY_RUNTIME_DIR=$P $P/perry compile app/emperor.ts -o out/app > out/app.log 2>&1 & a=$!
(cd rust-app && RUSTFLAGS=-Ctarget-cpu=apple-m1 cargo build --release > ../out/rust-app.log 2>&1) || { grep -A6 "^error" out/rust-app.log | head -40; exit 1; }
wait $a || { grep -iE "error|-->" -A6 out/app.log | head -40; exit 1; }
mkdir -p $D/fresh; out/app load $D/fresh $G $R || exit 1; node app/sqlite.ts load $D/fresh.db $G $R || exit 1
bad=0
for c in 0 1; do (
  p=$((4721 + 3 * c)); for x in e r; do cp -R $D/fresh $D/$x$c; done; cp $D/fresh.db $D/s$c.db
  CACHE=$c out/app serve $D/e$c $p > $D/e$c.log 2>&1 & a=$!; CACHE=$c node app/sqlite.ts serve $D/s$c.db $((p+1)) > $D/s$c.log 2>&1 & b=$!
  ports="$p $((p+1))"; r=; [ $c = 0 ] && { rust-app/target/release/app serve $D/r$c $((p+2)) > $D/r$c.log 2>&1 & r=$!; ports="$ports $((p+2))"; }
  for i in $(seq 100); do grep -q ready $D/e$c.log && grep -q ready $D/s$c.log && { [ -z "$r" ] || grep -q ready $D/r$c.log; } && break; sleep 0.1; done
  bad=0; node app/compare.ts $G $N $ports > $D/said$c 2>&1 || bad=1
  kill $a $b $r; wait $a; ea=$?; er=0; [ -n "$r" ] && { wait $r; er=$?; }; wait $b
  echo "== cache $c: EmperorDB app ended with $ea, Rust with $er"; cat $D/said$c; tail -5 $D/e$c.log $D/s$c.log $D/r$c.log 2>/dev/null | grep -vE "ready|^$|==>" | cut -c1-300; [ $bad = 0 ] && [ $ea = 0 ] && [ $er = 0 ]
) & w[$c]=$!; done
wait ${w[0]} || bad=1; wait ${w[1]} || bad=1
ls -l out/app rust-app/target/release/app | awk "{print \$9, \$5 \" bytes\"}"; rm -rf "${D:?}"; exit $bad
E
