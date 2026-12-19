import { checkInterpreter, checkPE, layout } from '../scripts/platform-files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, copyFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { platformKey, platformPackageName, validateNativePackage } from '../dist/platform.js';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const platforms = JSON.parse(readFileSync(new URL('../npm/platforms.json', import.meta.url)));
test('main package pins every supported native package to the shared version', () => {
  assert.equal(pkg.name, '@eclipse-cyclonedds/cyclonedds');
  assert.deepEqual(pkg.optionalDependencies, Object.fromEntries(Object.values(platforms).map(p => [p.name, pkg.version])));
  assert.equal(pkg.dependencies, undefined);
  for (const key of Object.keys(platforms)) {
    assert.equal(platformPackageName(key), '@eclipse-cyclonedds/' + key);
    assert.equal(platforms[key].name, '@eclipse-cyclonedds/' + key);
  }
});
test('platform selection distinguishes CPU architectures and Linux libc', () => {
  assert.equal(platformKey('linux', 'arm64', 'gnu'), 'linux-arm64-gnu');
  assert.equal(platformKey('darwin', 'x64'), 'darwin-x64');
  for (const cpu of ['arm64', 'x64']) {
    assert.equal(platformPackageName(platformKey('linux', cpu, 'musl')), '@eclipse-cyclonedds/linux-' + cpu + '-musl');
    assert.equal(platformPackageName(platformKey('win32', cpu)), '@eclipse-cyclonedds/win32-' + cpu);
  }
  assert.throws(() => platformPackageName('win32-ia32'), /Build from source/);
});
test('native package versions must match the main package', () => {
  const key = 'darwin-arm64';
  const metadata = { name: platforms[key].name, version: pkg.version, cyclonedds: { platform: key, coreVersion: pkg.version } };
  assert.doesNotThrow(() => validateNativePackage(metadata, key, pkg.version));
  assert.throws(() => validateNativePackage({ ...metadata, version: '0.0.0' }, key, pkg.version), /version mismatch/);
  // Development packages record core master's version, which may differ from the wrapper's.
  assert.doesNotThrow(() => validateNativePackage({ ...metadata, cyclonedds: { ...metadata.cyclonedds, coreVersion: '0.0.0' } }, key, pkg.version));
  assert.throws(() => validateNativePackage(metadata, 'darwin-x64', pkg.version), /Incorrect/);
});
test('missing and incomplete platform packages produce actionable errors', async t => {
  // Exercise package discovery even when the caller uses a custom CMake build.
  for (const key of ['CYCLONEDDS_TS_NATIVE', 'CYCLONEDDS_IDLC', 'CYCLONEDDS_IDLTS_BACKEND', 'CYCLONEDDS_IDLTS_CONFIG']) {
    const value = process.env[key];
    if (value !== undefined) {
      delete process.env[key];
      t.after(() => { process.env[key] = value; });
    }
  }
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ddsts-loader-')));
  try {
    await mkdir(join(dir, 'dist')); await mkdir(join(dir, 'npm'));
    await copyFile(new URL('../dist/platform.js', import.meta.url), join(dir, 'dist/platform.js'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', version: pkg.version }));
    await writeFile(join(dir, 'npm/platforms.json'), JSON.stringify(platforms));
    const loader = await import(pathToFileURL(join(dir, 'dist/platform.js')));
    const key = platformKey();
    if (!platforms[key]) return;
    assert.throws(() => loader.resolveNative(), /optional dependencies enabled/);
    const nativeRoot = join(dir, 'node_modules', ...platforms[key].name.split('/')); await mkdir(nativeRoot, { recursive: true });
    await writeFile(join(nativeRoot, 'package.json'), JSON.stringify({ name: platforms[key].name, version: pkg.version,
      cyclonedds: { platform: key, coreVersion: pkg.version, native: 'missing.node', idlc: 'bin/idlc', backend: 'lib/ts' } }));
    assert.throws(() => loader.resolveNative(), /Incomplete/);
    // A local source build must take precedence over an installed prebuild.
    await mkdir(join(dir, 'build'));
    const localNative = join(dir, 'build/ddsts.node'); await writeFile(localNative, 'fixture');
    const tools = { idlc: join(dir, 'source-idlc'), backend: join(dir, 'source-backend') };
    await writeFile(join(dir, 'build/idlts-config.json'), JSON.stringify(tools));
    assert.equal(loader.resolveNative(), localNative);
    assert.deepEqual(loader.resolveCompiler(), tools);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Windows package requires a matching 64-bit PE and colocated DLLs', () => {
  const paths = layout('win32');
  assert.equal(paths.idlc, 'bin/idlc.exe');
  assert.equal(paths.native, 'bin/ddsts.node');
  assert.equal(paths.backend, 'bin/cycloneddsidlts.dll');
  const bytes = Buffer.alloc(256);
  bytes.write('MZ');
  bytes.writeUInt32LE(128, 60);
  bytes.write('PE', 128);
  bytes.writeUInt16LE(0x20b, 152);
  for (const [cpu, code] of [['arm64', 0xaa64], ['x64', 0x8664]]) {
    bytes.writeUInt16LE(code, 132);
    checkPE(bytes, cpu, paths.native);
    assert.throws(() => checkPE(bytes, cpu === 'x64' ? 'arm64' : 'x64', paths.native), /architecture/);
  }
  bytes.writeUInt32LE(0xffffffff, 60);
  assert.throws(() => checkPE(bytes, 'x64', paths.native), /architecture/);
});

test('release packaging distinguishes musl and glibc loaders on each CPU', () => {
  for (const [cpu, arch] of [['arm64', 'aarch64'], ['x64', 'x86_64']]) {
    const musl = '/lib/ld-musl-' + arch + '.so.1';
    const gnu = cpu === 'arm64' ? '/lib/ld-linux-aarch64.so.1' : '/lib64/ld-linux-x86-64.so.2';
    checkInterpreter(musl, { cpu, libc: 'musl' });
    checkInterpreter(gnu, { cpu, libc: 'glibc' });
    assert.throws(() => checkInterpreter(musl, { cpu, libc: 'glibc' }), /interpreter/);
    assert.throws(() => checkInterpreter(gnu, { cpu, libc: 'musl' }), /interpreter/);
  }
});
