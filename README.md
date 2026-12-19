# TypeScript Binding for Eclipse Cyclone DDS

[![Website](https://img.shields.io/badge/web-cyclonedds.io-blue)](https://cyclonedds.io)
[![Community](https://img.shields.io/badge/discord-join%20community-5865f2)](https://discord.gg/BkRYQPpZVV)
[![npm](https://img.shields.io/npm/v/@eclipse-cyclonedds/cyclonedds?logo=npm)](https://www.npmjs.com/package/@eclipse-cyclonedds/cyclonedds)
[![Downloads](https://img.shields.io/npm/dm/@eclipse-cyclonedds/cyclonedds?logo=npm)](https://www.npmjs.com/package/@eclipse-cyclonedds/cyclonedds)
[![Code Coverage](https://codecov.io/gh/eclipse-cyclonedds/cyclonedds-ts/graph/badge.svg)](https://codecov.io/github/eclipse-cyclonedds/cyclonedds-ts)

The official TypeScript binding for [Eclipse Cyclone DDS](https://github.com/eclipse-cyclonedds/cyclonedds), built for Node.js applications.

## Quick Start

Install the package from your project directory once it is published:

```sh
npm install @eclipse-cyclonedds/cyclonedds
```

npm installs the matching native runtime and IDL compiler automatically. See the [TypeScript manual](docs/manual/index.rst) for more examples.

## Example

Save this as `Hello.idl`:

```idl
module Demo {
  @final struct Message {
    long id;
    string text;
  };
};
```

Add these entries to `scripts` in your `package.json`:

```json
{
  "scripts": {
    "prestart": "idlts Hello.idl -o generated",
    "start": "node hello.mjs"
  }
}
```

Add `/generated/` to your `.gitignore` and commit the IDL file and application code.

Save this as `hello.mjs` to send and receive a DDS sample in one process:

```js
import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { Demo_MessageType } from './generated/Hello.mjs';

const participant = new DomainParticipant(0);
try {
  const topic = participant.createTopic('Hello', Demo_MessageType);
  const reader = topic.createReader({ reliability: 'reliable' });
  const writer = topic.createWriter({ reliability: 'reliable' });

  writer.write({ id: 1, text: 'Hello from TypeScript!' });
  const sample = reader.takeOne();
  if (!sample) throw new Error('No DDS sample received');
  console.log(`${sample.id}: ${sample.text}`);
} finally {
  participant.close();
}
```

```sh
npm start
```

npm runs `prestart` first to generate the mappings, then starts the app. It prints `1: Hello from TypeScript!`. The `.mjs` mapping runs directly in Node.js. In a TypeScript project, you can run generation from `prebuild` and compile the generated `.ts` mapping alongside your application.

You can also run `npx idlts Hello.idl -o generated` followed by `node hello.mjs` directly.

## Platform packages

`@eclipse-cyclonedds/cyclonedds` contains the JavaScript API, TypeScript declarations, CDR codec, and compiler launcher. npm selects a companion package for the installation machine:

| Platform | Native package |
|---|---|
| macOS ARM64 | `@eclipse-cyclonedds/darwin-arm64` |
| macOS x64 | `@eclipse-cyclonedds/darwin-x64` |
| Linux ARM64, glibc | `@eclipse-cyclonedds/linux-arm64-gnu` |
| Linux x64, glibc | `@eclipse-cyclonedds/linux-x64-gnu` |
| Linux ARM64, musl | `@eclipse-cyclonedds/linux-arm64-musl` |
| Linux x64, musl | `@eclipse-cyclonedds/linux-x64-musl` |
| Windows ARM64 | `@eclipse-cyclonedds/win32-arm64` |
| Windows x64 | `@eclipse-cyclonedds/win32-x64` |

Each companion includes the Node-API addon, Cyclone DDS core and IDL libraries, the `idlc` executable, and the C TypeScript generator plugin. Shared-library paths are relocated within the package. End users do not need CMake, a C/C++ compiler, or a separate Cyclone DDS installation. No install scripts download binaries or compile source. Build tools remain development dependencies of this repository.

All companion dependencies are pinned to the exact shared wrapper/core version, which is also checked by the loader. Keep npm optional dependencies enabled. Missing, incomplete, mismatched, and unsupported platform packages produce explicit errors. Use npm 10 or later for Linux libc selection. Package selection follows the architecture of the running Node.js executable.

The glibc package metadata records the build host's glibc version as a conservative minimum, checked at runtime. Node-API version 8 is used. See the [Electron example](examples/electron/README.md) for a desktop integration and packaging walkthrough.

The compiler runs on the development machine; the native runtime must match the deployment machine. Generated `.ts` and `.mjs` files are portable. For cross-platform deployment, install dependencies on the target platform rather than copying `node_modules` from the development machine. For a production install without compiler tools, a separate runtime-only distribution may be added later; the initial companion contains both.

The workflow assembles and tests archives by default. Registry publication requires a release tag and explicit enablement. Local archives can be installed together before publication.

```sh
# Example for macOS ARM64; substitute the companion for your machine.
npm install /path/to/eclipse-cyclonedds-darwin-arm64-11.1.1.tgz /path/to/eclipse-cyclonedds-cyclonedds-11.1.1.tgz
```

## Build from source

Requirements: Node.js 20+, npm, CMake 3.20+, a C99/C++17 compiler, Node.js development headers, and the matching **Cyclone DDS C core with its IDL compiler and development libraries** (`BUILD_IDLC=ON`, `INSTALL_IDLC=ON`). Development targets the core's `master` branch. The C++ language wrapper is not needed.

### Shared version policy

The core and language wrappers share one numeric version. `package.json` is the version source for this wrapper; CMake reads it directly, and `package-lock.json` must match. This development checkout is version **11.1.1**; it builds against core `master` whatever version that reports.

- **Development checkout:** build against Cyclone DDS `master`.
- **Tagged release `X.Y.Z` (or `vX.Y.Z`):** the package version must be `X.Y.Z`, and build against core tag `X.Y.Z`. For example, a wrapper release `11.0.1` uses core `11.0.1`; it has no separate wrapper version number.
- **Version mismatch:** stop the build. The addon and interoperability peer require the exact shared core version because the native serialization adapter uses internal core APIs.

`scripts/core-ref.mjs` selects the core ref for branch, pull request, and tag builds. The script also detects local release tags at `HEAD`. Branch and pull request builds accept any core `master` version. Before tagging a release, set the package version, exact optional platform dependency versions, and lockfile together with `npm run release:version -- X.Y.Z`; the tag build then requires the identical core tag.

For a release source archive without Git metadata, supply the release tag explicitly: use `node scripts/core-ref.mjs --tag 11.0.1` when selecting the core and `-DCYCLONEDDS_TS_RELEASE_TAG=11.0.1` when configuring CMake. The tag must match that archive's package version.

From this repository, select the core branch or matching release tag and build it first:

```sh
CYCLONEDDS_CORE_REF=$(node scripts/core-ref.mjs)
git clone --branch "$CYCLONEDDS_CORE_REF" --depth 1 https://github.com/eclipse-cyclonedds/cyclonedds.git /tmp/cyclonedds-core
cmake -S /tmp/cyclonedds-core -B /tmp/cyclonedds-core-build \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX=/tmp/cyclonedds-core-install \
  -DBUILD_EXAMPLES=OFF -DBUILD_TESTING=OFF -DBUILD_DDSPERF=OFF \
  -DBUILD_IDLC=ON -DINSTALL_IDLC=ON
cmake --build /tmp/cyclonedds-core-build --parallel
cmake --install /tmp/cyclonedds-core-build
```

Then, from this repository:

```sh
npm ci
npm run build
cmake -S . -B build \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PREFIX_PATH=/tmp/cyclonedds-core-install \
  -DNODE_INCLUDE_DIR=/absolute/path/to/node/include/node
cmake --build build --parallel
npm run generate:example
```

`NODE_INCLUDE_DIR` must contain `node_api.h`. Use your Node installation's development headers (for example `/usr/include/node` on many Linux systems); Node-API version 8 is used. On Windows also supply `-DNODE_LIBRARY=C:/path/to/node.lib`. The release helper `npm run build:native -- path/to/cyclonedds` selects Visual Studio for the current Node architecture and uses npm’s bundled node-gyp to obtain matching headers and node.lib. Set both `NODE_INCLUDE_DIR` and `NODE_LIBRARY` for an offline Windows build. Use `--config Release` for manual Visual Studio builds.

Use a fresh build directory when switching core branches or versions so cached tools and libraries cannot come from a previous installation.

Both `BUILD_DDSLIB` (Node addon) and `BUILD_IDLLIB` (IDL backend) default to `ON`. Set `-DBUILD_DDSLIB=OFF` to build only the generator; Node development headers are unnecessary in that configuration.

The default addon location is `build/ddsts.node`. Set `CYCLONEDDS_TS_NATIVE` to an absolute `.node` file path if you build elsewhere. Keep Cyclone DDS's shared library available to the dynamic loader when deploying. Released platform packages bundle their required native binaries. Source builds use the matching core installation configured in CMake.

## Diagnostics and examples

In an application with `@eclipse-cyclonedds/cyclonedds` installed, check the native addon
and compiler, validate an IDL file without keeping generated files, or
list discovered endpoints while your application runs.

```sh
npx ddsts doctor
npx idlts --check Reading.idl
npx ddsts inspect --domain 0 --topic HelloWorld --timeout 3000 --json
```

Both `ddsts` commands support `--json`. In a source checkout, use
`node src/cli/ddsts.mjs` in place of `npx ddsts`. After the native build,
`npm run examples` runs the [keyed sensor](examples/instances/lifecycle.mjs),
[QoS mismatch](examples/diagnostics/matching.mjs) and
[loaned frame](examples/loans/frames.mjs) examples.
See the [troubleshooting guide](docs/manual/howtos/diagnostics.rst).

## Generate an IDL mapping

```idl
module HelloWorld {
  @final
  struct Msg {
    long userID;
    string<256> message;
    sequence<octet, 1024> payload;
  };
};
```

The primary compiler interface is the same as the other Cyclone language mappings:

```sh
idlc -l ts -o generated HelloWorld.idl
```

`idlc` loads `libcycloneddsidlts.so` on Linux, `libcycloneddsidlts.dylib` on macOS, or `cycloneddsidlts.dll` on Windows. This C backend links against `CycloneDDS::idl` and implements the compiler's `generate` and `generator_options` plugin entry points. Cyclone's frontend handles preprocessing, parsing, semantic checks, name resolution, annotations, and the AST. The optional `--lower-bitsets` launcher mode translates bitset declarations before native compilation.

Install the plugin with CMake, then make its library directory discoverable to `idlc` (for example `LD_LIBRARY_PATH` on Linux, `DYLD_LIBRARY_PATH` on macOS, or `PATH` on Windows):

```sh
cmake --install build --prefix /tmp/cyclonedds-ts-install
# Linux; use DYLD_LIBRARY_PATH instead on macOS.
export LD_LIBRARY_PATH="/tmp/cyclonedds-ts-install/lib:${LD_LIBRARY_PATH:-}"
idlc -l ts -o generated examples/helloworld/HelloWorld.idl
```

An uninstalled plugin can also be selected by full path:

```sh
# Linux; substitute the .dylib or .dll filename on other platforms.
idlc -l "$PWD/build/lib/libcycloneddsidlts.so" -o generated examples/helloworld/HelloWorld.idl
```

The npm executable `idlts` is a convenience launcher for this same native compiler. It selects the installed companion's bundled compiler and plugin. In a source checkout, a local CMake build takes precedence and the launcher reads `build/idlts-config.json` to select the matching `idlc` executable and backend. It also forwards `-I`, `-D`, and other `idlc` options:

```sh
node src/idlts/cli.mjs examples/helloworld/HelloWorld.idl -o examples/helloworld/generated
# Equivalent native import override:
idlc -l ts -f ts-runtime=@eclipse-cyclonedds/cyclonedds -o generated HelloWorld.idl
```

Set `CYCLONEDDS_IDLC` and `CYCLONEDDS_IDLTS_BACKEND` to explicit executable/library paths when needed, or set `CYCLONEDDS_IDLTS_CONFIG` to the configuration JSON from a custom build directory. Multi-configuration generators place it at `build/<configuration>/idlts-config.json`. The launcher's `--runtime <module>` translates to `idlc -f ts-runtime=<module>`.

The backend emits `.ts` and `.mjs` mappings. TypeScript files contain types and typed serialization support; JavaScript projects can import the `.mjs` files directly. Compile generated `.ts` files alongside your sources. Module names are flattened with `_` for exported identifiers (`HelloWorld_Msg`, `HelloWorld_MsgType`); DDS type names remain scoped (`HelloWorld::Msg`). Included declarations are emitted into the same mapping, so it is self-contained. The generated modules export resolved integer, floating-point, boolean, string and enum constants. Schema fingerprints are computed from the generated type name and schema by the runtime.

The installed CMake package exposes the same generic driver integration used by the C++ mapping:

```cmake
find_package(CycloneDDS-TS 11.1.1 EXACT REQUIRED)
idlts_generate(TARGET message_types
  FILES "${CMAKE_CURRENT_SOURCE_DIR}/HelloWorld.idl"
  OUTPUT_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated")
```

Supply the installation prefixes of both the core and this wrapper in `CMAKE_PREFIX_PATH`. Alternatively include `src/idlts/Generate.cmake` directly and set `IDLTS_BACKEND` to a built plugin library. `idlts_generate()` calls Cyclone's `idlc_generate_generic()` with the TypeScript backend and `.ts`/`.mjs` suffixes. It accepts `INCLUDES`, `DEFINES`, `FEATURES`, `WARNINGS`, `BASE_DIR`, `DEFAULT_EXTENSIBILITY`, `RUNTIME`, and additional file `DEPENDS`. Add included IDL files to `DEPENDS` when changes should trigger regeneration. It defaults to final extensibility. Build `message_types_generate` to generate files, or link the `message_types` interface target to a CMake consumer. In this repository, `cmake --build build --target helloworld_types_generate` generates the example mappings.

## Use from Node.js

Use the main npm package or the local package archives described above. A local source checkout can also be linked after building it, for example `npm install /absolute/path/to/cyc-ts`.

```ts
import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { HelloWorld_MsgType } from './generated/HelloWorld.js';

using participant = new DomainParticipant(0);
const topic = participant.createTopic('HelloWorld', HelloWorld_MsgType);
const qos = { reliability: 'reliable', historyDepth: 8 } as const;
const reader = topic.createReader(qos);
const writer = topic.createWriter(qos);

writer.write({ userID: 1, message: 'Hello from Node.js', payload: [1, 2, 3] });

for await (const sample of reader.samples({ signal: AbortSignal.timeout(10_000) })) {
  console.log(sample.message);
  break;
}
```

`write()` validates and serializes before entering native code. `take(maxSamples = 32)` returns available valid data immediately. `samples()` uses native DDS notifications by default, supports cancellation and yields between batches. Set `pollIntervalMs` only if you want an additional timer fallback. DDS writes are synchronous and reliable backpressure may block up to the configured native maximum blocking time (100 ms by default for explicit reliable delivery).

Participants own topics; topics own writers and readers in the TypeScript API. Closing a parent closes its children. Close is idempotent; further operations on closed entities throw. JavaScript has no destructors, so close entities explicitly. Entities and loaned sample batches implement `Symbol.dispose`: a `using` declaration (TypeScript 5.2 or later, or Node.js 24 in plain JavaScript) closes them at the end of the scope, even after an exception. Otherwise use `try/finally`. See [Endpoint QoS](#endpoint-qos) for the available policies.

Run the example in two terminals, starting the subscriber first:

```sh
node examples/helloworld/subscriber.mjs
node examples/helloworld/publisher.mjs
```

Cyclone's normal configuration mechanism, including `CYCLONEDDS_URI`, applies. Separate processes must share a DDS domain and have working discovery/network configuration.

For octet sequences and fixed octet arrays, regenerate your mappings and pass
a `Buffer`, `Uint8Array` or number array. The decoder returns independent
number arrays. The codec writes UTF-8 directly into the output buffer and
borrows the exact input range only for the duration of a synchronous decode.

## Read, take and wait for data

`read()` retains samples and marks them read. `take()` removes them. Use
`readWithInfo()` or `takeWithInfo()` for sample, view and instance states,
including lifecycle notifications. Rebuild the native addon after upgrading.

```ts
const unread = reader.createReadCondition({ sampleState: 'not-read' });
const stop = participant.createGuardCondition();
const waitset = participant.createWaitSet().attach(unread).attach(stop);
try {
  const ready = await waitset.wait(5000);
  if (ready.includes(unread)) console.log(unread.take());
} finally {
  waitset.close();
  unread.close();
  stop.close();
}
```

Use `reader.createQueryCondition(sample => sample.userID === 42)` for a
selective view of one reader, or create independent readers with
`topic.createContentFilteredTopic('selected', sample => sample.userID === 42).createReader()`.
Predicates run locally in JavaScript after native history admission.

Readers and writers support status conditions and replaceable listeners.
For example, `reader.setListener({ dataAvailable: r => console.log(r.take()) })`
dispatches on the Node event loop. Call `reader.setListener()` to unsubscribe.
See [conditions and listeners](docs/manual/api/conditions.rst) for timing,
cancellation and filtering behavior.

## Electron integration example

The [Electron chat example](examples/electron/README.md) keeps DDS in the main process and exposes publishing and subscriptions through a sandboxed preload bridge. It includes a browser-only UI, a separate Node.js peer, automated UI/IPC/DDS checks, and a self-contained packaging script.

After building this repository, use Node.js 22.12+ to run:

```sh
cd examples/electron
npm ci
npm run setup:electron
npm start
```

Start a second app instance or `npm run peer` to exchange DDS messages. See the example README for configuration, native binary packaging, and testing instructions.

## Built-in discovery and explicit groups

Use a [built-in reader](docs/manual/api/discovery.rst) to discover participants,
topics, publications and subscriptions without subscribing to application data.

```ts
const publications = participant.createBuiltinReader('DCPSPublication');
for (const peer of publications.read()) {
  console.log(peer.topicName, peer.participantKey, peer.qos.partitions);
}

const publisher = participant.createPublisher({ partitions: ['plant/east'] });
const subscriber = participant.createSubscriber({ partitions: ['plant/*'] });
const writer = publisher.createWriter(topic);
const reader = subscriber.createReader(topic);
console.log(writer.publicationMatchedStatus(), reader.subscriptionMatchedStatus());
```

Discovery is asynchronous. Use a WaitSet or `publications.samples()` to
observe later arrivals. See [group ownership](docs/manual/api/domain.rst),
[QoS policies](docs/manual/api/core.rst) and [status getters](docs/manual/api/conditions.rst).

## XTypes discovery and compatibility

Regenerate your IDL mappings to enable XTypes. With Cyclone DDS type library support, `idlts` embeds the compiler's serialized TypeInformation and TypeMapping in each generated struct and union type support. The mapping contains Minimal and Complete TypeObjects and their dependencies. Both keyed and unkeyed endpoints advertise the compiler's type identity. Cyclone handles type discovery and assignability checks. The TypeScript codec still handles the payload.

Use a reader's `typeConsistency` policy to control which writers can match. For example, these endpoints share a partition and require an exact type match.

```ts
const writer = topic.createWriter({
  partitions: ['factory/east'],
  reliability: 'reliable',
  maxBlockingTimeMs: 200,
  deadlineMs: 500
});

const reader = topic.createReader({
  partitions: ['factory/*'],
  reliability: 'reliable',
  deadlineMs: 1000,
  typeConsistency: {
    kind: 'disallow-coercion',
    forceTypeValidation: true
  }
});

console.log(reader.matchedCount);
for (const peer of reader.matchedEndpoints()) {
  console.log(peer.topicName, peer.typeName, peer.minimalTypeId, peer.completeTypeId);
}
console.log(reader.incompatibleQosStatus());
```

Discovery is asynchronous. `matchedCount` and `matchedEndpoints()` are snapshots, and a peer may disappear between calls. Each result includes a local `bigint` endpoint handle. Type identifiers are absent when the peer supplies no type information. On a writer these APIs report readers, and on a reader they report writers.

- `allow-coercion` (the default) lets Cyclone match assignable schemas, including supported appendable and mutable evolution. It accepts the boolean options `ignoreSequenceBounds`, `ignoreStringBounds`, `ignoreMemberNames` and `preventTypeWidening`. The first two default to true and the others to false. The local codec always enforces its own bounds.
- `disallow-coercion` requires equal Minimal TypeIdentifiers when available. Set `forceTypeValidation: true` with either mode to reject peers without type information. Otherwise Cyclone can fall back to type names.
- Cyclone DDS 11.1 can discard key-only lifecycle messages when `preventTypeWidening: true` is set on a keyed mutable reader. The wrapper rejects that combination. Use `disallow-coercion` for exact matching.
- `TypeSupport.xtypes` exposes the hex-encoded `typeInformation` and `typeMapping` blobs. Pass `-t` to omit generated metadata. Unkeyed mappings without metadata use name-based discovery. Keyed topics still require the native dynamic type API and may advertise its derived metadata. A union label outside the signed 32-bit TypeObject range causes a generator warning and omission of metadata for that union and containing types.

## Endpoint QoS

Set policies when creating a reader or writer. Durations use whole milliseconds. Omit a setting to use the native default unless a wrapper default is listed below.

| Policy | Applies to | Values and behavior |
|---|---|---|
| `partitions` | Both | Array of partition names on the implicit publisher or subscriber. Supports DDS wildcards. |
| `reliability`, `maxBlockingTimeMs` | Both | `best-effort` or `reliable`. Explicit reliable delivery defaults to 100 ms maximum blocking time. |
| `durability` | Both | `volatile` or `transient-local` |
| `history`, `historyDepth` | Both | `keep-last` with a positive depth, or `keep-all` without a depth |
| `resourceLimits` | Both | Positive `maxSamples`, `maxInstances` and `maxSamplesPerInstance`. Omitted limits are unlimited. |
| `deadlineMs`, `latencyBudgetMs` | Both | The writer's offered duration must be at most the reader's requested duration. |
| `liveliness`, `livelinessLeaseDurationMs` | Both | `automatic`, `manual-by-participant` or `manual-by-topic`. For manual modes call `participant.assertLiveliness()` or `writer.assertLiveliness()` within the lease. |
| `ownership` | Both | `shared` or `exclusive` |
| `destinationOrder` | Both | `reception-timestamp` or `source-timestamp` |
| `dataRepresentation` | Both | `xcdr1` or `xcdr2`, subject to IDL restrictions |
| `typeConsistency` | Reader | XTypes matching rules described above |
| `timeBasedFilterMs` | Reader | Minimum separation per instance, no greater than the deadline |
| `lifespanMs` | Writer | Maximum age of samples |
| `ownershipStrength` | Writer | Signed 32-bit strength for exclusive ownership |
| `transportPriority` | Writer | Signed 32-bit transport hint |
| `autodisposeUnregisteredInstances` | Writer | Automatically dispose on unregister, true by default |

Use `incompatibleQosStatus()` on either endpoint to inspect `totalCount`, `totalCountChange`, `lastPolicyId` and `lastPolicy`. Reading the status resets the change count. Disjoint partitions prevent matching without generating a QoS incompatibility event.

## Keyed topics and instance lifecycle

Mark one or more fields with `@key`. Each distinct combination of key values identifies a DDS instance with its own history and lifecycle.

```idl
@final struct Reading {
  @key unsigned long sensor;
  @key string<32> site;
  double temperature;
};
```

Generate the mapping with `npx idlts Reading.idl -o generated`. Keyed topics require a Cyclone DDS build with type library support. The addon builds a dynamic type from the generated schema so the DDS core can extract keys, calculate key hashes and send lifecycle messages.

```ts
import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { ReadingType } from './generated/Reading.js';

const participant = new DomainParticipant();
try {
  const topic = participant.createTopic('Readings', ReadingType);
  const writer = topic.createWriter({ autodisposeUnregisteredInstances: false });
  const reader = topic.createReader();
  const key = { sensor: 3, site: 'Hamburg' };
  const handle = writer.registerInstance(key);
  writer.write({ ...key, temperature: 19.5 });
  console.log(reader.takeWithInfo());

  writer.dispose(handle);
  console.log(reader.takeWithInfo());
  writer.write({ ...key, temperature: 20 }); // Revives the instance.
  writer.unregisterInstance(key);
} finally {
  participant.close();
}
```

- A write implicitly registers its instance. Use `registerInstance(key)` to obtain a handle before writing. Readers and writers provide `lookupInstance(key)`, which returns a local `bigint` handle or `undefined` for an unknown key.
- Pass all key fields or a full sample. The runtime validates key fields and ignores the remaining payload for lifecycle operations. For a struct-valued key supply the full nested value.
- Both `dispose` and `unregisterInstance` accept key fields or a handle obtained through that writer's registration or lookup. Unregistering invalidates that writer's cached handle. Handles are local to DDS and should not be persisted or transmitted.
- Writers dispose on unregister by default. Set `autodisposeUnregisteredInstances: false` to allow a live instance to transition to `no-writers` when its last writer unregisters.
- `takeWithInfo()` returns `{ data, info }` entries. The info contains `instanceHandle`, `validData` and `instanceState` (`alive`, `disposed` or `no-writers`). State-only notifications have undefined data. DDS may report the current state on an unread payload. All take methods consume samples, so use `takeWithInfo()` consistently when tracking lifecycle events.

## XCDR1, XCDR2 and extensible types

The generator preserves the IDL extensibility, member IDs (including `@id` and `@autoid(HASH)`), `@must_understand`, and allowed data representations resolved by Cyclone's frontend.

| Type graph | Supported representations | Default writer representation |
|---|---|---|
| Final types only | XCDR1 and XCDR2, subject to IDL restrictions | XCDR1 when allowed |
| Appendable or mutable types with supported boundaries | XCDR1 and XCDR2, subject to IDL restrictions | XCDR2 when allowed |
| Nested appendable values without an independent boundary | XCDR2 | XCDR2 |

Regenerate existing mappings to enable XCDR1 for extensible types. XCDR1 uses plain CDR for appendable samples and parameter lists for mutable samples. The decoder accepts short and extended parameter headers. An appendable value needs its own sample or optional parameter boundary in XCDR1.

```idl
@appendable
struct Reading {
  long sensor;
  double temperature;
};

@mutable
struct Status {
  @id(10) long sensor;
  @id(30) string message;
  @id(50) @must_understand boolean valid;
};
```

Generate these normally with `idlc -l ts` or `npx idlts`. Mutable members are matched by their resolved IDs rather than declaration order. Unknown members without `must_understand` are skipped; absent required members receive their type defaults, and absent optional members are omitted. Unknown `must_understand` members and missing known non-optional `must_understand` members reject the sample. Appendable readers skip trailing fields from newer writers and default missing trailing fields from older writers. Malformed delimiters, member lengths, and duplicate mutable IDs are rejected.

Select XCDR2 explicitly for a final type's writer with:

```ts
const writer = topic.createWriter({ reliability: 'reliable', dataRepresentation: 'xcdr2' });
const reader = topic.createReader({ reliability: 'reliable' });
```

Readers accept all representations supported by their type unless `dataRepresentation` restricts them to one. Writers select one representation, and `write()` uses the matching TypeScript serializer. Unsupported choices fail when the endpoint is created. For direct serialization, `TypeSupport.serialize(value, { representation: 'xcdr2', endianness: 'big' })` selects both explicitly; deserialization detects them from the encapsulation header.

## Enums, typedefs, unions and optional members

The generator exports enum constants in both TypeScript and JavaScript. In TypeScript the enum name also denotes the union of its numeric values. A `typedef` produces a TypeScript alias. The codec follows the underlying type, including sequence bounds and fixed array dimensions.

```idl
enum Mode { Idle, @value(4) Active, Paused };
typedef sequence<Mode, 4> History;

@final union Choice switch (Mode) {
  case Idle: long count;
  case Active: string<32> text;
  default: double reading;
};

@final struct Packet {
  Choice selection;
  History modes;
  @optional double measurement;
};
```

Generate this example with `npx idlts Packet.idl -o generated`.

```ts
import { Mode, PacketType, type Packet } from './generated/Packet.js';

const packet: Packet = {
  selection: { discriminator: Mode.Active, value: 'ready' },
  modes: [Mode.Idle, Mode.Active]
};
const bytes = PacketType.serialize(packet, { representation: 'xcdr2' });
const decoded = PacketType.deserialize(bytes);
console.log(decoded.selection, decoded.measurement); // measurement is undefined
```

- Enums honor explicit values, `@bit_bound` and `@default_literal`. Unknown numeric values fail serialization and deserialization.
- Unions use `{ discriminator, value }`. Multiple labels can select the same branch. If no label matches and there is no default branch, supply only `{ discriminator }`. The codec checks the branch at runtime, including for integer discriminators whose default range TypeScript cannot express precisely.
- A union can be a topic or a nested value. Use `switch (@key long)` to key a union by its discriminator. The native dynamic type API used by keyed topics requires union case labels to fit a 32-bit image. Unkeyed unions also support 64-bit labels with `bigint` discriminators. IDL `char` maps to a numeric byte.
- Omit an `@optional` property when its value is absent. The codec preserves zero, false and empty strings as present values. Final and appendable structs use XCDR1 parameter headers or XCDR2 presence flags. Mutable structs omit absent members in both encodings. Optional keys are invalid.
- Regenerate mappings after upgrading the generator and runtime together. The generated JavaScript exports runtime values and type supports. Type aliases exist only in the TypeScript output.

## Initial scope

Supported IDL: preprocessing/includes, macro definitions, constants in bounds, modules, final/appendable/mutable structs with or without `@key`, nested struct references, enums, typedefs, unions, optional members, booleans, `char`, signed/unsigned 8/16/32/64-bit integers, floats/doubles, UTF-8 strings, bounded strings, sequences, bounded sequences, bitmasks, inherited structs, recursive sequences and multidimensional fixed arrays. Integer types wider than 32 bits map to `bigint`; other numeric types map to `number`. Bounds and integer ranges are checked. Samples are limited to 16 MiB and collections to one million elements. String bounds are measured in UTF-8 bytes. Non-finite floating point input is rejected.

The codec supports XCDR1 and XCDR2 for final, appendable and mutable types subject to the boundaries above. Both byte orders can be serialized and deserialized. DDS writers use little-endian output. The npm launcher and CMake helper pass final as the default extensibility; use `@final` in IDL or `idlc -x final` explicitly when invoking the native compiler. Peers should use the same extensibility.

[Advanced IDL mappings](docs/manual/idlts.rst) support recursion through sequences and optional members up to 64 recursive references per path. Derived structs expose base members directly and retain inherited keys. Bitmasks expose named flags. For bitsets, run `npx idlts --lower-bitsets Packed.idl -o generated` and share the emitted `Packed.wire.idl` with other peers. This mode uses packed unsigned integers because the Cyclone 11.1 frontend cannot parse native bitsets.

`wstring<N>` maps to a JavaScript string bounded in UTF-16 code units. `wchar` maps to one numeric non-surrogate code unit. `@external` members use their ordinary values. Legacy `#pragma keylist` supports dotted paths. Wide keys require generated flat final structs with scalar or string fields and XTypes metadata. The generator rejects `wchar` union discriminators because the Cyclone 11.1 frontend loses case label values.

Use a generated mapping or resolve a discovered endpoint at runtime with `participant.resolveType(endpoint)`. The result includes its schema and `TypeSupport` for the CDR codec. See the [runtime type guide](docs/manual/api/dynamic.rst). Interoperability tests use Cyclone DDS C and Python peers. Other DDS vendors remain unverified.

## Verification

Build the native backend first using the build instructions above. Generator tests invoke the real Cyclone `idlc` and C plugin.

```sh
npm test
npm run test:integration

# Build an independent peer with Cyclone's C generator, used only as a test oracle.
cmake -S test/interop -B build/interop \
  -DCMAKE_PREFIX_PATH=/tmp/cyclonedds-core-install
cmake --build build/interop --parallel
DDSTS_C_PEER="$PWD/build/interop/ddsts_c_peer" \
  DDSTS_XCDR_PEER="$PWD/build/interop/ddsts_xcdr_peer" npm run test:integration
```

The integration suite checks strict and assignable type matching, same-name schema conflicts, name-only peers, partition wildcards, deadline and latency incompatibility, ownership, history, liveliness and time-based filtering. Tests verify direct `idlc -l ts` loading, Cyclone preprocessing/includes/macros, generator diagnostics, generated TypeScript compilation, executable JavaScript mappings, CDR golden bytes, big-endian decoding, alignment, bounds, and malformed inputs. Integration tests exercise native entity lifecycle, keyed registration, lookup, disposal, unregister and serialized DDS delivery. With `DDSTS_C_PEER` set, an independent C process receives a TypeScript-serialized XCDR1 sample and sends a C-serialized reply over RTPS. `DDSTS_XCDR_PEER` checks enums, typedefs, unions and optional members in both XCDR1 and XCDR2, plus XCDR2 round trips for keyed, final, appendable, mutable and nested schemas with both input byte orders. Its separately generated C schema adds appendable/mutable fields and reorders mutable declarations, checking evolution as well as the C codec's optimized member length codes. This is the only code path in this repository that generates C sample structs.

## Quality assurance

`npm run api:check` compares the package with the [reviewed API](api/public.md).
Run `npm run api:update` only for intentional changes and review the diff.
`npm run test:soak` keeps reliable XCDR1 and XCDR2 endpoints active for one
hour and checks delivery, loan return, reader teardown and memory growth.

To validate an unpacked `npm-release` artifact without repacking or publishing,
run `npm run release:candidate -- --directory build/packages --seconds 120`.
The [candidate guide](docs/manual/distribution.rst) describes the checks,
including compilation of a strict TypeScript consumer and an installed-package
soak. Publication depends on this job.

After building the native wrapper, run `npm run test:stress` for repeated
DDS delivery and teardown, or `npm run test:fuzz` for seeded serialization
checks. The [testing guide](docs/manual/testing.rst) explains how to replay
a seed, run Valgrind with `npm run test:leaks` and set up an independent
Cyclone DDS Python peer for `npm run test:python`.

## Loaned samples and shared memory

Use `reader.takeOne()` for a single decoded value. For unkeyed types,
`writer.writeLoaned(value, capacity)` encodes into native storage.
`reader.takeLoaned()` exposes serialized frames with per-sample `zeroCopy`
and `viaPsmx` flags. Always call `batch.returnLoan()` in a `finally` block.
Keep borrowed buffers local and copy any data you need after return.
See [loan lifetime and shared memory](docs/manual/api/loans.rst) and
[the Iceoryx test](docs/manual/testing.rst) for configuration and limits.

## Manual and benchmarks

The [TypeScript manual](docs/manual/index.rst) follows the Cyclone DDS Sphinx layout.
See [building the manual](docs/how-to-build.md) for a standalone HTML build and website integration.

After building native code, run `npm run benchmark -- --json build/benchmark.json`.
This compares XCDR1 and XCDR2 encoding, decoding and local write plus take
at 32, 256 and 1024 payload bytes. It also measures sustained listener throughput,
batch latency and event-loop delay. Use `--duration 5000 --batch 64` for five
seconds per throughput case with 64 samples per burst. [Testing and benchmarks](docs/manual/testing.rst)
explains the timing boundaries and sample counts.

## Assemble npm releases

For a clean release build, use `npm ci --include=dev --omit=optional`, then
`npm run build:native -- /path/to/cyclonedds` and `npm test`. This builds
the core without DDS Security or TLS, the binding and both C test peers.
The [release workflow](.github/workflows/release.yml) builds eight native targets with Node.js 22.
The compatibility matrix installs those archives on Node.js 20, 22 and 24.
Run `npm run test:package -- --reuse build/packages` to repeat the install
on another Node version without repacking. The workflow assembles nine archives with SHA-256 checksums. For local verification,
place one main archive and all eight companions in a directory and run
`npm run release:check -- /path/to/archives`. See [distribution](docs/manual/distribution.rst).

After building the core and wrapper in Release mode, generate a native companion for the current machine:

```sh
npm run package:platform -- \
  --artifacts build/native-artifacts-Release.json \
  --core-source /path/to/cyclonedds
npm run test:package
```

Linux packaging requires `patchelf`. Windows packaging validates PE architecture and places the DLLs beside the addon and compiler. macOS uses `otool`, `install_name_tool`, and ad-hoc `codesign`. The assembler verifies versions and binary architectures, copies the runtime/compiler dependencies and core notices, and replaces build-machine library paths with package-relative paths. It rejects unbundled dependencies other than supported system libraries. The input core source tree must match the build version so its license and notices can be included.

The companion is staged under `build/npm/<platform>`. `test:package` produces main and companion `.tgz` archives under `build/packages`, serves a temporary local registry, and installs only the main archive in a fresh project. It checks that npm downloads only the matching companion, then exercises the bundled compiler, generated mapping, and native DDS delivery without source-tree paths or system Cyclone configuration.

### Release automation

Use the exact Cyclone DDS core version in place of `X.Y.Z`. The version
command updates the package, all native dependency pins, lockfiles, manual
and installation examples. It creates no commit or tag.

```sh
npm run release:version -- X.Y.Z
npm run release:version -- --check
npm run release:notes --silent
```

By default the workflow produces `npm-release` with nine archives,
`SHA256SUMS` and `RELEASE_NOTES.md`. To enable publication, follow the
[trusted publishing setup](docs/manual/distribution.rst) for all nine
packages. A matching tag push then publishes the verified native companions
before the main package using GitHub OIDC and npm provenance. The final job
creates a GitHub Release with notes, archives and checksums.

## Architecture

The binding includes a C `idlts` backend for Cyclone's `idlc` compiler, a TypeScript XCDR1/XCDR2 serializer/deserializer, and a Node-API addon connected directly to Cyclone DDS's C core.

The application data path is:

```text
IDL → Cyclone idlc frontend → C idlts backend → typed objects + serialization schema
                    ↓
TypeScript object → TypeScript CDR codec → Buffer
                    ↓
Node-API → Cyclone DDS sertype / serdata → Cyclone DDS C core → RTPS
```

Reception reverses that path. The addon uses `dds_create_topic_sertype` for unkeyed topics and builds a native Cyclone DDS descriptor for keyed topics. Both paths use `dds_writecdr` and `dds_takecdr`. Serialization belongs to this language binding. It does not use the C++ wrapper, `idlc`-generated C structs, or JSON as the wire format. The native glue is written in C and C++, links only against `CycloneDDS::ddsc`, and never calls JavaScript from a DDS thread.

## Repository layout

The generator/runtime separation follows [cyclonedds-cxx](https://github.com/eclipse-cyclonedds/cyclonedds-cxx):

```text
src/
  ddsts/                 TypeScript DDS API, CDR codec, and platform loader
  ddsnode/               Native Node.js addon, built with CMake
    src/                 Node-API bridge and Cyclone serialization adapter (C/C++)
  idlts/                 C backend loaded by Cyclone idlc (-l ts)
    src/                 AST-to-TypeScript/JavaScript generation in C
    cli.mjs              npm launcher for idlc
    Generate.cmake       idlts_generate() build helper
examples/helloworld/      IDL, publisher, subscriber
examples/electron/        Electron desktop chat, preload bridge, and Node.js peer
test/                    Generator, wire-format, and native integration tests
  interop/               Independent C peer for interoperability verification
```

## Contributing

See the [contribution guide](CONTRIBUTING.md), [governance and upstream handoff](GOVERNANCE.md)
and [distribution notices](NOTICE.md).

## License

The binding is available under the Eclipse Public License v2.0 or the Eclipse Distribution License v1.0 (BSD-3-Clause). See [LICENSE](LICENSE). Cyclone DDS is a separate dependency with its own licenses.
