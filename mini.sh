#!/bin/bash
# mini.sh [long]: test/all.sh on the Mac mini.
set -u
HOST=${MINI:?set MINI to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'cd ~/m7-perry/engine; export PATH=~/nodebin:~/.cargo/bin:/opt/homebrew/opt/llvm@23/bin:/opt/homebrew/bin:$PATH PERRY_RUNTIME_DIR=$HOME/m7-perry/bin-new-2 TMPDIR=$HOME/m7-perry/tmp RUSTFLAGS=-Ctarget-cpu=apple-m1 PERRY=$HOME/m7-perry/bin-new-2/perry BLOOD=$HOME/m7-perry/blood/blood BLOOD_HOME_DIR=$HOME/m7-perry/blood-home DATA=$HOME/m7-perry/data
test/all.sh '"${1:-}"'; c=$?; rm -rf ~/m7-perry/data; df -g ~ | tail -1 | awk "{print \$4 \" GB free\"}"; uptime; exit $c'
