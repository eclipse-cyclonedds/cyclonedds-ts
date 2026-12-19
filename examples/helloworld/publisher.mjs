import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { HelloWorld_MsgType } from './generated/HelloWorld.mjs';
const participant = new DomainParticipant();
try {
  const topic = participant.createTopic('HelloWorld', HelloWorld_MsgType);
  const writer = topic.createWriter({ reliability: 'reliable', durability: 'transient-local' });
  // Allow discovery, then keep the writer alive for late joiners.
  await new Promise(resolve => setTimeout(resolve, 1000));
  writer.write({ userID: 1, message: 'Hello from TypeScript', payload: [1, 2, 3] });
  await new Promise(resolve => setTimeout(resolve, 3000));
} finally { participant.close(); }
