# EmperorDB language samples

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings. After the program exits, run `emperordb-server data` from the directory in which it ran to share the result.

## TypeScript

[Language guide](https://emperordb.dev/languages/typescript/) · [Source](cover.mts)

```sh
cd "$(mktemp -d)"
unset EMPERORDB
npm install emperordb
cat > cover.mts <<'SOURCE'
import { open, type Bucket } from "emperordb"

const db = open("data")
const settings: Bucket = db.bucket("settings")

settings.put("cover", "Night skies")
db.commit()
db.close()
SOURCE
node --experimental-ffi cover.mts
```

## JavaScript

[Language guide](https://emperordb.dev/languages/javascript/) · [Source](cover.mjs)

```sh
cd "$(mktemp -d)"
unset EMPERORDB
npm install emperordb
cat > cover.mjs <<'SOURCE'
import { open } from "emperordb"

const db = open("data")
const settings = db.bucket("settings")

settings.put("cover", "Night skies")
db.commit()
db.close()
SOURCE
node --experimental-ffi cover.mjs
```

## Rust

[Language guide](https://emperordb.dev/languages/rust/) · [Source](cover.rs)

```sh
export EMPERORDB_LIB_DIR=/absolute/path/to/extracted-library
cd "$(mktemp -d)"
cargo new --bin cover
cd cover
cargo add emperordb
cat > src/main.rs <<'SOURCE'
use emperordb::{Database, Result};

fn main() -> Result<()> {
    let db = Database::open("data")?;
    let settings = db.bucket("settings")?;

    settings.put("cover", "Night skies")?;
    db.commit()
}
SOURCE
cargo run --release
```

## Go

[Language guide](https://emperordb.dev/languages/go/) · [Source](cover.go)

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
python3 -m venv .venv
.venv/bin/python -m pip install "$ROOT/sdk/python"
.venv/bin/python "$ROOT/site/samples/cover.py"
```

## C++

[Language guide](https://emperordb.dev/languages/cpp/) · [Source](cover.cpp)

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
c++ -std=c++20 -I"$LIB" -I"$ROOT/sdk/cpp/include" \
  "$ROOT/site/samples/cover.cpp" "$LIB/libemperordb.a" -pthread -o cover
./cover
```

## Blood

[Language guide](https://emperordb.dev/languages/blood/) · [Source](cover.blood)

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
cc -I"$LIB" "$ROOT/site/samples/cover.c" "$LIB/libemperordb.a" -pthread -o cover
./cover
```

## C#

[Language guide](https://emperordb.dev/languages/csharp/) · [Source](cover.cs)

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
php -d ffi.enable=1 "$ROOT/site/samples/cover.php"
```

## Dart

[Language guide](https://emperordb.dev/languages/dart/) · [Source](cover.dart)

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
ruby -I"$ROOT/sdk/ruby/lib" "$ROOT/site/samples/cover.rb"
```

## Zig

[Language guide](https://emperordb.dev/languages/zig/) · [Source](cover.zig)

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
LUA_PATH="$ROOT/sdk/lua/?.lua;;" luajit "$ROOT/site/samples/cover.lua"
```
