#!/bin/bash
# server/doc.sh <server program> <empty folder>: runs the first program of docs/server.md as it stands there, and compares what it prints.
set -eu
cd "$(dirname "$0")/.."; program=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); mkdir -p "$2"; d=$(cd "$2" && pwd)
export EMPERORDB_PASSWORD=secret; mkdir -p "$d/node_modules/emperordb/js"; cp js/*.mjs "$d/node_modules/emperordb/js/"
echo '{ "name": "emperordb", "type": "module", "exports": { "./client": "./js/client.mjs" } }' > "$d/node_modules/emperordb/package.json"
port=$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })')
awk '/^```js/ { on = 1; next } /^```/ { if (on) exit } on' docs/server.md | sed "s/port: 7700/port: $port/" > "$d/main.mjs"
"$program" "$d/data" --port "$port" > "$d/log" & p=$!; trap 'kill $p 2> /dev/null || true' EXIT
for _ in $(seq 100); do grep -q ready "$d/log" && break; sleep 0.1; done
cd "$d"; node main.mjs > out; cat out
printf '{ id: 1n, slug: %s, author: 1n, title: %s }\nHello\n1\n' "'hello'" "'Hello'" | diff - out
