import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkPublisher, publishAll, releaseFiles } from '../scripts/publish.mjs';
import { archiveName } from '../scripts/platform-files.mjs';

const pkg = JSON.parse(readFileSync('package.json'));
function fixture(t, paths = []) {
  const dir = mkdtempSync(join(tmpdir(), 'ddsts-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of paths) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(path, join(dir, path));
  }
  return dir;
}

test('version management checks drift and updates manifests, both locks, pins and docs together', t => {
  const script = 'scripts/release-version.mjs';
  const dir = fixture(t, [script, 'package.json', 'package-lock.json', 'examples/electron/package-lock.json',
    'npm/platforms.json', 'README.md', 'docs/manual/variables.json', 'docs/manual/distribution.rst']);
  const run = arg => execFileSync(process.execPath, [script, arg], { cwd: dir, stdio: 'pipe' });
  const read = path => readFileSync(join(dir, path), 'utf8');
  const json = path => JSON.parse(read(path));
  run('--check');
  for (const invalid of ['01.2.3', 'v1.2.3', '1.2.3-beta', '1.2']) assert.throws(() => run(invalid));
  assert.equal(json('package.json').version, pkg.version);
  const target = '23.11.123';
  run(target);
  run('--check');
  for (const manifest of [json('package.json'), json('package-lock.json').packages[''],
    json('examples/electron/package-lock.json').packages['../..']]) {
    assert.equal(manifest.version, target);
    assert.deepEqual(manifest.optionalDependencies, Object.fromEntries(Object.keys(pkg.optionalDependencies).map(k => [k, target])));
  }
  assert.equal(json('docs/manual/variables.json').release, target);
  assert.ok(read('README.md').includes('CycloneDDS-TS ' + target + ' EXACT'));
  assert.ok(read('docs/manual/distribution.rst').includes('eclipse-cyclonedds-cyclonedds-' + target + '.tgz'));
  assert.ok(read('docs/manual/distribution.rst').includes('eclipse-cyclonedds-darwin-arm64-' + target + '.tgz'));
  writeFileSync(join(dir, 'docs/manual/variables.json'), '{}');
  assert.throws(() => run('--check'), /Version drift/);
  assert.equal(read('docs/manual/variables.json'), '{}');
});

test('release notes include only changes since the last reachable numeric release', t => {
  const dir = fixture(t, ['scripts/release-notes.mjs', 'package.json']);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, stdio: 'pipe' });
  const notes = () => execFileSync(process.execPath, ['scripts/release-notes.mjs'], { cwd: dir, encoding: 'utf8' });
  git('init');
  git('commit', '--allow-empty', '-m', 'Initial content');
  assert.match(notes(), /Initial content/);
  git('tag', 'v0.0.1');
  git('commit', '--allow-empty', '-m', 'New feature');
  git('tag', pkg.version);
  const text = notes();
  assert.match(text, /since .*v0.0.1/);
  assert.match(text, /New feature/);
  assert.doesNotMatch(text, /Initial content/);
});

test('OIDC publishing requires the package repository and a matching pushed release tag', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'tag',
    GITHUB_REPOSITORY: pkg.repository.url.split('github.com/')[1].slice(0, -4),
    GITHUB_REF_NAME: 'v' + pkg.version, ACTIONS_ID_TOKEN_REQUEST_URL: 'url', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'token' };
  checkPublisher(env);
  for (const field of Object.keys(env)) assert.throws(() => checkPublisher({ ...env, [field]: '' }));
  assert.throws(() => checkPublisher({ ...env, GITHUB_REF_NAME: '0.0.0' }), /does not match/);
});

test('publishing preflights all versions, retries identical releases and stops before main on failure', async t => {
  const dir = fixture(t);
  const names = [...Object.keys(pkg.optionalDependencies), pkg.name];
  for (const name of names) writeFileSync(join(dir, archiveName(name, pkg.version)), name);
  const files = releaseFiles(dir);
  assert.deepEqual(files.map(f => f.name), names);
  assert.equal(files.at(-1).path, join(dir, 'eclipse-cyclonedds-cyclonedds-' + pkg.version + '.tgz'));
  assert.equal(files.find(f => f.name === '@eclipse-cyclonedds/darwin-arm64').path,
    join(dir, 'eclipse-cyclonedds-darwin-arm64-' + pkg.version + '.tgz'));
  const published = [];
  const publish = path => published.push(path);
  const present = dist => ({ versions: { [pkg.version]: { dist } } });
  const provenance = { attestations: { provenance: { predicateType: 'test' } } };
  for (const conflict of [present({ integrity: files.at(-1).integrity }), present({ ...provenance, integrity: 'wrong' }),
    { 'dist-tags': { latest: '99999.0.0' } }]) {
    await assert.rejects(publishAll(files, name => name === pkg.name ? conflict : {}, publish));
    assert.deepEqual(published, []);
  }
  await assert.rejects(publishAll(files, () => ({}), () => { throw Error('npm failed'); }), /npm failed/);
  await publishAll(files, name => name === names[0] ? present({ ...provenance, integrity: files[0].integrity }) : {}, publish);
  assert.deepEqual(published, files.slice(1).map(f => f.path));
});

test('candidate validation checks the full archive set and never regenerates untrusted checksums', t => {
  const dir = fixture(t);
  const check = () => execFileSync(process.execPath, ['scripts/validate-candidate.mjs', '--directory', dir, '--seconds', '1'],
    { stdio: 'pipe', env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: pkg.version } });
  assert.throws(check, /Unexpected release archive set/);
  for (const name of [pkg.name, ...Object.keys(pkg.optionalDependencies)])
    writeFileSync(join(dir, archiveName(name, pkg.version)), 'changed');
  const sums = join(dir, 'SHA256SUMS');
  writeFileSync(sums, 'original manifest\n');
  assert.throws(check, /Candidate SHA256SUMS mismatch/);
  assert.equal(readFileSync(sums, 'utf8'), 'original manifest\n');
});

test('API check rejects type and runtime drift in an installed package', t => {
  const dir = fixture(t, ['package.json', ...['index', 'history', 'platform', 'serialization', 'fixed-layout', 'bitsets']
    .flatMap(name => ['js', 'd.ts'].map(ext => 'dist/' + name + '.' + ext)), 'npm/platforms.json']);
  const check = () => execFileSync(process.execPath, ['scripts/check-api.mjs', '--package', dir], { stdio: 'pipe' });
  check();
  const types = join(dir, 'dist/index.d.ts');
  const original = readFileSync(types, 'utf8');
  writeFileSync(types, original.replace('type InstanceHandle = bigint', 'type InstanceHandle = number'));
  assert.throws(check, /Public API changed/);
  writeFileSync(types, original);
  writeFileSync(join(dir, 'dist/index.js'), 'export const incompatible = true;');
  assert.throws(check, /Public API changed/);
});
