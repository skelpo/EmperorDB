#!/bin/bash
# test.sh <clean WordPress directory> <SQLite Database Integration directory> <emperordb-server executable>
set -eu
here=$(cd "$(dirname "$0")" && pwd)
wp=$(cd "${1:?WordPress directory}" && pwd)
driver=$(cd "${2:?SQLite integration directory}" && pwd)
server=$(cd "$(dirname "${3:?server}")" && pwd)/$(basename "$3")
[ ! -e "$wp/wp-config.php" ] && [ ! -e "$wp/wp-content/db.php" ] || { echo "Use a fresh WordPress download"; exit 1; }
root=$(mktemp -d /tmp/edb-wp.XXXXXXXX)
root=$(cd "$root" && pwd -P)
pid=
stop() { if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; pid=; fi; }
cleanup() {
  stop
  if [ "${KEEP:-0}" = 1 ]; then echo "Test directory $root"
  else python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$root"
  fi
}
trap cleanup EXIT
start() {
  "$server" "$root/data" --memory 64 >> "$root/server.log" 2>&1 &
  pid=$!
  for i in {1..300}; do
    kill -0 "$pid" || break
    if [ -S "$root/data/socket" ]; then return; fi
    sleep 0.1
  done
  cat "$root/server.log"; exit 1
}
"$here/../sqlite-vfs/build.sh" "$root"
cp -R "$wp" "$root/site"
cd "$root/site"
cp -R "$driver" wp-content/plugins/sqlite-database-integration
cp "$here/db.php" wp-content/db.php
cp "$here/test-config.php" wp-config.php
phase() {
  php -d sqlite3.extension_dir="$root" -d sendmail_path=/usr/bin/false "$here/test.php" "$1" | tee "$root/$1.log"
  grep -q " $1 passed" "$root/$1.log"
}
set -o pipefail
start
phase install
phase write
stop
if php -d sqlite3.extension_dir="$root" "$here/test.php" verify >/dev/null 2>&1; then
  echo "Opened without EmperorDB"; exit 1
fi
start
phase verify
python3 "$here/http-test.py" "$root"
