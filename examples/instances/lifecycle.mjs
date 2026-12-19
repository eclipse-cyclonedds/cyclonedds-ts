import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { ReadingType } from './generated/Reading.mjs';

const participant = new DomainParticipant();
try {
  const topic = participant.createTopic('Readings', ReadingType);
  const reader = topic.createReader();
  const writer = topic.createWriter({ autodisposeUnregisteredInstances: false });
  const key = { sensor: 3 };
  const handle = writer.registerInstance(key);
  const ready = participant.createWaitSet().attach(reader.createReadCondition());
  async function show() {
    if (!(await ready.wait(2000)).length) throw Error('Timed out waiting for a sensor update');
    for (const { data, info } of reader.takeWithInfo()) {
      if (info.instanceHandle === handle)
        console.log(info.instanceState, data?.temperature ?? 'no value');
    }
  }

  writer.write({ ...key, temperature: 19.5 });
  await show();
  writer.dispose(handle);
  await show();
  writer.write({ ...key, temperature: 20 });
  await show();
  writer.unregisterInstance(key);
  await show();
} finally { participant.close(); }
