# Building the TypeScript manual

The website builds reStructuredText in `docs/manual` using the same Piccolo theme,
shared helper assets and `variables.json` substitutions as the other Cyclone DDS
language manuals. From the repository root run

```sh
python3 -m venv build/docs-env
. build/docs-env/bin/activate
python -m pip install -r docs/requirements.txt
python -m sphinx -W --keep-going -n docs/manual build/docs/html
python -m http.server --directory build/docs/html
```

Open [the local manual](http://localhost:8000/). The build uses only Python
dependencies. Keep both version fields in `variables.json` aligned with
`package.json` when cutting a release. The unit suite checks this.

## Website integration

The website's `builder/docs.py` discovers a single `conf.py` below `docs/`,
runs Sphinx with the configuration directory as its source and checks for
`index.html` at the output root. Keep the toctree in `docs/manual/index.rst`
and use relative document references so versioned pages work under a subpath.

The [website registration patch](upstream/website-registration.patch) targets
[Eclipse Cyclone DDS website](https://github.com/eclipse-cyclonedds/eclipse-cyclonedds.github.io)
revision `93fa71bfe92ce596bc99036cbeef17ca0ef387c8`. It adds the wrapper to
`config.json` and the clone list in `.github/workflows/website.yml`. The
website generates the documentation landing page from that registration.
The wrapper stays on the common Sphinx layout under `docs/manual`.

In a disposable checkout of the website repository, apply the patch by its
absolute path. Use the wrapper repository agreed with the Eclipse maintainers
in both entries when preparing the upstream PR. The patch uses the current
repository for review and local verification.

```sh
git apply --check /path/to/cyclonedds-ts/docs/upstream/website-registration.patch
git apply /path/to/cyclonedds-ts/docs/upstream/website-registration.patch
```

Run the website's normal Poetry build with its `repos` directories populated
as in the workflow. Use disposable clones because the builder resets and
cleans each source checkout as it switches versions. For a preview, omit
`--commit-if-updated`.

```sh
poetry install
poetry run builder --repos ./repos
```

Check `pages/docs/index.html` for the TypeScript entry and verify
`pages/docs/cyclonedds-ts/latest/index.html`, a nested API page and its
assets. When a numeric wrapper release tag is available, also check
`pages/docs/cyclonedds-ts/X.Y.Z/index.html` and the matching source and release
links on the documentation landing page. Use `master` for latest and
unprefixed numeric tags such as `11.1.0` for the website's versioned links.
