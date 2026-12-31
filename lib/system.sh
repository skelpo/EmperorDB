# system.sh: what differs between the systems, for the other scripts, which read it with `.`. On Windows they run in the bash of Git.
exe="" py=python3
case $(uname) in
  Darwin) so=libemperordb.dylib a=libemperordb.a;;
  MINGW* | MSYS*) so=emperordb.dll a=emperordb.lib exe=.exe py=python;;
  *) so=libemperordb.so a=libemperordb.a;;
esac
is_windows() { [ -n "$exe" ]; }
# A folder as every program understands it: on Windows C:/... and not /c/...
whole() { if is_windows; then cygpath -am "$1"; else (cd "$1" && pwd); fi; }
# On Windows clang takes the arguments of cc, and links with the libraries of Visual Studio.
command -v cc > /dev/null 2>&1 || ! is_windows || cc() { clang -D_CRT_SECURE_NO_WARNINGS "$@"; }
command -v c++ > /dev/null 2>&1 || ! is_windows || c++() { clang++ -D_CRT_SECURE_NO_WARNINGS "$@"; }
# link_to <folder> <name>: a link to a folder; on Windows a junction, which needs no special right.
link_to() { if is_windows; then node -e 'require("fs").symlinkSync(process.argv[1], process.argv[2], "junction")' "$(whole "$1")" "$2"; else ln -s "$1" "$2"; fi; }
