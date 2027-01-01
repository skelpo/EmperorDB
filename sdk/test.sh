#!/bin/bash
# Test one or more SDKs against a real release or a local Perry build.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
lib=$(cd "${1:?Usage: sdk/test.sh LIB_DIR [python go cpp ...]}" && pwd)
shift
cd "$root"
mkdir -p out
work=$(mktemp -d "$root/out/sdk-test.XXXXXX")
trap 'rm -rf "$work"' EXIT
export EMPERORDB_LIB_DIR="$lib" PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$root/sdk/python"
zig_target=()
case "$(uname)" in
 Darwin) export EMPERORDB="$lib/libemperordb.dylib"
         [[ $(uname -m) != arm64 ]] || zig_target=(-target aarch64-macos.15.0) ;;
 Linux) export EMPERORDB="$lib/libemperordb.so" ;;
 *) echo "Use a macOS or Linux native library" >&2; exit 1 ;;
esac
[[ -f "$EMPERORDB" && -f "$lib/libemperordb.a" && -f "$lib/emperordb.h" ]]
if [[ $# == 0 ]]; then
 set -- python go cpp blood dotnet java kotlin swift php dart ruby zig lua rust
fi
if command -v cc >/dev/null; then
 cc -std=c11 -I"$lib" sdk/tests/verify.c "$lib/libemperordb.a" -pthread -lm -o "$work/verify"
fi
check() (
 mkdir "$work/$sdk"
 cd "$work/$sdk"
 "$@"
 python3 "$root/sdk/tests/verify.py"
 mkdir migration
 cd migration
 python3 "$root/sdk/tests/seed.py"
 "$@"
 python3 "$root/sdk/tests/verify.py" migrated
 if [[ -x "$work/verify" ]]; then "$work/verify"; fi
)
for sdk in "$@"; do
 echo "Testing $sdk"
 case "$sdk" in
 python)
 check python3 "$root/sdk/tests/python.py"
 (cd "$work/python" && python3 "$root/sdk/tests/boundaries.py") ;;
 go)
 (cd sdk/go && CGO_CFLAGS="-I$lib" CGO_LDFLAGS="-L$lib" go build -ldflags="-w -extldflags=-Wl,-rpath,$lib" -o "$work/check-go" ./cmd/check)
 check "$work/check-go" ;;
 cpp)
 c++ -std=c++20 -Wall -Wextra -Werror -I"$lib" -Isdk/cpp/include sdk/tests/cpp.cpp "$lib/libemperordb.a" -pthread -o "$work/check-cpp"
 check "$work/check-cpp" ;;
 blood)
 sdk/blood/build.sh "$work/package"
 cp sdk/tests/check.blood "$work/package"
 (cd "$work/package" && "${BLOOD:-blood}" build emperor.main --opt 3 -o "$work/check-blood")
 check "$work/check-blood" ;;
 dotnet)
 dotnet build -o "$work/net" sdk/dotnet/Check --nologo
 check dotnet "$work/net/Check.dll" ;;
 java|kotlin)
 if [[ ! -f "$work/emperordb.jar" ]]; then
   javac --release 22 -d "$work/classes" sdk/jvm/src/main/java/dev/emperordb/*.java
   jar cf "$work/emperordb.jar" -C "$work/classes" .
 fi
 if [[ "$sdk" == java ]]; then
   javac --release 22 -cp "$work/emperordb.jar" -d "$work/javatest" sdk/tests/Check.java
   check java --enable-native-access=ALL-UNNAMED -cp "$work/emperordb.jar:$work/javatest" Check
 else
   kotlinc -cp "$work/emperordb.jar" sdk/tests/Check.kt -include-runtime -d "$work/kotlin.jar"
   check java --enable-native-access=ALL-UNNAMED -cp "$work/emperordb.jar:$work/kotlin.jar" CheckKt
 fi ;;
 swift)
 swift build --package-path sdk/swift --scratch-path "$work/swift-build" -Xcc "-I$lib" -Xlinker "$lib/libemperordb.a"
 check "$work/swift-build/debug/Check" ;;
 php) check php -d ffi.enable=1 "$root/sdk/tests/php.php" ;;
 dart)
 (cd sdk/dart && dart pub get --offline && dart analyze && dart compile exe example/check.dart -o "$work/check-dart")
 check "$work/check-dart" ;;
 ruby) check ruby -I"$root/sdk/ruby/lib" "$root/sdk/tests/ruby.rb" ;;
 zig)
 zig build-exe sdk/zig/check.zig -lc ${zig_target[@]+"${zig_target[@]}"} -I"$lib" "$lib/libemperordb.a" -femit-bin="$work/check-zig"
 check "$work/check-zig" ;;
 lua) check env LUA_PATH="$root/sdk/lua/?.lua;;" luajit "$root/sdk/tests/lua.lua" ;;
 rust) cargo test --release --manifest-path sdk/rust/Cargo.toml ;;
 *) echo "Unknown SDK $sdk" >&2; exit 2 ;;
 esac
 echo "PASS $sdk"
done
