# Homepage samples

Each program opens the folder `data`, sets `settings["cover"]` to `Night skies`, commits and closes. Run one from a fresh directory. After it exits, run `emperordb-server data` from the same directory to share the result.

The commands below assume a repository checkout. Set `ROOT` at the repository root, then switch to an empty working directory. For Rust, Go, Blood, C and C++, set `LIB` to the absolute directory containing the extracted [native release](https://github.com/skelpo/EmperorDB/releases).

    ROOT="$PWD"
    LIB=/absolute/path/to/extracted-library
    cd "$(mktemp -d)"

## TypeScript

Use Node.js 26.1 or later. This runtime loads the TypeScript file directly.

    npm install emperordb
    cp "$ROOT/site/samples/cover.mts" .
    node --experimental-ffi cover.mts

## JavaScript

Use Node.js 26.1 or later.

    npm install emperordb
    cp "$ROOT/site/samples/cover.mjs" .
    node --experimental-ffi cover.mjs

## Rust

The example uses the repository's Rust declarations for the C interface.

    cp "$ROOT/site/samples/cover.rs" "$ROOT/examples/rust/emperordb.rs" .
    rustc --edition 2021 cover.rs -C link-arg="$LIB/libemperordb.a" -o cover
    ./cover

## Go

Use Go 1.20 or later with cgo and a C compiler.

    cp "$ROOT/site/samples/cover.go" .
    CGO_CFLAGS="-I$LIB" CGO_LDFLAGS="-L$LIB -lemperordb -Wl,-rpath,$LIB" go build -ldflags=-w -o cover cover.go
    ./cover

## Blood

The embedded bucket adapter commits each put before it returns. Use Blood 0.0.28 with a C compiler and the static library.

    cp "$ROOT/site/samples/"*.blood "$ROOT/integrations/native/embedded.blood" .
    mkdir -p vendor/lib
    cp "$LIB/libemperordb.a" vendor/lib/
    cc -O2 -I"$LIB" -c "$ROOT/integrations/native/bucket.c" -o bucket.o
    ar rcs vendor/lib/libedb_http.a bucket.o
    blood build emperor.main --opt 3 -o "$PWD/cover"
    ./cover

## C

    cc -I"$LIB" "$ROOT/site/samples/cover.c" "$LIB/libemperordb.a" -o cover
    ./cover

## C++ with RAII

C++17 uses a smart pointer to close the database when it leaves scope.

    c++ -std=c++17 -I"$LIB" "$ROOT/site/samples/cover.cpp" "$LIB/libemperordb.a" -o cover
    ./cover
