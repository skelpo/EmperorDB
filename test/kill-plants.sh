#!/bin/bash
# kill-plants.sh <perry> <empty folder> [kill-tables | kill-catalog]: plants mistakes that a killed process can show, and expects kill.ts to notice each.
# A missing sync is not among them: the system keeps what a killed process wrote. test/crash.ts has those.
set -u
PERRY=$1; D=$2; CHILD=${3:-kill-child}; mkdir -p "$D"
plant() { # name file python-replace-from to
  local w="$D/$1"; test/slow.sh "$w"
  python3 - "$w/$2" "$3" "$4" <<'P' || { echo "$1: NOT PLANTED"; return; }
import sys
p,a,b=sys.argv[1:]; s=open(p).read(); assert s.count(a)==1, a; open(p,'w').write(s.replace(a,b))
P
  (cd "$w" && "$PERRY" compile "test/$CHILD.ts" -o child > log 2>&1) || { echo "$1: NOT COMPILED"; return; }
  if node test/kill.ts "$w/child" "$w/data" 400 2 > "$w/out" 2>&1; then echo "$1: MISSED"; else echo "$1: caught, $(grep -m1 FAILED "$w/out" | sed 's/.*seed/seed/')"; fi
}
told=b; work=test/kill-work.ts; [ "$CHILD" = kill-tables ] && { told=told; work=test/kill-rows.ts; }
[ "$CHILD" = kill-catalog ] && work=test/kill-changes.ts
if [ "$CHILD" = kill-catalog ]; then
  plant early $work "        status = commit(e)
" "        if (!tell(told, e.seq)) return -1
        status = commit(e)
" &
else
  plant early $work "      const status = commit(e)
      if (status !== OK) return status
      if (!tell($told, e.durable)) return -1" "      if (!tell($told, e.seq)) return -1
      const status = commit(e)
      if (status !== OK) return status" &
fi
plant skip src/store.ts "    e.seq++
    for (let c" "    if (recordEnd(b, end, have, e.seed) === 0 && b[(end + BLOCK - 1) & -BLOCK] !== 1) break
    e.seq++
    for (let c" &
wait
plant nolog src/store.ts "  if (e.groupEnd === 0) return OK
" "  if (e.groupEnd === 0) return OK
  if ((e.seq & 63n) === 0n) { e.groupEnd = 0; e.durable = e.seq; return OK }
" &
plant nojournal src/store.ts "  if (e.status === OK) e.status = applyJournal(e)
" "" &
wait
plant apart src/store.ts "  if (from === first) e.seq++
" "  if (from === first) e.seq++
  if (from > first + 200) { finishRecord(e.group!, e.groupEnd, from, e.seed, e.groupEnd === 0 ? FIRST_OF_GROUP : 0, e.seq, e.time); const s = e.groupEnd; e.groupEnd = from; e.inside = false; commit(e); e.inside = true; e.seq++; e.changeEnd = e.groupEnd + RECORD_HEADER; return changeInside(e, t, op, k, kn, v, vn) }
" &
plant nochecksum src/record.ts "r32(b, at + 12) !== recordCrc(b, at, end, seed)" "false" &
if [ "$CHILD" = kill-catalog ]; then
  wait
  plant resume src/catalog.ts "t.from![i] = cell === 0 ? LOWEST : idAt(e.mem!, cell + 9)" "t.from![i] = LOWEST" &
  plant progress src/catalog.ts "    keyI64(v, 0, id)
" "    keyI64(v, 0, id + 1n)
" &
fi
plant nothing src/record.ts "r32(b, at + 12) !== recordCrc(b, at, end, seed)" "r32(b, at + 12) !== recordCrc(b, at, end, seed) " & # must be MISSED
wait
rm -rf "$D"
