import { createRequire } from 'node:module';
import { resolveNative } from './platform.js';
import type { DataRepresentation, Extensibility, Schema, SerializationOptions, XTypesMetadata } from './serialization.js';
export * from './serialization.js';

/** Generated IDL type identity and the TypeScript-owned CDR mapping. */
export interface TypeSupport<T, K extends Partial<T> = Partial<T>> {
  readonly xtypes?: XTypesMetadata;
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
export interface IncompatibleQosStatus {
  totalCount: number;
  totalCountChange: number;
  lastPolicyId: number;
  lastPolicy: string | undefined;
}
export interface MatchedEndpoint {
  handle: InstanceHandle;
  topicName: string;
  typeName: string;
  minimalTypeId?: string;
  completeTypeId?: string;
}
export interface SampleInfo {
  validData: boolean;
  instanceHandle: InstanceHandle;
  instanceState: 'alive' | 'disposed' | 'no-writers';
}
export interface Sample<T> { data: T | undefined; info: SampleInfo }
export interface TypeConsistency {
  kind?: 'allow-coercion' | 'disallow-coercion';
  forceTypeValidation?: boolean;
  ignoreSequenceBounds?: boolean;
  ignoreStringBounds?: boolean;
  ignoreMemberNames?: boolean;
  preventTypeWidening?: boolean;
}
export interface ResourceLimits {
  maxSamples?: number;
  maxInstances?: number;
  maxSamplesPerInstance?: number;
}
/** Durations use whole milliseconds. Omit a policy to use the DDS default. */
export interface Qos {
  partitions?: readonly string[];
  history?: 'keep-last' | 'keep-all';
  resourceLimits?: ResourceLimits;
  deadlineMs?: number;
  latencyBudgetMs?: number;
  maxBlockingTimeMs?: number;
  liveliness?: 'automatic' | 'manual-by-participant' | 'manual-by-topic';
  livelinessLeaseDurationMs?: number;
  ownership?: 'shared' | 'exclusive';
  destinationOrder?: 'reception-timestamp' | 'source-timestamp';
  /** Reader only. */
  typeConsistency?: TypeConsistency;
  /** Reader only. */
  timeBasedFilterMs?: number;
  /** Writer only. */
  lifespanMs?: number;
  /** Writer only, with exclusive ownership. */
  ownershipStrength?: number;
  /** Writer only. */
  transportPriority?: number;
  /** Writer only. DDS defaults to disposing the instance on unregister. */
  autodisposeUnregisteredInstances?: boolean;
  dataRepresentation?: DataRepresentation;
  reliability?: 'reliable' | 'best-effort';
  durability?: 'volatile' | 'transient-local';
  historyDepth?: number;
}
interface Native {
  createParticipant(domain: number): number;
  createTopic(participant: number, type: string, name: string, fingerprint: string, representations: number, extensibility: number, schema?: Schema, typeInfo?: Buffer, typeMap?: Buffer): number;
  createWriter(topic: number, qos: Qos): number;
  createReader(topic: number, qos: Qos): number;
  write(writer: number, value: Buffer): void;
  take(reader: number, maxSamples: number): Buffer[];
  takeWithInfo(reader: number, maxSamples: number): Sample<Buffer>[];
  instance(entity: number, operation: string, key: Buffer | bigint): bigint | undefined;
  incompatibleQosStatus(entity: number): IncompatibleQosStatus;
  matchedEndpoints(entity: number): MatchedEndpoint[];
  matchedCount(entity: number): number;
  assertLiveliness(entity: number): void;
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
const choices = {
  dataRepresentation: ['xcdr1', 'xcdr2'],
  reliability: ['reliable', 'best-effort'],
  durability: ['volatile', 'transient-local'],
  history: ['keep-last', 'keep-all'],
  liveliness: ['automatic', 'manual-by-participant', 'manual-by-topic'],
  ownership: ['shared', 'exclusive'],
  destinationOrder: ['reception-timestamp', 'source-timestamp']
};
function checkQos(qos: Qos, writer = false): void {
  for (const key of Object.keys(choices) as (keyof typeof choices)[]) {
    const value = qos[key];
    if (value !== undefined && !choices[key].includes(value)) throw new TypeError('Invalid ' + key);
  }
  if (writer && (qos.typeConsistency !== undefined || qos.timeBasedFilterMs !== undefined))
    throw new TypeError('typeConsistency and timeBasedFilterMs are reader-only policies');
  if (!writer && (qos.autodisposeUnregisteredInstances !== undefined || qos.lifespanMs !== undefined ||
      qos.ownershipStrength !== undefined || qos.transportPriority !== undefined))
    throw new TypeError('autodisposeUnregisteredInstances, lifespanMs, ownershipStrength and transportPriority are writer-only policies');
  if (qos.autodisposeUnregisteredInstances !== undefined && typeof qos.autodisposeUnregisteredInstances !== 'boolean')
    throw new TypeError('autodisposeUnregisteredInstances requires a boolean');
  if (qos.partitions !== undefined && (!Array.isArray(qos.partitions) ||
      Array.from(qos.partitions).some(name => typeof name !== 'string' || name.includes('\0'))))
    throw new TypeError('partitions must be an array of strings without NUL');
  for (const key of ['deadlineMs', 'latencyBudgetMs', 'lifespanMs', 'livelinessLeaseDurationMs',
    'timeBasedFilterMs', 'maxBlockingTimeMs'] as const) {
    const value = qos[key];
    if (value !== undefined) integer(value, key === 'livelinessLeaseDurationMs' ? 1 : 0, 9223372036854, key);
  }
  if (qos.maxBlockingTimeMs !== undefined && qos.reliability !== 'reliable')
    throw new TypeError('maxBlockingTimeMs requires reliable delivery');
  if (qos.deadlineMs !== undefined && (qos.timeBasedFilterMs ?? 0) > qos.deadlineMs)
    throw new RangeError('timeBasedFilterMs exceeds deadlineMs');
  if (qos.historyDepth !== undefined) {
    integer(qos.historyDepth, 1, 2147483647, 'historyDepth');
    if (qos.history === 'keep-all') throw new TypeError('historyDepth requires keep-last');
  }
  const limits = qos.resourceLimits;
  if (limits !== undefined) {
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new TypeError('Invalid resourceLimits');
    for (const key of ['maxSamples', 'maxInstances', 'maxSamplesPerInstance'] as const) {
      if (limits[key] !== undefined) integer(limits[key], 1, 2147483647, key);
    }
    if (limits.maxSamplesPerInstance !== undefined && limits.maxSamplesPerInstance < (qos.historyDepth ?? 1))
      throw new RangeError('historyDepth exceeds maxSamplesPerInstance');
    if (limits.maxSamples !== undefined && limits.maxSamples < (limits.maxSamplesPerInstance ?? 1))
      throw new RangeError('maxSamplesPerInstance exceeds maxSamples');
  }
  if (qos.ownershipStrength !== undefined) {
    if (qos.ownership !== 'exclusive') throw new TypeError('ownershipStrength requires exclusive ownership');
    integer(qos.ownershipStrength, -2147483648, 2147483647, 'ownershipStrength');
  }
  if (qos.transportPriority !== undefined) integer(qos.transportPriority, -2147483648, 2147483647, 'transportPriority');
  const policy = qos.typeConsistency;
  if (policy !== undefined) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
        (policy.kind !== undefined && !['allow-coercion', 'disallow-coercion'].includes(policy.kind)))
      throw new TypeError('Invalid typeConsistency');
    for (const key of ['forceTypeValidation', 'ignoreSequenceBounds', 'ignoreStringBounds', 'ignoreMemberNames', 'preventTypeWidening'] as const) {
      if (policy[key] !== undefined && typeof policy[key] !== 'boolean') throw new TypeError(key + ' must be boolean');
      if (policy.kind === 'disallow-coercion' && key !== 'forceTypeValidation' && policy[key] !== undefined)
        throw new TypeError(key + ' requires allow-coercion');
    }
  }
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
  assertLiveliness(): void { this.ensureOpen(); this.native.assertLiveliness(this.handle); }
  createTopic<T, K extends Partial<T> = Partial<T>>(name: string, support: TypeSupport<T, K>): Topic<T, K> {
    this.ensureOpen();
    if (!name || name.includes('\0')) throw new TypeError('Topic name must be nonempty without NUL');
    const schema = support.getKeyedSchema?.();
    const meta = support.xtypes;
    if (support.keyed && !schema) throw new TypeError('Keyed topics require a schema');
    return new Topic(this.native, this.native.createTopic(this.handle, support.typeName, name, support.fingerprint,
      (support.representations.includes('xcdr1') ? 1 : 0) | (support.representations.includes('xcdr2') ? 4 : 0),
      ['final', 'appendable', 'mutable'].indexOf(support.extensibility), schema,
      meta && Buffer.from(meta.typeInformation, 'hex'), meta && Buffer.from(meta.typeMapping, 'hex')), this, support);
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
    if (this.type.keyed && this.type.extensibility === 'mutable' && qos.typeConsistency?.preventTypeWidening)
      throw new TypeError('Cyclone DDS 11.1 drops key-only notifications with preventTypeWidening on keyed mutable readers. Use disallow-coercion for exact matching.');
    return new DataReader(this.native, this.native.createReader(this.handle, qos), this, this.type, qos.dataRepresentation);
  }
}
abstract class Endpoint<T, K extends Partial<T> = Partial<T>> extends Entity {
  constructor(native: Native, handle: number, parent: Entity, protected readonly type: TypeSupport<T, K>,
              protected readonly representation = type.defaultRepresentation) {
    super(native, handle, parent);
  }
  /** Number of currently matched remote and local endpoints. */
  get matchedCount(): number { this.ensureOpen(); return this.native.matchedCount(this.handle); }
  /** Reading the status resets the change count, but preserves the total. */
  incompatibleQosStatus(): IncompatibleQosStatus {
    this.ensureOpen();
    return this.native.incompatibleQosStatus(this.handle);
  }
  matchedEndpoints(): MatchedEndpoint[] {
    this.ensureOpen();
    return this.native.matchedEndpoints(this.handle);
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
  assertLiveliness(): void { this.ensureOpen(); this.native.assertLiveliness(this.handle); }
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
