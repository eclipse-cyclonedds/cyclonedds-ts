#!/bin/sh
set -eu
if [ -f /etc/alpine-release ]; then
  apk add --no-cache build-base cmake git linux-headers patchelf
elif [ "$(uname -s)" = Linux ]; then
  apt-get update
  apt-get install -y --no-install-recommends cmake patchelf
fi
npm ci --include=dev --omit=optional
npm run build:native -- build/source
npm test
suffix=$(node -p 'process.platform === "win32" ? ".exe" : ""')
export DDSTS_C_PEER="./build/interop/ddsts_c_peer$suffix"
export DDSTS_XCDR_PEER="./build/interop/ddsts_xcdr_peer$suffix"
npm run test:integration
npm run benchmark -- --json build/benchmark.json
npm run package:platform -- --artifacts build/native-artifacts-Release.json --core-source build/source
npm run test:package
