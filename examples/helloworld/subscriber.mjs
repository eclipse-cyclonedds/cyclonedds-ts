import { DomainParticipant } from '@eclipse-cyclonedds/cyclonedds';
import { HelloWorld_MsgType } from './generated/HelloWorld.mjs';
const participant = new DomainParticipant();
const signal = AbortSignal.timeout(30_000);
try {
  const topic = participant.createTopic('HelloWorld', HelloWorld_MsgType);
  const reader = topic.createReader({ reliability: 'reliable', durability: 'transient-local' });
  for await (const sample of reader.samples({ signal })) {
    console.log(sample);
    break;
  }
} finally { participant.close(); }
