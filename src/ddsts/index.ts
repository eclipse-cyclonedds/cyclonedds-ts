import { createRequire } from 'node:module';
import { resolveNative } from './platform.js';
import type { DataRepresentation, Extensibility, SerializationOptions } from './serialization.js';
export * from './serialization.js';

/** Generated IDL type identity and the TypeScript-owned CDR mapping. */
export interface TypeSupport<T> {
  readonly typeName: string;
  readonly fingerprint: string;
  readonly representations: readonly DataRepresentation[];
  readonly defaultRepresentation: DataRepresentation;
  readonly extensibility: Extensibility;
  serialize(value: T, options?: SerializationOptions): Buffer;
  deserialize(data: Uint8Array): T;
}
export interface Qos {
  dataRepresentation?: DataRepresentation;
  reliability?: 'reliable' | 'best-effort';
  durability?: 'volatile' | 'transient-local';
  historyDepth?: number;
}
interface Native {
  createParticipant(domain: number): number;
  createTopic(participant: number, type: string, name: string, fingerprint: string, representations: number, extensibility: number): number;
  createWriter(topic: number, qos: Qos): number;
  createReader(topic: number, qos: Qos): number;
  write(writer: number, value: Buffer): void;
  take(reader: number, maxSamples: number): Buffer[];
  close(entity: number): void;
}
const require = createRequire(import.meta.url);
let binding: Native | undefined;
function load(): Native {
  return binding ??= require(resolveNative()) as Native;
}
function integer(value: number, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(`${name} must be an integer in [${min}, ${max}]`);
}
function checkQos(qos: Qos): void {
  if (qos.dataRepresentation !== undefined && !['xcdr1', 'xcdr2'].includes(qos.dataRepresentation)) throw new TypeError('Invalid data representation');
  if (qos.reliability !== undefined && !['reliable', 'best-effort'].includes(qos.reliability))
    throw new TypeError('Invalid reliability');
  if (qos.durability !== undefined && !['volatile', 'transient-local'].includes(qos.durability))
    throw new TypeError('Invalid durability');
  if (qos.historyDepth !== undefined) integer(qos.historyDepth, 1, 2147483647, 'historyDepth');
}
abstract class Entity {
  protected closed = false;
  protected readonly children = new Set<Entity>();
  constructor(protected readonly native: Native, protected readonly handle: number,
              private readonly parent?: Entity) { parent?.children.add(this); }
  protected ensureOpen(): void { if (this.closed) throw new Error('DDS entity is closed'); }
  close(): void {
    if (this.closed) return;
    for (const child of [...this.children]) child.close();
    this.native.close(this.handle);
    this.closed = true;
    this.parent?.children.delete(this);
  }
}
/** Owns DDS entities in one domain. Close explicitly, preferably in a finally block. */
export class DomainParticipant extends Entity {
  constructor(domainId = 0) {
    integer(domainId, 0, 232, 'domainId');
    const native = load();
    super(native, native.createParticipant(domainId));
  }
  createTopic<T>(name: string, support: TypeSupport<T>): Topic<T> {
    this.ensureOpen();
    if (!name || name.includes('\0')) throw new TypeError('Topic name must be nonempty without NUL');
    return new Topic(this.native, this.native.createTopic(this.handle, support.typeName, name, support.fingerprint,
      (support.representations.includes('xcdr1') ? 1 : 0) | (support.representations.includes('xcdr2') ? 4 : 0),
      ['final', 'appendable', 'mutable'].indexOf(support.extensibility)), this, support);
  }
}
export class Topic<T> extends Entity {
  constructor(native: Native, handle: number, parent: Entity, readonly type: TypeSupport<T>) {
    super(native, handle, parent);
  }
  createWriter(qos: Qos = {}): DataWriter<T> {
    this.ensureOpen(); checkQos(qos);
    return new DataWriter(this.native, this.native.createWriter(this.handle, qos), this, this.type, qos.dataRepresentation ?? this.type.defaultRepresentation);
  }
  createReader(qos: Qos = {}): DataReader<T> {
    this.ensureOpen(); checkQos(qos);
    return new DataReader(this.native, this.native.createReader(this.handle, qos), this, this.type);
  }
}
export class DataWriter<T> extends Entity {
  constructor(native: Native, handle: number, parent: Entity, private readonly type: TypeSupport<T>, private readonly representation: DataRepresentation) {
    super(native, handle, parent);
  }
  write(value: T): void {
    this.ensureOpen();
    this.native.write(this.handle, this.type.serialize(value, { representation: this.representation }));
  }
}
export interface SamplesOptions { signal?: AbortSignal; pollIntervalMs?: number; maxSamples?: number }
export class DataReader<T> extends Entity {
  private readonly stopped = new AbortController();
  override close(): void {
    super.close();
    this.stopped.abort();
  }
  constructor(native: Native, handle: number, parent: Entity, private readonly type: TypeSupport<T>) {
    super(native, handle, parent);
  }
  /** Returns valid data only. Disposal and instance-state notifications are not exposed yet. */
  take(maxSamples = 32): T[] {
    this.ensureOpen(); integer(maxSamples, 1, 65536, 'maxSamples');
    return this.native.take(this.handle, maxSamples).map(data => this.type.deserialize(data));
  }
  /** Polls without blocking Node's event loop. Abort or break to end iteration. */
  async *samples(options: SamplesOptions = {}): AsyncIterableIterator<T> {
    const interval = options.pollIntervalMs ?? 10;
    integer(interval, 1, 2147483647, 'pollIntervalMs');
    while (!this.closed && !options.signal?.aborted) {
      for (const value of this.take(options.maxSamples)) {
        if (this.closed || options.signal?.aborted) return;
        yield value;
      }
      if (!this.closed && !options.signal?.aborted) {
        await new Promise<void>(resolve => {
          const signal = options.signal;
          const finish = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', finish);
            this.stopped.signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, interval);
          signal?.addEventListener('abort', finish, { once: true });
          this.stopped.signal.addEventListener('abort', finish, { once: true });
          if (signal?.aborted || this.stopped.signal.aborted) finish();
        });
      }
    }
  }
}
