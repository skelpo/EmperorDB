#!/bin/bash
# Temporary database host. Only listens on loopback. Never uses the system's data directories.
set -eu
cd "$(dirname "$0")/.."
prefix() {
  node -e 'const p=require("node:path"); console.log(p.dirname(p.dirname(require("node:fs").realpathSync(process.argv[1]))))' "$(command -v "$1")"
}
mysql=${MYSQL_HOME:-$(prefix mysqld)}
postgres=${PG_HOME:-$(prefix initdb)}
for tool in "$mysql/bin/mysqld" "$mysql/bin/mysql" "$postgres/bin/initdb" "$postgres/bin/postgres"; do
  [ -x "$tool" ] || { echo "Missing $tool. Set MYSQL_HOME and PG_HOME to the installation prefixes." >&2; exit 1; }
done
DB=$(mktemp -d /tmp/emperor-servers.XXXXXXXX)
export DB MEMORY=64
pid=
unset FULLSYNC
cleanup() {
  if [ -n "${pid:-}" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  for engine in postgres mysql; do ../app/servers.sh stop "$engine"; done
  node -e 'require("node:fs").rmSync(process.env.DB, {recursive:true, force:true})'
}
trap cleanup EXIT
trap 'exit 130' INT TERM
ln -s "$mysql" "$DB/bin-mysql"
ln -s "$postgres" "$DB/bin-postgres"
# Ask the OS for three distinct available ports.
read -r MYSQL_PORT PG_PORT EMPEROR_PORT < <(node --input-type=module -e '
  import { createServer } from "node:net"
  import { once } from "node:events"
  const servers = [createServer(), createServer(), createServer()]
  await Promise.all(servers.map(s => once(s.listen(0, "127.0.0.1"), "listening")))
  console.log(...servers.map(s => s.address().port))
  for (const s of servers) s.close()
')
export MYSQL_PORT PG_PORT
for engine in mysql postgres; do
  ../app/servers.sh start "$engine"
  kill -0 "$(cat "$DB/$engine.pid")" || { tail "$DB/$engine.log"; exit 1; }
done
node --experimental-ffi servers/database.mjs
binary=${EMPEROR_SERVER:-../out/lib/emperordb-server}
umask 077
"$binary" "$DB/emperor" add bench --read --host 127.0.0.1 --port "$EMPEROR_PORT" >"$DB/address"
"$binary" "$DB/emperor" --host 127.0.0.1 --port "$EMPEROR_PORT" --memory "$MEMORY" >"$DB/emperor.log" &
pid=$!
for i in $(seq 300); do
  grep -q '^ready on' "$DB/emperor.log" && break
  kill -0 "$pid" || exit 1
  sleep 0.1
done
grep -q '^ready on' "$DB/emperor.log" || { cat "$DB/emperor.log"; exit 1; }
EMPEROR_URL=$(cat "$DB/address")
export EMPEROR_URL
if [ "${1:-}" = --serve ]; then
  echo "Forward all three ports from the app host with:"
  echo "ssh -N -o ExitOnForwardFailure=yes -L 14761:127.0.0.1:$MYSQL_PORT -L 14762:127.0.0.1:$PG_PORT -L $EMPEROR_PORT:127.0.0.1:$EMPEROR_PORT USER@DATABASE_HOST"
  echo "Set EMPEROR_URL from the private file $DB/address on this host. Run MYSQL_PORT=14761 PG_PORT=14762 npm run bench:app on the app host."
  wait "$pid"
else
  node --experimental-ffi servers/app.mjs "$@"
fi
