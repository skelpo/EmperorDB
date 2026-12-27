#!/bin/bash
# build.sh <folder of the sources> <program>: BLOOD is the compiler, version 0.0.25; BLOOD_HOME_DIR keeps its cache out of $HOME.
# Thin link-time optimisation gave the fastest program of all settings tried.
set -eu
cd "$1"; HOME=${BLOOD_HOME_DIR:-$HOME} "${BLOOD:?}" build twin.tool.main --opt 3 --lto thin --symbols -o "$2"
