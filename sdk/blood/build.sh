#!/bin/bash
# Assemble a Blood package with the native archives inside its own directory.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
lib="${EMPERORDB_LIB_DIR:?Set EMPERORDB_LIB_DIR to the native release directory}"
dest="${1:?Pass an output package directory}"
mkdir -p "$dest/vendor/lib"
cp "$here/database.blood" "$here/package.blood" "$dest/"
cp "$lib/libemperordb.a" "$dest/vendor/lib/"
cc -std=c11 -O2 -Wall -Wextra -Werror -I"$lib" -c "$here/native.c" -o "$dest/adapter.o"
ar rcs "$dest/vendor/lib/libedb_sdk.a" "$dest/adapter.o"
