// Compiled against the installed package and the IDL output from its own compiler.
import { DomainParticipant, type InstanceHandle, type Sample, type StateFilter } from '@eclipse-cyclonedds/cyclonedds';
import { MessageType, State, type Message } from './generated/Message.js';

const participant = new DomainParticipant();
const topic = participant.createTopic('Consumer', MessageType);
const reader = participant.createSubscriber().createReader(topic, { reliability: 'reliable' });
const writer = participant.createPublisher().createWriter(topic);
const message: Message = { id: 1, payload: { discriminator: State.Ready, value: 'ready' } };
const key: InstanceHandle = writer.registerInstance({ id: 1 });
const filter: StateFilter = { sampleState: 'not-read' };
const condition = reader.createReadCondition(filter);
const waitset = participant.createWaitSet().attach(condition);
const bytes = new Uint8Array(1024);
MessageType.serializeInto(message, bytes);
writer.write(message);
await waitset.wait(1000);
const samples: Sample<Message>[] = reader.takeWithInfo(1, filter);
const data: Message | undefined = samples[0]?.data;
writer.dispose(key);
const batch = reader.takeLoaned();
batch.returnLoan();
// @ts-expect-error Internal native attachment is outside the public contract.
condition.connect(waitset, 1, true);
// @ts-expect-error A key alone is insufficient to write a message.
writer.write({ id: 1 });
// @ts-expect-error A DDS instance handle cannot be a JS number.
writer.dispose(1);
{
  using scoped = new DomainParticipant();
  using loans = scoped.createTopic('Scoped', MessageType).createReader().takeLoaned();
  const disposable: Disposable = loans;
  void disposable;
}
participant.close();
