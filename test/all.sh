#!/bin/bash
# all.sh [long]: all tests as compiled programs, side by side: formats, tree, transactions, damage and crashes on the
# simulated disk, both engines on real files, the standalone server over the network, and real kills. `long` adds 30,000 kills and over 10,000 simulated crashes.
# On Windows it runs in the bash of Git, without the server, which is for macOS and Linux.
# With BLOOD, that compiler, the Blood twin takes part too.
# EXAMPLES are the languages to try, or all that are there. PERRY is the compiler, DATA an empty folder for database files (a folder in memory is fine: a kill shows the same there).
set -u
cd "$(dirname "$0")/.."; . lib/system.sh; E=$(whole "$PWD"); mkdir -p out; bad=0
: "${PERRY:?}" "${DATA:?}"
compile() { ( cd "$1" && "$PERRY" compile "$2" -o "$E/out/$3$exe" > "$E/out/$3.log" 2>&1 || { echo "NOT COMPILED $3"; grep -iE "error|-->" -A5 "$E/out/$3.log" | head -20; } ) }
part() { local n=$1 t=$SECONDS; shift; "$@" > "$E/out/$n.out" 2>&1; local c=$?; echo "== $n: exit $c, $((SECONDS - t)) s"; tail -8 "$E/out/$n.out"; return $c; }
rust() ( cd rust && cargo build --release 2>&1 | grep -E "^(error|warning)" -A6 | head -40 )
rust_tests() ( cd rust && cargo test --release 2>&1 | grep -E "^test |error|panicked" )
sim() ( cd out/sim && "../$1" "${@:2}" )
all() { local p; for p in "$@"; do wait "$p" || bad=1; done; }
blood() { blood/build.sh blood "$E/out/blood" > out/blood.log 2>&1 || { echo "NOT COMPILED blood"; head -30 out/blood.log; }; }
P="lib-guard example-c emperor tool-make blood formats rows tree store damage backup crash transactions large find view tables shared errors catalog alter lib-test steps kill-child kill-slow kill-tables tables-slow kill-catalog catalog-slow long answer emperordb-server server-later js-perry/js-test js-perry/js-finds"
for p in $P; do rm -f "out/$p$exe"; done # an old program must not pass for a new one
test/sim.sh out/sim; test/slow.sh out/slow; is_windows || test/later.sh out/later; t=$SECONDS
[ -n "${BLOOD:-}" ] && blood &
rust & compile . test/formats.ts formats & compile . test/rows.ts rows & compile . test/tree.ts tree & compile . bench/store.ts store & wait
compile out/sim test/damage.ts damage & compile out/sim test/transactions.ts transactions & compile out/sim test/large.ts large & compile out/sim test/find.ts find & compile out/sim test/view.ts view & compile out/sim test/tables.ts tables & compile out/sim test/shared.ts shared & compile out/sim test/crash.ts crash & wait
compile . test/kill-child.ts kill-child & compile out/slow test/kill-child.ts kill-slow & rust_tests > out/rust.out & wait
compile out/sim test/errors.ts errors & compile out/sim test/backup.ts backup & compile out/sim test/catalog.ts catalog & compile out/sim test/alter.ts alter & compile out/sim test/lib.ts lib-test & compile out/sim test/steps.ts steps & compile . test/kill-tables.ts kill-tables & compile out/slow test/kill-tables.ts tables-slow & wait
compile . test/kill-catalog.ts kill-catalog & compile out/slow test/kill-catalog.ts catalog-slow & compile . test/long.ts long & compile . tools/emperor.ts emperor & compile . test/tool-make.ts tool-make & wait
test/js-perry.sh out/js-perry; compile . out/js-perry/test.mjs js-perry/js-test & compile . out/js-perry/finds.mjs js-perry/js-finds & wait
is_windows || { compile . server/main.ts emperordb-server & compile out/later server/main.ts server-later & }
compile out/sim server/answer.test.ts answer & wait
PERRY="$PERRY" lib/build.sh out/lib > out/lib-build.out 2>&1 && cc -Wall -Wextra -Werror examples/c/main.c -Iinclude out/lib/$a $([ "$(uname)" = Linux ] && echo -pthread) -o out/example-c$exe && cc -O1 -Wall -Wextra test/lib-guard.c -Iinclude out/lib/$a $([ "$(uname)" = Linux ] && echo -pthread) -o out/lib-guard$exe || { cat out/lib-build.out; bad=1; }
cat out/rust.out; grep -q "ok$" out/rust.out && ! grep -qE "FAILED|error" out/rust.out || bad=1
echo "== compiled in $((SECONDS - t)) s"
a=()
part rust-sdk env EMPERORDB_LIB_DIR="$E/out/lib" cargo test --release --manifest-path sdk/rust/Cargo.toml & a+=($!)
part formats out/formats & a+=($!); part rows out/rows & a+=($!); part damage sim damage & a+=($!); part transactions sim transactions & a+=($!); part large sim large 1 & a+=($!); part find sim find 1 300 & a+=($!); part view sim view 1 60 & a+=($!); part tables sim tables 1 30 & a+=($!); part shared sim shared & a+=($!); part errors sim errors & a+=($!); part catalog sim catalog 1 40 & a+=($!); part alter sim alter 1 40 & a+=($!); part lib sim lib-test 1 200 & a+=($!); part backup sim backup 1 60 & a+=($!); part steps1 sim steps 1 2 & a+=($!); part steps2 sim steps 3 2 & a+=($!); part steps3 sim steps 5 2 & a+=($!)
part tree1 out/tree 1 8 6000 & a+=($!); part tree2 out/tree 9 8 6000 & a+=($!)
part crash1 sim crash 1 40 & a+=($!); part crash2 sim crash 41 40 & a+=($!)
mkdir -p "$DATA/long" "$DATA/long2"; mkdir -p "$DATA/tool"; part tool node test/tool.ts "$E/out/emperor$exe" "$E/out/tool-make$exe" "$DATA/tool" & a+=($!); mkdir -p "$DATA/guard"; part guard test/lib-guard.sh "$E/out/lib-guard" "$DATA/guard" & a+=($!); mkdir -p "$DATA/js"; part js env EMPERORDB="$E/out/lib/$so" node --experimental-ffi --no-warnings js/test.mjs "$DATA/js" & a+=($!); mkdir -p "$DATA/finds"; part finds env EMPERORDB="$E/out/lib/$so" node --experimental-ffi --no-warnings js/finds.mjs "$DATA/finds/a" 1 40 & a+=($!); mkdir -p "$DATA/race"; part race env EMPERORDB="$E/out/lib/$so" node --experimental-ffi --no-warnings js/race.mjs "$DATA/race" & a+=($!); part examples examples/run.sh out/lib ${EXAMPLES:-} & a+=($!); mkdir -p "$DATA/open"; part open test/lib-open.sh "$E/out/example-c" "$DATA/open" & a+=($!); part long out/long "$DATA/long" 1 15 10000 300 8192 memory & a+=($!)
part answer sim answer 1 40 & a+=($!); mkdir -p "$DATA/js-test" "$DATA/js-finds"; part js-perry out/js-perry/js-test "$DATA/js-test" & a+=($!); part finds-perry out/js-perry/js-finds "$DATA/js-finds" 1 20 & a+=($!); is_windows || { part server-doc server/doc.sh out/emperordb-server "$DATA/server-doc" & a+=($!); }
part twins test/twins.sh "$E/out/store" "$E/rust/target/release/store_tool$exe" "$DATA/twins" & a+=($!)
[ -n "${BLOOD:-}" ] && { part twins-blood test/twins.sh "$E/out/store" "$E/out/blood" "$DATA/twins-blood" & a+=($!); }
all "${a[@]}"; a=()
if is_windows; then echo "== server: not for Windows yet, so its tests are left out"; else
mkdir -p "$DATA/server"; part server node server/test.mjs out/emperordb-server "$DATA/server" & all $! # alone, and the next one too: they measure how long clients wait
mkdir -p "$DATA/server-net"; part server-net node server/test.mjs out/emperordb-server "$DATA/server-net" network & all $!
part soak node server/soak.mjs out/emperordb-server "$DATA/soak" 20 20 & a+=($!); part calm node server/calm.mjs out/emperordb-server "$DATA/calm" 12 2 1 8 & a+=($!) # every answer compared, and memory that must not grow
all "${a[@]}"; a=()
fi
n=200; [ "${1:-}" = long ] && n=5000
part kill node test/kill.ts out/kill-child$exe "$DATA/kill" $n $((n > 200 ? 4 : 2)) & a+=($!)
part kill-slow node test/kill.ts out/kill-slow$exe "$DATA/slow" $n $((n > 200 ? 4 : 2)) & a+=($!)
part kill-tables node test/kill.ts out/kill-tables$exe "$DATA/rows" $n $((n > 200 ? 4 : 2)) & a+=($!)
part tables-slow node test/kill.ts out/tables-slow$exe "$DATA/rows-slow" $n $((n > 200 ? 4 : 2)) & a+=($!)
part kill-catalog node test/kill.ts out/kill-catalog$exe "$DATA/changes" $n $((n > 200 ? 4 : 2)) & a+=($!)
part catalog-slow node test/kill.ts out/catalog-slow$exe "$DATA/changes-slow" $n $((n > 200 ? 4 : 2)) & a+=($!)
is_windows || { part kill-server node server/kill.mjs out/server-later "$DATA/kill-server" $((n > 200 ? 1000 : 100)) 2 & a+=($!); }
if [ "${1:-}" = long ]; then
  part answer2 sim answer 1000 2000 & a+=($!)
  part long2 out/long "$DATA/long2" 2 60 100000 2000 32768 memory & a+=($!)
  part crash3 sim crash 1000 1200 & a+=($!); part crash4 sim crash 5000 1200 & a+=($!); part tables2 sim tables 1000 600 & a+=($!); part catalog2 sim catalog 1000 600 & a+=($!); part alter2 sim alter 1000 600 & a+=($!); part lib2 sim lib-test 1000 5000 & a+=($!); part backup2 sim backup 1000 1500 & a+=($!); part steps4 sim steps 100 30 & a+=($!); part steps5 sim steps 200 30 & a+=($!)
fi
all "${a[@]}"
[ $bad = 0 ] && echo "ALL PASSED" || echo "SOMETHING FAILED"
exit $bad
