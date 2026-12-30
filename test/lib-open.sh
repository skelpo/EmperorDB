#!/bin/bash
# lib-open.sh <program of examples/c> <folder>: many programs that start at once in a new folder. One of them makes the database,
# the others find it in use or work on it afterwards; none may damage it or see half of it.
set -u
p=$1 d=$2 bad=0 done=0; mkdir -p "$d"
for round in $(seq 12); do
  rm -rf "${d:?}/r"
  for i in 1 2 3 4 5 6; do ( "$p" "$d/r" > "$d/o$i" 2>&1; echo $? >> "$d/o$i" ) & done; wait
  for i in 1 2 3 4 5 6; do
    if grep -q "2 posts left" "$d/o$i"; then done=$((done + 1)); elif ! grep -qE "open: status 9|insert: status 7" "$d/o$i"; then bad=1; echo "round $round:"; cat "$d/o$i"; fi
  done
done
echo "lib-open: 12 rounds, $done programs made a new database, bad $bad"
[ $bad = 0 ] && [ $done = 12 ]
