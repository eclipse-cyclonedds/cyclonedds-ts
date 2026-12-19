# Notices for the Cyclone DDS TypeScript binding

This repository develops a TypeScript binding for Eclipse Cyclone DDS and
prepares it for upstream review. Eclipse Cyclone DDS is a trademark of the
Eclipse Foundation.

Copyright belongs to the respective contributors or their employers. Consult
the Git history and source file notices for attribution. The binding is
distributed under the Eclipse Public License 2.0 or Eclipse Distribution
License 1.0, as set out in [LICENSE](LICENSE). The package metadata uses the
SPDX expression `EPL-2.0 OR BSD-3-Clause`.

Source and issue tracking are hosted in the
[TypeScript binding repository](https://github.com/eclipse-cyclonedds/cyclonedds-ts).

## Third-party content

| Component | Where it is used | Notice |
| --- | --- | --- |
| [Eclipse Cyclone DDS](https://projects.eclipse.org/projects/iot.cyclonedds) | Core and IDL shared libraries and the IDL compiler in native npm packages | `licenses/CycloneDDS-LICENSE` and `licenses/CycloneDDS-NOTICE.md` from the exact core source tree used for the build |
| [node-addon-api](https://github.com/nodejs/node-addon-api) | C++ headers compiled into the native addon | MIT license in `licenses/node-addon-api-LICENSE.md`, copied from the installed build dependency |

The main npm archive contains the binding and CLI. It declares the native
companions as optional dependencies. Build, documentation, test and Electron
example dependencies are resolved separately from their manifests and
lockfiles. An Electron application distributed using the example has its own
distribution and notice requirements.
