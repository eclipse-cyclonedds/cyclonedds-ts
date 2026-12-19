# Electron + Cyclone DDS

A desktop chat example using the native `@eclipse-cyclonedds/cyclonedds` wrapper. It demonstrates publishing from a renderer, receiving DDS samples in Electron's main process, and displaying them through an isolated preload bridge. A separate Node.js peer uses the same IDL and DDS service.

```text
renderer → preload / IPC → main process → DataWriter → Cyclone DDS
renderer ← preload / IPC ← main process ← DataReader ← Cyclone DDS
```

The UI shows the domain, topic, peer identity, connection errors, and received messages. Every instance has a unique sender name. The message type is `@appendable`, and the example explicitly selects XCDR2 and reliable delivery.

## Run from this repository

Use Node.js **22.12 or newer** for the Electron development tools. The wrapper itself still supports Node.js 20+. Electron is pinned to **45.5.0**; the official packager is pinned to **20.3.0**. The development app and packaged macOS ARM64 bundle have both been verified against the separate Node.js peer. Other packaged platforms have not been verified locally.

First build the wrapper and native addon using the root [build instructions](../../README.md#build-from-source). The example's `file:../..` dependency links to that checkout, including its generated `dist` files and native build. Then:

```sh
cd examples/electron
npm ci
npm run setup:electron
npm start
```

`setup:electron` downloads the pinned Electron executable and is only needed for initial setup or after changing versions. `start` runs `idlts Chat.idl`, compiles the TypeScript main process, and launches the desktop app. The launcher clears an inherited `ELECTRON_RUN_AS_NODE` flag, which can otherwise make Electron run as plain Node.js in some IDE environments.

Publish a message. It should appear in the list after passing through the DDS writer and reader. Open a second terminal in this directory and run `npm start` again to exchange messages between two desktop instances. Multiple instances are intentional; there is no single-instance lock.

To connect a regular Node.js backend instead:

```sh
npm run peer
```

The peer publishes a message every two seconds and logs received messages. Stop it with Ctrl+C. This uses the same `dds-service.ts` as the Electron main process, without importing Electron.

The defaults are domain **42** and topic **`CycloneDDS_ElectronChat`**. Both processes must use the same values; override them when starting each process:

```sh
DDS_DOMAIN_ID=7 DDS_TOPIC=MyDesktopChat npm start
DDS_DOMAIN_ID=7 DDS_TOPIC=MyDesktopChat npm run peer
```

Cyclone's `CYCLONEDDS_URI` configuration also applies. Allow discovery/network traffic and local-network access when your operating system requests it. The “Connected” indicator means the local participant and endpoints are ready; discovery of other peers is asynchronous. The UI also receives its own messages.

## Files to follow

| File | Responsibility |
|---|---|
| `Chat.idl` | Portable DDS message schema |
| `generated/Chat.ts` | Generated TypeScript type and serialization support |
| `dds-service.ts` | Participant, topic, writer, async reader, validation, and cleanup |
| `main.ts` | Electron window lifecycle and validated IPC handlers |
| `preload.cjs` | Four narrowly scoped bridge methods; no native addon in the renderer |
| `contracts.ts` | TypeScript types for the bridge and messages |
| `renderer/` | Browser-only UI; messages are rendered with `textContent` |
| `peer.ts` | Standalone Node.js backend using the same DDS service |
| `scripts/package.mjs` | Self-contained desktop bundle assembly |

`nodeIntegration` is disabled, `contextIsolation` and the renderer sandbox are enabled, and a Content Security Policy restricts the page to local assets. The main process checks the IPC sender/frame and validates message input again before writing. The preload exposes `getState`, `publish`, `onMessage`, and `onState`; it does not expose `ipcRenderer` or arbitrary channels. Message input is limited to 256 UTF-8 bytes by the IDL and main process.

Closing the window aborts the receive loop and closes the participant with all its children. On macOS, reopening the window creates a fresh service. Application shutdown waits for cleanup. Received history is bounded to 100 samples.

## Test the real application

```sh
npm test
```

This starts a separate Node peer and a hidden Electron window on an isolated test topic. It exercises the real DOM form submission, preload bridge, IPC input rejection, native DDS publish/receive, delivery from the external peer, and shutdown. It also checks that the renderer has no Node `require`. Success prints `ELECTRON_DDS_SMOKE_OK`; the test has a timeout and cleans up the peer.

Set `ELECTRON_DDS_SCREENSHOT=/absolute/path/to/screenshot.png` to capture the resulting UI during the smoke test. Linux GUI testing needs a display, such as `xvfb-run -a npm test` on a suitably configured machine. Do not disable the application sandbox to ship the example.

## Package a self-contained app

The packaging script supports the **current host OS and CPU architecture**. Node.js, Electron, and the native companion must use the same architecture. In particular, do not mix an x64/Rosetta Node installation with an ARM64 addon or Electron executable.

For a source checkout, first assemble the wrapper's native companion from the repository root:

```sh
npm run package:platform -- \
  --artifacts build/native-artifacts-Release.json \
  --core-source /absolute/path/to/cyclonedds
```

Use the manifest matching your CMake build configuration (`Debug` or `Release`). Then return here:

```sh
cd examples/electron
npm run package
```

The resulting application is under `out/CycloneDDSChat-<platform>-<arch>/`. On macOS it contains `CycloneDDSChat.app`; Linux contains the corresponding executable. The script stages only compiled application files, the published wrapper files, and the matching native companion. It does not copy the source checkout or developer caches. Native libraries retain their package-relative paths.

ASAR is deliberately disabled in this small example so `.node` files and all their sibling Cyclone libraries remain ordinary files. If adapting it to an ASAR-based packager, unpack the **entire native companion package**, preserving its directory structure, rather than only the `.node` file.

The sample creates an app bundle, not a signed/notarized installer. Production signing, notarization, update delivery, and platform-specific installers are separate application concerns. The example includes a macOS local-network usage description. Wrapper/core license notices remain in the native companion.

After packaging, test the bundle against the Node peer as well:

```sh
# macOS ARM64 example; substitute your platform's executable path.
node scripts/smoke.mjs "$PWD/out/CycloneDDSChat-darwin-arm64/CycloneDDSChat.app/Contents/MacOS/CycloneDDSChat"
```

## Use a published wrapper in your own app

This repository example links the local checkout because the wrapper has not been published by this work. In an independent application, replace its `file:../..` dependency with the matching published `@eclipse-cyclonedds/cyclonedds` version, or install the main and platform archives described in the root README. Generate the IDL as part of your build, then ship the compiled mapping and matching native companion with the application.

The binding uses Node-API version 8. Verify your selected Electron release and architecture with the smoke test. A generic `electron-rebuild` step does not invoke this repository's custom CMake build. If an Electron-specific rebuild is needed for another configuration, use its matching Node development headers in `NODE_INCLUDE_DIR` when building the addon and reassemble the native companion.

Electron references: [process model](https://www.electronjs.org/docs/latest/tutorial/process-model), [preload scripts](https://www.electronjs.org/docs/latest/tutorial/tutorial-preload), [context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation), [native modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules).
