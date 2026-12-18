import test from 'node:test';
import assert from 'node:assert/strict';
import { DomainParticipant } from '../dist/index.js';
import { HelloWorld_MsgType as type } from '../examples/helloworld/generated/HelloWorld.mjs';

function participant(t, qos) {
  const p = new DomainParticipant(0, qos);
  t.after(() => p.close());
  return p;
}
const msg = { userID: 1, message: 'Hello', payload: [1] };

test('discovery joins participants, topics and both endpoints and reports removal', async t => {
  const monitor = participant(t);
  const participants = monitor.createBuiltinReader('DCPSParticipant');
  const topics = monitor.createBuiltinReader('DCPSTopic');
  const publications = monitor.createBuiltinReader('DCPSPublication');
  const subscriptions = monitor.createBuiltinReader('DCPSSubscription');
  const unread = publications.createReadCondition({ sampleState: 'not-read' });
  const ws = monitor.createWaitSet().attach(unread);
  const p = participant(t, { entityName: 'peer', userData: Uint8Array.of(0, 255) });
  const name = 'Discovery_' + process.pid;
  const topic = p.createTopic(name, type, { topicData: Buffer.of(3) });
  const pub = p.createPublisher({ partitions: ['red'], groupData: Buffer.of(4), presentation: { accessScope: 'topic' } });
  const writer = pub.createWriter(topic, { reliability: 'reliable', userData: Buffer.of(5), entityName: 'sensor' });
  const reader = p.createSubscriber({ partitions: ['red'] }).createReader(topic);
  assert.deepEqual(await ws.wait(2000), [unread]);
  const peer = participants.readWithInfo(1024).find(x => x.data?.key === p.guid);
  assert.equal(peer.data.qos.entityName, 'peer');
  assert.deepEqual([...peer.data.qos.userData], [0, 255]);
  const topicData = topics.take(1024).find(x => x.topicName === name);
  assert.equal(topicData.typeName, type.typeName);
  assert.deepEqual([...topicData.qos.topicData], [3]);
  const found = unread.readWithInfo(1024).find(x => x.data?.key === writer.guid);
  assert.equal(found.data.participantKey, p.guid);
  assert.equal(found.data.participantInstanceHandle, peer.info.instanceHandle);
  assert.equal(found.data.qos.entityName, 'sensor');
  assert.equal(found.data.qos.presentation.accessScope, 'topic');
  assert.deepEqual(found.data.qos.partitions, ['red']);
  assert.deepEqual([...found.data.qos.groupData], [4]);
  assert.deepEqual([...found.data.qos.userData], [5]);
  assert.equal(found.data.qos.reliability, 'reliable');
  assert.equal(subscriptions.read(1024).find(x => x.key === reader.guid).participantKey, p.guid);
  assert.equal(reader.matchedEndpoints()[0].key, writer.guid);
  found.data.qos.userData[0] = 9;
  const copy = publications.take(1024, { sampleState: 'read' }).find(x => x.key === writer.guid);
  assert.equal(copy.qos.userData[0], 5);
  pub.close();
  assert.deepEqual(await ws.wait(2000), [unread]);
  const removed = unread.takeWithInfo(1024).find(x => x.info.instanceHandle === found.info.instanceHandle);
  assert.equal(removed.info.validData, false);
  assert.equal(removed.info.instanceState, 'disposed');
  assert.equal(removed.data, undefined);
  monitor.close();
  assert.throws(() => publications.read(), /closed/);
});

test('explicit groups isolate partitions and close endpoints from either owner', async t => {
  const p = participant(t);
  const topic = p.createTopic('Groups_' + process.pid, type);
  const pub = p.createPublisher({ partitions: ['zone/a'] });
  const sub = p.createSubscriber({ partitions: ['zone/*'] });
  const writer = pub.createWriter(topic);
  const reader = sub.createReader(topic, { autopurgeDisposedSamplesDelayMs: 200, autopurgeNoWriterSamplesDelayMs: 500 });
  const filtered = sub.createReader(topic.createContentFilteredTopic('positive', x => x.userID > 0));
  const other = topic.createReader();
  const status = sub.createStatusCondition(['dataOnReaders']);
  const ws = p.createWaitSet().attach(status);
  writer.write(msg);
  assert.deepEqual(await ws.wait(2000), [status]);
  assert.deepEqual(reader.take(), [msg]);
  assert.deepEqual(filtered.take(), [msg]);
  assert.deepEqual(other.take(), []);
  sub.close();
  assert.throws(() => filtered.take(), /closed/);
  assert.throws(() => reader.take(), /closed/);
  assert.throws(() => sub.createReader(topic), /closed/);
  assert.equal(writer.matchedCount, 0);
  topic.close();
  assert.throws(() => writer.write(msg), /closed/);
  const next = pub.createWriter(p.createTopic('Next_' + process.pid, type));
  pub.close();
  assert.throws(() => next.write(msg), /closed/);
});

test('detailed statuses preserve totals, reset changes, and report unmatching', t => {
  const p = participant(t);
  const topic = p.createTopic('Status_' + process.pid, type);
  const writer = topic.createWriter();
  const reader = topic.createReader();
  const empty = { totalCount: 0, totalCountChange: 0 };
  assert.deepEqual(topic.inconsistentTopicStatus(), empty);
  assert.deepEqual(topic.createStatusCondition(['inconsistentTopic']).changes, []);
  assert.deepEqual(writer.livelinessLostStatus(), empty);
  assert.deepEqual(reader.sampleLostStatus(), empty);
  assert.deepEqual(reader.sampleRejectedStatus(), { ...empty, lastReason: 'none', lastInstanceHandle: 0n });
  assert.deepEqual(reader.requestedDeadlineMissedStatus(), { ...empty, lastInstanceHandle: 0n });
  assert.deepEqual(writer.offeredDeadlineMissedStatus(), { ...empty, lastInstanceHandle: 0n });
  const matched = writer.publicationMatchedStatus();
  assert.equal(matched.currentCountChange, 1);
  assert.equal(matched.lastSubscriptionHandle, writer.matchedEndpoints()[0].handle);
  assert.deepEqual(writer.publicationMatchedStatus(), { ...matched, currentCountChange: 0, totalCountChange: 0 });
  assert.equal(reader.subscriptionMatchedStatus().lastPublicationHandle, reader.matchedEndpoints()[0].handle);
  assert.equal(reader.livelinessChangedStatus().aliveCount, 1);
  writer.close();
  assert.equal(reader.subscriptionMatchedStatus().currentCountChange, -1);
  assert.equal(reader.livelinessChangedStatus().aliveCountChange, -1);
  assert.throws(() => writer.livelinessLostStatus(), /closed/);
});

test('reject invalid discovery names, cross-participant endpoints and misplaced policies', t => {
  const p = participant(t);
  const topic = p.createTopic('BadGroup_' + process.pid, type);
  const foreign = participant(t);
  assert.throws(() => foreign.createPublisher().createWriter(topic), /participant/);
  assert.throws(() => foreign.createSubscriber().createReader(topic), /participant/);
  assert.throws(() => p.createBuiltinReader('BadName'), /built-in/);
  assert.throws(() => p.createPublisher({ groupData: 'abc' }), /groupData/);
  assert.throws(() => p.createSubscriber({ presentation: { accessScope: 'bad' } }), /accessScope/);
  assert.throws(() => p.createPublisher().createWriter(topic, { partitions: [] }), /partitions/);
  assert.throws(() => topic.createReader({ entityName: '' }), /entityName/);
  assert.throws(() => topic.createWriter({ autopurgeDisposedSamplesDelayMs: 100 }), /reader-only/);
  assert.throws(() => topic.createReader({ autopurgeNoWriterSamplesDelayMs: -1 }), /autopurge/);
});

test('subscriber and built-in listeners wake on native notifications', { timeout: 5000 }, async t => {
  const p = participant(t);
  const topic = p.createTopic('Listen_' + process.pid, type);
  const sub = p.createSubscriber();
  const reader = sub.createReader(topic);
  const publications = p.createBuiltinReader('DCPSPublication');
  publications.take(1024);
  const discovered = new Promise(resolve => publications.setListener({
    dataAvailable(source) {
      const match = source.take(1024).find(x => x.key === writer.guid);
      if (match) resolve(match);
    }
  }));
  const received = new Promise(resolve => sub.setListener({ dataOnReaders() { resolve(reader.take()); } }));
  const writer = topic.createWriter();
  writer.write(msg);
  assert.deepEqual(await received, [msg]);
  assert.equal((await discovered).participantKey, p.guid);
  sub.setListener();
  publications.setListener();
});

test('async built-in discovery drains announcements and cancels an idle reader', { timeout: 5000 }, async t => {
  const p = participant(t);
  const publications = p.createBuiltinReader('DCPSPublication');
  publications.take(1024);
  const abort = new AbortController();
  const stream = publications.samples({ signal: abort.signal, maxSamples: 1 });
  const pending = stream.next();
  const writer = p.createTopic('AsyncDiscovery_' + process.pid, type).createWriter();
  let announcement = await pending;
  while (!announcement.done && announcement.value.key !== writer.guid) announcement = await stream.next();
  assert.equal(announcement.value?.participantKey, p.guid);
  const next = stream.next();
  abort.abort();
  assert.equal((await next).done, true);
});
