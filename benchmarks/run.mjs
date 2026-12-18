import { throughput } from './throughput.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { hrtime } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DomainParticipant } from '../dist/index.js';
import { HelloWorld_MsgType as type } from '../examples/helloworld/generated/HelloWorld.mjs';

const { values } = parseArgs({ options: {
  iterations: { type: 'string', default: '5000' },
  warmup: { type: 'string', default: '500' },
  duration: { type: 'string', default: '1000' },
  batch: { type: 'string', default: '32' },
  json: { type: 'string' }
} });
const iterations = Number(values.iterations), warmup = Number(values.warmup);
for (const count of [iterations, warmup]) {
  if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) throw Error('Expected 0 to 1000000 iterations');
}
if (!iterations) throw Error('At least one measured iteration is required');

const duration = Number(values.duration), batch = Number(values.batch);
if (!Number.isInteger(duration) || duration < 0 || duration > 60000) throw Error('Expected duration of 0 to 60000 ms');
if (!Number.isInteger(batch) || batch < 1 || batch > 4096) throw Error('Expected batch of 1 to 4096');
const results = [], sustained = [];
function measure(operation, representation, payloadBytes, run, expected) {
  for (let i = 0; i < warmup; i++) run();
  const times = new Float64Array(iterations);
  let result;
  const start = hrtime.bigint();
  for (let i = 0; i < iterations; i++) {
    const before = hrtime.bigint();
    result = run();
    times[i] = Number(hrtime.bigint() - before) / 1000;
  }
  const elapsed = Number(hrtime.bigint() - start);
  assert.deepEqual(result, expected);
  times.sort();
  const percentile = p => times[Math.ceil(iterations * p) - 1];
  results.push({ operation, representation, payloadBytes, opsPerSecond: Math.round(iterations * 1e9 / elapsed),
    p50Us: percentile(0.5), p95Us: percentile(0.95), p99Us: percentile(0.99) });
}

const participant = new DomainParticipant();
try {
  for (const representation of ['xcdr1', 'xcdr2']) {
    const topic = participant.createTopic('Benchmark_' + process.pid + '_' + representation, type);
    const qos = { reliability: 'reliable', dataRepresentation: representation };
    const reader = topic.createReader(qos), writer = topic.createWriter(qos);
    const deadline = Date.now() + 5000;
    while (!writer.matchedCount || !reader.matchedCount) {
      if (Date.now() >= deadline) throw Error('Local DDS endpoints did not match');
      await sleep(10);
    }
    for (const size of [32, 256, 1024]) {
      const sample = { userID: 1, message: 'benchmark', payload: Array.from({ length: size }, (_, i) => i % 256) };
      const encode = () => type.serialize(sample, { representation });
      const bytes = encode();
      measure('encode', representation, size, encode, bytes);
      const binary = { ...sample, payload: Buffer.from(sample.payload) };
      measure('encode Buffer', representation, size, () => type.serialize(binary, { representation }), bytes);
      const target = Buffer.alloc(bytes.length);
      measure('encode into', representation, size, () => type.serializeInto(binary, target, { representation }), bytes.length);
      assert.deepEqual(target, bytes);
      measure('decode', representation, size, () => type.deserialize(bytes), sample);
      measure('decode view', representation, size, () => type.deserialize(bytes, { octets: 'view' }), binary);
      measure('local write + take', representation, size, () => {
        writer.write(sample);
        const [received] = reader.take(1);
        if (!received) throw Error('Local DDS sample unavailable after write');
        return received;
      }, sample);
      measure('local write + takeOne', representation, size, () => {
        writer.write(sample);
        return reader.takeOne();
      }, sample);
      measure('local Buffer + takeOne', representation, size, () => {
        writer.write(binary);
        return reader.takeOne();
      }, sample);
      measure('local loan + view', representation, size, () => {
        writer.writeLoaned(binary, bytes.length);
        const batch = reader.takeLoaned(1);
        try {
          const frame = batch.samples[0];
          if (!frame?.data) throw Error('Missing loaned sample');
          const msg = type.deserialize(frame.data, { octets: 'view' });
          return msg.userID === 1 && msg.payload.length === size && msg.payload[size - 1] === (size - 1) % 256;
        } finally { batch.returnLoan(); }
      }, true);
      // Let Node process finalizers between synchronous loan benchmarks.
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  if (duration) for (const representation of ['xcdr1', 'xcdr2']) {
    for (const size of [32, 256, 1024]) sustained.push(await throughput(participant, representation, size, duration, batch));
  }
} finally {
  participant.close();
}
const report = { node: process.version, os: process.platform, arch: process.arch, iterations, warmup, duration, batch, results, sustained };
console.table(results);
if (sustained.length) console.table(sustained);
if (values.json) await writeFile(values.json, JSON.stringify(report, null, 2) + '\n');
