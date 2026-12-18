import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { DomainParticipant } from '../../dist/index.js';
import { HelloWorld_MsgType as type } from '../../examples/helloworld/generated/HelloWorld.mjs';

// Run both processes with the same CYCLONEDDS_URI and a live PSMX service.
const name = process.argv[2] ?? 'SharedMemory_' + process.pid;
const sample = { userID: 42, message: 'shared', payload: [0, 128, 255] };
const qos = { requireSharedMemory: true, reliability: 'reliable',
  ...(process.env.DDSTS_PSMX && { psmxInstances: [process.env.DDSTS_PSMX] }) };
const p = new DomainParticipant();
try {
  const topic = p.createTopic(name, type);
  if (process.send) {
    const writer = topic.createWriter(qos);
    assert.equal(writer.sharedMemoryAvailable, true);
    for (let i = 0; i < 150 && process.connected; i++) {
      if (writer.matchedCount) writer.writeLoaned(sample, 128);
      await sleep(100);
    }
  } else {
    const reader = topic.createReader(qos);
    assert.equal(reader.sharedMemoryAvailable, true);
    const set = p.createWaitSet().attach(reader.createReadCondition());
    const child = fork(new URL(import.meta.url), [name]);
    try {
      const deadline = performance.now() + 15000;
      let received = false;
      while (!received && performance.now() < deadline && child.exitCode === null) {
        if (!(await set.wait(250)).length) continue;
        const batch = reader.takeLoaned();
        try {
          for (const { data, viaPsmx } of batch.samples) {
            if (!data || !viaPsmx) continue;
            assert.deepEqual(type.deserialize(data), sample);
            received = true;
          }
        } finally { batch.returnLoan(); }
      }
      assert.ok(received, 'No serialized PSMX sample received across processes');
      console.log('Verified cross-process delivery through the PSMX receive callback');
    } finally { if (child.connected) child.disconnect(); }
  }
} finally { p.close(); }
