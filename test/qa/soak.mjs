// Also copied into the isolated candidate install, so use only the public package.
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createTypeSupport, DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';

const { values } = parseArgs({ options: {
  seconds: { type: 'string', default: '3600' },
  'rss-mib': { type: 'string', default: '128' },
  'heap-mib': { type: 'string', default: '32' }
} });
function limit(name, max) {
  const number = Number(values[name]);
  if (!Number.isInteger(number) || number < 1 || number > max) throw RangeError(name + ' must be in [1, ' + max + ']');
  return number;
}
const duration = limit('seconds', 86400) * 1000;
const budget = { rss: limit('rss-mib', 65536) * 2 ** 20, heapUsed: limit('heap-mib', 65536) * 2 ** 20 };
if (!global.gc) throw Error('Run with node --expose-gc');
process.env.CYCLONEDDS_URI ??= '<CycloneDDS><Domain><General><Interfaces><NetworkInterface address="127.0.0.1"/></Interfaces><AllowMulticast>false</AllowMulticast></General></Domain></CycloneDDS>';
const type = createTypeSupport('SoakFrame', { kind: 'struct', fields: [
  { name: 'seq', type: { kind: 'uint32' } },
  { name: 'payload', type: { kind: 'sequence', element: { kind: 'uint8', octet: true } } }
] });
const participant = new DomainParticipant();
const batch = 16;
const payload = Buffer.alloc(1024, 0x5a);
let delivered = 0, batches = 0, rotations = 0;
const frame = seq => ({ seq: seq >>> 0, payload });
function pair(dataRepresentation) {
  const topic = participant.createTopic('Soak_' + process.pid + '_' + dataRepresentation, type);
  const qos = { reliability: 'reliable', dataRepresentation, historyDepth: batch };
  const writer = topic.createWriter(qos), reader = topic.createReader(qos);
  const condition = reader.createReadCondition();
  const set = participant.createWaitSet().attach(condition);
  return { topic, qos, writer, reader, condition, set };
}
async function burst({ writer, reader, condition, set }, loaned) {
  const wake = set.wait(5000);
  for (let i = 0; i < batch; i++) {
    const value = frame(delivered + i);
    if (loaned) writer.writeLoaned(value, 1100);
    else writer.write(value);
  }
  assert.deepEqual(await wake, [condition]);
  const loan = loaned ? reader.takeLoaned(batch) : undefined;
  try {
    const samples = loan ? loan.samples : reader.take(batch);
    assert.equal(samples.length, batch);
    for (const sample of samples) {
      const value = loan ? type.deserialize(sample.data, { octets: 'view' }) : sample;
      assert.equal(value.seq, delivered >>> 0);
      assert.ok(payload.equals(Buffer.from(value.payload)));
      delivered++;
    }
  } finally { loan?.returnLoan(); }
  if (loan) assert.equal(loan.samples[0].data.byteLength, 0);
  assert.equal(condition.triggered, false);
  batches++;
}
try {
  const pairs = ['xcdr1', 'xcdr2'].map(pair);
  const start = performance.now();
  const interval = Math.min(30000, duration / 10);
  let sampleAt = interval, rotateAt = 0, baseline;
  const peakGrowth = { rss: 0, heapUsed: 0 };
  for (;;) {
    const current = pairs[batches % 2];
    let mirror;
    if (performance.now() - start >= rotateAt) {
      mirror = current.topic.createReader(current.qos);
      rotateAt += 1000;
      rotations++;
    }
    await burst(current, batches % 4 >= 2);
    if (mirror) {
      assert.equal(mirror.take(batch).length, batch);
      const pending = mirror.samples().next();
      mirror.close();
      assert.equal((await pending).done, true);
      assert.equal(current.writer.matchedCount, 1);
    }
    // Yield to Node for native backing-store finalizers and asynchronous callbacks.
    await tick();
    const elapsed = performance.now() - start;
    if (elapsed < sampleAt && elapsed < duration) continue;
    global.gc();
    const { rss, heapUsed, external } = process.memoryUsage();
    const stats = { elapsedMs: Math.round(elapsed), batches, delivered, rotations, rss, heapUsed, external };
    console.log(JSON.stringify(stats));
    if (elapsed >= Math.min(60000, duration / 5)) baseline ??= stats;
    if (baseline) {
      for (const key of Object.keys(budget)) {
        peakGrowth[key] = Math.max(peakGrowth[key], stats[key] - baseline[key]);
        assert.ok(peakGrowth[key] <= budget[key], key + ' growth exceeded ' + budget[key] + ' bytes');
      }
    }
    if (elapsed >= duration) {
      assert.ok(batches >= 4 && baseline.elapsedMs < stats.elapsedMs, 'Insufficient progress during soak');
      assert.equal(delivered, batches * batch);
      console.log(JSON.stringify({ passed: true, ...stats, baseline, peakGrowth, budget }));
      break;
    }
    sampleAt += interval;
  }
} finally { participant.close(); }
