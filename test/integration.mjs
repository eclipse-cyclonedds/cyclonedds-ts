import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { DomainParticipant } from '../dist/index.js';
import { HelloWorld_MsgType as support } from '../examples/helloworld/generated/HelloWorld.mjs';
const qos = { reliability: 'reliable', historyDepth: 8 };
async function receive(reader, writer, value, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    writer.write(value); await sleep(100);
    const samples = reader.take(); if (samples.length) return samples[0];
  }
  throw new Error('DDS receive timeout');
}
test('real DDS serialized publish/take and cascading lifecycle', { timeout: 15000 }, async () => {
  const p = new DomainParticipant(0);
  const topic = p.createTopic(`DDSTS_${process.pid}`, support);
  const writer = topic.createWriter(qos); const reader = topic.createReader(qos);
  const value = { userID: 7, message: 'native CDR path 😀', payload: [0, 127, 255] };
  try {
    assert.deepEqual(await receive(reader, writer, value), value);
    assert.throws(() => writer.write({ ...value, userID: 2 ** 32 }));
    assert.throws(() => topic.createWriter({ historyDepth: 0 }));
    assert.throws(() => reader.take(0));
    assert.throws(() => writer.registerInstance(value), /keyed topic/);
    assert.throws(() => reader.lookupInstance(value), /keyed topic/);
    const iterator = reader.samples({ signal: AbortSignal.abort() });
    assert.equal((await iterator.next()).done, true);
    // Closing a parent interrupts both native receive and a long fallback timer.
    reader.take();
    const pending = reader.samples({ pollIntervalMs: 60000 }).next();
    p.close();
    assert.equal((await pending).done, true);
  } finally { p.close(); p.close(); }
  assert.throws(() => writer.write(value), /closed/); assert.throws(() => reader.take(), /closed/);
  assert.throws(() => topic.createReader(), /closed/);
});
test('Symbol.dispose closes entities like close()', () => {
  const p = new DomainParticipant(0);
  const topic = p.createTopic(`DDSTS_dispose_${process.pid}`, support);
  const writer = topic.createWriter(qos), reader = topic.createReader(qos);
  const waitset = p.createWaitSet().attach(reader.createReadCondition());
  try {
    reader[Symbol.dispose]();
    assert.throws(() => reader.take(), /closed/);
    p[Symbol.dispose]();
    p[Symbol.dispose]();
    assert.throws(() => writer.write({ userID: 1, message: '', payload: [] }), /closed/);
    assert.throws(() => waitset.attach(p.createGuardCondition()), /closed/);
  } finally { p.close(); }
});
test('using declarations close the participant at scope exit', { skip: !supportsUsing() }, () => {
  const scoped = new Function('DomainParticipant', 'support', `
    let topic;
    { using p = new DomainParticipant(0); topic = p.createTopic('DDSTS_using_' + Date.now(), support); }
    return topic;`);
  assert.throws(() => scoped(DomainParticipant, support).createWriter(), /closed/);
});
function supportsUsing() {
  try { new Function('{ using x = null; }'); return true; } catch { return false; }
}
test('C-generated peer interoperates with TypeScript-owned CDR over RTPS', { timeout: 20000, skip: !process.env.DDSTS_C_PEER }, async () => {
  const peer = spawn(process.env.DDSTS_C_PEER, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; peer.stderr.on('data', d => { stderr += d; });
  const exit = new Promise((resolve, reject) => { peer.on('error', reject); peer.on('exit', code => resolve(code)); });
  const p = new DomainParticipant();
  try {
    const publications = p.createBuiltinReader('DCPSPublication');
    const participants = p.createBuiltinReader('DCPSParticipant');
    const out = p.createTopic('DDSTS_Interop_Out', support); const back = p.createTopic('DDSTS_Interop_Back', support);
    const policy = { ...qos, partitions: ['ts-interop'] };
    const writer = out.createWriter(policy);
    const reader = back.createReader({ ...policy, typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true } });
    const value = { userID: 42, message: 'TypeScript to C', payload: [1, 128, 255] };
    const signal = AbortSignal.timeout(15000);
    while ((!reader.matchedCount || !writer.matchedCount) && !signal.aborted) await sleep(10);
    assert.ok(!signal.aborted, 'C peer discovery timed out');
    const [remote] = reader.matchedEndpoints();
    const discovered = publications.read(1024).find(x => x.key === remote.key);
    assert.equal(discovered?.topicName, 'DDSTS_Interop_Back');
    assert.deepEqual(discovered.qos.partitions, ['ts-interop']);
    assert.notEqual(discovered.participantKey, p.guid);
    assert.ok(participants.read(1024).some(x => x.key === discovered.participantKey));
    // The incoming callback runs on a Cyclone receive thread in this case.
    const stream = reader.samples({ signal });
    const pending = stream.next();
    const send = () => writer.write({ ...value, payload: Buffer.from(value.payload) });
    // Our local match can precede the remote reader's discovery of our writer.
    // Retry this idempotent request while awaiting the single native notification.
    const retry = setInterval(send, 200);
    try {
      send();
      const { value: received } = await pending;
      assert.deepEqual(received, { ...value, message: 'C to TypeScript' }, stderr || 'C peer reply timeout');
    } finally { clearInterval(retry); await stream.return(); }
    assert.equal(await exit, 0, stderr);
  } finally { p.close(); peer.kill(); }
});

test('XTypes IDs, partition wildcards, deadline compatibility and endpoint lifetimes', () => {
  const p = new DomainParticipant();
  try {
    const name = `DDSTS_Qos_${process.pid}`;
    const topic = p.createTopic(name, support);
    const writer = topic.createWriter({ partitions: ['factory/east'], deadlineMs: 2000, latencyBudgetMs: 2,
      reliability: 'reliable', maxBlockingTimeMs: 250, transportPriority: 3, lifespanMs: 5000 });
    const partitionMismatch = topic.createReader({ partitions: ['factory/west'], latencyBudgetMs: 2 });
    const deadlineMismatch = topic.createReader({ partitions: ['factory/east'], deadlineMs: 1000, latencyBudgetMs: 2 });
    const reader = topic.createReader({ partitions: ['other', 'factory/*'], deadlineMs: 3000, latencyBudgetMs: 2,
      typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true } });
    const latencyMismatch = topic.createReader({ partitions: ['factory/east'], latencyBudgetMs: 1 });
    assert.equal(latencyMismatch.matchedCount, 0);
    assert.equal(partitionMismatch.matchedCount, 0);
    assert.equal(deadlineMismatch.matchedCount, 0);
    assert.equal(deadlineMismatch.incompatibleQosStatus().lastPolicy, 'deadline');
    assert.equal(deadlineMismatch.incompatibleQosStatus().totalCountChange, 0);
    assert.equal(latencyMismatch.incompatibleQosStatus().lastPolicy, 'latencyBudget');
    assert.ok(writer.incompatibleQosStatus().totalCount >= 2);
    assert.equal(reader.matchedCount, 1);
    assert.equal(writer.matchedCount, 1);
    const [remote] = reader.matchedEndpoints();
    assert.equal(remote.topicName, name);
    assert.equal(remote.typeName, support.typeName);
    assert.equal(typeof remote.handle, 'bigint');
    assert.ok(remote.minimalTypeId && remote.completeTypeId);
    assert.notEqual(remote.minimalTypeId, remote.completeTypeId);
    assert.equal(remote.completeTypeId, writer.matchedEndpoints()[0].completeTypeId);
    reader.close();
    assert.throws(() => reader.matchedCount, /closed/);
    assert.deepEqual(writer.matchedEndpoints(), []);
  } finally { p.close(); }
});

test('exclusive ownership, manual liveliness and keep-all history', () => {
  const p = new DomainParticipant();
  try {
    const topic = p.createTopic(`DDSTS_Owner_${process.pid}`, support);
    const common = { ownership: 'exclusive', history: 'keep-all', destinationOrder: 'source-timestamp',
      resourceLimits: { maxInstances: 2, maxSamples: 16, maxSamplesPerInstance: 8 } };
    const writer = topic.createWriter({ ...common, ownershipStrength: 15,
      liveliness: 'manual-by-topic', livelinessLeaseDurationMs: 5000 });
    const reader = topic.createReader(common);
    const shared = topic.createReader({ ownership: 'shared' });
    assert.equal(shared.matchedCount, 0);
    assert.equal(reader.matchedCount, 1);
    writer.assertLiveliness();
    p.assertLiveliness();
    for (const userID of [1, 2, 3]) writer.write({ userID, message: 'history', payload: [] });
    assert.deepEqual(reader.take().map(m => m.userID), [1, 2, 3]);
    writer.close();
    assert.throws(() => writer.assertLiveliness(), /closed/);
  } finally { p.close(); }
});

test('time-based filter limits delivery per instance', () => {
  const p = new DomainParticipant();
  try {
    const topic = p.createTopic(`DDSTS_Filter_${process.pid}`, support);
    const writer = topic.createWriter();
    const reader = topic.createReader({ timeBasedFilterMs: 5000, historyDepth: 4 });
    for (const userID of [1, 2, 3]) writer.write({ userID, message: 'filtered', payload: [] });
    assert.deepEqual(reader.take().map(m => m.userID), [1]);
  } finally { p.close(); }
});

test('inconsistent, invalid and endpoint-specific policies fail before creation', () => {
  const p = new DomainParticipant();
  try {
    const topic = p.createTopic(`DDSTS_Validation_${process.pid}`, support);
    for (const invalid of [{ deadlineMs: -1 }, { deadlineMs: 1.5 }, { latencyBudgetMs: Infinity },
      { partitions: ['bad\0name'] }, { partitions: 'single' }, { liveliness: 'unknown' },
      { history: 'keep-all', historyDepth: 5 }, { resourceLimits: { maxInstances: 0 } },
      { historyDepth: 8, resourceLimits: { maxSamplesPerInstance: 3 } }, { maxBlockingTimeMs: 100 }]) {
      assert.throws(() => topic.createReader(invalid));
      assert.throws(() => topic.createWriter(invalid));
    }
    assert.throws(() => topic.createReader({ timeBasedFilterMs: 100, deadlineMs: 10 }), /exceeds/);
    assert.throws(() => topic.createReader({ typeConsistency: { forceTypeValidation: 'yes' } }), /boolean/);
    assert.throws(() => topic.createReader({ lifespanMs: 10 }), /writer-only/);
    assert.throws(() => topic.createWriter({ typeConsistency: {} }), /reader-only/);
    assert.throws(() => topic.createWriter({ ownershipStrength: 5 }), /exclusive/);
    assert.throws(() => p.createTopic('BadMetadata', { ...support, typeName: 'Different' }), /metadata/);
  } finally { p.close(); }
});

test('strict validation rejects a name-only peer, while compatible readers still receive data', () => {
  const p = new DomainParticipant();
  const other = new DomainParticipant();
  try {
    const name = `DDSTS_Legacy_${process.pid}`;
    const { xtypes, ...legacy } = support;
    assert.ok(xtypes);
    const writer = p.createTopic(name, legacy).createWriter();
    const topic = other.createTopic(name, support);
    const reader = topic.createReader();
    const strict = topic.createReader({ typeConsistency: { forceTypeValidation: true } });
    assert.equal(reader.matchedCount, 1);
    assert.equal(strict.matchedCount, 0);
    assert.equal(strict.incompatibleQosStatus().lastPolicy, 'typeConsistency');
    const value = { userID: 18, message: 'legacy', payload: [] };
    writer.write(value);
    assert.deepEqual(reader.take(), [value]);
    assert.deepEqual(strict.take(), []);
  } finally { other.close(); p.close(); }
});

test('incompatible IDL with the same topic and type names cannot match', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const { resolve, join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const dir = await mkdtemp(resolve('test/.idlts-'));
  const p = new DomainParticipant(), other = new DomainParticipant();
  try {
    const file = join(dir, 'Conflict.idl');
    await writeFile(file, 'module HelloWorld { @final struct Msg { double userID; }; };\n');
    execFileSync(process.execPath, ['src/idlts/cli.mjs', file, '-o', dir]);
    const { HelloWorld_MsgType: conflict } = await import(pathToFileURL(join(dir, 'Conflict.mjs')));
    const name = `DDSTS_Conflict_${process.pid}`;
    const writer = p.createTopic(name, support).createWriter();
    const reader = other.createTopic(name, conflict).createReader({ typeConsistency: { forceTypeValidation: true } });
    assert.equal(reader.incompatibleQosStatus().lastPolicy, 'typeConsistency');
  } finally { other.close(); p.close(); await rm(dir, { recursive: true, force: true }); }
});
