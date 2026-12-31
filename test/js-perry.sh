#!/bin/bash
# js-perry.sh <folder>: writes the tests of js/ as programs for Perry there, with the engine in them. What waits is in a function.
set -eu
mkdir -p "$1"; up=$(python3 -c 'import os, sys; print(os.path.relpath(os.getcwd(), sys.argv[1]))' "$1")
for t in test finds; do
  python3 - "js/$t.mjs" "$up" > "$1/$t.mjs" <<'P'
import re, sys
lines = open(sys.argv[1]).read().replace('"./emperordb.mjs"', '"./perry.ts"').split("\n")
last = max(i for i, l in enumerate(lines) if l.startswith("import "))
head = [re.sub(r'from "\./', f'from "{sys.argv[2]}/js/', l) for l in lines[:last + 1]]
print("\n".join(head + ["async function main() {"] + lines[last + 1:] + ["}", "await main()"]))
P
done
