import { randomUUID } from 'node:crypto';
import { DomainParticipant, type DataWriter } from '@eclipse-cyclonedds/cyclonedds';
import { ElectronChat_MessageType } from './generated/Chat.js';
import type { Message, Settings, State } from './contracts.js';

export function settingsFromEnvironment(): Settings {
  const raw = process.env.DDS_DOMAIN_ID ?? '42';
  if (!/^\d+$/.test(raw) || Number(raw) > 232) throw new Error('DDS_DOMAIN_ID must be an integer from 0 to 232');
  const topic = process.env.DDS_TOPIC ?? 'CycloneDDS_ElectronChat';
  if (!topic || topic.includes('\0')) throw new Error('DDS_TOPIC must be nonempty without NUL');
  return { domainId: Number(raw), topic };
}

/** No Electron dependency: the same service can be used by a Node.js backend. */
export class DdsService {
  readonly sender = `peer-${randomUUID().slice(0, 8)}`;
  private readonly abort = new AbortController();
  private participant: DomainParticipant | undefined;
  private writer: DataWriter<Message> | undefined;
  private receiving: Promise<void> = Promise.resolve();
  private sequence = 0;
  private connected = false;
  private error: string | null = null;
  private readonly history: Message[] = [];

  constructor(private readonly settings: Settings,
              private readonly onMessage: (message: Message) => void,
              private readonly onState: (state: State) => void) {}

  start(): void {
    try {
      this.participant = new DomainParticipant(this.settings.domainId);
      const topic = this.participant.createTopic(this.settings.topic, ElectronChat_MessageType);
      const qos = { reliability: 'reliable', historyDepth: 32, dataRepresentation: 'xcdr2' } as const;
      const reader = topic.createReader(qos);
      this.writer = topic.createWriter(qos);
      this.connected = true;
      this.receiving = (async () => {
        try {
          for await (const message of reader.samples({ signal: this.abort.signal })) {
            this.history.push(message);
            if (this.history.length > 100) this.history.shift();
            this.onMessage(message);
          }
        } catch (error) {
          if (!this.abort.signal.aborted) this.fail(error);
        }
      })();
    } catch (error) { this.fail(error); }
    this.onState(this.state());
  }
  state(): State {
    return { ...this.settings, sender: this.sender, connected: this.connected, error: this.error,
      history: this.history.map(message => ({ ...message })) };
  }
  publish(text: unknown): void {
    if (typeof text !== 'string' || !text.trim() || text.includes('\0') || Buffer.byteLength(text, 'utf8') > 256)
      throw new Error('Enter a nonempty message of at most 256 UTF-8 bytes, without NUL characters');
    if (!this.connected || !this.writer) throw new Error(this.error ?? 'DDS is not connected');
    this.writer.write({ sender: this.sender, seqNo: ++this.sequence, sentAt: Date.now(), text });
  }
  async stop(): Promise<void> {
    this.abort.abort();
    this.connected = false;
    try { this.participant?.close(); }
    finally { await this.receiving; }
  }
  private fail(error: unknown): void {
    this.connected = false;
    this.error = error instanceof Error ? error.message : String(error);
    this.abort.abort();
    this.participant?.close();
    this.onState(this.state());
  }
}
