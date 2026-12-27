#!/bin/bash
# twins.sh <TypeScript program> <Rust program> <empty folder>: both make the same files, and each goes on with the files of the other.
set -eu
T=$1; R=$2; D=$3; mkdir -p "$D"
same() { for f in pages journal log-0 log-1; do cmp "$1/$f" "$2/$f"; done; }
one() { # seed frames log-blocks
  local a="$D/t$1" b="$D/r$1"; rm -rf "$a" "$b"; mkdir "$a" "$b"
  [ "$($T mixed "$a" 3000 "$1" "$2" "$3")" = "$($R mixed "$b" 3000 "$1" "$2" "$3")" ] && same "$a" "$b"
  # Swapped: Rust goes on with TypeScript's files and the other way round.
  [ "$($R mixed "$a" 3000 "$(($1 + 50))" "$2" "$3")" = "$($T mixed "$b" 3000 "$(($1 + 50))" "$2" "$3")" ] && same "$a" "$b"
  rm -rf "$a" "$b"; echo "seed $1: same files, twice"
}
one 1 60 300 & p1=$!; one 2 200 40 & p2=$!; one 3 45 1000 & p3=$!; one 4 400 2000 & p4=$!
wait $p1; wait $p2; wait $p3; wait $p4
