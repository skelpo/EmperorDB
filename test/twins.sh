#!/bin/bash
# twins.sh <TypeScript program> <Rust program> <empty folder>: both make the same files, and each goes on with the files of the other.
set -eu
T=$1; R=$2; D=$3; mkdir -p "$D"
same() { for f in pages journal log-0 log-1; do cmp "$1/$f" "$2/$f"; done; }
run() { # what both programs say must be the same, and neither may fail
  local x y
  x=$($1 mixed "$2" 3000 "$5" "$6" "$7") || { echo "seed $5: the first program failed"; exit 1; }
  y=$($3 mixed "$4" 3000 "$5" "$6" "$7") || { echo "seed $5: the second program failed"; exit 1; }
  [ -n "$x" ] && [ "$x" = "$y" ] || { echo "seed $5: $x / $y"; exit 1; }
}
one() { # seed frames log-blocks
  local a="$D/t$1" b="$D/r$1"; rm -rf "$a" "$b"; mkdir "$a" "$b"
  run "$T" "$a" "$R" "$b" "$1" "$2" "$3"; same "$a" "$b"
  # Swapped: Rust goes on with TypeScript's files and the other way round.
  run "$R" "$a" "$T" "$b" "$(($1 + 50))" "$2" "$3"; same "$a" "$b"
  rm -rf "$a" "$b"; echo "seed $1: same files, twice"
}
one 1 60 300 & p1=$!; one 2 200 40 & p2=$!; one 3 58 1000 & p3=$!; one 4 400 2000 & p4=$!
bad=0; for p in $p1 $p2 $p3 $p4; do wait $p || bad=1; done
exit $bad
