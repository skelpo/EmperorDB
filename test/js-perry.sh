#!/bin/bash
# js-perry.sh <folder>: writes the tests of js/ as programs for Perry there, with the engine in them. What waits is in a function.
set -eu; . "$(dirname "$0")/../lib/system.sh"
mkdir -p "$1"; up=$("$py" -c 'import os, sys; print(os.path.relpath(os.getcwd(), sys.argv[1]).replace(os.sep, "/"))' "$1")
for t in test finds; do
  PYTHONUTF8=1 "$py" - "js/$t.mjs" "$up" > "$1/$t.mjs" <<'P'
import re, sys
lines = open(sys.argv[1]).read().replace('"./emperordb.mjs"', '"./perry.ts"').split("\n")
last = max(i for i, l in enumerate(lines) if l.startswith("import "))
head = [re.sub(r'from "\./', f'from "{sys.argv[2]}/js/', l) for l in lines[:last + 1]]
print("\n".join(head + ["async function main() {"] + lines[last + 1:] + ["}", "await main()"]))
P
done
