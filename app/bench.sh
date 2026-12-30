#!/bin/bash
# bench.sh [groups] [revisions] [seconds] [rounds] [who ...]: the whole app under load on each database, in turns: 32 connections that
# only read, then with 5 % saves, then with 50 % saves. Every round starts from fresh copies of the same data, in another order. Who: lean and emperor (EmperorDB in TypeScript, with a small HTTP server and with node:http),
# rust (the twin of the engine and the app), sqlite, mysql, postgres (in Node.js; for the last two see servers.sh and DB).
# MODES chooses some of the three (read mixed editor). Needs PERRY, the compiler, and DATA, a folder on a real disk. A confirmed save is on the disk for each of them.
set -u
cd "$(dirname "$0")/.."; : "${PERRY:?}" "${DATA:?}"; G=${1:-1000} R=${2:-2} S=${3:-10} N=${4:-3}; shift $(($# < 4 ? $# : 4))
who=${*:-lean emperor rust sqlite}; D=$DATA/app-bench; port=4721; export MEMORY=${MEMORY:-256}; cpu=x86-64-v3; [ "$(uname)" = Darwin ] && cpu=apple-m1
rm -rf "${D:?}"; mkdir -p "$D" out; trap 'for w in mysql postgres; do has $w && app/servers.sh stop $w; done; rm -rf "${D:?}"' EXIT
has() { case " $who " in *" $1 "*) return 0;; esac; return 1; }
"$PERRY" compile app/emperor.ts -o out/app > out/app.log 2>&1 & "$PERRY" compile app/lean/main.ts -o out/lean > out/lean.log 2>&1 &
has rust && { (cd rust-app && RUSTFLAGS=-Ctarget-cpu=$cpu cargo build --release > ../out/rust-app.log 2>&1) || exit 1; }
wait; cc -O2 -D_GNU_SOURCE app/load.c -o out/load -pthread || exit 1
MODES=${MODES:-read mixed editor}; for m in $MODES; do node app/requests.ts "$G" $m $([ $m = editor ] && echo 8000 || echo 40000) "$D/$m" || exit 1; done
out/app load "$D/fresh" "$G" "$R" 2> /dev/null || { mkdir -p "$D/fresh"; out/app load "$D/fresh" "$G" "$R" || exit 1; }
for w in $who; do case $w in
  sqlite) node app/sqlite.ts load "$D/fresh-sqlite" "$G" "$R" || exit 1;;
  mysql) app/servers.sh reset mysql || exit 1; node app/mysql2.ts load "${MYSQL_PORT:-4761}" "$G" "$R" || exit 1; app/servers.sh stop mysql; mv "$DB/mysql" "$D/fresh-mysql";;
  postgres) app/servers.sh reset postgres || exit 1; node app/pg.ts load "${PG_PORT:-4762}" "$G" "$R" || exit 1; app/servers.sh stop postgres; mv "$DB/postgres" "$D/fresh-postgres";;
esac; done
clone() { if [ "$(uname)" = Darwin ]; then cp -Rc "$1" "$2"; else cp -R --reflink=auto "$1" "$2"; fi; } # shares the blocks where the disk can
again() { case $1 in
  lean|emperor|rust) rm -rf "${D:?}/$1"; clone "$D/fresh" "$D/$1";;
  sqlite) rm -f "${D:?}"/sqlite*; clone "$D/fresh-sqlite" "$D/sqlite";;
  *) rm -rf "${DB:?}/$1"; clone "$D/fresh-$1" "$DB/$1";;
esac; }
rest() { [ "${REST:-15}" = 0 ] && return; sync; sleep "${REST:-15}"; } # a disk goes on working after a run that wrote much, and the next one would pay for it; 0 for files in memory
uptime
for r in $(seq "$N"); do for w in $who; do again $w; done; [ "${REST:-15}" = 0 ] || sync; for m in $MODES; do for w in $who; do
  [ $m = read ] || rest
  case $w in mysql|postgres) app/servers.sh start $w || exit 1;; esac
  case $w in
    lean) exec out/lean serve "$D/lean" $port;; emperor) exec out/app serve "$D/emperor" $port;; rust) exec rust-app/target/release/app serve "$D/rust" $port;;
    sqlite) exec node app/sqlite.ts serve "$D/sqlite" $port;; mysql) exec node app/mysql2.ts serve "${MYSQL_PORT:-4761}" $port;; postgres) exec node app/pg.ts serve "${PG_PORT:-4762}" $port;;
  esac > "$D/log" 2>&1 & p=$!
  for i in $(seq 200); do grep -q ready "$D/log" && break; sleep 0.05; done
  echo "$m $w $(out/load "$D/$m" 32 "$S" $port) mb $(ps -o rss= -p $p | awk '{ print int($1 * 1024 / 1e6) }')" | tee -a "$D/all"
  kill $p; wait $p 2> /dev/null; grep -v ready "$D/log" | head -3; case $w in mysql|postgres) app/servers.sh stop $w;; esac
done; done; set -- $who; first=$1; shift; who="$* $first"; done
uptime
sort -k1,2 "$D/all" | awk '{ k = $1 " " $2; if (k != last) { if (last != "") out(); last = k; n = 0 }; n++; a[n] = $4 + 0; b[n] = $10 + 0; if ($12 > mb) mb = $12; if ($6 != 0) bad = 1 }
  function median(x, n,  i, j, y) { for (i = 2; i <= n; i++) { y = x[i]; for (j = i - 1; j > 0 && x[j] > y; j--) x[j + 1] = x[j]; x[j + 1] = y }; return x[int((n + 1) / 2)] }
  function out() { printf "%-18s %7d requests/s, p99 %7.2f ms, %4d MB in the app%s\n", last, median(a, n), median(b, n), mb, bad ? " SOME FAILED" : ""; bad = 0; mb = 0 } END { out() }'
echo "files after filling:"; for w in fresh fresh-sqlite fresh-mysql fresh-postgres; do [ -e "$D/$w" ] && echo "$w: $(du -sk "$D/$w" | awk '{print int($1 / 1000)}') MB"; done
for w in mysql postgres; do has $w && rm -rf "${DB:?}/$w"; done; exit 0
