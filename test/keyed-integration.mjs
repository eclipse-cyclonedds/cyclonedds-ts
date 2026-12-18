import test from 'node:test';
import assert from 'node:assert/strict';
import { DomainParticipant } from '../dist/index.js';
import { Mapping_CommandType, Mapping_EventType, Mapping_Mode, Devices_ReadingType, Devices_StatusType } from '../build/xcdr-generated/Xcdr.mjs';

for (const [support, dataRepresentation, value, key, other] of [
  ...['xcdr1', 'xcdr2'].map(rep => [Devices_ReadingType, rep,
    { label: 'north', sensor: 3, site: 'Hamburg', temperature: 19.5 },
    { sensor: 3, site: 'Hamburg' }, { sensor: 3, site: 'Berlin' }]),
  [Devices_StatusType, 'xcdr1', { serial: 2n ** 63n, online: true }, { serial: 2n ** 63n }, { serial: 1n }],
  [Devices_StatusType, 'xcdr2', { serial: 2n ** 63n, online: true }, { serial: 2n ** 63n }, { serial: 1n }]
]) {
  test(`keyed lifecycle: ${support.typeName} ${dataRepresentation}`, () => {
    const participant = new DomainParticipant();
    try {
      const topic = participant.createTopic(`Devices_${process.pid}_${dataRepresentation}`, support);
      if (support.extensibility === 'mutable')
        assert.throws(() => topic.createReader({ typeConsistency: { preventTypeWidening: true } }), /key-only/);
      const writer = topic.createWriter({ dataRepresentation, autodisposeUnregisteredInstances: false });
      const reader = topic.createReader({ dataRepresentation,
        typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true } });
      assert.equal(writer.lookupInstance(key), undefined);
      assert.throws(() => writer.registerInstance({}));
      const handle = writer.registerInstance(key);
      assert.equal(typeof handle, 'bigint');
      assert.equal(writer.registerInstance(value), handle);
      const second = writer.registerInstance(other);
      assert.notEqual(handle, second);
      assert.throws(() => writer.dispose(0n));
      assert.throws(() => writer.unregisterInstance(1n << 64n));
      writer.write(value);
      writer.write({ ...value, ...other });
      const samples = reader.takeWithInfo();
      assert.equal(samples.length, 2);
      assert.deepEqual(samples.find(s => s.info.instanceHandle === handle),
        { data: value, info: { sampleState: 'not-read', viewState: 'new', instanceHandle: handle, validData: true, instanceState: 'alive' } });
      assert.equal(reader.lookupInstance(other), second);
      writer.dispose(handle);
      assert.deepEqual(reader.takeWithInfo(), [{ data: undefined,
        info: { sampleState: 'not-read', viewState: 'not-new', instanceHandle: handle, validData: false, instanceState: 'disposed' } }]);
      writer.write(value);
      assert.deepEqual(reader.take(), [value]);
      writer.unregisterInstance(key);
      assert.deepEqual(reader.takeWithInfo(), [{ data: undefined,
        info: { sampleState: 'not-read', viewState: 'not-new', instanceHandle: handle, validData: false, instanceState: 'no-writers' } }]);
      assert.throws(() => writer.dispose(handle), /Unknown instance/);
      writer.dispose(other);
      assert.deepEqual(reader.take(), []);
      writer.unregisterInstance(second);
      participant.close();
      assert.throws(() => writer.lookupInstance(key), /closed/);
    } finally { participant.close(); }
  });
}

test('implicit registration, writer-local handles and automatic disposal', () => {
  const participant = new DomainParticipant();
  try {
    const topic = participant.createTopic(`Devices_Default_${process.pid}`, Devices_ReadingType);
    const writer = topic.createWriter();
    const another = topic.createWriter();
    const reader = topic.createReader();
    const key = { sensor: 3, site: 'HQ' };
    writer.write({ ...key, temperature: 1, label: 'start' });
    const handle = writer.lookupInstance(key);
    assert.equal(typeof handle, 'bigint');
    assert.equal(reader.takeWithInfo()[0].info.instanceHandle, handle);
    assert.throws(() => another.dispose(handle), /Unknown instance/);
    writer.unregisterInstance(handle);
    assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
    assert.throws(() => topic.createReader({ autodisposeUnregisteredInstances: false }));
    assert.throws(() => topic.createWriter({ autodisposeUnregisteredInstances: 1 }));
  } finally { participant.close(); }
});

test('keyed topic with a union payload and optional enum', () => {
  const participant = new DomainParticipant();
  try {
    const topic = participant.createTopic(`Events_${process.pid}`, Mapping_EventType);
    const writer = topic.createWriter({ dataRepresentation: 'xcdr2' });
    const reader = topic.createReader();
    const handle = writer.registerInstance({ id: 8 });
    const data = { id: 8, detail: { discriminator: Mapping_Mode.Idle, value: -7 }, previous: Mapping_Mode.Active };
    writer.write(data);
    assert.deepEqual(reader.take(), [data]);
    writer.dispose(handle);
    assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
  } finally { participant.close(); }
});

test('a keyed union uses only its discriminator for instance identity', () => {
  const participant = new DomainParticipant();
  try {
    const topic = participant.createTopic(`Commands_${process.pid}`, Mapping_CommandType);
    const writer = topic.createWriter();
    const reader = topic.createReader();
    const handle = writer.registerInstance({ discriminator: 1 });
    writer.write({ discriminator: 1, value: 'go' });
    assert.equal(reader.takeWithInfo()[0].info.instanceHandle, handle);
    writer.unregisterInstance(handle);
  } finally { participant.close(); }
});

test('dotted pragma keys ignore changes to sibling fields', async () => {
  const { LegacyReportType } = await import('../build/xcdr-generated/Legacy.mjs');
  const participant = new DomainParticipant();
  try {
    const topic = participant.createTopic('LegacyReport_' + process.pid, LegacyReportType);
    const writer = topic.createWriter(), reader = topic.createReader();
    const site = { id: 5, label: 'west' };
    writer.write({ site, count: 10 });
    const handle = reader.takeWithInfo()[0].info.instanceHandle;
    assert.equal(writer.lookupInstance({ site: { ...site, label: 'north' } }), handle);
    assert.equal(writer.lookupInstance({ site: { ...site, id: 6 } }), undefined);
    writer.dispose({ site });
    assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
  } finally { participant.close(); }
});

test('native keyed descriptors keep external members inline on the wire', async () => {
  const { ExternalReadingType } = await import('../build/xcdr-generated/Xcdr.mjs');
  const participant = new DomainParticipant();
  try {
    for (const dataRepresentation of ExternalReadingType.representations) {
      const topic = participant.createTopic('External_' + dataRepresentation + '_' + process.pid, ExternalReadingType);
      const writer = topic.createWriter({ dataRepresentation }), reader = topic.createReader({ dataRepresentation });
      const sample = { id: 42, count: 7, title: '🌍' };
      writer.write(sample);
      assert.deepEqual(reader.takeOne(), sample);
      writer.dispose({ id: 42 });
      assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
    }
  } finally { participant.close(); }
});
