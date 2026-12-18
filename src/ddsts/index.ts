import { createRequire } from 'node:module';
import { resolveNative } from './platform.js';
import type { DataRepresentation, Extensibility, Schema, SerializationOptions } from './serialization.js';
export * from './serialization.js';

/** Generated IDL type identity and the TypeScript-owned CDR mapping. */
export interface TypeSupport<T, K extends Partial<T> = Partial<T>> {
  readonly keyed?: boolean;
  getKeyedSchema?(): Schema | undefined;
  serializeInstance?(value: K, representation: DataRepresentation): Buffer;
  readonly typeName: string;
  readonly fingerprint: string;
  readonly representations: readonly DataRepresentation[];
  readonly defaultRepresentation: DataRepresentation;
  readonly extensibility: Extensibility;
  serialize(value: T, options?: SerializationOptions): Buffer;
  deserialize(data: Uint8Array): T;
}
export type InstanceHandle = bigint;
export interface SampleInfo {
  validData: boolean;
  instanceHandle: InstanceHandle;
  instanceState: 'alive' | 'disposed' | 'no-writers';
}
export interface Sample<T> { data: T | undefined; info: SampleInfo }
export interface Qos {
  /** Writer only. DDS defaults to disposing the instance on unregister. */
  autodisposeUnregisteredInstances?: boolean;
  dataRepresentation?: DataRepresentation;
  reliability?: 'reliable' | 'best-effort';
  durability?: 'volatile' | 'transient-local';
  historyDepth?: number;
}
interface Native {
  createParticipant(domain: number): number;
  createTopic(participant: number, type: string, name: string, fingerprint: string, representations: number, extensibility: number, schema?: Schema): number;
  createWriter(topic: number, qos: Qos): number;
  createReader(topic: number, qos: Qos): number;
  write(writer: number, value: Buffer): void;
  take(reader: number, maxSamples: number): Buffer[];
  takeWithInfo(reader: number, maxSamples: number): Sample<Buffer>[];
  instance(entity: number, operation: string, key: Buffer | bigint): bigint | undefined;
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
function checkQos(qos: Qos, writer = false): void {
  if (qos.autodisposeUnregisteredInstances !== undefined && (!writer || typeof qos.autodisposeUnregisteredInstances !== 'boolean'))
    throw new TypeError('autodisposeUnregisteredInstances requires a boolean on a writer');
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
  createTopic<T, K extends Partial<T> = Partial<T>>(name: string, support: TypeSupport<T, K>): Topic<T, K> {
    this.ensureOpen();
    if (!name || name.includes('\0')) throw new TypeError('Topic name must be nonempty without NUL');
    const schema = support.getKeyedSchema?.();
    if (support.keyed && !schema) throw new TypeError('Keyed topics require a schema');
    return new Topic(this.native, this.native.createTopic(this.handle, support.typeName, name, support.fingerprint,
      (support.representations.includes('xcdr1') ? 1 : 0) | (support.representations.includes('xcdr2') ? 4 : 0),
      ['final', 'appendable', 'mutable'].indexOf(support.extensibility), schema), this, support);
  }
}
export class Topic<T, K extends Partial<T> = Partial<T>> extends Entity {
  constructor(native: Native, handle: number, parent: Entity, readonly type: TypeSupport<T, K>) {
    super(native, handle, parent);
  }
  createWriter(qos: Qos = {}): DataWriter<T, K> {
    this.ensureOpen(); checkQos(qos, true);
    return new DataWriter(this.native, this.native.createWriter(this.handle, qos), this, this.type, qos.dataRepresentation ?? this.type.defaultRepresentation);
  }
  createReader(qos: Qos = {}): DataReader<T, K> {
    this.ensureOpen(); checkQos(qos);
    return new DataReader(this.native, this.native.createReader(this.handle, qos), this, this.type, qos.dataRepresentation);
  }
}
abstract class Endpoint<T, K extends Partial<T> = Partial<T>> extends Entity {
  constructor(native: Native, handle: number, parent: Entity, protected readonly type: TypeSupport<T, K>,
              protected readonly representation = type.defaultRepresentation) {
    super(native, handle, parent);
  }
  protected instance(operation: string, key: K | InstanceHandle): InstanceHandle | undefined {
    this.ensureOpen();
    if (!this.type.keyed || !this.type.serializeInstance) throw new TypeError('Expected a keyed topic');
    if (typeof key === 'bigint') {
      if (operation === 'register' || operation === 'lookup') throw new TypeError('Expected key fields');
      if (key <= 0n || key > 0xffffffffffffffffn) throw new RangeError('Invalid instance handle');
      return this.native.instance(this.handle, operation, key);
    }
    return this.native.instance(this.handle, operation, this.type.serializeInstance(key, this.representation));
  }
  lookupInstance(key: K): InstanceHandle | undefined {
    return this.instance('lookup', key);
  }
}
export class DataWriter<T, K extends Partial<T> = Partial<T>> extends Endpoint<T, K> {
  registerInstance(key: K): InstanceHandle {
    return this.instance('register', key)!;
  }
  dispose(key: K | InstanceHandle): void {
    this.instance('dispose', key);
  }
  unregisterInstance(key: K | InstanceHandle): void {
    this.instance('unregister', key);
  }
  write(value: T): void {
    this.ensureOpen();
    this.native.write(this.handle, this.type.serialize(value, { representation: this.representation }));
  }
}
export interface SamplesOptions { signal?: AbortSignal; pollIntervalMs?: number; maxSamples?: number }
export class DataReader<T, K extends Partial<T> = Partial<T>> extends Endpoint<T, K> {
  private readonly stopped = new AbortController();
  override close(): void {
    super.close();
    this.stopped.abort();
  }
  /** Includes invalid-data notifications for instance state transitions. */
  takeWithInfo(maxSamples = 32): Sample<T>[] {
    this.ensureOpen(); integer(maxSamples, 1, 65536, 'maxSamples');
    return this.native.takeWithInfo(this.handle, maxSamples).map(({ data, info }) => ({
      data: data === undefined ? undefined : this.type.deserialize(data), info
    }));
  }
  /** Returns valid data only. Use takeWithInfo for lifecycle notifications. */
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
