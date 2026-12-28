#!/bin/bash
# bench/mini.sh <name> <arguments...>: builds both sides on the mini at the same time, then runs them in turn.
set -u
HOST=${MINI:?set MINI to user@host}; name=$1; shift
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'cd ~/m7-perry/engine && mkdir -p out && export PATH=~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin-new-3 TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1
(cd rust && cargo build --release 2>&1 | grep -E "^(error|warning)" -A6 | head -60) &
../bin-new-3/perry compile bench/'$name'.ts -o out/bench-'$name' > out/bench-'$name'.log 2>&1 || grep -iE "error|-->" -A5 out/bench-'$name'.log | head -40
wait
for r in ${ROUNDS:-1 2}; do echo "== TypeScript"; out/bench-'$name' '"$*"'; echo "== Rust"; rust/target/release/'$name'_bench '"$*"'; done; uptime'
