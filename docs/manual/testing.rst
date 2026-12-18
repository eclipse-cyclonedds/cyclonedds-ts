Building, testing and benchmarking
===================================

.. index:: benchmarks, interoperability

Build the release configuration
-------------------------------

Use Node.js 20 or later with headers, npm, Git, CMake 3.20 or later and
C99 and C++17 compilers. Run the following in a fresh checkout. Set
``NODE_INCLUDE_DIR`` if the headers are outside the Node.js installation.

.. code-block:: console

   $ npm ci --include=dev --omit=optional
   $ git clone --depth 1 --branch "$(node scripts/core-ref.mjs)" https://github.com/eclipse-cyclonedds/cyclonedds.git build/source
   $ npm run build:native -- build/source
   $ npm test
   $ export DDSTS_C_PEER="$PWD/build/interop/ddsts_c_peer"
   $ export DDSTS_XCDR_PEER="$PWD/build/interop/ddsts_xcdr_peer"
   $ npm run test:integration

On Windows use Visual Studio 2022 with the C++ workload and tools for the
architecture of your Node.js process. The build helper uses npm's node-gyp
to install the matching Node.js headers and import library. For offline use,
set both ``NODE_INCLUDE_DIR`` and ``NODE_LIBRARY``. In PowerShell set the peer
paths before running the integration tests.

.. code-block:: powershell

   $env:DDSTS_C_PEER = "$PWD/build/interop/ddsts_c_peer.exe"
   $env:DDSTS_XCDR_PEER = "$PWD/build/interop/ddsts_xcdr_peer.exe"

Development follows the core master branch. A release tag selects the
matching numeric core tag. CMake requires the exact package version.
The integration suite uses UDP discovery. The two environment variables
enable independent C peers for cross-language tests. Check the skipped
test count before accepting results.

Run benchmarks
--------------

.. code-block:: console

   $ npm run benchmark -- --iterations 5000 --warmup 500 --json build/benchmark.json

Each case warms up before measuring. The default counts are shown above.
The generated HelloWorld message has a fixed ID and string and an octet
sequence of 32, 256 or 1024 bytes. Payload size counts sequence bytes only.
Both XCDR1 and XCDR2 run the following operations.

* Encode serializes the same object into a new buffer.
* Decode deserializes a buffer prepared outside the timed loop.
* Local write plus take uses a matched reliable writer and reader in one
  participant. It includes both codec operations and native calls.
  It excludes discovery and measures no network round trip.

The table reports operations per second over the entire measured loop,
including timing overhead, and the 50th, 95th and 99th percentiles of
individual operation durations in microseconds. The runner checks the last
result of each case and fails on a missing local sample. JSON includes
the Node.js version, OS, architecture and run counts. Compare repeated runs
on the same idle host with the same runtime and build settings. Shared CI
runners can vary substantially. The workflow retains reports for inspection.

Sustained listener throughput
-----------------------------

.. code-block:: console

   $ npm run benchmark -- --duration 5000 --batch 64 --json build/throughput.json

The additional encode case uses a Node.js Buffer with the same bytes as
the number array. Each sustained case warms up for 100 ms and then runs
for the requested number of milliseconds. Defaults are 1000 ms and 32
samples per burst. Use zero duration to skip sustained measurements.

One reliable writer sends a burst to a local reader. A native notification
wakes the JavaScript listener, which takes the burst and checks sequence
numbers, payload length and boundary bytes before sending the next one.
Only one burst is outstanding. The report includes samples per second,
payload MiB per second, median and p99 whole-burst latency, and p99 Node.js
event-loop delay sampled at 1 ms resolution. These measurements include
JavaScript scheduling and validation. They do not measure transport between
hosts.
