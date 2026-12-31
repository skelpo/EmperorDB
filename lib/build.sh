#!/bin/bash
# lib/build.sh <folder>: builds the shared and the static library into the folder, with the header, and compares the header with
# what Perry says about the library. PERRY is the compiler; MARCH the level of an x86 processor, x86-64-v3 if it is not given.
# On Windows there is a third one, emperordb.dll.lib: what a program links to use the DLL.
set -eu
cd "$(dirname "$0")/.."; : "${1:?the folder}" "${PERRY:=perry}"; . lib/system.sh
mkdir -p "$1"; out=$(whole "$1")
export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-15.0} # or the library would ask for the macOS it was built on
for kind in cdylib cstaticlib; do "$PERRY" compile lib/emperordb.ts --output-type $kind ${MARCH:+--march "$MARCH"} -o "$out/$([ $kind = cdylib ] && echo $so || echo $a)" > "$out/build.log" 2>&1 || { cat "$out/build.log"; exit 1; }; done
made=$(ls "$out"/*emperordb*.h | head -1); mv "$made" "$out/made-by-perry.h"; cp include/emperordb.h "$out/"
# Both headers in one file: a function that differs is a compile error, and one that is missing does not link.
{ echo '#include <stdint.h>'; echo '#include <stdbool.h>'; echo '#define EMPEROR_BYTES uint8_t *'; echo '#define EMPEROR_OUT uint8_t *'; echo '#include "emperordb.h"'; echo '#include "made-by-perry.h"'
  echo 'const void *all[] = {'; grep -oE '\bemperor_[a-z0-9_]+\(' "$out/made-by-perry.h" | sort -u | sed 's/($/,/; s/^/(const void *)/'; echo '};'; echo 'int main(void) { return all[0] == 0; }'; } > "$out/same.c"
cc -Werror=implicit-function-declaration -Werror "$out/same.c" "$out/$a" -o "$out/same$exe"
for f in $(grep -oE '\bemperor_[a-z0-9_]+\(' "$out/emperordb.h" | sort -u); do grep -q "[ *]$f" "$out/made-by-perry.h" || { echo "$f is only in include/emperordb.h"; exit 1; }; done
for f in $(grep -oE '\bemperor_[a-z0-9_]+\(' "$out/made-by-perry.h" | sort -u); do grep -q "[ *]$f" "$out/emperordb.h" || { echo "$f is not in include/emperordb.h"; exit 1; }; done
rm -f "$out/same$exe" "$out/same.c" "$out/build.log" "$out/made-by-perry.h"
ls -l "$out" | awk 'NF > 5 { print $5, $NF }'
