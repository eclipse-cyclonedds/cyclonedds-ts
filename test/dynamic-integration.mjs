import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { DomainParticipant } from '../dist/index.js';

const topicName = 'DDSTS_Dynamic_' + (process.send ? process.argv[2] : process.pid);

if (process.send) {
  const { Devices_ReadingType, Mapping_UpdateType, Advanced_TreeType, Advanced_DerivedType } = await import('../build/xcdr-generated/Xcdr.mjs');
  const participant = new DomainParticipant();
  try {
    const types = [Devices_ReadingType, Mapping_UpdateType, Advanced_TreeType, Advanced_DerivedType];
    const endpoints = types.map((type, i) => {
      const topic = participant.createTopic(topicName + i, type);
      return { writer: topic.createWriter({ reliability: 'reliable' }), reader: topic.createReader() };
    });
    process.on('message', async ({ index, value, confirm }) => {
      const { writer, reader } = endpoints[index];
      if (!confirm) return writer.write(value);
      const end = performance.now() + 3000;
      while (process.connected && performance.now() < end) {
        if (reader.take().some(sample => isDeepStrictEqual(value, sample))) {
          process.send({ index, confirmed: true });
          return;
        }
        await sleep(20);
      }
      if (process.connected) process.send({ index, confirmed: false });
    });
    await new Promise(resolve => process.once('disconnect', resolve));
  } finally { participant.close(); }
} else {
  test('resolve remote keyed, mutable union, recursive and inherited types without local mappings', { timeout: 20000 }, async () => {
    const child = fork(new URL(import.meta.url), [process.pid.toString()], {
      serialization: 'advanced', execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc']
    });
    const participant = new DomainParticipant();
    try {
      const publications = participant.createBuiltinReader('DCPSPublication');
      const waitset = participant.createWaitSet().attach(publications.createReadCondition());
      const peers = new Map();
      const deadline = performance.now() + 5000;
      while (peers.size < 4 && performance.now() < deadline) {
        await waitset.wait(100);
        for (const endpoint of publications.take(128)) {
          if (endpoint.topicName.startsWith(topicName)) peers.set(endpoint.topicName, endpoint);
        }
      }
      assert.equal(peers.size, 4);
      const values = [
        { label: 'north', site: 'Hamburg', sensor: 3, temperature: 19.5 },
        { change: { discriminator: -1, value: 4 }, enabled: false },
        { id: 1, children: [{ id: 2, children: [] }] },
        { id: 33, flags: 513, history: [512, 1], wide: 1n << 63n, grid: [[1, 2, 3], [4, 5, 6]] }
      ];
      for (const [index, value] of values.entries()) {
        const name = topicName + index;
        const endpoint = peers.get(name);
        assert.ok(endpoint.completeTypeId);
        const resolved = await participant.resolveType(endpoint);
        assert.equal(resolved.typeName, endpoint.typeName);
        assert.equal(resolved.schema.kind, 'struct');
        assert.equal(resolved.support.keyed, index === 0 || index === 3);
        const bytes = resolved.support.serialize(value, { endianness: 'big' });
        assert.deepEqual(resolved.support.deserialize(bytes), value);
        const topic = participant.createTopic(name, resolved.support);
        const reader = topic.createReader({ reliability: 'reliable',
          typeConsistency: { kind: 'disallow-coercion', forceTypeValidation: true } });
        const writer = topic.createWriter();
        let reply;
        const end = performance.now() + 3000;
        while (!reply && performance.now() < end) {
          child.send({ index, value });
          await sleep(50);
          reply = reader.takeOne();
        }
        assert.deepEqual(reply, value);
        const returned = index === 0 ? { ...value, temperature: 33 } :
          index === 1 ? { ...value, enabled: true } : { ...value, id: 21 };
        const confirmation = once(child, 'message', { signal: AbortSignal.timeout(4000) });
        child.send({ index, value: returned, confirm: true });
        writer.write(returned);
        assert.deepEqual((await confirmation)[0], { index, confirmed: true });
        assert.ok(writer.matchedEndpoints().some(match => match.participantKey === endpoint.participantKey));
        if (index === 0) assert.ok(reader.lookupInstance(value));
      }
      const endpoint = peers.get(topicName + 0);
      await assert.rejects(participant.resolveType({ ...endpoint, typeName: 'Wrong' }), /type name mismatch/);
      await assert.rejects(participant.resolveType({ typeName: 'Missing' }), /complete XTypes/);
      await assert.rejects(participant.resolveType({ ...endpoint, typeInformation: 'ff' }), /TypeInformation/);
      await assert.rejects(participant.resolveType(endpoint, -1), /timeoutMs/);
    } finally {
      participant.close();
      if (child.connected) child.disconnect();
    }
  });
}
