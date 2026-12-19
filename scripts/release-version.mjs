import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const pkg = json('package.json');
const lock = json('package-lock.json');
const electron = json('examples/electron/package-lock.json');
const manual = json('docs/manual/variables.json');
const [arg, ...extra] = process.argv.slice(2);
const check = arg === '--check';
const version = check ? pkg.version : arg;
if (extra.length || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    version.split('.').some(n => !Number.isSafeInteger(Number(n)))) {
  console.error('Usage: npm run release:version -- X.Y.Z or --check');
  process.exit(1);
}

const platforms = Object.values(json('npm/platforms.json'));
const pins = Object.fromEntries(platforms.map(p => [p.name, version]));
for (const manifest of [pkg, lock.packages[''], electron.packages['../..']]) {
  manifest.version = version;
  manifest.optionalDependencies = pins;
  manifest.bin = pkg.bin;
}
// Lock the platform packages without a resolved tarball. npm ci then never asks the registry about
// them: it works before a version is published and installs only the matching platform afterwards.
for (const p of platforms) {
  lock.packages['node_modules/' + p.name] = { version, optional: true, os: [p.os], cpu: [p.cpu],
    ...(p.libc && { libc: [p.libc] }) };
}
lock.version = manual.version = manual.release = version;
const changes = new Map();
function stage(file, content) {
  if (read(file).replaceAll('\r\n', '\n') !== content.replaceAll('\r\n', '\n')) changes.set(file, content);
}
function stageJson(file, data, spaces = 2) {
  stage(file, JSON.stringify(data, null, spaces) + '\n');
}
stageJson('package.json', pkg);
stageJson('package-lock.json', lock);
stageJson('examples/electron/package-lock.json', electron);
stageJson('docs/manual/variables.json', manual, 4);
for (const file of ['README.md', 'docs/manual/distribution.rst']) {
  stage(file, read(file)
    .replace(/(cyclonedds(?:-darwin-arm64)?-)\d+\.\d+\.\d+(?=\.tgz)/g, '$1' + version)
    .replace(/(find_package\(CycloneDDS-TS )\d+\.\d+\.\d+/g, '$1' + version)
    .replace(/(This development checkout is version \*\*)\d+\.\d+\.\d+/g, '$1' + version));
}
if (check && changes.size) {
  console.error('Version drift in ' + [...changes.keys()].join(', ') + '. Run npm run release:version -- ' + version);
  process.exit(1);
}
for (const [file, content] of changes) writeFileSync(join(root, file), content);
console.log('Shared version ' + version + (changes.size ? ' updated in ' + [...changes.keys()].join(', ') : ' is synchronized'));
