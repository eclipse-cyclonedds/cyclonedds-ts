import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { HelloWorld_MsgType } from '../helloworld/generated/HelloWorld.mjs';

const participant = new DomainParticipant();
try {
  const topic = participant.createTopic('ReliabilityDemo', HelloWorld_MsgType);
  const reader = topic.createReader({ reliability: 'reliable' });
  const mismatch = reader.createStatusCondition(['requestedIncompatibleQos']);
  const waitset = participant.createWaitSet().attach(mismatch);
  const writer = topic.createWriter({ reliability: 'best-effort' });
  if (!(await waitset.wait(2000)).length) throw Error('Expected incompatible QoS');
  console.log('Incompatible policy:', reader.incompatibleQosStatus().lastPolicy);

  writer.close();
  const replacement = topic.createWriter({ reliability: 'reliable' });
  const ready = participant.createWaitSet().attach(reader.createReadCondition());
  replacement.write({ userID: 1, message: 'Reliability matched', payload: [] });
  if (!(await ready.wait(2000)).length) throw Error('No message from the replacement writer');
  console.log(reader.takeOne().message);
} finally { participant.close(); }
