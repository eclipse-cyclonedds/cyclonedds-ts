import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkPublisher, publishAll, releaseFiles } from '../scripts/publish.mjs';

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
  assert.ok(read('docs/manual/distribution.rst').includes('ts-' + target + '.tgz'));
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
  for (const name of names) writeFileSync(join(dir, name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz'), name);
  const files = releaseFiles(dir);
  assert.deepEqual(files.map(f => f.name), names);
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
