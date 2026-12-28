#!/bin/bash
# app/mini.sh [groups] [revisions] [requests]: on the mini, the app on EmperorDB, compiled by Perry, and on SQLite in Node.js:
# the same data, the same requests, the same bytes in the answers; without and with the app's cache.
set -u
HOST=${MINI:?set MINI to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'cd ~/m7-perry/engine; G='"${1:-200}"' R='"${2:-3}"' N='"${3:-5000}"'; P=$HOME/m7-perry/bin-new-6; D=$HOME/m7-perry/data/app; mkdir -p out; rm -rf $D; mkdir -p $D
export PATH=~/nodebin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH TMPDIR=$HOME/m7-perry/tmp CLOCK="2026-12-28 12:00:00"
PERRY_RUNTIME_DIR=$P $P/perry compile app/emperor.ts -o out/app > out/app.log 2>&1 || { grep -iE "error|-->" -A6 out/app.log | head -40; exit 1; }
bad=0
for c in 0 1; do rm -rf $D; mkdir -p $D/e
  out/app load $D/e $G $R || exit 1; node app/sqlite.ts load $D/s.db $G $R || exit 1
  CACHE=$c out/app serve $D/e 4721 > $D/e.log 2>&1 & a=$!; CACHE=$c node app/sqlite.ts serve $D/s.db 4722 > $D/s.log 2>&1 & b=$!
  for i in $(seq 50); do grep -q ready $D/e.log && grep -q ready $D/s.log && break; sleep 0.1; done
  echo "== cache $c"; node app/compare.ts $G $N 4721 4722 || bad=1
  kill $a $b; wait $a; echo "EmperorDB app ended with $?"; wait $b; tail -5 $D/e.log $D/s.log | grep -v ready | cut -c1-300
done; ls -l out/app | awk "{print \$5 \" bytes\"}"; rm -rf $D; exit $bad'
