#!/bin/bash
# app/lean/same.sh [groups] [revisions] [requests]: the lean server against the app over node:http and the one in Rust:
# the same data, the same requests, the same bytes. The second lean server answers everything in regular code. After ../same.sh. PERRY is the compiler, DATA a folder.
set -u
cd "$(dirname "$0")/../.."; : "${PERRY:?}" "${DATA:?}"; G=${1:-60} R=${2:-2} N=${3:-1500}
D=$DATA/lean$$; mkdir -p out $D/fresh; export CLOCK="2026-12-28 12:00:00"
trap 'rm -rf "${D:?}"' EXIT
"$PERRY" compile app/lean/main.ts -o out/lean > out/lean.log 2>&1 & a=$!; "$PERRY" compile app/emperor.ts -o out/app > out/app.log 2>&1 & b=$!
wait $b || { grep -iE "error|-->" -A6 out/app.log | head -30; exit 1; }; wait $a || { grep -iE "error|-->" -A6 out/lean.log | head -40; exit 1; }
out/app load $D/fresh $G $R || exit 1; for x in a b c d; do cp -R $D/fresh $D/$x; done
out/app serve $D/a 4731 > $D/a.log 2>&1 & p1=$!; out/lean serve $D/b 4732 > $D/b.log 2>&1 & p2=$!; SLOW=1 out/lean serve $D/c 4733 > $D/c.log 2>&1 & p3=$!; rust-app/target/release/app serve $D/d 4734 > $D/d.log 2>&1 & p4=$!
for i in $(seq 100); do [ "$(cat $D/?.log | grep -c ready)" = 4 ] && break; sleep 0.05; done
node app/compare.ts $G $N 4731 4732 4733 4734; bad=$?
kill $p1 $p2 $p3 $p4; for p in $p1 $p2 $p3 $p4; do wait $p; x=$?; [ $x = 0 ] || { echo "a server ended with $x"; bad=1; }; done
grep -v ready $D/?.log | head -10 | cut -c1-300
for x in a b c d; do rust-app/target/release/app serve $D/$x 4735 > /dev/null 2>&1 & p=$!; sleep 0.4; kill $p; wait $p; out/emperor check $D/$x | sed 's/.*lean[0-9]*./check /'; done
ls -l out/lean | awk '{print $5 " bytes"}'; exit $bad
