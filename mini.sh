#!/bin/bash
# mini.sh: all tests on the Mac mini as compiled programs: formats, tree, damage and crashes on the simulated disk, and both engines on the real one.
set -u
HOST=${MINI:?set MINI to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'bash -s' <<'R'
cd ~/m7-perry/engine; mkdir -p out
export PATH=~/nodebin:~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin-new TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1
compile() { ( cd "$1" && ~/m7-perry/bin-new/perry compile "$2" -o "$HOME/m7-perry/engine/out/$3" > "$HOME/m7-perry/engine/out/$3.log" 2>&1 || { echo "NOT COMPILED $3"; grep -iE "error|-->" -A5 "$HOME/m7-perry/engine/out/$3.log" | head -20; } ) }
part() { local n=$1 t=$SECONDS; shift; "$@" > "out/$n.out" 2>&1; local c=$?; echo "== $n: exit $c, $((SECONDS - t)) s"; tail -8 "out/$n.out"; }
rust() ( cd rust && cargo build --release 2>&1 | grep -E "^(error|warning)" -A6 | head -40; )
sim() ( cd out/sim && "../$1" "${@:2}" )
rm -f out/kill-slow out/transactions out/formats out/tree out/store out/damage out/crash out/kill-child # an old program must not pass for a new one
test/sim.sh out/sim; test/slow.sh out/slow; t=$SECONDS
rust & compile . test/formats.ts formats & compile . test/tree.ts tree & compile . bench/store.ts store & wait
compile out/sim test/damage.ts damage & compile out/sim test/transactions.ts transactions & compile out/sim test/crash.ts crash & compile . test/kill-child.ts kill-child & compile out/slow test/kill-child.ts kill-slow & wait
echo "== compiled in $((SECONDS - t)) s"
part formats out/formats & part transactions sim transactions & part damage sim damage & part tree1 out/tree 1 8 6000 & part tree2 out/tree 9 8 6000 &
part crash1 sim crash 1 40 & part crash2 sim crash 41 40 & part twins test/twins.sh "$PWD/out/store" "$PWD/rust/target/release/store_tool" ~/m7-perry/data &
wait
part kill node test/kill.ts out/kill-child ~/m7-perry/data/kill 200 2 & part kill-slow node test/kill.ts out/kill-slow ~/m7-perry/data/slow 200 2 & wait
df -g ~ | tail -1 | awk '{print $4 " GB free"}'; uptime
R
