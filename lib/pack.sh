#!/bin/bash
# lib/pack.sh <version> <new folder> <system>=<folder of build.sh> ...: what a release has: for each system an archive with the C library,
# one with the standalone server (`emperordb-server` in the same folder), and the package for npm with the libraries of all systems in it. Publishes nothing. Systems: darwin-arm64, linux-x64, linux-arm64, and win32-x64, which has no server yet.
#   lib/pack.sh 0.1.0 out/release darwin-arm64=out/lib linux-x64=out/lib-linux
set -eu
cd "$(dirname "$0")/.."; . lib/system.sh; v=${1:?version} to=${2:?folder}; shift 2; [ $# -gt 0 ] || { echo "no system"; exit 2; }
[ ! -e "$to" ] || { echo "$to is there already"; exit 1; }
mkdir -p "$to/npm/native" && to=$(cd "$to" && pwd); os=""
for x in "$@"; do
  system=${x%%=*} from=${x#*=}; so=libemperordb.so; also=libemperordb.a
  case $system in darwin-arm64) so=libemperordb.dylib kind='Mach-O.*arm64';; linux-x64) kind='ELF.*x86-64';; linux-arm64) kind='ELF.*aarch64';; win32-x64) so=emperordb.dll also='emperordb.lib emperordb.dll.lib' kind='PE32\+.*DLL.*x86-64';; *) echo "unknown: $system"; exit 1;; esac
  # A library of another system would only be noticed by the user.
  file "$from/$so" | grep -q "$kind" || { echo "$from/$so is not for $system"; exit 1; }
  cmp -s include/emperordb.h "$from/emperordb.h" || { echo "the header in $from is another one"; exit 1; }
  case $os in *"\"${system%-*}\""*) ;; *) os="$os${os:+, }\"${system%-*}\"";; esac
  mkdir "$to/npm/native/$system"; cp "$from/$so" "$to/npm/native/$system/"
  d=$to/emperordb-$v-$system; mkdir "$d"; cp "$from/$so" include/emperordb.h LICENSE "$d/"; sed "s/@VERSION@/$v/g" lib/native-README.md > "$d/README.md"; for f in $also; do cp "$from/$f" "$d/"; done
  if [ "$system" = win32-x64 ]; then p=""; else
  file "$from/emperordb-server" | grep -q "$kind" || { echo "$from/emperordb-server is not for $system"; exit 1; }
  p=$to/emperordb-server-$v-$system; mkdir "$p"; cp "$from/emperordb-server" LICENSE "$p/"; sed -e 's|^\*\*Development branch.*||' -e "s|](guide.md)|](https://github.com/skelpo/EmperorDB/blob/v$v/docs/guide.md)|g" -e "s|blob/main/server/|blob/v$v/server/|g" -e 's/^\*\*Development client only\.\*\* The next JavaScript client/The JavaScript client/' docs/server.md > "$p/README.md"
  fi
  # With Python: tar would write down the name of the user, and on macOS what the Finder knows about the files.
  "$py" - "$d" ${p:+"$p"} <<'P'
import sys, tarfile, os
def plain(i):
    i.uid = i.gid = 0; i.uname = i.gname = "root"; i.mode = 0o755 if i.isdir() or i.name.endswith("/emperordb-server") else 0o644
    return i
for d in sys.argv[1:]:
    with tarfile.open(d + ".tar.gz", "w:gz", format=tarfile.USTAR_FORMAT) as t: t.add(d, os.path.basename(d), filter=plain)
P
  rm -rf "${d:?}" ${p:+"$p"}
done
mkdir "$to/npm/js"; cp js/emperordb.mjs js/emperordb.d.mts js/client.mjs js/client.d.mts js/database.mjs js/library.mjs js/perry.ts js/find.mjs js/keys.mjs js/saves.mjs js/values.mjs js/wire.mjs "$to/npm/js/"; cp -R src lib include "$to/npm/"; rm -f "$to"/npm/lib/*.sh
sed "s/@VERSION@/$v/g" lib/npm-README.md > "$to/npm/README.md"
cp BENCHMARKS.md FORMATS.md LICENSE "$to/npm/"
# The engine needs calls of @perryts/native that its version on npm does not have yet, so the package brings its own copy along.
mkdir -p "$to/npm/node_modules/@perryts"; cp -R vendor/perry-native "$to/npm/node_modules/@perryts/native"; rm -rf "$to/npm/node_modules/@perryts/native/node_modules"
cat > "$to/npm/package.json" <<J
{
  "name": "emperordb",
  "version": "$v",
  "description": "An embedded database for tables, and for keys and values, for Node.js, Bun, Deno and Perry, with a client for its server",
  "license": "MIT",
  "author": "Skelpo GmbH",
  "homepage": "https://emperordb.dev",
  "repository": { "type": "git", "url": "git+https://github.com/skelpo/EmperorDB.git" },
  "keywords": ["database", "embedded", "storage", "table", "key-value", "typescript", "perry"],
  "type": "module",
  "exports": {
    ".": { "types": "./js/emperordb.d.mts", "perry": "./js/perry.ts", "default": "./js/emperordb.mjs" },
    "./client": { "types": "./js/client.d.mts", "default": "./js/client.mjs" },
    "./perry": "./lib/emperordb.ts"
  },
  "os": [$os],
  "dependencies": { "@perryts/native": "0.2.0" },
  "bundleDependencies": ["@perryts/native"]
}
J
(cd "$to/npm" && npm pack --silent --pack-destination "$to" > /dev/null); rm -rf "${to:?}/npm"
(cd "$to" && shasum -a 256 ./*gz | tee SHA256SUMS)
