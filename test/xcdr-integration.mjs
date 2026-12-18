import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { DomainParticipant } from '../dist/index.js';
import { LegacyReadingType } from '../build/xcdr-generated/Legacy.mjs';
import { Complete_TextType, Complete_RecordType, Complete_ParametersType, Advanced_KeyTreeType, Advanced_TreeType, Advanced_DerivedType, Advanced_Wide, Advanced_Options, Mapping_UpdateType, Mapping_PacketType, Mapping_Mode, Devices_ReadingType, Xcdr_PlainType, Xcdr_AppType, Xcdr_MutType, Xcdr_NestedType } from '../build/xcdr-generated/Xcdr.mjs';
const point = { tag: 7, serial: 0x0102030405060708n, amount: 1.25 };
const plain = { ...point, numbers: [-1n, (1n << 63n) - 1n] };
const app = { id: 42, text: 'TypeScript to C', point, labels: ['hi', 'ä'],
  points: [point, { tag: 9, serial: -7n, amount: -2.5 }], names: ['A', 'B'] };
const mut = { id: 42, text: 'TypeScript to C', point, serial: point.serial, values: [-1, 2, 3], wide: [-1n, (1n << 63n) - 1n], raw: [0, 128, 255], small: -123, required: true, app };
const nested = { tag: 7, app, mut, lists: [[1, 2], [-3]] };
const packet = { selection: { discriminator: Mapping_Mode.Active, value: 'ready' }, modes: [Mapping_Mode.Idle, Mapping_Mode.Paused],
  measurement: 3.25, tail: 42 };
const reply = { ...packet, selection: { discriminator: Mapping_Mode.Paused, value: [17, -9] }, measurement: 4.5 };
const reading = { label: 'north', site: 'Hamburg', sensor: 3, temperature: 19.5 };
const derived = { id: 33, flags: Advanced_Options.Enabled | Advanced_Options.Fast, history: [512, 1], wide: Advanced_Wide.High, grid: [[1, 2, 3], [4, 5, 6]] };
const tree = id => ({ id: 1, children: [{ id, children: [] }] });
const text = { letter: 0x3a9, title: 'A🌍', body: '東京', count: 42 };
const legacy = { sensor: 3, site: '東京', count: 42 };
const record = { tag: 7, serial: -123n, note: 'Ω' };
const cases = [
  ['record1', Complete_RecordType, record, { ...record, serial: -122n }, 'xcdr1'],
  ['parameters1', Complete_ParametersType, record, { ...record, serial: -122n }, 'xcdr1'],
  ['update1', Mapping_UpdateType, { change: { discriminator: -1, value: Mapping_Mode.Active }, enabled: false },
    { change: { discriminator: 7, value: 15 }, enabled: true }, 'xcdr1'],
  ...[1, 2].flatMap(n => [
    ['legacy' + n, LegacyReadingType, legacy, { ...legacy, count: 43 }, 'xcdr' + n],
    ['text' + n, Complete_TextType, text, { ...text, count: 43 }, 'xcdr' + n],
    ['tree' + n, Advanced_TreeType, tree(2), tree(3), 'xcdr' + n],
    ['derived' + n, Advanced_DerivedType, derived, { ...derived, flags: 1 }, 'xcdr' + n]
  ]),
  ['mapping1', Mapping_PacketType, packet, reply, 'xcdr1'],
  ['mapping2', Mapping_PacketType, packet, reply],
  ['update', Mapping_UpdateType, { change: { discriminator: -1, value: Mapping_Mode.Active }, enabled: false },
    { change: { discriminator: 7, value: 15 }, enabled: true }],
  ['keyed', Devices_ReadingType, reading, { ...reading, temperature: 20 }],
  ['plain', Xcdr_PlainType, plain, { ...plain, tag: 10 }],
  ['appendable', Xcdr_AppType, app, { ...app, text: 'C to TypeScript' }],
  ['mutable', Xcdr_MutType, mut, { ...mut, text: 'C to TypeScript' }],
  ['nested', Xcdr_NestedType, nested, { ...nested, tag: 10 }]
];
for (const [mode, support, value, expected, representation = 'xcdr2'] of cases) {
  test(`native ${representation} ${mode} endpoints select the matching data representation`, { timeout: 15000 }, async () => {
    const participant = new DomainParticipant();
    try {
      const topic = participant.createTopic(`DDSTS_Xcdr_Local_${mode}_${process.pid}`, support);
      if (!support.representations.includes('xcdr1')) assert.throws(() => topic.createWriter({ dataRepresentation: 'xcdr1' }), /unsupported/i);
      const writer = topic.createWriter({ reliability: 'reliable', dataRepresentation: representation });
      const reader = topic.createReader({ reliability: 'reliable' });
      let result; const end = Date.now() + 10000;
      while (!result && Date.now() < end) { writer.write(value); await sleep(100); result = reader.take()[0]; }
      assert.deepEqual(result, value);
    } finally { participant.close(); }
  });
  for (const endianness of ['little', 'big']) test(`independent C peer: ${representation} ${mode}, ${endianness}-endian input`, {
    timeout: 20000, skip: !process.env.DDSTS_XCDR_PEER
  }, async () => {
    const suffix = `${process.pid}_${mode}_${endianness}`;
    const peer = spawn(process.env.DDSTS_XCDR_PEER, [mode, suffix], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; peer.stderr.on('data', data => { stderr += data; });
    let exited = false;
    const exit = new Promise((resolve, reject) => { peer.on('error', reject); peer.on('exit', code => { exited = true; resolve(code); }); });
    const participant = new DomainParticipant();
    try {
      const wireType = { ...support, serialize: value => support.serialize(value, { representation, endianness }) };
      const out = participant.createTopic(`DDSTS_Xcdr_Out_${suffix}`, wireType);
      const back = participant.createTopic(`DDSTS_Xcdr_Back_${suffix}`, support);
      const writer = out.createWriter({ reliability: 'reliable', dataRepresentation: representation });
      const evolved = ['appendable', 'mutable', 'nested', 'parameters1'].includes(mode);
      const reader = back.createReader({ reliability: 'reliable', dataRepresentation: representation,
        typeConsistency: { kind: evolved ? 'allow-coercion' : 'disallow-coercion', forceTypeValidation: true } });
      const strict = evolved && back.createReader({ dataRepresentation: representation,
        typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true } });
      let result, sample; const end = Date.now() + 15000;
      while (!result && Date.now() < end) {
        writer.write(value); await sleep(100);
        sample = reader.takeWithInfo().find(s => s.info.validData);
        result = sample?.data;
        if (exited && !result) break;
      }
      if (strict) {
        assert.deepEqual(strict.take(), [], 'strict reader accepted an evolved schema');
        assert.equal(strict.incompatibleQosStatus().lastPolicy, 'typeConsistency');
      }
      assert.deepEqual(result, expected, stderr || 'No C peer reply');
      if (mode === 'keyed' || mode.startsWith('legacy')) {
        assert.equal(reader.lookupInstance(value), sample.info.instanceHandle);
        assert.equal(reader.lookupInstance({ ...value, sensor: 4 }), undefined);
        writer.dispose({ sensor: value.sensor, site: value.site });
        let event;
        while (!event && Date.now() < end) {
          await sleep(50);
          event = reader.takeWithInfo().find(s => s.info.instanceState === 'disposed');
        }
        assert.equal(event?.info.validData, false, 'Expected C disposal notification');
      }
      assert.equal(await exit, 0, stderr);
    } finally { participant.close(); peer.kill(); }
  });
}

test('inherited key drives registration, lookup and disposal', () => {
  const p = new DomainParticipant();
  try {
    const topic = p.createTopic('DerivedKey_' + process.pid, Advanced_DerivedType);
    const writer = topic.createWriter();
    const reader = topic.createReader();
    const key = { id: derived.id };
    const handle = writer.registerInstance(key);
    writer.write(derived);
    assert.equal(reader.takeWithInfo()[0].info.instanceHandle, handle);
    assert.equal(reader.lookupInstance(key), handle);
    writer.dispose(key);
    assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
    writer.unregisterInstance(handle);
  } finally { p.close(); }
});

test('recursive keyed topic uses native instance handles for the root', () => {
  const p = new DomainParticipant();
  try {
    const topic = p.createTopic('RecursiveKey_' + process.pid, Advanced_KeyTreeType);
    const writer = topic.createWriter();
    const reader = topic.createReader();
    const handle = writer.registerInstance({ id: 1 });
    writer.write(tree(2));
    assert.deepEqual(reader.take(), [tree(2)]);
    writer.write(tree(3));
    assert.equal(reader.takeWithInfo()[0].info.instanceHandle, handle);
    writer.dispose(handle);
    assert.equal(reader.takeWithInfo()[0].info.instanceState, 'disposed');
    writer.unregisterInstance(handle);
  } finally { p.close(); }
});
