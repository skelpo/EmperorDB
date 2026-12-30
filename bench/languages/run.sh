#!/bin/bash
# run.sh <folder with the library> <empty folder for programs> <folder for databases> [rounds] [build|run]: builds the same work in
# every language there is a compiler for and lets them take turns. Prints the median of each. For a computer without the compilers:
# `build` on one, copy, `run` on the other.
set -u
lib=$(cd "$1" && pwd) && mkdir -p "$2" "$3" && W=$(cd "$2" && pwd) && D=$(cd "$3" && pwd) || exit 2
R=${4:-5}; what=${5:-both}; cd "$(dirname "$0")"
so=$lib/libemperordb.so; [ "$(uname)" = Darwin ] && so=$lib/libemperordb.dylib
export EMPERORDB=$so; r="-Wl,-rpath,$lib"; : "${JAVA:=java}" "${DOTNET:=dotnet}" "${DART:=dart}" "${PERRY:=perry}"
has() { command -v "$1" > /dev/null 2>&1; }
build() { local n=$1; has "$2" || return; shift 2; "$@" > "$W/$n.log" 2>&1 || { echo "$n: NOT BUILT"; head -20 "$W/$n.log"; }; }
if [ $what != run ]; then
  L=(-I../../include -L"$lib" -lemperordb "$r")
  build c cc cc -O2 bench.c "${L[@]}" -o "$W/c" & build cpp c++ c++ -O2 -std=c++20 bench.cpp "${L[@]}" -o "$W/cpp" &
  build rust rustc rustc -O --edition 2021 bench.rs -L "$lib" -l emperordb -C link-arg="$r" -o "$W/rust" &
  build go go env GO111MODULE=off CGO_LDFLAGS="-L$lib $r" go build -ldflags=-w -o "$W/go" bench.go &
  build zig zig zig build-exe bench.zig -O ReleaseFast $([ "$(uname)" = Darwin ] && echo -target "$(uname -m | sed s/arm64/aarch64/)-macos.15.0") -lc -I../../include -L"$lib" -lemperordb -rpath "$lib" -femit-bin="$W/zig" --cache-dir "$W/zc" &
  build swift swiftc swiftc -O bench.swift -I ../../examples/swift/CEmperorDB -L "$lib" -Xlinker -rpath -Xlinker "$lib" -o "$W/swift" &
  build kotlin kotlinc kotlinc Bench.kt -include-runtime -jvm-target 22 -d "$W/kotlin.jar" &
  build typescript "$PERRY" "$PERRY" compile bench.ts -o "$W/typescript" &
  mkdir -p "$W/cs"; cp csharp/* ../../examples/csharp/Emperor.cs "$W/cs/"; build csharp "$DOTNET" "$DOTNET" build -c Release -v q -o "$W/csharp" "$W/cs/bench.csproj" &
  wait; rm -rf "${W:?}/zc" "${W:?}/cs"
fi
[ $what = build ] && exit
one() { # <name> <command...>; the folder follows
  local n=$1; shift; rm -rf "${D:?}/$n"; "$W/peak" "$W/$n.mem" "$@" "$D/$n" >> "$W/$n.out" 2>> "$W/$n.err" || { echo "$n: FAILED"; tail -3 "$W/$n.err"; }; rm -rf "${D:?}/$n"
}
rm -f "$W"/*.out "$W"/*.err "$W"/*.mem; cc -O2 ../peak.c -o "$W/peak" || exit 1; uptime
for i in $(seq "$R"); do
  for p in c cpp rust zig go swift typescript; do [ -x "$W/$p" ] && one $p "$W/$p"; done
  has "$JAVA" && one java "$JAVA" --enable-native-access=ALL-UNNAMED Bench.java
  has "$JAVA" && [ -e "$W/kotlin.jar" ] && one kotlin "$JAVA" --enable-native-access=ALL-UNNAMED -cp "$W/kotlin.jar" BenchKt
  has "$DOTNET" && [ -e "$W/csharp/bench.dll" ] && one csharp "$DOTNET" "$W/csharp/bench.dll"
  has "$DART" && one dart "$DART" bench.dart
  has luajit && one lua luajit bench.lua
  has bun && one bun bun bench.mjs
  has deno && one deno deno run -q --allow-ffi --allow-env bench.mjs
  has node && one node node --experimental-ffi --no-warnings bench.mjs
  has python3 && one python python3 bench.py
  has php && one php php -d ffi.enable=1 bench.php
  has ruby && one ruby ruby bench.rb
done
uptime
for f in "$W"/*.out; do sort "$f" | awk -v n="$(basename "$f" .out)" -v m="$(sort -n "${f%.out}.mem" | awk '{ a[NR] = $1 } END { print a[int((NR + 1) / 2)] }')" '
  function median(a, m,  i, j, x) { for (i = 2; i <= m; i++) { x = a[i]; for (j = i - 1; j > 0 && a[j] > x; j--) a[j + 1] = a[j]; a[j + 1] = x }; return a[int((m + 1) / 2)] }
  { i[NR] = $2 + 0; r[NR] = $4 + 0; s[NR] = $6 + 0; if (NR > 1 && $8 != sum) bad = 1; sum = $8 }
  END { printf "%-12s insert %6d  read %6d  scan %6d  peak %4d MB  sum %s%s\n", n, median(i, NR), median(r, NR), median(s, NR), m, sum, bad ? " NOT ALWAYS" : "" }'; done
