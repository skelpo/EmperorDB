#!/bin/bash
# run.sh <folder with the library> [language ...]: builds and runs the examples, all that this computer has a compiler or an
# interpreter for. Each must print expected.txt. PERRY is the compiler for the one in typescript.
set -u
. "$(dirname "$0")/../lib/system.sh"
[ -d "${1:?the folder with the library}" ] || exit 2; lib=$(whole "$1"); shift; cd "$(dirname "$0")"; here=$PWD; so=$lib/$so
W=$(whole "$(mktemp -d)"); trap 'rm -rf "${W:?}"' EXIT
bad=0 ran=0 left="" rpath="-Wl,-rpath,$lib"
link="-L'$lib' -lemperordb '$rpath'"; rust="-l emperordb -C link-arg='$rpath'"
# Windows finds a DLL in PATH, and a program links its import library.
if is_windows; then link="'$lib/emperordb.dll.lib'" rust="-l emperordb.dll"; export PATH="$(cygpath -u "$lib"):$PATH" PYTHONUTF8=1; fi
has() { command -v "$1" > /dev/null 2>&1; }
# example <name> <what it needs> <command to build, or :> <command to run; the folder follows>
example() {
  if [ -n "${only:-}" ]; then case " $only " in *" $1 "*) ;; *) return;; esac; fi
  has "$2" || { left="$left $1"; return; }
  ( cd "$here" && eval "$3" ) > "$W/$1.build" 2>&1 || { echo "$1: NOT BUILT"; head -20 "$W/$1.build"; bad=1; return; }
  ( cd "$here" && eval "$4 '$W/$1.db'" ) > "$W/$1.out" 2> "$W/$1.err"
  if is_windows; then tr -d '\r' < "$W/$1.out" > "$W/$1.lf"; mv "$W/$1.lf" "$W/$1.out"; fi
  if cmp -s "$W/$1.out" expected.txt; then echo "$1: as expected"; ran=$((ran + 1)); else echo "$1: SOMETHING ELSE"; head -12 "$W/$1.out"; head -8 "$W/$1.err"; bad=1; fi
  rm -rf "${W:?}/$1.db"
}
only="$*"; export EMPERORDB=$so
example c cc "cc -Wall -Wextra -Werror c/main.c -I../include $link -o '$W/c$exe'" "'$W/c'"
example cpp c++ "c++ -std=c++20 -Wall -Wextra -Werror cpp/main.cpp -I../include $link -o '$W/cpp$exe'" "'$W/cpp'"
example rust rustc "rustc -O --edition 2021 rust/main.rs -L '$lib' $rust -o '$W/rust$exe'" "'$W/rust'"
# -w: what an older Go makes does not start on a newer macOS without it
example go go "cd go && GOFLAGS=-mod=mod GO111MODULE=off CGO_LDFLAGS=\"-L$lib $rpath\" go build -ldflags=-w -o '$W/go' main.go" "'$W/go'"
example zig zig "cd zig && zig build-exe main.zig $([ "$(uname)" = Darwin ] && echo -target "$(uname -m | sed s/arm64/aarch64/)-macos.15.0") -lc -I../../include -L'$lib' -lemperordb -rpath '$lib' -femit-bin='$W/zig' --cache-dir '$W/zc'" "'$W/zig'"
example swift swiftc "swiftc swift/main.swift -I swift/CEmperorDB -L '$lib' -Xlinker -rpath -Xlinker '$lib' -o '$W/swift'" "'$W/swift'"
example python "$py" : "$py python/main.py"
example ruby ruby : "ruby ruby/main.rb"
example php php : "php -d ffi.enable=1 php/main.php"
example java "${JAVA:=java}" : "'$JAVA' --enable-native-access=ALL-UNNAMED java/Main.java"
example kotlin kotlinc "kotlinc kotlin/main.kt kotlin/emperor.kt -include-runtime -jvm-target 22 -d '$W/main.jar'" "'$JAVA' --enable-native-access=ALL-UNNAMED -cp '$W/main.jar' MainKt"
example csharp "${DOTNET:=dotnet}" "cp csharp/* '$W/' && cd '$W' && '$DOTNET' build -v q -o '$W/cs' main.csproj" "'$DOTNET' '$W/cs/main.dll'"
example dart "${DART:=dart}" : "'$DART' dart/main.dart"
example lua luajit : "luajit lua/main.lua"
example node node : "node --experimental-ffi --no-warnings javascript/main.mjs"
example bun bun : "bun javascript/main.mjs"
example deno deno : "deno run -q --allow-ffi --allow-env javascript/main.mjs"
example typescript "${PERRY:=perry}" "'$PERRY' compile typescript/main.ts -o '$W/typescript'" "'$W/typescript'"
echo "examples: $ran as expected${left:+; not here:$left}"; exit $bad
