#!/bin/bash
# sim.sh <folder>: a copy of the sources in which src/disk.ts and src/sync.ts are the simulated disk.
set -eu; . "$(dirname "$0")/../lib/system.sh"
rm -rf "$1"; mkdir -p "$1"
cp -R src lib test server js package.json "$1/"
cp test/disk.sim.ts "$1/src/disk.ts"
sed 's/^const LOG = 32 << 20/const LOG = 1 << 20/' lib/emperordb.ts > "$1/lib/emperordb.ts" # its files are small
grep -q "^const LOG = 1 << 20" "$1/lib/emperordb.ts"
cp test/sync.sim.ts "$1/src/sync.ts"
link_to "$PWD/node_modules" "$1/node_modules"
# These are only right with the simulated disk, so their types are checked there.
sed -e 's|"server/answer.test.ts", *||; s|"test/alter.ts", *||; s|"test/lib.ts",* *||; s|"test/crash.ts", *||; s|"test/damage.ts", *||; s|"test/backup.ts", *||; s|"test/transactions.ts", *||; s|"test/large.ts", *||; s|"test/find.ts",* *||; s|"test/tables.ts", *||; s|"test/shared.ts", *||; s|"test/errors.ts", *||; s|"test/catalog.ts", *||; s|"test/steps.ts",* *||; s|"test/long-sim.ts",* *||' -e '/"test\/view.ts",$/d; /"test\/alter.ts",$/d; /"test\/crash.ts",$/d; /"test\/damage.ts",$/d; /"test\/transactions.ts",$/d; /"test\/large.ts",$/d; /"test\/tables.ts",$/d; /"test\/shared.ts",$/d; /"test\/errors.ts",$/d; /"test\/catalog.ts",$/d' tsconfig.json > "$1/tsconfig.json"
