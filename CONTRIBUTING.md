# Contributing to the Cyclone DDS TypeScript binding

Use this repository's issue tracker for binding problems and proposals.
Include the exact wrapper and core version, Node.js version, platform, and
a focused IDL or DDS example when relevant.

## Build and review

Follow the [build and test guide](docs/manual/testing.rst). Run the unit
and integration tests for changes to the runtime, codec or IDL backend.
For wire changes, use the independent C peer and report the representations
and byte orders tested. Run the [documentation build](docs/how-to-build.md)
for changes to the manual. For changes to the public API, review the
diff from `npm run api:update` alongside the code.

Describe the purpose of the change and its verification in the pull request.
Keep contributions available under the licensing terms in [LICENSE](LICENSE)
and identify any imported material, including its source, revision and
license. Update [NOTICE.md](NOTICE.md) and the distribution code if a new
third-party component ships in an archive.

## Submit to Eclipse

For contributions intended for Eclipse, follow the
[Eclipse Cyclone DDS contribution guide](https://github.com/eclipse-cyclonedds/cyclonedds/blob/master/CONTRIBUTING.md).
Contributors who need an agreement should sign the
[Eclipse Contributor Agreement](https://www.eclipse.org/legal/eca/) and use
the corresponding email in Git. For commits that require the contributor's
sign-off, use `git commit --signoff` with that identity. Each contributor
provides their own sign-off. Historical contributions with incomplete
provenance should be reviewed with the receiving maintainers.

See [governance and upstream handoff](GOVERNANCE.md) for ownership and the
website submission.
