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
    // Closing a parent interrupts a long pending receive timer immediately.
    reader.take();
    const pending = reader.samples({ pollIntervalMs: 60000 }).next();
    p.close();
    assert.equal((await pending).done, true);
  } finally { p.close(); p.close(); }
  assert.throws(() => writer.write(value), /closed/); assert.throws(() => reader.take(), /closed/);
  assert.throws(() => topic.createReader(), /closed/);
});
test('C-generated peer interoperates with TypeScript-owned CDR over RTPS', { timeout: 20000, skip: !process.env.DDSTS_C_PEER }, async () => {
  const peer = spawn(process.env.DDSTS_C_PEER, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; peer.stderr.on('data', d => { stderr += d; });
  const exit = new Promise((resolve, reject) => { peer.on('error', reject); peer.on('exit', code => resolve(code)); });
  const p = new DomainParticipant();
  try {
    const out = p.createTopic('DDSTS_Interop_Out', support); const back = p.createTopic('DDSTS_Interop_Back', support);
    const writer = out.createWriter(qos); const reader = back.createReader(qos);
    const value = { userID: 42, message: 'TypeScript to C', payload: [1, 128, 255] };
    const received = await receive(reader, writer, value, 15000);
    assert.deepEqual(received, { ...value, message: 'C to TypeScript' });
    assert.equal(await exit, 0, stderr);
  } finally { p.close(); peer.kill(); }
});
