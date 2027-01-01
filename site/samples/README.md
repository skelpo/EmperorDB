# EmperorDB language samples

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`. After the program exits, run `emperordb-server data` from the directory in which it ran to share the result.

## TypeScript

[Language guide](https://emperordb.dev/languages/typescript/) · [Source](cover.mts)

```sh
export ROOT="$PWD"
cd "$(mktemp -d)"
npm install emperordb
cp "$ROOT/site/samples/cover.mts" .
node --experimental-ffi cover.mts
```

## JavaScript

[Language guide](https://emperordb.dev/languages/javascript/) · [Source](cover.mjs)

```sh
export ROOT="$PWD"
cd "$(mktemp -d)"
npm install emperordb
cp "$ROOT/site/samples/cover.mjs" .
node --experimental-ffi cover.mjs
```

## Rust

[Language guide](https://emperordb.dev/languages/rust/) · [Source](cover.rs)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
cargo new --bin cover
cd cover
cargo add emperordb
cp "$ROOT/site/samples/cover.rs" src/main.rs
cargo run --release
```

## Go

[Language guide](https://emperordb.dev/languages/go/) · [Source](cover.go)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
go mod init example.com/cover
go mod edit -replace github.com/skelpo/EmperorDB/sdk/go="$ROOT/sdk/go"
go get github.com/skelpo/EmperorDB/sdk/go@v0.0.0
cp "$ROOT/site/samples/cover.go" .
export CGO_CFLAGS="-I$LIB" CGO_LDFLAGS="-L$LIB"
go build -ldflags="-w -extldflags=-Wl,-rpath,$LIB" -o cover .
./cover
```

## Python

[Language guide](https://emperordb.dev/languages/python/) · [Source](cover.py)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
python3 -m venv .venv
.venv/bin/python -m pip install "$ROOT/sdk/python"
.venv/bin/python "$ROOT/site/samples/cover.py"
```

## C++

[Language guide](https://emperordb.dev/languages/cpp/) · [Source](cover.cpp)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
c++ -std=c++20 -I"$LIB" -I"$ROOT/sdk/cpp/include" \
  "$ROOT/site/samples/cover.cpp" "$LIB/libemperordb.a" -pthread -o cover
./cover
```

## Blood

[Language guide](https://emperordb.dev/languages/blood/) · [Source](cover.blood)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
"$ROOT/sdk/blood/build.sh" emperor
cp "$ROOT/site/samples/cover.blood" emperor/
cd emperor
blood build emperor.main --opt 3 -o "$PWD/cover"
./cover
```

## C

[Language guide](https://emperordb.dev/languages/c/) · [Source](cover.c)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
cc -I"$LIB" "$ROOT/site/samples/cover.c" "$LIB/libemperordb.a" -pthread -o cover
./cover
```

## C#

[Language guide](https://emperordb.dev/languages/csharp/) · [Source](cover.cs)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
dotnet new console -n Cover -f net10.0
cd Cover
dotnet add reference "$ROOT/sdk/dotnet/EmperorDB/EmperorDB.csproj"
cp "$ROOT/site/samples/cover.cs" Program.cs
dotnet run
```

## Java

[Language guide](https://emperordb.dev/languages/java/) · [Source](cover.java)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
javac --release 22 -d classes "$ROOT"/sdk/jvm/src/main/java/dev/emperordb/*.java
jar cf emperordb.jar -C classes .
javac --release 22 -cp emperordb.jar -d . "$ROOT/site/samples/cover.java"
java --enable-native-access=ALL-UNNAMED -cp emperordb.jar:. Cover
```

## Kotlin

[Language guide](https://emperordb.dev/languages/kotlin/) · [Source](cover.kt)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
javac --release 22 -d classes "$ROOT"/sdk/jvm/src/main/java/dev/emperordb/*.java
jar cf emperordb.jar -C classes .
kotlinc -cp emperordb.jar "$ROOT/site/samples/cover.kt" -include-runtime -d cover.jar
java --enable-native-access=ALL-UNNAMED -cp emperordb.jar:cover.jar CoverKt
```

## Swift

[Language guide](https://emperordb.dev/languages/swift/) · [Source](cover.swift)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
cp -R "$ROOT/sdk/swift/Sources" .
cp "$ROOT/sdk/swift/Package.swift" .
cp "$ROOT/site/samples/cover.swift" Sources/Check/main.swift
swift run -Xcc "-I$LIB" -Xlinker "$LIB/libemperordb.a" Check
```

## PHP

[Language guide](https://emperordb.dev/languages/php/) · [Source](cover.php)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
php -d ffi.enable=1 "$ROOT/site/samples/cover.php"
```

## Dart

[Language guide](https://emperordb.dev/languages/dart/) · [Source](cover.dart)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
mkdir -p example
cp -R "$ROOT/sdk/dart/lib" .
cp "$ROOT/sdk/dart/pubspec.yaml" .
cp "$ROOT/site/samples/cover.dart" example/cover.dart
dart pub get --offline
dart run example/cover.dart
```

## Ruby

[Language guide](https://emperordb.dev/languages/ruby/) · [Source](cover.rb)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
ruby -I"$ROOT/sdk/ruby/lib" "$ROOT/site/samples/cover.rb"
```

## Zig

[Language guide](https://emperordb.dev/languages/zig/) · [Source](cover.zig)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
cd "$(mktemp -d)"
cp "$ROOT/sdk/zig/emperordb.zig" "$ROOT/site/samples/cover.zig" .
if [ "$(uname)" = Darwin ]; then
  zig build-exe cover.zig -target aarch64-macos.15.0 -lc -I"$LIB" "$LIB/libemperordb.a"
else
  zig build-exe cover.zig -lc -I"$LIB" "$LIB/libemperordb.a"
fi
./cover
```

## LuaJIT

[Language guide](https://emperordb.dev/languages/lua/) · [Source](cover.lua)

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
LUA_PATH="$ROOT/sdk/lua/?.lua;;" luajit "$ROOT/site/samples/cover.lua"
```
