import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { DomainParticipant } from '../dist/index.js';
import { HelloWorld_MsgType } from '../examples/helloworld/generated/HelloWorld.mjs';
import { Devices_ReadingType } from '../build/xcdr-generated/Xcdr.mjs';

const msg = userID => ({ userID, message: 'Hello', payload: [1, 2] });
function fixture(t) {
  const p = new DomainParticipant();
  t.after(() => p.close());
  const topic = p.createTopic('Conditions_' + process.pid, HelloWorld_MsgType);
  const reader = topic.createReader({ historyDepth: 8 });
  return { p, topic, reader, writer: topic.createWriter(), ws: p.createWaitSet() };
}

test('read keeps samples, take removes them and state masks select the original history', t => {
  const { reader, writer } = fixture(t);
  writer.write(msg(1));
  writer.write(msg(2));
  const [first] = reader.readWithInfo(1, { viewState: 'new' });
  assert.equal(first.info.sampleState, 'not-read');
  assert.equal(first.info.viewState, 'new');
  first.data.payload.pop();
  assert.deepEqual(reader.read(2, { viewState: 'new' }), []);
  assert.deepEqual(reader.take(2, { sampleState: 'read' }), [msg(1)]);
  assert.deepEqual(reader.read(2, { sampleState: 'not-read' }), [msg(2)]);
  assert.deepEqual(reader.read(), [msg(2)]);
  assert.equal(reader.takeWithInfo()[0].info.viewState, 'not-new');
  assert.deepEqual(reader.read(), []);
  assert.throws(() => reader.read(0), /maxSamples/);
  assert.throws(() => reader.createReadCondition({ sampleState: 'bad' }), /sampleState/);
});

test('native read and guard conditions wake asynchronous waits and remain level triggered', async t => {
  const { p, reader, writer, ws } = fixture(t);
  const unread = reader.createReadCondition({ sampleState: 'not-read' });
  const guard = p.createGuardCondition();
  ws.attach(unread).attach(guard).attach(guard);
  assert.deepEqual(await ws.wait(0), []);
  const waiting = ws.wait(1000);
  await sleep(10);
  writer.write(msg(1));
  assert.deepEqual(await waiting, [unread]);
  guard.setTrigger();
  assert.deepEqual(await ws.wait(0), [unread, guard]);
  assert.deepEqual(unread.read(), [msg(1)]);
  assert.deepEqual(unread.take(), []);
  assert.deepEqual(await ws.wait(0), [guard]);
  guard.setTrigger(false);
  assert.deepEqual(await ws.wait(10), []);
  assert.deepEqual(reader.take(), [msg(1)]);
  ws.detach(guard);
  guard.setTrigger();
  assert.deepEqual(await ws.wait(0), []);
  reader.close();
  assert.throws(() => unread.triggered, /closed/);
  assert.deepEqual(await ws.wait(), []);
});

test('abort, close and participant boundaries on waitsets', async t => {
  const { p, ws } = fixture(t);
  const other = new DomainParticipant();
  t.after(() => other.close());
  assert.throws(() => ws.attach(other.createGuardCondition()), /participant/);
  ws.attach(p.createGuardCondition());
  assert.deepEqual(await ws.wait(Infinity, AbortSignal.timeout(10)), []);
  const waiting = ws.wait();
  await sleep(5);
  p.close();
  assert.deepEqual(await waiting, []);
  await assert.rejects(ws.wait(), /closed/);
});

test('status condition exposes and acknowledges matching and data changes', async t => {
  const { reader, writer, ws } = fixture(t);
  const status = reader.createStatusCondition(['subscriptionMatched', 'dataAvailable']);
  ws.attach(status);
  assert.deepEqual(await ws.wait(1000), [status]);
  assert.deepEqual(status.changes, ['subscriptionMatched']);
  assert.deepEqual(status.take(), ['subscriptionMatched']);
  assert.equal(status.triggered, false);
  writer.write(msg(1));
  assert.deepEqual(status.take(), ['dataAvailable']);
  assert.deepEqual(reader.take(), [msg(1)]);
  status.close();
  assert.throws(() => reader.createStatusCondition(['publicationMatched']));
  assert.equal(reader.matchedCount, 1);
});

test('reader and writer listeners run on Node and can remove themselves', async t => {
  const { reader, writer } = fixture(t);
  const events = [];
  assert.throws(() => writer.setListener({ dataAvailable() {} }));
  writer.setListener({ publicationMatched(w) { events.push(w.matchedCount); w.setListener(); } });
  reader.setListener({ dataAvailable(r) { events.push(r.take()); r.setListener(); } });
  writer.write(msg(1));
  for (let i = 0; events.length < 2 && i < 50; i++) await sleep(10);
  assert.ok(events.includes(1));
  assert.deepEqual(events.find(Array.isArray), [msg(1)]);
  writer.write(msg(2));
  await sleep(25);
  assert.equal(events.length, 2);
});

test('queries share history and only take matches', async t => {
  const { reader, writer, ws } = fixture(t);
  const odd = reader.createQueryCondition(s => s.userID % 2 === 1, { sampleState: 'not-read' });
  const even = reader.createQueryCondition(s => s.userID % 2 === 0);
  ws.attach(odd).attach(even);
  writer.write(msg(2));
  assert.deepEqual(await ws.wait(100), [even]);
  writer.write(msg(3));
  assert.deepEqual(odd.read(), [msg(3)]);
  assert.equal(odd.triggered, false);
  assert.deepEqual(even.take(), [msg(2)]);
  assert.deepEqual(reader.take(), [msg(3)]);
});

test('filtered topics have independent readers and suppress nonmatching wakeups', async t => {
  const { topic, reader, writer, ws } = fixture(t);
  const filtered = topic.createContentFilteredTopic('high', s => s.userID >= 10);
  const high = filtered.createReader({ historyDepth: 8 });
  const second = filtered.createReader({ historyDepth: 8 });
  const ready = high.createReadCondition();
  ws.attach(ready);
  writer.write(msg(5));
  assert.deepEqual(await ws.wait(15), []);
  const waiting = ws.wait(1000);
  await sleep(5);
  writer.write(msg(11));
  assert.deepEqual(await waiting, [ready]);
  assert.deepEqual(high.read(), [msg(11)]);
  assert.deepEqual(high.take(), [msg(11)]);
  assert.deepEqual(second.take(), [msg(11)]);
  assert.deepEqual(reader.take(), [msg(5), msg(11)]);
  filtered.close();
  assert.throws(() => high.take(), /closed/);
  writer.write(msg(6));
  assert.deepEqual(reader.take(), [msg(6)]);
});

test('filtered keyed reader only forwards lifecycle notices for accepted instances', t => {
  const { p } = fixture(t);
  const topic = p.createTopic('FilteredKeys_' + process.pid, Devices_ReadingType);
  const reader = topic.createContentFilteredTopic('north', s => s.label === 'north').createReader();
  const writer = topic.createWriter();
  const value = { sensor: 3, site: 'Hamburg', label: 'north', temperature: 20 };
  const rejected = { ...value, sensor: 4, label: 'south' };
  writer.write(value);
  writer.write(rejected);
  assert.deepEqual(reader.take(), [value]);
  writer.dispose(rejected);
  writer.dispose(value);
  assert.equal(reader.takeWithInfo(8, { instanceState: 'disposed' }).length, 1);
});

test('filtered statuses and listener dispatch ignore rejected data', async t => {
  const { topic, writer, ws } = fixture(t);
  const reader = topic.createContentFilteredTopic('even', s => !(s.userID % 2)).createReader();
  const status = reader.createStatusCondition(['dataAvailable']);
  ws.attach(status);
  writer.write(msg(1));
  assert.deepEqual(await ws.wait(20), []);
  writer.write(msg(2));
  assert.deepEqual(await ws.wait(200), [status]);
  assert.deepEqual(status.take(), ['dataAvailable']);
  assert.deepEqual(reader.take(), [msg(2)]);
  const events = [];
  reader.setListener({ dataAvailable: r => events.push(r.take()) });
  writer.write(msg(3));
  await sleep(20);
  assert.deepEqual(events, []);
  writer.write(msg(4));
  for (let n = 0; !events.length && n < 50; n++) await sleep(10);
  assert.deepEqual(events, [[msg(4)]]);
  reader.close();
  assert.throws(() => status.changes, /closed/);
});

test('predicate history retains the requested depth and allows independent read results', t => {
  const { topic, writer } = fixture(t);
  const reader = topic.createContentFilteredTopic('all', () => true).createReader({ historyDepth: 2 });
  for (let n = 0; n < 6; n++) {
    writer.write(msg(n));
    reader.read(1);
  }
  const first = reader.read();
  first[0].payload.pop();
  assert.deepEqual(reader.take(), [msg(4), msg(5)]);
  const bad = topic.createContentFilteredTopic('bad', async () => true).createReader();
  writer.write(msg(1));
  assert.throws(() => bad.take(), /synchronous/);
  assert.throws(() => reader.createQueryCondition(null), /predicate/);
});

test('one condition can wake multiple sets and be closed while waiting', async t => {
  const { p, ws } = fixture(t);
  const guard = p.createGuardCondition();
  const second = p.createWaitSet().attach(guard);
  ws.attach(guard);
  const waits = [ws.wait(500), second.wait(500)];
  await sleep(5);
  guard.setTrigger();
  for (const result of await Promise.all(waits)) assert.deepEqual(result, [guard]);
  guard.setTrigger(false);
  const pending = second.wait();
  guard.close();
  assert.deepEqual(await pending, []);
  assert.throws(() => guard.setTrigger(), /closed/);
});

test('native notifications wake a waiting iterator, drain batches and allow cancellation', async t => {
  const { reader, writer } = fixture(t);
  const controller = new AbortController();
  const iterator = reader.samples({ signal: controller.signal, maxSamples: 2, pollIntervalMs: 60000 });
  const first = iterator.next();
  await sleep(10);
  for (let i = 0; i < 7; ++i) writer.write({ ...msg(i), payload: Buffer.from([1, 2]) });
  assert.deepEqual((await first).value, msg(0));
  for (let i = 1; i < 7; i++) assert.deepEqual((await iterator.next()).value, msg(i));
  const pending = iterator.next();
  await sleep(5);
  controller.abort();
  assert.equal((await pending).done, true);
});

test('queued native notifications are suppressed on removal and close', async t => {
  const { reader, writer } = fixture(t);
  const events = [];
  for (let i = 0; i < 20; i++) {
    reader.setListener({ dataAvailable: () => events.push(i) });
    writer.write(msg(i));
    reader.setListener();
    reader.take();
  }
  reader.setListener({ dataAvailable: () => events.push('closed') });
  writer.write(msg(20));
  reader.close();
  await sleep(20);
  assert.deepEqual(events, []);
});

test('coalesced listener notifications drain bursts without synchronous reentry', async t => {
  const { reader, writer } = fixture(t);
  const received = [];
  reader.setListener({ dataAvailable: r => received.push(...r.take(8)) });
  for (let i = 0; i < 8; i++) writer.write(msg(i));
  assert.deepEqual(received, []);
  for (let i = 0; !received.length && i < 50; i++) await sleep(10);
  assert.deepEqual(received, Array.from({ length: 8 }, (_, i) => msg(i)));
});

test('worker teardown safely detaches a live native listener', { timeout: 10000 }, async () => {
  const { Worker } = await import('node:worker_threads');
  const { once } = await import('node:events');
  const source = `
    import { parentPort } from 'node:worker_threads';
    import { DomainParticipant } from '${new URL('../dist/index.js', import.meta.url)}';
    import { HelloWorld_MsgType } from '${new URL('../examples/helloworld/generated/HelloWorld.mjs', import.meta.url)}';
    const p = new DomainParticipant();
    const topic = p.createTopic('Worker_' + process.pid, HelloWorld_MsgType);
    topic.createReader().setListener({ dataAvailable: r => parentPort.postMessage(r.take()) });
    topic.createWriter().write({ userID: 1, message: 'Hello', payload: [1, 2] });
  `;
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)));
  try { assert.deepEqual(await once(worker, 'message'), [[msg(1)]]); }
  finally { await worker.terminate(); }
});
