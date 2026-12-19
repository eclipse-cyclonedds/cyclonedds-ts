import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { selectCoreRef } from '../scripts/core-ref.mjs';

test('development follows core master at the shared version', () => {
  assert.equal(selectCoreRef('11.1.0'), 'master');
  assert.equal(selectCoreRef('11.0.1'), 'master');
});
test('release tags select the exact shared core version', () => {
  for (const version of ['11.0.1', '11.1.0', '12.0.0']) {
    assert.equal(selectCoreRef(version, version), version);
    assert.equal(selectCoreRef(version, `v${version}`), version);
  }
});
test('mismatched tags and unsupported release versions fail before building', () => {
  assert.throws(() => selectCoreRef('11.1.0', '11.0.1'), /does not match/);
  for (const tag of ['master', '11.1', '11.1.0-rc.1', '']) assert.throws(() => selectCoreRef('11.1.0', tag), /Release tag/);
  assert.throws(() => selectCoreRef('0.1.0-dev'), /shared X.Y.Z/);
});
test('package lock and CLI follow the same version policy', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  const ref = execFileSync(process.execPath, ['scripts/core-ref.mjs', '--tag', pkg.version], { encoding: 'utf8' }).trim();
  assert.equal(ref, pkg.version);
  assert.throws(() => execFileSync(process.execPath, ['scripts/core-ref.mjs', '--tag', '0.0.0'], { stdio: 'pipe' }));
  const env = { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: `v${pkg.version}` };
  assert.equal(execFileSync(process.execPath, ['scripts/core-ref.mjs'], { env, encoding: 'utf8' }).trim(), pkg.version);
});
test('local release checkouts select core tags without CI environment variables', async () => {
  const { mkdtemp, mkdir, copyFile, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'ddsts-version-'));
  try {
    await mkdir(join(dir, 'scripts'));
    await copyFile(new URL('../scripts/core-ref.mjs', import.meta.url), join(dir, 'scripts/core-ref.mjs'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ version: '11.0.1' }));
    const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, stdio: 'pipe', timeout: 10000 });
    git('init');
    git('-c', 'user.name=Version Test', '-c', 'user.email=version@example.invalid', 'commit', '--allow-empty', '-m', 'fixture');
    const { GITHUB_ACTIONS, GITHUB_REF_TYPE, GITHUB_REF_NAME, ...local } = process.env;
    const run = env => execFileSync(process.execPath, [join(dir, 'scripts/core-ref.mjs')], { env, encoding: 'utf8', stdio: 'pipe' }).trim();
    const ref = () => run(local);
    assert.equal(ref(), 'master');
    git('tag', '11.0.1');
    git('tag', 'fixture');
    assert.equal(ref(), '11.0.1');
    // A tag pushed while a branch build runs on GitHub Actions must not turn it into a release build.
    assert.equal(run({ ...local, GITHUB_ACTIONS: 'true', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'master' }), 'master');
    git('tag', '-d', '11.0.1');
    git('tag', '11.0.0');
    assert.throws(ref, /does not match wrapper version/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('website manual tracks the shared package version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const manual = JSON.parse(readFileSync(new URL('../docs/manual/variables.json', import.meta.url)));
  assert.equal(manual.version, pkg.version);
  assert.equal(manual.release, pkg.version);
});
