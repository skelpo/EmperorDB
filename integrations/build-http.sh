#!/bin/sh
# Build the three loopback apps and (optionally) the separate SQL control program.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "$here/.." && pwd)/out/frameworks
mkdir -p "$out"
(cd "$here/axum" && CARGO_TARGET_DIR="$out/target" cargo build --locked --release --example demo)
(cd "$here/gin" && go build -mod=readonly -o "$out/gin-demo" ./cmd/demo)
if [ "${1:-}" = --sql ]; then
    (cd "$here/gin/compare" && go build -mod=readonly -o "$out/gin-compare" .)
fi
(cd "$here/blood-http" && "${BLOOD:-blood}" build emperor.main --opt 3 -o "$out/blood-demo")
