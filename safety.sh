#!/bin/bash
# safety.sh: on the mini, after ./mini.sh. 10,000 real kills (about 11 GB written) and over 10,000 power failures, in parts side by side.
set -u
export PATH=~/nodebin:$PATH
D=~/m7-perry/data; t=$SECONDS
node test/kill.ts out/kill-child "$D/kill" 5000 4 > out/s1 2>&1 & p1=$!
node test/kill.ts out/kill-slow "$D/slow" 5000 4 > out/s2 2>&1 & p2=$!
(cd out/sim && ../crash 1000 420) > out/s3 2>&1 & p3=$!
(cd out/sim && ../crash 2000 420) > out/s4 2>&1 & p4=$!
for p in $p1 $p2 $p3 $p4; do wait $p || echo "part $p FAILED"; done
cat out/s1 out/s2 out/s3 out/s4; echo "$((SECONDS - t)) s"
