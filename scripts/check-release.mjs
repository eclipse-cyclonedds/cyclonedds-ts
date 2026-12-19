import { archiveName, layout, checkPE } from './platform-files.mjs';
import { currentTag } from './core-ref.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ options: { verify: { type: 'boolean' } }, allowPositionals: true });
if (positionals.length > 1) throw Error('Expected one release archive directory');
const directory = resolve(positionals[0] ?? 'build/packages');
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
const platforms = JSON.parse(await readFile(new URL('../npm/platforms.json', import.meta.url)));
const pins = Object.fromEntries(Object.values(platforms).map(p => [p.name, pkg.version]));
assert.deepEqual(pkg.optionalDependencies, pins);
const archives = [pkg.name, ...Object.keys(pins)].map(name => archiveName(name, pkg.version));
assert.deepEqual((await readdir(directory)).filter(f => f.endsWith('.tgz')).sort(), archives.sort(), 'Unexpected release archive set');

const sumsPath = join(directory, 'SHA256SUMS');
const checksums = await Promise.all(archives.map(async filename =>
  createHash('sha256').update(await readFile(join(directory, filename))).digest('hex') + '  ' + filename));
const sums = checksums.join('\n') + '\n';
const { verify } = values;
if (verify) assert.equal(await readFile(sumsPath, 'utf8'), sums, 'Candidate SHA256SUMS mismatch');
for (const filename of archives) {
  const path = join(directory, filename);
  const tar = (...args) => execFileSync('tar', args, { encoding: 'utf8' });
  const files = new Set(tar('-tzf', path).trim().split('\n'));
  const json = file => JSON.parse(tar('-xOzf', path, 'package/' + file));
  const manifest = json('package.json');
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(manifest.repository, pkg.repository);
  assert.ok([pkg.name, ...Object.keys(pins)].includes(manifest.name));
  assert.equal(filename, archiveName(manifest.name, pkg.version));
  const required = ['LICENSE', 'NOTICE.md'];
  if (manifest.name === pkg.name) {
    assert.deepEqual(manifest.optionalDependencies, pins);
    assert.deepEqual(json('npm/platforms.json'), platforms);
    required.push('dist/index.js', 'dist/index.d.ts', 'dist/platform.js', 'dist/serialization.js', 'dist/fixed-layout.js', 'dist/history.js', 'dist/history.d.ts', 'dist/bitsets.js', 'dist/bitsets.d.ts', 'src/cli/ddsts.mjs', 'src/idlts/cli.mjs', 'src/idlts/bitsets.mjs');
  } else {
    const meta = manifest.cyclonedds;
    const target = platforms[meta.platform];
    assert.equal(manifest.name, target.name);
    // Release tags ship the identical core version; development builds record core master's version.
    if (currentTag() !== undefined) assert.equal(meta.coreVersion, pkg.version);
    else assert.match(meta.coreVersion, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(manifest.cpu, [target.cpu]);
    assert.deepEqual(manifest.os, [target.os]);
    assert.equal(manifest.libc, target.libc);
    if (target.libc === 'glibc') assert.match(meta.glibcMinimum, /^\d+\.\d+$/);
    else assert.equal(meta.glibcMinimum, undefined);
    const paths = layout(target.os);
    for (const key of ['native', 'idlc', 'backend']) assert.equal(meta[key], paths[key]);
    required.push(meta.native, meta.idlc, meta.backend, 'licenses/CycloneDDS-LICENSE', 'licenses/CycloneDDS-NOTICE.md', 'licenses/node-addon-api-LICENSE.md');
    if (target.os === 'win32') {
      for (const dll of ['ddsc', 'cycloneddsidl', 'cycloneddsidlc']) required.push('bin/' + dll + '.dll');
      for (const file of required.filter(f => f.startsWith('bin/'))) {
        const bytes = execFileSync('tar', ['-xOzf', path, 'package/' + file], { maxBuffer: 64 * 1024 * 1024 });
        checkPE(bytes, target.cpu, file);
      }
    } else for (const lib of ['libddsc', 'libcycloneddsidl', 'libcycloneddsidlc']) {
      assert.ok([...files].some(file => file.startsWith('package/lib/' + lib + '.')), filename + ' missing ' + lib);
    }
  }
  for (const file of required) assert.ok(files.has('package/' + file), filename + ' missing ' + file);
}
if (!verify) await writeFile(sumsPath, sums);
console.log(checksums.join('\n'));
