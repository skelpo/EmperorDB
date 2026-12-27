#!/bin/bash
# mini.sh: tests on the Mac mini. Copies the sources, then builds and runs both sides at the same time.
set -u
HOST=${MINI:?set MINI to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'cd ~/m7-perry/engine && mkdir -p out && export PATH=~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1
(cd rust && cargo test --release 2>&1 | grep -E "^(error|warning: unused|test |test result: F)|panicked" -A3 | grep -v "^--") & 
for t in '"${*:-formats}"'; do ../bin/perry compile test/$t.ts -o out/$t > out/$t.log 2>&1 && { echo "PERRY $t"; out/$t; } || { grep -iE "error|FAILED|-->" -A4 out/$t.log | head -30; echo "exit not 0: $t"; }; done
wait; df -g ~ | tail -1 | awk "{print \$4 \" GB free\"}"'
