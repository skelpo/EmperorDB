#!/bin/sh
# Build the embedded demos separately. The socket demos need no C library.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "$here/.." && pwd)/out/frameworks
lib=$(cd "${1:-$here/../out/lib}" && pwd)
mkdir -p "$out"
cc -std=c11 -O3 -Wall -Wextra -Werror -I"$lib" -c "$here/native/bucket.c" -o "$out/bucket.o"
ar rcs "$out/libedb_http.a" "$out/bucket.o"
(cd "$here/gin" && CGO_LDFLAGS="$out/libedb_http.a $lib/libemperordb.a" go build -mod=readonly -tags embedded -o "$out/gin-embedded" ./cmd/demo)
(cd "$here/axum" && CARGO_TARGET_DIR="$out/embedded" RUSTFLAGS="-L native=$out -L native=$lib" cargo build --locked --release --example demo --features embedded)
cp "$out/embedded/release/examples/demo" "$out/axum-embedded"

# Blood requires native archives to live within the package.
pkg=$out/blood-src
mkdir -p "$pkg/vendor/lib"
cp "$out/libedb_http.a" "$lib/libemperordb.a" "$pkg/vendor/lib/"
cp "$here/blood-http/package.lock" "$here/native/embedded.blood" "$pkg/"
sed '/^Package {/a\
    ffi: Ffi { symbols: ["edb_open", "edb_call", "edb_close"], common: Link { libs: ["edb_http", "emperordb"], lib_dirs: ["vendor/lib"] } }
' "$here/blood-http/package.blood" >"$pkg/package.blood"
sed -e 's/std.sys.Net, std.sys.Unix/Local/g' -e 's/needs { std.sys.Net }/needs { Local }/' \
    -e 's/Mutex<Bucket> {$/Mutex<Bucket> needs { Local } {/' -e 's/provide { std.sys.Host }/provide { std.sys.Host, Local }/' \
    -e '/std.sys.IoError { .. } =>/d' "$here/blood-http/app.blood" >"$pkg/app.blood"
(cd "$pkg" && "${BLOOD:-blood}" build emperor.main --opt 3 -o "$out/blood-embedded")
