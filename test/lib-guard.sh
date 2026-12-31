#!/bin/bash
# lib-guard.sh <program of lib-guard.c> <empty folder>: runs it with Guard Malloc on macOS with the checks of glibc on Linux and with memory of its own on Windows, and
# first makes sure that these notice one byte too many. glibc only looks at a buffer when it is freed, and only behind it.
set -u; ulimit -c 0
. "$(dirname "$0")/../lib/system.sh"
if is_windows; then guard=(env); elif [ "$(uname)" = Darwin ]; then guard=(env DYLD_INSERT_LIBRARIES=/usr/lib/libgmalloc.dylib); else guard=(env GLIBC_TUNABLES=glibc.malloc.check=3 LD_PRELOAD=libc_malloc_debug.so.0); fi
# glibc compares with a mark that depends on the address, and one address in 256 has the mark that hides the byte. So a miss has three tries.
missed() { ( "${guard[@]}" "$1" "$2" "$3" ) > /dev/null 2>&1; }
for n in 0 1 15 16 17 100 4096 5000; do missed "$1" "$2" $n && missed "$1" "$2" $n && missed "$1" "$2" $n && { echo "one byte behind $n is not noticed"; exit 1; }; done
"$1" "$2/new" memory test || { echo "too much memory"; exit 1; }
"${guard[@]}" "$1" "$2/db" 2>&1 | grep -v "^GuardMalloc"; exit "${PIPESTATUS[0]}"
