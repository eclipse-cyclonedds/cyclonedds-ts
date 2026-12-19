#!/bin/sh
set -eu
if [ -f /etc/alpine-release ]; then
  apk add --no-cache build-base cmake git linux-headers patchelf
elif [ "$(uname -s)" = Linux ]; then
  apt-get update
  apt-get install -y --no-install-recommends cmake patchelf
fi
npm ci --include=dev --omit=optional
suffix=$(node -p 'process.platform === "win32" ? ".exe" : ""')
if [ "$suffix" = .exe ]; then
  # Windows uses 16-bit wchar_t. Terminate short bounded strings after the copied data.
  patch="$PWD/.github/patches/core-terminate-bounded-wstrings.patch"
  if ! git -C build/source apply --reverse --check "$patch" 2>/dev/null; then
    git -C build/source apply "$patch"
  fi
fi
npm run build:native -- build/source
npm test
export DDSTS_C_PEER="./build/interop/ddsts_c_peer$suffix"
export DDSTS_XCDR_PEER="./build/interop/ddsts_xcdr_peer$suffix"
# Use local unicast discovery for subprocess tests on runners without multicast.
export CYCLONEDDS_URI='<CycloneDDS><Domain><General><Interfaces><NetworkInterface address="127.0.0.1"/></Interfaces><AllowMulticast>false</AllowMulticast></General><Discovery><ParticipantIndex>auto</ParticipantIndex><MaxAutoParticipantIndex>32</MaxAutoParticipantIndex><Peers><Peer Address="127.0.0.1"/></Peers></Discovery></Domain></CycloneDDS>'
npm run test:integration
# Reuse the generated types from test:integration.
node --expose-gc test/qa/stress.mjs --cycles 10
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    if [ -f /etc/debian_version ]; then
      node test/qa/serialization.mjs
      apt-get install -y --no-install-recommends python3-venv
      python3 -m venv build/qa-venv
      build/qa-venv/bin/python -m pip install --only-binary=:all: -r test/qa/requirements.txt
      DDSTS_PYTHON="$PWD/build/qa-venv/bin/python" node --test test/qa/interop.mjs
    fi ;;
  Linux-aarch64)
    if [ -f /etc/debian_version ]; then
      apt-get install -y --no-install-recommends valgrind
      sh test/qa/leaks.sh
    fi ;;
esac
npm run benchmark -- --json build/benchmark.json
npm run package:platform -- --artifacts build/native-artifacts-Release.json --core-source build/source
npm run test:package
