Distribution
============

.. index:: npm, platform packages

Install ``@cyclonedds/ts`` with optional dependencies enabled. npm selects
one native companion for the Node.js process architecture. Each companion
includes the Node-API addon, core and IDL libraries, compiler and generator.
All packages must have the same version.

.. list-table::
   :header-rows: 1

   * - Target
     - Companion
   * - macOS ARM64
     - ``@cyclonedds/ts-darwin-arm64``
   * - macOS x64
     - ``@cyclonedds/ts-darwin-x64``
   * - Linux ARM64 with glibc
     - ``@cyclonedds/ts-linux-arm64-gnu``
   * - Linux x64 with glibc
     - ``@cyclonedds/ts-linux-x64-gnu``

   * - Linux ARM64 with musl
     - ``@cyclonedds/ts-linux-arm64-musl``
   * - Linux x64 with musl
     - ``@cyclonedds/ts-linux-x64-musl``
   * - Windows ARM64
     - ``@cyclonedds/ts-win32-arm64``
   * - Windows x64
     - ``@cyclonedds/ts-win32-x64``

The macOS deployment target is 13. The glibc builds use Debian Bookworm
(glibc 2.36). Alpine builds use musl. Use npm 10 or later to select the
matching Linux package. Windows bundles the Cyclone DLLs in the same
directory as the addon and compiler. The release build
disables DDS Security and TLS. For a different configuration, build the
core and binding from source. Install dependencies on the destination
machine when deploying across architectures.

Test a candidate
----------------

Download the ``npm-release`` artifact, unpack it and verify its archives.
On macOS ARM64 use the following commands in the unpacked directory.
Replace the companion filename for other targets.

.. code-block:: console

   $ shasum -a 256 -c SHA256SUMS
   $ npm install ./cyclonedds-ts-11.1.0.tgz ./cyclonedds-ts-darwin-arm64-11.1.0.tgz

The workflow builds on Node.js 22. Its compatibility matrix installs the same
archives on Node.js 20, 22 and 24. To repeat the isolated compiler, runtime
and notification tests after switching Node.js versions, run
``npm run test:package -- --reuse build/packages`` from the repository root.
The directory must contain the main archive and the companion for that runtime.

Prepare archives
----------------

After :doc:`testing`, run these commands on each target. Linux needs
``patchelf``. macOS needs ``otool``, ``install_name_tool`` and ``codesign``.

.. code-block:: console

   $ npm run package:platform -- --artifacts build/native-artifacts-Release.json --core-source build/source
   $ npm run test:package

The smoke test packs the main and native modules into ``build/packages``,
installs via a temporary local registry and checks automatic companion
selection, IDL compilation and DDS delivery in a fresh project.

Collect one main archive and the eight companions in a clean directory.
Run ``npm run release:check -- /path/to/archives`` to validate the file set,
versions, dependencies and contents and write ``SHA256SUMS``. The release
workflow performs these steps and saves artifacts. Publication is a separate
maintainer action. Publish all companions before the main package.
