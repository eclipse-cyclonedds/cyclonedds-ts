import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DomainParticipant } from '../../dist/index.js';
import { HelloWorld_MsgType } from '../../examples/helloworld/generated/HelloWorld.mjs';
import { Devices_ReadingType, Advanced_KeyTreeType } from '../../build/xcdr-generated/Xcdr.mjs';

const { values } = parseArgs({ options: {
  cycles: { type: 'string', default: '100' },
  bursts: { type: 'string', default: '16' },
  batch: { type: 'string', default: '64' }
} });
function count(key, max) {
  const n = Number(values[key]);
  if (!Number.isInteger(n) || n < 1 || n > max) throw RangeError(key + ' must be in [1, ' + max + ']');
  return n;
}
const cycles = count('cycles', 100000), bursts = count('bursts', 10000), batch = count('batch', 4096);
const payload = Buffer.from(Array.from({ length: 1024 }, (_, i) => i & 255));
const expected = [...payload];
const timeout = setTimeout(() => {
  console.error('Stress run timed out');
  process.exit(1);
}, 600000);
let delivered = 0;
async function cycle(index) {
  const p = new DomainParticipant();
  try {
    const publications = p.createBuiltinReader('DCPSPublication');
    const publisher = p.createPublisher({ groupData: Buffer.of(1) });
    const subscriber = p.createSubscriber();
    const topic = p.createTopic('QA_Burst_' + process.pid, HelloWorld_MsgType);
    const qos = { reliability: 'reliable', historyDepth: batch, dataRepresentation: index % 2 ? 'xcdr1' : 'xcdr2' };
    const reader = subscriber.createReader(topic, qos);
    const mirror = topic.createReader(qos);
    const writer = publisher.createWriter(topic, qos);
    const announced = publications.take(1024).find(x => x.key === writer.guid);
    assert.equal(announced?.participantKey, p.guid);
    assert.equal(announced.qos.groupData[0], 1);
    assert.equal(writer.publicationMatchedStatus().currentCount, 2);
    assert.equal(writer.matchedCount, 2);
    const unread = reader.createReadCondition({ sampleState: 'not-read' });
    const guard = p.createGuardCondition();
    const ws = p.createWaitSet().attach(unread).attach(guard);
    let callbacks = 0;
    mirror.setListener({ dataAvailable() { callbacks++; } });
    for (let b = 0; b < bursts; b++) {
      const wake = ws.wait(10000);
      for (let i = 0; i < batch; i++) writer.write({ userID: b * batch + i, message: 'burst', payload });
      assert.deepEqual(await wake, [unread]);
      assert.equal(unread.read(1)[0].userID, b * batch);
      const samples = reader.take(batch);
      assert.equal(samples.length, batch);
      for (let i = 0; i < batch; i++) {
        assert.equal(samples[i].userID, b * batch + i);
        assert.equal(samples[i].payload.length, payload.length);
        assert.equal(samples[i].payload[i % 1024], i & 255);
      }
      assert.deepEqual(samples.at(-1).payload, expected);
      assert.equal(unread.triggered, false);
      const deadline = performance.now() + 10000;
      while (callbacks === b && performance.now() < deadline) await tick();
      assert.equal(callbacks, b + 1);
      const copies = mirror.take(batch);
      assert.equal(copies.length, batch);
      for (let i = 0; i < batch; i++) assert.equal(copies[i].userID, samples[i].userID);
      delivered += batch * 2;
    }
    const direct = p.createTopic('QA_Loan_' + process.pid, HelloWorld_MsgType);
    const sender = direct.createWriter(qos), receiver = direct.createReader(qos);
    const value = { userID: index, message: 'loan', payload };
    assert.throws(() => sender.writeLoaned(value, 16), /too small/);
    sender.writeLoaned(value, 1200);
    const loan = receiver.takeLoaned(1);
    const frame = loan.samples[0].data;
    assert.equal(HelloWorld_MsgType.deserialize(frame).userID, index);
    if (index % 2) loan.returnLoan(); // Exercise finalizer cleanup on alternate cycles.
    const keyed = p.createTopic('QA_Keyed_' + process.pid, Devices_ReadingType);
    const r = keyed.createReader(qos), w = keyed.createWriter({ ...qos, autodisposeUnregisteredInstances: false });
    for (let sensor = 0; sensor < 8; sensor++) {
      const key = { sensor, site: 'Hamburg' };
      const handle = w.registerInstance(key);
      w.write({ ...key, label: 'north', temperature: 12.5 });
      assert.equal(r.takeWithInfo()[0].info.instanceHandle, handle);
      assert.equal(r.lookupInstance(key), handle);
      assert.equal(r.lookupInstance({ ...key, site: 'Berlin' }), undefined);
      if (sensor % 2) w.dispose(handle);
      w.unregisterInstance(handle);
      assert.equal(r.takeWithInfo()[0].info.instanceState, sensor % 2 ? 'disposed' : 'no-writers');
    }
    const tree = p.createTopic('QA_Tree_' + process.pid, Advanced_KeyTreeType);
    const treeReader = tree.createReader(qos), treeWriter = tree.createWriter(qos);
    const root = { id: index, children: [{ id: index + 1, children: [] }] };
    treeWriter.write(root);
    assert.deepEqual(treeReader.take(), [root]);
    treeWriter.dispose({ id: index });
    assert.equal(treeReader.takeWithInfo()[0].info.instanceState, 'disposed');
    // Alternate explicit teardown with parent-owned teardown while work is pending.
    const waiting = ws.wait(10000);
    const stream = reader.samples().next();
    writer.write({ userID: -1, message: 'queued', payload });
    if (index % 2) { mirror.setListener(); ws.close(); topic.close(); }
    p.close();
    assert.deepEqual(await waiting, []);
    assert.equal((await stream).done, true);
    await tick();
    assert.equal(callbacks, bursts);
    assert.throws(() => reader.take(), /closed/);
  } finally { p.close(); }
}
try {
  const memory = [];
  for (let i = 0; i < cycles; i++) {
    await cycle(i);
    if ((i + 1) % Math.ceil(cycles / 5) === 0 || i + 1 === cycles) {
      global.gc?.();
      const { rss, heapUsed, external } = process.memoryUsage();
      memory.push({ cycles: i + 1, rss, heapUsed, external });
    }
  }
  assert.equal(delivered, cycles * bursts * batch * 2);
  console.log(JSON.stringify({ cycles, bursts, batch, delivered, memory }));
} finally { clearTimeout(timeout); }
