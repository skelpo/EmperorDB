#!/bin/bash
# linux.sh [long]: test/all.sh on the Linux server. Its database files are in memory, so nothing here loads the disks.
set -u
HOST=${LINUX:?set LINUX to user@host}
rsync -a --delete --exclude .git --exclude node_modules --exclude rust/target --exclude out ./ "$HOST:m7-perry/engine/"
rsync -aL --delete node_modules/@perryts "$HOST:m7-perry/engine/node_modules/"
ssh "$HOST" 'cd ~/m7-perry/engine; cat > ../engine-job.sh <<"J"
#!/bin/bash
cd ~/m7-perry/engine; export PERRY=$HOME/m7-perry/bin-new-3/perry PERRY_RUNTIME_DIR=$HOME/m7-perry/bin-new-3 DATA=/dev/shm/m7-engine CARGO_TARGET_DIR=$PWD/rust/target RUSTFLAGS=-Ctarget-cpu=x86-64-v3
test/all.sh $1; c=$?; rm -rf /dev/shm/m7-engine; exit $c
J
chmod +x ../engine-job.sh; ../start.sh engine ~/m7-perry/engine-job.sh '"${1:-}"'; c=$?; [ $c = 75 ] || [ $c = 76 ] || [ $c = 77 ] || cat ../logs/engine.log # those are refusals, and the log is an older one
exit $c'
