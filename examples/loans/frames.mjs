import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { HelloWorld_MsgType as type } from '../helloworld/generated/HelloWorld.mjs';

const participant = new DomainParticipant();
try {
  const topic = participant.createTopic('LoanedHello', type);
  const reader = topic.createReader();
  const writer = topic.createWriter();
  const ready = participant.createWaitSet().attach(reader.createReadCondition());
  writer.writeLoaned({ userID: 7, message: 'frame', payload: Buffer.from([1, 2, 3]) }, 128);
  if (!(await ready.wait(2000)).length) throw Error('No frame received');
  const batch = reader.takeLoaned();
  try {
    for (const { data, zeroCopy, viaPsmx } of batch.samples) {
      if (!data) continue;
      const frame = type.deserialize(data, { octets: 'view' });
      console.log(frame.message, frame.payload.length, { zeroCopy, viaPsmx });
    }
  } finally { batch.returnLoan(); }
} finally { participant.close(); }
