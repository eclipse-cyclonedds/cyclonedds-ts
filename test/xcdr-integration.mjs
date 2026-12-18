import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { DomainParticipant } from '../dist/index.js';
import { Devices_ReadingType, Xcdr_PlainType, Xcdr_AppType, Xcdr_MutType, Xcdr_NestedType } from '../build/xcdr-generated/Xcdr.mjs';
const point = { tag: 7, serial: 0x0102030405060708n, amount: 1.25 };
const plain = { ...point, numbers: [-1n, (1n << 63n) - 1n] };
const app = { id: 42, text: 'TypeScript to C', point, labels: ['hi', 'ä'],
  points: [point, { tag: 9, serial: -7n, amount: -2.5 }], names: ['A', 'B'] };
const mut = { id: 42, text: 'TypeScript to C', point, serial: point.serial, values: [-1, 2, 3], wide: [-1n, (1n << 63n) - 1n], raw: [0, 128, 255], small: -123, required: true, app };
const nested = { tag: 7, app, mut, lists: [[1, 2], [-3]] };
const cases = [['keyed', Devices_ReadingType, { label: 'north', site: 'Hamburg', sensor: 3, temperature: 19.5 }], ['plain', Xcdr_PlainType, plain], ['appendable', Xcdr_AppType, app], ['mutable', Xcdr_MutType, mut], ['nested', Xcdr_NestedType, nested]];
for (const [mode, support, value] of cases) {
  test(`native XCDR2 ${mode} endpoints select the matching data representation`, { timeout: 15000 }, async () => {
    const participant = new DomainParticipant();
    try {
      const topic = participant.createTopic(`DDSTS_Xcdr_Local_${mode}_${process.pid}`, support);
      if (mode !== 'plain' && mode !== 'keyed') assert.throws(() => topic.createWriter({ dataRepresentation: 'xcdr1' }), /unsupported/i);
      const writer = topic.createWriter({ reliability: 'reliable', dataRepresentation: 'xcdr2' });
      const reader = topic.createReader({ reliability: 'reliable' });
      let result; const end = Date.now() + 10000;
      while (!result && Date.now() < end) { writer.write(value); await sleep(100); result = reader.take()[0]; }
      assert.deepEqual(result, value);
    } finally { participant.close(); }
  });
  for (const endianness of ['little', 'big']) test(`independent C peer: XCDR2 ${mode}, ${endianness}-endian input`, {
    timeout: 20000, skip: !process.env.DDSTS_XCDR_PEER
  }, async () => {
    const suffix = `${process.pid}_${mode}_${endianness}`;
    const peer = spawn(process.env.DDSTS_XCDR_PEER, [mode, suffix], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; peer.stderr.on('data', data => { stderr += data; });
    let exited = false;
    const exit = new Promise((resolve, reject) => { peer.on('error', reject); peer.on('exit', code => { exited = true; resolve(code); }); });
    const participant = new DomainParticipant();
    try {
      const wireType = { ...support, serialize: value => support.serialize(value, { representation: 'xcdr2', endianness }) };
      const out = participant.createTopic(`DDSTS_Xcdr_Out_${suffix}`, wireType);
      const back = participant.createTopic(`DDSTS_Xcdr_Back_${suffix}`, support);
      const writer = out.createWriter({ reliability: 'reliable', dataRepresentation: 'xcdr2' });
      const reader = back.createReader({ reliability: 'reliable', dataRepresentation: 'xcdr2' });
      let result; const end = Date.now() + 15000;
      while (!result && Date.now() < end) {
        writer.write(value); await sleep(100); result = reader.take()[0];
        if (exited && !result) break;
      }
      const expected = mode === 'keyed' ? { ...value, temperature: 20 } : mode === 'plain' || mode === 'nested' ? { ...value, tag: 10 } : { ...value, text: 'C to TypeScript' };
      assert.deepEqual(result, expected, stderr || 'No C peer reply');
      if (mode === 'keyed') {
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
