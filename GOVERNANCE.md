# Governance and upstream handoff

The maintainers of the current repository review changes, manage its
release workflow and handle issues. Use pull requests for review of changes
to the public API, wire encoding and release configuration. The release
workflow uses the `npm` environment and a protected numeric tag as described
in the [distribution guide](docs/manual/distribution.rst).

## Eclipse adoption

Propose the binding to the [Cyclone DDS developer list](https://accounts.eclipse.org/mailing-list/cyclonedds-dev)
for review under the existing [Eclipse Cyclone DDS project](https://projects.eclipse.org/projects/iot.cyclonedds).
The receiving project determines the repository and maintainer arrangement,
the contribution and IP review process, and the timing of any public
announcement. Eclipse's [Project Handbook](https://www.eclipse.org/projects/handbook/)
describes project governance, source and notice requirements.

- Review the contribution history, imported materials, dependencies and
  release archives with the receiving maintainers. Use the Eclipse IP
  process for any dependency or provenance questions the receiving project
  identifies.
- Agree on the destination repository, maintainers, issue routing and
  release ownership. Repository adoption and npm scope administration are
  separate decisions. For a transfer, coordinate the package repository
  metadata, trusted publishing configuration and release environment before
  publishing from the destination.
- Submit the documentation registration in the website repository once the
  source location is agreed. The [website handoff](docs/how-to-build.md)
  describes the patch and verification. Website deployment is controlled
  by the receiving project.
