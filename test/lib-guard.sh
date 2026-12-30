#!/bin/bash
# lib-guard.sh <program of lib-guard.c> <empty folder>: runs it with Guard Malloc on macOS and with the checks of glibc on Linux, and
# first makes sure that these notice one byte too many. glibc only looks at a buffer when it is freed, and only behind it.
set -u; ulimit -c 0
if [ "$(uname)" = Darwin ]; then guard=(env DYLD_INSERT_LIBRARIES=/usr/lib/libgmalloc.dylib); else guard=(env GLIBC_TUNABLES=glibc.malloc.check=3 LD_PRELOAD=libc_malloc_debug.so.0); fi
for n in 0 1 15 16 17 100 4096 5000; do ( "${guard[@]}" "$1" "$2" $n ) > /dev/null 2>&1 && { echo "one byte behind $n is not noticed"; exit 1; }; done
"$1" "$2/new" memory test || { echo "too much memory"; exit 1; }
"${guard[@]}" "$1" "$2/db" 2>&1 | grep -v "^GuardMalloc"; exit "${PIPESTATUS[0]}"
