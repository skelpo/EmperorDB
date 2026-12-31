#!/bin/bash
# servers.sh start|stop|reset mysql|postgres: a database server of its own for the app, in $DB/<name>, with the programs in $DB/bin-<name>.
# MEMORY is what it may keep in memory, in MB. Every COMMIT waits for the disk (F_FULLFSYNC on macOS; MySQL needs FULLSYNC there). `stop` stops only the process that was started here.
set -u
DB=${DB:?}; name=$2; B=$DB/bin-$name; D=$DB/$name; M=${MEMORY:-256}; MY=${MYSQL_PORT:-4761}; PG=${PG_PORT:-4762}
running() { [ -s "$D.pid" ] && kill -0 "$(cat "$D.pid")" 2>/dev/null && ps -o command= -p "$(cat "$D.pid")" | grep -qF "$D"; }
# macOS ignores the library for a program with the hardened runtime: then a commit would not wait for the disk. `codesign -f -s -` on the copy helps.
loaded() { [ -z "${FULLSYNC:-}" ] || lsof -p "$(cat "$D.pid")" 2>/dev/null | grep -qF "$(basename "$FULLSYNC")" || { echo "mysqld did not load $FULLSYNC"; stop; exit 1; }; }
start() {
  running && return
  if [ "$name" = mysql ]; then
    [ -d "$D" ] || { "$B/bin/mysqld" --no-defaults --initialize-insecure --basedir="$B" --datadir="$D" --innodb-redo-log-capacity=134217728 > "$D.init" 2>&1 || { tail -5 "$D.init"; exit 1; }; }
    local full=(); [ -n "${FULLSYNC:-}" ] && full=(env DYLD_INSERT_LIBRARIES="$FULLSYNC") # fullsync.c as a library, for macOS
    ${full[@]+"${full[@]}"} "$B/bin/mysqld" --no-defaults --basedir="$B" --datadir="$D" --port="$MY" --bind-address=127.0.0.1 --mysqlx=OFF --socket="$DB/m.sock" --pid-file="$D/m.pid" --skip-log-bin \
      --innodb-flush-log-at-trx-commit=1 --innodb-buffer-pool-size="${M}M" --innodb-redo-log-capacity=134217728 --max-allowed-packet=64M --default-time-zone=+00:00 > "$D.log" 2>&1 &
    echo $! > "$D.pid"
    for i in $(seq 200); do "$B/bin/mysql" --no-defaults -uroot -S "$DB/m.sock" -e "CREATE DATABASE IF NOT EXISTS app CHARACTER SET utf8mb4" 2>/dev/null && { loaded; return; }; sleep 0.1; done
  else
    [ -d "$D" ] || "$B/bin/initdb" -D "$D" -U postgres --auth=trust --locale=C --encoding=UTF8 > "$D.init" 2>&1 || { tail -5 "$D.init"; exit 1; }
    local sync=(); [ "$(uname)" = Darwin ] && sync=(-c wal_sync_method=fsync_writethrough)
    local tls=() # with TLS a certificate of its own; MySQL makes one itself
    if [ -n "${TLS:-}" ]; then [ -f "$D/server.key" ] || openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj /CN=localhost -keyout "$D/server.key" -out "$D/server.crt" 2> /dev/null; chmod 600 "$D/server.key"; tls=(-c ssl=on -c ssl_min_protocol_version=TLSv1.3); fi
    "$B/bin/postgres" -D "$D" -p "$PG" -c listen_addresses=127.0.0.1 -c unix_socket_directories="$DB" ${tls[@]+"${tls[@]}"} -c shared_buffers="${M}MB" -c max_wal_size=512MB -c synchronous_commit=on -c timezone=UTC ${sync[@]+"${sync[@]}"} > "$D.log" 2>&1 &
    echo $! > "$D.pid"
    for i in $(seq 200); do grep -q "ready to accept" "$D.log" && break; sleep 0.1; done
    return
  fi
  echo "$name does not start"; tail -5 "$D.log"; exit 1
}
stop() { running && { local s=TERM; [ "$name" = postgres ] && s=INT; kill -$s "$(cat "$D.pid")"; for i in $(seq 300); do running || break; sleep 0.1; done; }; rm -f "$D.pid"; }
case $1 in start) start;; stop) stop;; reset) stop; rm -rf "$D" "$D".*; start;; esac
