#!/bin/sh
# Use SQLite's extension headers. No link against a second copy of SQLite.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-"$here/../../out/sqlite-vfs"}
mkdir -p "$out"
case $(uname -s) in
  Darwin)
    kind=-dynamiclib
    if [ -z "${CPPFLAGS:-}" ]; then CPPFLAGS="-I$(brew --prefix sqlite)/include"; fi ;;
  Linux) kind=-shared ;;
  *) echo "Use macOS or Linux" >&2; exit 1 ;;
esac
set --
if [ -n "${EMPEROR_LIB_DIR:-}" ]; then
    set -- -DEMPEROR_EMBEDDED -I"$EMPEROR_LIB_DIR" "$EMPEROR_LIB_DIR/libemperordb.a" -pthread
fi
${CC:-cc} -std=c11 -O2 -Wall -Wextra -Werror -fPIC "$kind" ${CPPFLAGS:-} "$here/emperor.c" "$@" -o "$out/emperor.so"
