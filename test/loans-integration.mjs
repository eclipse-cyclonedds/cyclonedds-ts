import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTypeSupport, DomainParticipant } from '../dist/index.js';
import { HelloWorld_MsgType as type } from '../examples/helloworld/generated/HelloWorld.mjs';
import { Devices_ReadingType } from '../build/xcdr-generated/Xcdr.mjs';

const value = { userID: 42, message: 'loan 🌍', payload: [0, 1, 128, 255, 42] };
function fixture(t, support = type) {
  const p = new DomainParticipant();
  t.after(() => p.close());
  const topic = p.createTopic('Loans_' + process.pid, support);
  return { p, topic };
}

for (const dataRepresentation of ['xcdr1', 'xcdr2']) {
  test(dataRepresentation + ' direct writes, exclusive takes and explicit loan return', t => {
    const { p, topic } = fixture(t);
    const qos = { dataRepresentation, psmxInstances: [], historyDepth: 3, reliability: 'best-effort' };
    const writer = topic.createWriter(qos), reader = topic.createReader(qos);
    assert.equal(writer.sharedMemoryAvailable, false);
    assert.equal(reader.sharedMemoryAvailable, false);
    assert.equal(reader.takeOne(), undefined);
    const size = type.serialize(value, { representation: dataRepresentation }).length;
    assert.throws(() => writer.writeLoaned(value, size - 1), /too small/);
    assert.throws(() => writer.writeLoaned({ ...value, userID: NaN }, size), /finite/);
    assert.equal(reader.takeOne(), undefined);
    writer.writeLoaned(value, size);
    writer.writeLoaned(value, 4096);
    const batch = reader.takeLoaned(3, { sampleState: 'not-read' });
    assert.equal(batch.samples.length, 2);
    for (const { data, info, zeroCopy, viaPsmx } of batch.samples) {
      assert.equal(zeroCopy, true);
      assert.equal(viaPsmx, false);
      assert.equal(info.validData, true);
      const padding = (4 - size % 4) % 4;
      assert.equal(data.byteLength, size + padding);
      assert.equal(data[3], padding);
      assert.deepEqual(data.subarray(size), new Uint8Array(padding));
      assert.deepEqual(type.deserialize(data), value);
    }
    const first = batch.samples[0].data;
    const viewed = type.deserialize(first, { octets: 'view' });
    assert.equal(viewed.payload.buffer, first.buffer);
    const owned = type.deserialize(first);
    p.close();
    assert.deepEqual([...viewed.payload], value.payload);
    batch.returnLoan();
    batch.returnLoan();
    assert.ok(batch.returned);
    assert.equal(first.byteLength, 0);
    assert.equal(viewed.payload.byteLength, 0);
    assert.deepEqual(owned, value);
    assert.throws(() => reader.takeLoaned(), /closed/);
  });
}

test('multiple readers never share writable memory and takeOne drains one sample', t => {
  const { topic } = fixture(t);
  const writer = topic.createWriter(), reader = topic.createReader(), other = topic.createReader();
  writer.writeLoaned(value, 128);
  const loan = reader.takeLoaned(1);
  assert.equal(loan.samples[0].zeroCopy, false);
  loan.samples[0].data.fill(0);
  loan[Symbol.dispose]();
  assert.ok(loan.returned);
  loan.returnLoan();
  assert.deepEqual(other.takeOne(), value);
  assert.equal(other.takeOne(), undefined);
  const filtered = topic.createContentFilteredTopic('positive', x => x.userID > 0).createReader();
  assert.throws(() => filtered.takeLoaned(), /filtered/);
  writer.write(value);
  assert.deepEqual(filtered.takeOne(), value);
  assert.throws(() => reader.takeLoaned(0), /maxSamples/);
  assert.throws(() => writer.writeLoaned(value, 3), /capacity/);
  assert.throws(() => writer.writeLoaned(value, 2 ** 32), /out of range/);
});

test('keyed samples and invalid-data notifications retain identity with copy fallback', t => {
  const { topic } = fixture(t, Devices_ReadingType);
  const writer = topic.createWriter(), reader = topic.createReader();
  const reading = { site: 'Hamburg', sensor: 3, label: 'lab', temperature: 22 };
  assert.throws(() => writer.writeLoaned(reading, 128), /unkeyed/);
  writer.write(reading);
  const batch = reader.takeLoaned();
  const first = batch.samples[0];
  assert.equal(first.zeroCopy, false);
  assert.deepEqual(Devices_ReadingType.deserialize(first.data), reading);
  batch.returnLoan();
  assert.equal(first.data.byteLength, 0);
  writer.dispose(reading);
  const event = reader.takeLoaned();
  assert.equal(event.samples[0].data, undefined);
  assert.equal(event.samples[0].info.instanceHandle, first.info.instanceHandle);
  assert.equal(event.samples[0].info.instanceState, 'disposed');
  event.returnLoan();
});

test('requireSharedMemory rejects disabled transport and checks instance selection', t => {
  const { topic } = fixture(t);
  for (const create of [qos => topic.createReader(qos), qos => topic.createWriter(qos)]) {
    assert.throws(() => create({ psmxInstances: [], requireSharedMemory: true }), /Shared memory unavailable/);
    assert.throws(() => create({ psmxInstances: ['missing', 'missing'] }), /PSMX/);
    assert.throws(() => create({ psmxInstances: [''] }), /PSMX/);
    assert.throws(() => create({ psmxInstances: ['nonexistent-ddsts'] }), /Cyclone DDS/);
    assert.throws(() => create({ requireSharedMemory: 1 }), /boolean/);
  }
  assert.equal(topic.createWriter().matchedCount, 0);
});

test('writer rejects a loan if a value getter closes its participant', t => {
  const { p, topic } = fixture(t);
  const writer = topic.createWriter();
  assert.throws(() => writer.writeLoaned({ ...value, get message() { p.close(); return 'closed'; } }, 128), /closed/);
});

test('takeOne reuses receive storage while owned octets survive subsequent takes', t => {
  const { topic } = fixture(t);
  const writer = topic.createWriter(), reader = topic.createReader();
  const scratch = Buffer.alloc(512, 0xee);
  const options = { receiveBuffer: scratch, octets: 'copy' };
  const formatted = type.serialize(value);
  const padding = (4 - formatted.length % 4) % 4;
  formatted[3] = padding;
  assert.equal(reader.takeOne(undefined, options), undefined);
  writer.write(value);
  assert.throws(() => reader.takeOne(undefined, { ...options, octets: 'view' }), /cannot use receiveBuffer/);
  const first = reader.takeOne(undefined, options);
  assert.ok(first.payload instanceof Uint8Array);
  assert.deepEqual([...first.payload], value.payload);
  assert.deepEqual(scratch.subarray(0, formatted.length), formatted);
  assert.deepEqual(scratch.subarray(formatted.length, formatted.length + padding), Buffer.alloc(padding));
  assert.equal(scratch[formatted.length + padding], 0xee);

  writer.write({ ...value, payload: [9] });
  assert.deepEqual([...reader.takeOne(undefined, options).payload], [9]);
  assert.deepEqual([...first.payload], value.payload);

  const tiny = Buffer.alloc(1, 0xdd);
  writer.write(value);
  assert.deepEqual(reader.takeOne(undefined, { receiveBuffer: tiny }), value);
  assert.equal(tiny[0], 0xdd);
});

test('filtered takeOne decodes owned octets after selection', t => {
  const { topic } = fixture(t);
  const writer = topic.createWriter();
  const reader = topic.createContentFilteredTopic('ownedOctets', sample =>
    Array.isArray(sample.payload) && sample.userID > 0).createReader();
  writer.write(value);
  const received = reader.takeOne(undefined, { octets: 'copy' });
  assert.deepEqual([...received.payload], value.payload);
  assert.ok(received.payload instanceof Uint8Array);
});

test('typed and object vector mappings interoperate and takeOne can reuse vector output', async t => {
  const support = createTypeSupport('TypedVectorProbe', { kind: 'struct', fields: [
    { name: 'id', type: { kind: 'uint32' } },
    { name: 'axes', type: { kind: 'sequence', bound: 8, element: { kind: 'float64' } } }
  ] });
  const packed = support.withTypedVectors('axes');
  const p = new DomainParticipant(), q = new DomainParticipant();
  t.after(() => { p.close(); q.close(); });
  const name = 'TypedVectors_' + process.pid;
  const topic = p.createTopic(name, support);
  const typed = q.createTopic(name, packed);
  const writer = topic.createWriter({ dataRepresentation: 'xcdr2' });
  const reader = typed.createReader();
  const scratch = new Float64Array(4);
  const receive = { vectorBuffers: { axes: scratch }, receiveBuffer: Buffer.alloc(512) };
  async function waitForMatch(endpoint, count) {
    const deadline = performance.now() + 3000;
    while (endpoint.matchedCount < count && performance.now() < deadline) await sleep(10);
    assert.ok(endpoint.matchedCount >= count);
  }
  await waitForMatch(writer, 1);
  writer.write({ id: 1, axes: [1, 2, 3, 4] });
  const result = reader.takeOne(undefined, receive);
  assert.equal(result.axes, scratch);
  assert.deepEqual([...scratch], [1, 2, 3, 4]);
  const normalReader = topic.createReader();
  const typedWriter = typed.createWriter();
  await waitForMatch(typedWriter, 2);
  typedWriter.write({ id: 2, axes: Float64Array.of(5, 6) });
  assert.deepEqual(normalReader.takeOne(), { id: 2, axes: [5, 6] });
  const second = reader.takeOne(undefined, receive);
  assert.equal(second.axes.buffer, scratch.buffer);
  assert.deepEqual([...second.axes], [5, 6]);
});

test('samples beyond 16 MiB cross the native layer intact', t => {
  const support = createTypeSupport('LargeSample', { kind: 'struct', fields: [
    { name: 'data', type: { kind: 'sequence', element: { kind: 'uint8', octet: true } } }] });
  const { topic } = fixture(t, support);
  const writer = topic.createWriter({ psmxInstances: [] }), reader = topic.createReader({ psmxInstances: [] });
  const data = Buffer.alloc(40 * 1024 * 1024);
  for (let i = 0; i < data.length; i += 4096) data.writeUInt32LE(i, i);
  for (const send of [() => writer.write({ data }), () => writer.writeLoaned({ data }, data.length + 8)]) {
    send();
    const batch = reader.takeLoaned(1);
    assert.equal(batch.samples.length, 1);
    assert.equal(data.compare(support.deserialize(batch.samples[0].data, { octets: 'view' }).data), 0);
    batch.returnLoan();
  }
});
