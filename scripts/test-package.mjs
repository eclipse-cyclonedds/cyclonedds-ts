#!/usr/bin/env node
// Installs only local tarballs, then checks the distribution outside the source tree.
import { realpathSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../', import.meta.url));
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  if (process.argv[i] === '--soak-seconds') {
    const seconds = Number(process.argv[i + 1]);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) throw Error('Expected 1 to 86400 soak seconds');
    options.seconds = seconds;
    continue;
  }
  if (!['--platform-dir', '--out', '--reuse'].includes(process.argv[i]) || !process.argv[i + 1]) throw new Error('Usage: test-package.mjs [--platform-dir directory] [--out archive-directory] [--reuse archive-directory] [--soak-seconds N]');
  options[process.argv[i]] = resolve(process.argv[i + 1]);
}
const output = options['--out'] ?? join(root, 'build/packages');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const definitions = JSON.parse(await readFile(join(root, 'npm/platforms.json'), 'utf8'));
const reuse = options['--reuse'];
// Compatibility jobs have just the two archives and no compiled source tree.
const libc = process.platform === 'linux'
  ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : undefined;
const targetKey = Object.keys(definitions).find(key => {
  const d = definitions[key];
  return d.os === process.platform && d.cpu === process.arch && d.libc === libc;
});
if (!targetKey) throw Error('Unsupported runtime platform');
const platformDir = options['--platform-dir'] ?? join(root, 'build/npm', targetKey);
const platform = reuse ? { name: definitions[targetKey].name, version: pkg.version }
  : JSON.parse(await readFile(join(platformDir, 'package.json'), 'utf8'));
if (platform.name !== definitions[targetKey].name || pkg.optionalDependencies[platform.name] !== platform.version)
  throw new Error('Platform package must match the pinned main dependency');
function filename(manifest) {
  return manifest.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz';
}
if (!reuse) await mkdir(output, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('CYCLONEDDS_') || ['DYLD_LIBRARY_PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH'].includes(key)) delete env[key];
const temp = await mkdtemp(join(tmpdir(), 'ddsts-package-'));
try {
  const npm = (args, cwd = root) => process.env.npm_execpath
    ? execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    : execFileSync('npm', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const pack = directory => {
    const result = JSON.parse(npm(['pack', directory, '--ignore-scripts', '--json', '--pack-destination', output, '--cache', join(temp, 'pack-cache')]));
    return join(output, result[0].filename);
  };
  const archive = (manifest, dir) => reuse
    ? join(reuse, filename(manifest))
    : pack(dir);
  const platformArchive = archive(platform, platformDir), mainArchive = archive(pkg, root);
  await writeFile(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  // A local registry serves the candidate packages. Installing only the main tarball
  // must download exactly the package matching this machine, without public network access.
  const archiveBytes = await readFile(platformArchive);
  const integrity = 'sha512-' + createHash('sha512').update(archiveBytes).digest('base64');
  const downloads = [];
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split('?')[0]);
    if (path.startsWith('/tar/')) {
      downloads.push(path);
      if (path !== `/tar/${targetKey}.tgz`) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }); response.end(archiveBytes); return;
    }
    const entry = Object.entries(definitions).find(([, value]) => value.name === path.slice(1));
    if (!entry) { response.writeHead(404).end(); return; }
    const [key, definition] = entry;
    const candidate = { name: definition.name, version: pkg.version, os: [definition.os], cpu: [definition.cpu],
      ...(definition.libc ? { libc: definition.libc } : {}),
      dist: { tarball: `${registry}/tar/${key}.tgz`, integrity } };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ name: definition.name, 'dist-tags': { latest: pkg.version }, versions: { [pkg.version]: candidate } }));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const registry = `http://127.0.0.1:${server.address().port}`;
  try {
    const args = ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--include=optional', '--fetch-retries=0', '--fetch-timeout=10000', '--registry', registry, `--@cyclonedds:registry=${registry}`, '--cache', join(temp, 'install-cache'), mainArchive];
    await new Promise((resolve, reject) => {
      const child = process.env.npm_execpath ? spawn(process.execPath, [process.env.npm_execpath, ...args], { cwd: temp, env, timeout: 30000 })
        : spawn('npm', args, { cwd: temp, env, timeout: 30000 });
      let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
      child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(output)));
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
  assert.deepEqual(downloads, [`/tar/${targetKey}.tgz`], 'npm must download only the matching optional platform dependency');
  const installedMain = JSON.parse(await readFile(join(temp, 'node_modules/@cyclonedds/ts/package.json'), 'utf8'));
  if (installedMain.dependencies && Object.keys(installedMain.dependencies).length) throw new Error('Main package unexpectedly requires build-time dependencies');
  await writeFile(join(temp, 'Message.idl'), `enum State { Ready, Busy };
    typedef long DeviceId;
    @final union Payload switch(State) { case Ready: string text; case Busy: long count; };
    @mutable struct Message { @key @id(9) DeviceId id; @id(2) Payload payload; @optional @id(3) State prior; };
  `);
  const doctor = JSON.parse(execFileSync(process.execPath,
    [join('node_modules/@cyclonedds/ts', installedMain.bin.ddsts), 'doctor', '--json'],
    { cwd: temp, env, encoding: 'utf8' }));
  assert.equal(doctor.ok, true);
  assert.equal(doctor.version, installedMain.version);
  // This launcher must discover the bundled compiler and backend with no installed core.
  execFileSync(process.execPath, ['node_modules/@cyclonedds/ts/src/idlts/cli.mjs', 'Message.idl', '-o', 'generated'], { cwd: temp, env, stdio: 'pipe' });
  await writeFile(join(temp, 'Packed.idl'), 'bitset Controls { bitfield<1> active; bitfield<7> level; }; struct Packet { Controls bits; };');
  execFileSync(process.execPath, ['node_modules/@cyclonedds/ts/src/idlts/cli.mjs', '--lower-bitsets', 'Packed.idl', '-o', 'generated'],
    { cwd: temp, env, stdio: 'pipe' });
  // The bundled idlc also retains its standard -l ts interface.
  const tools = join(temp, 'node_modules', ...platform.name.split('/'));
  for (const [directory, files] of [[join(temp, 'node_modules/@cyclonedds/ts'), ['LICENSE', 'NOTICE.md']],
    [tools, ['LICENSE', 'NOTICE.md', 'licenses/CycloneDDS-LICENSE', 'licenses/CycloneDDS-NOTICE.md', 'licenses/node-addon-api-LICENSE.md']]]) {
    for (const file of files) assert.ok((await readFile(join(directory, file))).length, 'Missing package notice ' + file);
  }
  const installed = JSON.parse(await readFile(join(tools, 'package.json'), 'utf8'));
  assert.equal(installed.cyclonedds.platform, targetKey);
  const variable = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
  const directInput = process.platform === 'win32' ? realpathSync.native(join(temp, 'Message.idl')).replaceAll('\\', '/') : 'Message.idl';
  execFileSync(join(tools, installed.cyclonedds.idlc), ['-l', 'ts', '-o', 'direct', directInput], { cwd: temp, env: process.platform === 'win32' ? env : { ...env, [variable]: join(tools, 'lib') }, stdio: 'pipe' });
  await writeFile(join(temp, 'smoke.mjs'), `
import assert from 'node:assert/strict';
import { DomainParticipant } from '@cyclonedds/ts';
import { MessageType, State } from './generated/Message.mjs';
import { Controls, PacketType } from './generated/Packed.mjs';
const control = { active: true, level: 11 };
const packed = PacketType.serialize({ bits: Controls.pack(control) });
assert.deepEqual(Controls.unpack(PacketType.deserialize(packed).bits), control);
const participant = new DomainParticipant();
try {
  const topic = participant.createTopic('DDSTS_Package_' + process.pid, MessageType);
  assert.ok(MessageType.xtypes.typeMapping);
  const reader = topic.createReader({ reliability: 'reliable', partitions: ['smoke'],
    typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true } });
  const writer = topic.createWriter({ reliability: 'reliable', partitions: ['smoke'] });
  const value = { id: 42, payload: { discriminator: State.Ready, value: 'self-contained npm package' }, prior: State.Busy };
  const publications = participant.createBuiltinReader('DCPSPublication');
  const endpoint = publications.take(128).find(peer => peer.key === writer.guid);
  assert.ok(endpoint?.typeInformation, 'Published endpoint must expose complete TypeInformation');
  const resolved = await participant.resolveType(endpoint);
  assert.equal(resolved.schema.kind, 'struct');
  assert.deepEqual(resolved.support.deserialize(resolved.support.serialize(value)), value);
  const handle = writer.registerInstance({ id: value.id });
  const unread = reader.createReadCondition({ sampleState: 'not-read' });
  const waitset = participant.createWaitSet().attach(unread);
  const waiting = waitset.wait(5000);
  writer.write(value);
  assert.deepEqual(await waiting, [unread]);
  assert.deepEqual(unread.read(), [value]);
  assert.equal(unread.triggered, false);
  assert.deepEqual(reader.take(), [value]);
  assert.ok(reader.matchedEndpoints()[0].completeTypeId);
  assert.equal(reader.lookupInstance(value), handle);
  const stream = reader.samples({ signal: AbortSignal.timeout(5000) });
  const next = stream.next();
  writer.write(value);
  assert.deepEqual((await next).value, value);
  await stream.return();
  writer.dispose(handle);
  assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
  writer.unregisterInstance(handle);
} finally { participant.close(); }
`);
  // This is a single-process delivery check. Keep discovery off external networks
  // and avoid requiring multicast socket support from emulated runners.
  env.CYCLONEDDS_URI = '<CycloneDDS><Domain><General><Interfaces><NetworkInterface address="127.0.0.1"/></Interfaces><AllowMulticast>false</AllowMulticast></General></Domain></CycloneDDS>';
  execFileSync(process.execPath, ['smoke.mjs'], { cwd: temp, env, stdio: 'pipe', timeout: 20000 });
  if (options.seconds) {
    const run = (args, timeout = 30000) => execFileSync(process.execPath, args, {
      cwd: temp, env, stdio: 'inherit', timeout, killSignal: 'SIGKILL'
    });
    run([join(root, 'scripts/check-api.mjs'), '--package', 'node_modules/@cyclonedds/ts']);
    await copyFile(join(root, 'test/qa/consumer.mts'), join(temp, 'consumer.mts'));
    run([join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--target', 'ES2022',
      '--module', 'NodeNext', '--typeRoots', join(root, 'node_modules/@types'), '--types', 'node', 'consumer.mts']);
    await copyFile(join(root, 'test/qa/soak.mjs'), join(temp, 'soak.mjs'));
    run(['--expose-gc', 'soak.mjs', '--seconds', String(options.seconds)], options.seconds * 1000 + 30000);
  }
  console.log(`Verified automatic npm platform selection, isolated installation, bundled idlc -l ts, generated mappings, and DDS delivery for ${platform.name}@${platform.version}`);
  console.log(JSON.stringify({ mainArchive, platformArchive }));
} finally { await rm(temp, { recursive: true, force: true }); }
