import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DomainParticipant } from '../../dist/index.js';
import { Devices_ReadingType } from '../../build/xcdr-generated/Xcdr.mjs';

for (const [dataRepresentation, auto] of [['xcdr1', false], ['xcdr2', false], ['xcdr2', true]]) {
  test('Python ↔ TypeScript keyed ' + dataRepresentation + (auto ? ' with default reader' : ''), { timeout: 24000 }, async () => {
    const prefix = 'QA_' + process.pid + '_' + dataRepresentation;
    const participant = new DomainParticipant();
    const peer = spawn(process.env.DDSTS_PYTHON ?? 'python3', ['test/qa/peer.py', prefix, dataRepresentation],
      { stdio: ['ignore', 'inherit', 'inherit'] });
    const exit = once(peer, 'exit').then(([code]) => {
      if (code !== 0) throw Error('Python peer failed with exit code ' + code);
    });
    try {
      const qos = { reliability: 'reliable', dataRepresentation };
      const writer = participant.createTopic(prefix + '_request', Devices_ReadingType).createWriter(qos);
      const reader = participant.createTopic(prefix + '_reply', Devices_ReadingType).createReader({
        ...qos, dataRepresentation: auto ? undefined : dataRepresentation, typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true }
      });
      const value = { label: 'Sensor 🌍', sensor: 0xffffffff, site: 'München', temperature: -17.25 };
      const reply = { ...value, label: 'Python ✓', temperature: 42.125 };
      const unread = reader.createReadCondition({ sampleState: 'not-read' });
      const set = participant.createWaitSet().attach(unread);
      async function exchange() {
        let handle;
        const deadline = performance.now() + 18000;
        while (performance.now() < deadline) {
          if (!handle && writer.matchedCount && reader.matchedCount) writer.write(value);
          if (!(await set.wait(150)).length) continue;
          for (const { info, data } of unread.takeWithInfo()) {
            if (info.validData) {
              assert.deepEqual(data, reply);
              if (!handle) {
                handle = info.instanceHandle;
                assert.equal(reader.lookupInstance(value), handle);
                assert.equal(reader.lookupInstance({ ...value, site: 'Berlin' }), undefined);
                writer.dispose(value);
              }
            } else if (info.instanceState === 'disposed') {
              assert.equal(info.instanceHandle, handle);
              return;
            }
          }
        }
        assert.fail('Python reply or disposal timeout: ' + JSON.stringify(reader.incompatibleQosStatus()));
      }
      await Promise.all([exchange(), exit]);
    } finally { participant.close(); peer.kill(); }
  });
}
