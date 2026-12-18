import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const pkg = createRequire(import.meta.url)('../package.json');
function run(bin, args, env = {}, cwd = process.cwd()) {
  const result = spawnSync(process.execPath, [resolve(pkg.bin[bin]), ...args], {
    encoding: 'utf8', env: { ...process.env, ...env }, cwd, timeout: 20000
  });
  assert.ifError(result.error);
  return result;
}

const broken = { CYCLONEDDS_IDLC: resolve('missing-idlc'), CYCLONEDDS_TS_NATIVE: resolve('missing.node') };
test('help and version work without native dependencies', () => {
  for (const bin of ['ddsts', 'idlts']) {
    const help = run(bin, ['--help'], broken);
    assert.equal(help.status, 0);
    assert.ok(help.stdout.includes('Usage: ' + bin));
    assert.equal(run(bin, ['--version'], broken).stdout.trim(), pkg.version);
  }
});

test('doctor checks both components even on failure and omits configuration contents', () => {
  const result = run('ddsts', ['doctor', '--json'], { ...broken, CYCLONEDDS_URI: 'private-value' });
  assert.equal(result.status, 1);
  assert.ok(!result.stdout.includes('private-value'));
  const report = JSON.parse(result.stdout);
  assert.equal(report.configured, true);
  assert.equal(report.ok, false);
  assert.deepEqual(report.checks.map(c => [c.name, c.ok]), [['native', false], ['compiler', false]]);
  assert.match(report.checks[0].error, /missing.node/);
  assert.match(report.checks[1].error, /missing-idlc/);
});

test('invalid diagnostic options are rejected before creating a participant', () => {
  for (const args of [['inspect', '--domain', '233'], ['inspect', '--timeout', '1.2'], ['doctor', '--topic', 'x'], ['unknown']]) {
    const result = run('ddsts', args, broken);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^ddsts:/);
    assert.doesNotMatch(result.stderr, /missing.node/);
  }
});

test('idlts check validates generation in isolation and returns compiler failures', t => {
  const dir = mkdtempSync(join(tmpdir(), 'idlts test '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'Example.idl');
  writeFileSync(file, '@final struct Example { long id; };\n');
  const result = run('idlts', ['--check', 'Example.idl'], {}, dir);
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(run('idlts', ['--check', 'Example.idl', '-o', 'out'], {}, dir).status, 0);
  writeFileSync(file, 'struct Example { bad syntax\n');
  assert.notEqual(run('idlts', ['--check', 'Example.idl'], {}, dir).status, 0);
  assert.deepEqual(readdirSync(dir), ['Example.idl']);
});
