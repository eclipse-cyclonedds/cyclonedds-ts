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

Website registration lives in `eclipse-cyclonedds.github.io`. Add the
`cyclonedds-ts` repository to its checkout workflow and project configuration,
and include the TypeScript manual in its documentation navigation. Use
`master` for latest and numeric release tags such as `11.1.0` for versioned builds.
A successful standalone build does not register a new project.
