#!/bin/bash
# server/doc.sh <server program> <empty folder>: runs the first program of docs/server.md as it stands there, and compares what it prints.
set -eu
cd "$(dirname "$0")/.."; program=$(cd "$(dirname "$1")" && pwd)/$(basename "$1"); mkdir -p "$2"; d=$(cd "$2" && pwd)
mkdir -p "$d/node_modules/emperordb/js"; cp js/*.mjs "$d/node_modules/emperordb/js/"
echo '{ "name": "emperordb", "type": "module", "exports": { "./client": "./js/client.mjs" } }' > "$d/node_modules/emperordb/package.json"
awk '/^```js/ { on = 1; next } /^```/ { if (on) exit } on' docs/server.md > "$d/main.mjs"
cd "$d"; p=; trap '[ -z "$p" ] || kill $p 2> /dev/null || true' EXIT
printf '{ id: 1n, slug: %s, author: 1n, title: %s }\nHello\n1\n' "'hello'" "'Hello'" > expected
start() { "$program" "$@" > log & p=$!; for _ in $(seq 100); do grep -q "^ready" log && return; sleep 0.1; done; cat log; exit 1; }
start data; DATABASE=data node main.mjs | diff expected -; kill $p; wait $p
port=$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })')
address=$("$program" other add blog --manage --host 127.0.0.1 --port "$port" 2> /dev/null); start other --port "$port"
DATABASE=$address node main.mjs | diff expected -; echo "the page is right, on this machine and over the network"
