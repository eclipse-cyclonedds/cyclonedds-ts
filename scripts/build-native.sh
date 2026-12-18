#!/bin/sh
# Build the core, binding and independent C peers in one isolated tree.
set -eu
core=${1:?Usage: sh scripts/build-native.sh CORE_SOURCE [BUILD_DIR]}
out=${2:-build}
mkdir -p "$out"
out=$(cd "$out" && pwd)
prefix="$out/core-install"
headers=${NODE_INCLUDE_DIR:-$(node -p "require('node:path').resolve(process.execPath, '../../include/node')")}
test -f "$headers/node.h" || { echo "Set NODE_INCLUDE_DIR to the directory containing node.h" >&2; exit 1; }
set -- -DCMAKE_BUILD_TYPE=Release
if [ "$(uname -s)" = Darwin ]; then
  arch=$(node -p process.arch)
  if [ "$arch" = x64 ]; then arch=x86_64; fi
  set -- "$@" "-DCMAKE_OSX_ARCHITECTURES=$arch" -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0
fi
cmake -S "$core" -B "$out/core" "$@" -DCMAKE_INSTALL_PREFIX="$prefix" \
  -DBUILD_TESTING=OFF -DBUILD_EXAMPLES=OFF -DBUILD_DDSPERF=OFF \
  -DBUILD_IDLC=ON -DINSTALL_IDLC=ON -DENABLE_SECURITY=OFF -DENABLE_SSL=OFF
cmake --build "$out/core" --parallel
cmake --install "$out/core"
set -- "$@" "-DCMAKE_PREFIX_PATH=$prefix"
cmake -S . -B "$out" "$@" -DNODE_INCLUDE_DIR="$headers"
cmake --build "$out" --parallel
cmake -S test/interop -B "$out/interop" "$@"
cmake --build "$out/interop" --parallel
