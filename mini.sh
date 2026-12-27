#!/bin/bash
# mini.sh: all tests on the Mac mini as compiled programs: formats, tree, damage and crashes on the simulated disk, and both engines on the real one.
set -u
HOST=${MINI:?set MINI to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'bash -s' <<'R'
cd ~/m7-perry/engine; mkdir -p out
export PATH=~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1
compile() { ( cd "$1" && ~/m7-perry/bin/perry compile "$2" -o "$HOME/m7-perry/engine/out/$3" > "$HOME/m7-perry/engine/out/$3.log" 2>&1 || { echo "NOT COMPILED $3"; grep -iE "error|-->" -A5 "$HOME/m7-perry/engine/out/$3.log" | head -20; } ) }
test/sim.sh out/sim
compile . test/formats.ts formats & compile . test/tree.ts tree & compile . bench/store.ts store & wait
compile out/sim test/damage.ts damage & compile out/sim test/crash.ts crash &
(cd rust && cargo build --release 2>&1 | grep -E "^(error|warning)" -A6 | head -40) & wait
rm -rf ~/m7-perry/data; out/formats; (cd out/sim && ../damage)
out/tree 1 8 6000 & out/tree 9 8 6000 & out/crash 1 40 & out/crash 41 40 & wait
test/twins.sh out/store rust/target/release/store_tool ~/m7-perry/data
rm -rf ~/m7-perry/data; df -g ~ | tail -1 | awk '{print $4 " GB free"}'
R
