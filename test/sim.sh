#!/bin/bash
# sim.sh <folder>: a copy of the sources in which src/disk.ts is the simulated disk.
set -eu
rm -rf "$1"; mkdir -p "$1"
cp -R src test package.json "$1/"
cp test/disk.sim.ts "$1/src/disk.ts"
ln -s "$PWD/node_modules" "$1/node_modules"
