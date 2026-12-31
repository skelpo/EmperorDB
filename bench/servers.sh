#!/bin/bash
# bench/servers.sh <server program> <new folder> [rounds] [ms] [clients]: starts MySQL, Postgres and EmperorDB on new files, compares them, and stops them.
# With TLS=1 all three are asked over TCP with TLS 1.3, else over their local sockets. BIN_MYSQL and BIN_POSTGRES are where the two are installed. On macOS FULLSYNC is app/fullsync.c as a library: MySQL waits for the disk only with it.
set -eu
server=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); mkdir "$2"; export DB=$(cd "$2" && pwd); shift 2; cd "$(dirname "$0")/.."
export MEMORY=${MEMORY:-256} MYSQL_PORT=${MYSQL_PORT:-4761} PG_PORT=${PG_PORT:-4762} EMPEROR_PORT=${EMPEROR_PORT:-4763}
ln -s "${BIN_MYSQL:?}" "$DB/bin-mysql"; ln -s "${BIN_POSTGRES:?}" "$DB/bin-postgres"; pid=
stop() { [ -z "$pid" ] || { kill "$pid" && wait "$pid"; } || true; app/servers.sh stop mysql; app/servers.sh stop postgres; }
trap stop EXIT; trap 'exit 130' INT TERM
app/servers.sh start mysql; app/servers.sh start postgres
export EMPEROR=$DB/emperor; net=(); [ -z "${TLS:-}" ] || { EMPEROR=$("$server" "$DB/emperor" add bench --manage --host 127.0.0.1 --port "$EMPEROR_PORT" 2> /dev/null); net=(--port "$EMPEROR_PORT" --host 127.0.0.1); }
"$server" "$DB/emperor" ${net[@]+"${net[@]}"} --memory "$MEMORY" > "$DB/emperor.log" 2>&1 & pid=$!
for i in $(seq 100); do grep -q "ready on" "$DB/emperor.log" && break; sleep 0.1; done
node bench/servers.mjs "$@"
