import { anyState, LocalHistory, stateMask, type StateFilter } from './history.js';
export type { StateFilter } from './history.js';
import { createRequire } from 'node:module';
import { resolveNative } from './platform.js';
import { MAX_SIZE } from './fixed-layout.js';
import { createTypeSupport } from './serialization.js';
import type { DataRepresentation, DeserializationOptions, Extensibility, Schema, SerializationOptions, XTypesMetadata } from './serialization.js';
export * from './serialization.js';
export * from './bitsets.js';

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
  serializeInto?(value: T, destination: Uint8Array, options?: SerializationOptions): number;
  deserialize(data: Uint8Array, options?: DeserializationOptions): T;
}
/** Selected collection fields use flat numeric buffers in IDL order. */
export type TypedVectorSample<T, F extends PropertyKey> = {
  [P in keyof T]: P extends F ? Float64Array | Extract<T[P], undefined> : T[P];
};
export interface GeneratedTypeSupport<T, K extends Partial<T> = Partial<T>> extends TypeSupport<T, K> {
  serializeInto(value: T, destination: Uint8Array, options?: SerializationOptions): number;
  /** Use flat numeric buffers for selected top-level fixed-layout collections in XCDR2. */
  withTypedVectors<F extends Extract<keyof T, string>>(...fields: F[]):
    GeneratedTypeSupport<TypedVectorSample<T, F>, TypedVectorSample<K, F> & Partial<TypedVectorSample<T, F>>>;
}
export type InstanceHandle = bigint;
export interface IncompatibleQosStatus {
  totalCount: number;
  totalCountChange: number;
  lastPolicyId: number;
  lastPolicy: string | undefined;
}
export interface CountStatus { totalCount: number; totalCountChange: number }
export interface MatchedStatus extends CountStatus { currentCount: number; currentCountChange: number }
export interface PublicationMatchedStatus extends MatchedStatus { lastSubscriptionHandle: InstanceHandle }
export interface SubscriptionMatchedStatus extends MatchedStatus { lastPublicationHandle: InstanceHandle }
export interface DeadlineMissedStatus extends CountStatus { lastInstanceHandle: InstanceHandle }
export interface SampleRejectedStatus extends CountStatus {
  lastInstanceHandle: InstanceHandle;
  lastReason: 'none' | 'instances-limit' | 'samples-limit' | 'samples-per-instance-limit';
}
export interface LivelinessChangedStatus {
  aliveCount: number;
  aliveCountChange: number;
  notAliveCount: number;
  notAliveCountChange: number;
  lastPublicationHandle: InstanceHandle;
}
export interface ParticipantQos { entityName?: string; userData?: Uint8Array }
export interface TopicQos { topicData?: Uint8Array }
export interface GroupQos {
  entityName?: string;
  partitions?: readonly string[];
  groupData?: Uint8Array;
  presentation?: { accessScope: 'instance' | 'topic' | 'group'; coherentAccess?: boolean; orderedAccess?: boolean };
}
export interface DiscoveredQos extends ParticipantQos, TopicQos, GroupQos {
  reliability?: 'reliable' | 'best-effort';
  durability?: 'volatile' | 'transient-local' | 'transient' | 'persistent';
}
export interface ParticipantBuiltinTopicData { key: string; qos: DiscoveredQos }
export interface TopicBuiltinTopicData extends ParticipantBuiltinTopicData {
  topicName: string;
  typeName: string;
}
export interface EndpointBuiltinTopicData extends TopicBuiltinTopicData {
  participantKey: string;
  participantInstanceHandle: InstanceHandle;
  minimalTypeId?: string;
  completeTypeId?: string;
  /** Hex-encoded XCDR2 TypeInformation, available with type discovery. */
  typeInformation?: string;
}
export interface BuiltinTopics {
  DCPSParticipant: ParticipantBuiltinTopicData;
  DCPSTopic: TopicBuiltinTopicData;
  DCPSPublication: EndpointBuiltinTopicData;
  DCPSSubscription: EndpointBuiltinTopicData;
}
export interface MatchedEndpoint extends EndpointBuiltinTopicData {
  handle: InstanceHandle;
}
/** A runtime mapping resolved from the Complete TypeObjects in a DDS domain. */
export interface DynamicType {
  readonly typeName: string;
  readonly schema: Schema;
  readonly support: GeneratedTypeSupport<unknown>;
}
export interface SampleInfo {
  sampleState: 'read' | 'not-read';
  viewState: 'new' | 'not-new';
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
export interface Qos extends ParticipantQos {
  /** Omit for Cyclone defaults. An empty list disables PSMX. */
  psmxInstances?: readonly string[];
  requireSharedMemory?: boolean;
  /** Reader only. Omitted purge delays are infinite. */
  autopurgeNoWriterSamplesDelayMs?: number;
  autopurgeDisposedSamplesDelayMs?: number;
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
  createParticipant(domain: number, qos: ParticipantQos): number;
  createGroup(participant: number, publisher: boolean, qos: GroupQos): number;
  guid(entity: number): string;
  detail(entity: number, name: Status): unknown;
  resolveType(participant: number, information: Buffer, timeoutMs: number): Promise<XTypesMetadata & { typeName: string; schema: Schema }>;
  createBuiltinReader(participant: number, name: keyof BuiltinTopics): number;
  discover<T>(reader: number, max: number, mask: number, take: boolean): Sample<T>[];
  createTopic(participant: number, type: string, name: string, fingerprint: string, representations: number, extensibility: number, schema?: Schema, typeInfo?: Buffer, typeMap?: Buffer, qos?: TopicQos): number;
  createWriter(topic: number, qos: Qos, owner?: number): number;
  createReader(topic: number, qos: Qos, owner?: number): number;
  write(writer: number, value: Buffer): void;
  writeLoaned(writer: number, capacity: number, encode: (target: ArrayBuffer) => number): void;
  sharedMemory(endpoint: number): boolean;
  release(buffer: ArrayBuffer): void;
  receive(reader: number, max: number, mask: number, take: boolean, info: true, loan: true): NativeLoan[];
  receive(reader: number, max: 1, mask: number, take: true, info: false, loan: false, single: true): Buffer | undefined;
  receive(reader: number, max: 1, mask: number, take: true, info: false, loan: false, single: true, scratch: Buffer): Buffer | number | undefined;
  receive(reader: number, max: number, mask: number, take: boolean, info: true): Sample<Buffer>[];
  receive(reader: number, max: number, mask: number, take: boolean, info: false): Buffer[];
  condition(parent: number, kind: 'guard' | 'waitset' | 'read', mask?: number): number;
  trigger(entity: number, value?: boolean): boolean;
  listen(entity: number, mask: number, callback: () => void): void;
  status(entity: number, mask: number, operation: 'enable' | 'take' | 'read'): number;
  attach(waitset: number, condition: number, attach: boolean): void;
  wait(waitset: number, timeoutMs: number): Promise<void>;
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
function checkPartitions(qos: GroupQos): void {
  if (qos.partitions !== undefined && (!Array.isArray(qos.partitions) ||
      Array.from(qos.partitions).some(name => typeof name !== 'string' || name.includes('\0'))))
    throw new TypeError('partitions must be an array of strings without NUL');
}
function checkMetadata(qos: ParticipantQos & GroupQos & TopicQos, scope: 'participant' | 'topic' | 'group' | 'endpoint'): void {
  if (scope !== 'group' && (qos.groupData !== undefined || qos.presentation !== undefined))
    throw new TypeError('groupData and presentation require an explicit publisher or subscriber');
  if (scope !== 'topic' && qos.topicData !== undefined) throw new TypeError('topicData requires a topic');
  if (scope === 'topic' && qos.entityName !== undefined) throw new TypeError('entityName is not a topic policy');
  if ((scope === 'group' || scope === 'topic') && qos.userData !== undefined)
    throw new TypeError('userData requires a participant or endpoint');
  if ((scope === 'participant' || scope === 'topic') && qos.partitions !== undefined)
    throw new TypeError('partitions require a publisher, subscriber or endpoint');
  if (qos.entityName !== undefined && (typeof qos.entityName !== 'string' || !qos.entityName || qos.entityName.includes('\0')))
    throw new TypeError('Expected nonempty entityName without NUL');
  for (const key of ['userData', 'groupData', 'topicData'] as const) {
    if (qos[key] !== undefined && !(qos[key] instanceof Uint8Array)) throw new TypeError(key + ' requires Uint8Array');
  }
}
function checkGroup(qos: GroupQos): void {
  checkMetadata(qos, 'group');
  checkPartitions(qos);
  const policy = qos.presentation;
  if (policy !== undefined) {
    if (!policy || !['instance', 'topic', 'group'].includes(policy.accessScope)) throw new TypeError('Invalid presentation accessScope');
    for (const key of ['coherentAccess', 'orderedAccess'] as const)
      if (policy[key] !== undefined && typeof policy[key] !== 'boolean') throw new TypeError(key + ' must be boolean');
  }
}
function checkQos(qos: Qos, writer = false): void {
  checkMetadata(qos, 'endpoint');
  const instances = qos.psmxInstances;
  if (instances !== undefined && (!Array.isArray(instances) || new Set(instances).size !== instances.length ||
      Array.from(instances).some(n => typeof n !== 'string' || !n || n.includes('\0'))))
    throw new TypeError('Expected unique nonempty PSMX instance names');
  if (qos.requireSharedMemory !== undefined && typeof qos.requireSharedMemory !== 'boolean')
    throw new TypeError('requireSharedMemory must be boolean');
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
  checkPartitions(qos);
  if (writer && (qos.autopurgeNoWriterSamplesDelayMs !== undefined || qos.autopurgeDisposedSamplesDelayMs !== undefined))
    throw new TypeError('Autopurge delays are reader-only policies');
  for (const key of ['deadlineMs', 'latencyBudgetMs', 'lifespanMs', 'livelinessLeaseDurationMs',
    'timeBasedFilterMs', 'maxBlockingTimeMs', 'autopurgeNoWriterSamplesDelayMs', 'autopurgeDisposedSamplesDelayMs'] as const) {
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
abstract class Entity implements Disposable {
  protected closed = false;
  protected readonly children = new Set<Entity>();
  constructor(protected readonly native: Native, protected readonly handle: number,
              private readonly parent?: Entity, private readonly ownsHandle = true) { parent?.children.add(this); }
  private group?: Entity;
  protected static groupHandle(group: Entity | undefined, qos: Qos): number | undefined {
    if (!group) return undefined;
    group.ensureOpen();
    if (qos.partitions !== undefined) throw TypeError('Set partitions on the explicit publisher or subscriber');
    return group.handle;
  }
  protected static track<E extends Entity>(endpoint: E, group?: Entity): E {
    if (group) {
      group.children.add(endpoint);
      endpoint.group = group;
    }
    return endpoint;
  }
  protected detail<T>(name: Status): T {
    this.ensureOpen();
    return this.native.detail(this.handle, name) as T;
  }
  protected ensureOpen(): void { if (this.closed) throw new Error('DDS entity is closed'); }
  close(): void {
    if (this.closed) return;
    for (const child of [...this.children]) child.close();
    if (this.ownsHandle) this.native.close(this.handle);
    this.closed = true;
    this.parent?.children.delete(this);
    this.group?.children.delete(this);
  }
  /** Same as close(), for `using` declarations. */
  [Symbol.dispose](): void { this.close(); }
}
export abstract class Condition extends Entity {
  private readonly sets = new Set<WaitSet>();
  get triggered(): boolean { this.ensureOpen(); return this.native.trigger(this.handle); }
  /** @internal */
  connect(set: WaitSet, waitHandle: number, attach: boolean): void {
    this.ensureOpen();
    this.native.attach(waitHandle, this.handle, attach);
    if (attach) this.sets.add(set);
    else this.sets.delete(set);
  }
  override close(): void {
    for (const set of this.sets) set.detach(this);
    super.close();
  }
}
export class GuardCondition extends Condition {
  setTrigger(value = true): void {
    this.ensureOpen();
    this.native.trigger(this.handle, value);
  }
}
export class ReadCondition<T> extends Condition {
  constructor(native: Native, handle: number, parent: Entity,
              private readonly active: () => boolean | undefined,
              private readonly access: (max: number, take: boolean) => Sample<T>[]) {
    super(native, handle, parent);
  }
  override get triggered(): boolean { this.ensureOpen(); return this.active() ?? super.triggered; }
  readWithInfo(max = 32): Sample<T>[] { this.ensureOpen(); return this.access(max, false); }
  takeWithInfo(max = 32): Sample<T>[] { this.ensureOpen(); return this.access(max, true); }
  read(max = 32): T[] { return validValues(this.readWithInfo(max)); }
  take(max = 32): T[] { return validValues(this.takeWithInfo(max)); }
}
function validValues<T>(samples: Sample<T>[]): T[] {
  return samples.filter(s => s.info.validData).map(s => s.data!);
}

// DDS status IDs from dds.h. A status condition shares its endpoint's native handle.
const statusBits = {
  inconsistentTopic: 1, dataOnReaders: 1 << 7,
  offeredDeadlineMissed: 1 << 1, requestedDeadlineMissed: 1 << 2,
  offeredIncompatibleQos: 1 << 3, requestedIncompatibleQos: 1 << 4,
  sampleLost: 1 << 5, sampleRejected: 1 << 6, dataAvailable: 1 << 8,
  livelinessLost: 1 << 9, livelinessChanged: 1 << 10,
  publicationMatched: 1 << 11, subscriptionMatched: 1 << 12
};
export type Status = keyof typeof statusBits;
function statusMask(names: readonly Status[]): number {
  if (!names.length) throw new TypeError('Expected at least one status');
  return names.reduce((mask, name) => {
    if (!Object.hasOwn(statusBits, name)) throw new TypeError('Unknown DDS status');
    return mask | statusBits[name];
  }, 0);
}
function statuses(bits: number): Status[] {
  return (Object.keys(statusBits) as Status[]).filter(key => bits & statusBits[key]);
}
export class StatusCondition extends Condition {
  constructor(native: Native, handle: number, parent: Entity, private readonly changesFor: (take: boolean) => number) {
    super(native, handle, parent, false);
  }
  override get triggered(): boolean { return this.changes.length !== 0; }
  get changes(): Status[] { this.ensureOpen(); return statuses(this.changesFor(false)); }
  take(): Status[] { this.ensureOpen(); return statuses(this.changesFor(true)); }
}

export class WaitSet extends Entity {
  private readonly attached = new Set<Condition>();
  attach(condition: Condition): this {
    this.ensureOpen();
    if (!this.attached.has(condition)) {
      condition.connect(this, this.handle, true);
      this.attached.add(condition);
    }
    return this;
  }
  detach(condition: Condition): void {
    this.ensureOpen();
    if (this.attached.has(condition)) {
      condition.connect(this, this.handle, false);
      this.attached.delete(condition);
    }
  }
  override close(): void {
    for (const condition of this.attached) this.detach(condition);
    super.close();
  }
  /** Level triggered. An empty set, timeout, cancellation or close returns []. */
  async wait(timeoutMs = Infinity, signal?: AbortSignal): Promise<Condition[]> {
    this.ensureOpen();
    if (timeoutMs !== Infinity) integer(timeoutMs, 0, 2147483647, 'timeoutMs');
    const deadline = performance.now() + timeoutMs;
    while (!this.closed && this.attached.size && !signal?.aborted) {
      const active = [...this.attached].filter(c => c.triggered);
      const left = Math.ceil(deadline - performance.now());
      if (active.length || left <= 0) return active;
      // Bound worker occupancy and recheck cancellation and local predicates.
      try { await this.native.wait(this.handle, Math.min(50, left)); }
      catch (error) { if (!this.closed) throw error; }
    }
    return [];
  }
}

/** Owns DDS entities in one domain. Close explicitly, preferably in a finally block. */
export class DomainParticipant extends Entity {
  createWaitSet(): WaitSet {
    this.ensureOpen();
    return new WaitSet(this.native, this.native.condition(this.handle, 'waitset'), this);
  }
  createGuardCondition(): GuardCondition {
    this.ensureOpen();
    return new GuardCondition(this.native, this.native.condition(this.handle, 'guard'), this);
  }
  constructor(domainId = 0, qos: ParticipantQos = {}) {
    checkMetadata(qos, 'participant');
    integer(domainId, 0, 232, 'domainId');
    const native = load();
    super(native, native.createParticipant(domainId, qos));
  }
  get guid(): string { this.ensureOpen(); return this.native.guid(this.handle); }
  createPublisher(qos: GroupQos = {}): Publisher {
    this.ensureOpen(); checkGroup(qos);
    return new Publisher(this.native, this.native.createGroup(this.handle, true, qos), this);
  }
  createSubscriber(qos: GroupQos = {}): Subscriber {
    this.ensureOpen(); checkGroup(qos);
    return new Subscriber(this.native, this.native.createGroup(this.handle, false, qos), this);
  }
  /** Resolve the advertised type and its dependencies without blocking the JS thread. */
  async resolveType(endpoint: Pick<EndpointBuiltinTopicData, 'typeName' | 'typeInformation'>,
                    timeoutMs = 5000): Promise<DynamicType> {
    this.ensureOpen();
    integer(timeoutMs, 0, 60000, 'timeoutMs');
    const information = endpoint.typeInformation;
    if (typeof information !== 'string' || !information.length || information.length > 32 * 1024 * 1024 ||
        information.length % 2 !== 0 || /[^0-9a-f]/i.test(information))
      throw new TypeError('Expected endpoint with complete XTypes TypeInformation');
    const resolved = await this.native.resolveType(this.handle, Buffer.from(information, 'hex'), timeoutMs);
    this.ensureOpen();
    if (resolved.typeName !== endpoint.typeName) throw new TypeError('Discovered DDS type name mismatch');
    const { typeName, schema, typeInformation, typeMapping } = resolved;
    return { typeName, schema, support: createTypeSupport(typeName, schema, { typeInformation, typeMapping }) };
  }
  createBuiltinReader<N extends keyof BuiltinTopics>(name: N): BuiltinReader<BuiltinTopics[N]> {
    this.ensureOpen();
    return new BuiltinReader(this.native, this.native.createBuiltinReader(this.handle, name), this);
  }
  assertLiveliness(): void { this.ensureOpen(); this.native.assertLiveliness(this.handle); }
  createTopic<T, K extends Partial<T> = Partial<T>>(name: string, support: TypeSupport<T, K>, qos: TopicQos = {}): Topic<T, K> {
    checkMetadata(qos, 'topic');
    this.ensureOpen();
    if (!name || name.includes('\0')) throw new TypeError('Topic name must be nonempty without NUL');
    const schema = support.getKeyedSchema?.();
    const meta = support.xtypes;
    if (support.keyed && !schema) throw new TypeError('Keyed topics require a schema');
    return new Topic(this.native, this.native.createTopic(this.handle, support.typeName, name, support.fingerprint,
      (support.representations.includes('xcdr1') ? 1 : 0) | (support.representations.includes('xcdr2') ? 4 : 0),
      ['final', 'appendable', 'mutable'].indexOf(support.extensibility), schema,
      meta && Buffer.from(meta.typeInformation, 'hex'), meta && Buffer.from(meta.typeMapping, 'hex'), qos), this, support);
  }
}
abstract class ObservableEntity extends Entity {
  private condition: StatusCondition | undefined;
  private subscribed = 0;
  private generation = 0;
  private listenerMask = 0;
  private callbacks: Partial<Record<Status, (endpoint: this) => void>> = {};
  private readonly waiters = new Set<() => void>();
  /** DDS provides one status condition per entity. Close it before replacing it. */
  createStatusCondition(names: readonly Status[]): StatusCondition {
    this.ensureOpen();
    if (this.condition && this.children.has(this.condition)) throw Error('Status condition already exists');
    const mask = statusMask(names);
    this.native.status(this.handle, mask, 'enable');
    return this.condition = new StatusCondition(this.native, this.handle, this, take => this.statusChanges(mask, take));
  }
  protected statusChanges(mask: number, take: boolean): number {
    return this.native.status(this.handle, mask, take ? 'take' : 'read');
  }
  /** Replace the current listener. Call with no argument to stop delivery. */
  setListener(listener?: Partial<Record<Status, (endpoint: this) => void>>): void {
    this.ensureOpen();
    const callbacks = { ...listener };
    const keys = Object.keys(callbacks) as Status[];
    const mask = keys.length ? statusMask(keys) : 0;
    for (const key of keys) if (typeof callbacks[key] !== 'function') throw TypeError('Expected listener function');
    if (mask) this.native.status(this.handle, mask, 'read');
    this.subscribe(mask);
    this.listenerMask = mask;
    this.callbacks = callbacks;
  }
  private subscribe(mask = this.listenerMask): void {
    if (this.waiters.size) mask |= statusBits.dataAvailable;
    if (mask === this.subscribed || this.closed) return;
    const generation = this.generation + 1;
    let scheduled = false;
    this.native.listen(this.handle, mask, () => {
      // A listener can publish its next burst synchronously. Yield a loop
      // turn so that draining the Node-API queue never starves timers or I/O.
      if (scheduled || this.closed || generation !== this.generation) return;
      scheduled = true;
      setImmediate(() => {
        scheduled = false;
        if (this.closed || generation !== this.generation) return;
        const callbacks = this.callbacks;
        for (const wake of this.waiters) wake();
        if (!this.listenerMask) return;
        for (const key of statuses(this.statusChanges(this.listenerMask, true))) {
          if (this.closed || this.callbacks !== callbacks) break;
          callbacks[key]?.(this);
        }
      });
    });
    this.subscribed = mask;
    this.generation = generation;
  }
  /** Native notifications wake an idle iterator. An explicit poll interval adds a fallback. */
  protected async *iterate<S, T>(options: SamplesOptions, drain: (max?: number) => S[],
                                  values: (batch: S[]) => T[]): AsyncIterableIterator<T> {
    const { signal, pollIntervalMs, maxSamples } = options;
    if (pollIntervalMs !== undefined) integer(pollIntervalMs, 1, 2147483647, 'pollIntervalMs');
    while (!this.closed && !signal?.aborted) {
      // A keyed batch can consist solely of lifecycle messages with valid
      // data still behind it. Keep draining before sleeping on a notification.
      const samples = drain(maxSamples);
      if (!samples.length) {
        await this.waitForData(signal, pollIntervalMs);
        continue;
      }
      for (const value of values(samples)) {
        if (this.closed || signal?.aborted) return;
        yield value;
      }
      // A continuously full reader must still let timers and I/O run.
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
  protected waitForData(signal?: AbortSignal, fallbackMs?: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = () => {
        this.waiters.delete(finish);
        signal?.removeEventListener('abort', finish);
        clearTimeout(timer);
        this.subscribe();
        resolve();
      };
      this.waiters.add(finish);
      try { this.subscribe(); }
      catch (error) { this.waiters.delete(finish); reject(error); return; }
      if (fallbackMs !== undefined) timer = setTimeout(finish, fallbackMs);
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted || this.closed) finish();
    });
  }
  override close(): void {
    super.close();
    this.callbacks = {};
    for (const wake of this.waiters) wake();
  }
}

export class Publisher extends Entity {
  createWriter<T, K extends Partial<T>>(topic: Topic<T, K>, qos: Qos = {}): DataWriter<T, K> {
    return topic.createWriter(qos, this);
  }
}
export class Subscriber extends ObservableEntity {
  createReader<T, K extends Partial<T>>(topic: Topic<T, K> | ContentFilteredTopic<T, K>, qos: Qos = {}): DataReader<T, K> {
    return topic.createReader(qos, this);
  }
}
export class Topic<T, K extends Partial<T> = Partial<T>> extends ObservableEntity {
  constructor(native: Native, handle: number, parent: Entity, readonly type: TypeSupport<T, K>) {
    super(native, handle, parent);
  }
  inconsistentTopicStatus(): CountStatus { return this.detail('inconsistentTopic'); }
  createWriter(qos: Qos = {}, publisher?: Publisher): DataWriter<T, K> {
    this.ensureOpen(); checkQos(qos, true);
    const representation = qos.dataRepresentation ?? this.type.defaultRepresentation;
    const handle = this.native.createWriter(this.handle, { ...qos, dataRepresentation: representation }, Entity.groupHandle(publisher, qos));
    return Entity.track(new DataWriter(this.native, handle, this, this.type, representation), publisher);
  }
  createReader(qos: Qos = {}, subscriber?: Subscriber): DataReader<T, K> {
    this.ensureOpen();
    checkReaderQos(this.type, qos);
    const handle = this.native.createReader(this.handle, qos, Entity.groupHandle(subscriber, qos));
    return Entity.track(new DataReader(this.native, handle, this, this.type, qos), subscriber);
  }
  createContentFilteredTopic(name: string, predicate: Predicate<T>): ContentFilteredTopic<T, K> {
    this.ensureOpen();
    if (!name || name.includes('\0') || typeof predicate !== 'function') throw TypeError('Expected filter name and predicate');
    return new ContentFilteredTopic(this.native, this.handle, this, this.type, name, predicate);
  }
}
export type Predicate<T> = (sample: Readonly<T>) => boolean;
export class ContentFilteredTopic<T, K extends Partial<T> = Partial<T>> extends Entity {
  constructor(native: Native, handle: number, parent: Topic<T, K>, readonly type: TypeSupport<T, K>,
              readonly name: string, private readonly predicate: Predicate<T>) {
    super(native, handle, parent, false);
  }
  createReader(qos: Qos = {}, subscriber?: Subscriber): DataReader<T, K> {
    this.ensureOpen();
    checkReaderQos(this.type, qos);
    const handle = this.native.createReader(this.handle, qos, Entity.groupHandle(subscriber, qos));
    return Entity.track(new DataReader(this.native, handle, this, this.type, qos, this.predicate), subscriber);
  }
}
function checkReaderQos(type: Pick<TypeSupport<unknown>, 'keyed' | 'extensibility'>, qos: Qos): void {
  checkQos(qos);
  if (type.keyed && type.extensibility === 'mutable' && qos.typeConsistency?.preventTypeWidening)
    throw new TypeError('Cyclone DDS 11.1 drops key-only notifications with preventTypeWidening on keyed mutable readers. Use disallow-coercion for exact matching.');
}
export class BuiltinReader<T> extends ObservableEntity {
  samples(options: SamplesOptions = {}): AsyncIterableIterator<T> {
    return this.iterate(options, max => this.takeWithInfo(max), validValues);
  }
  private access(max: number, mask: number, take: boolean): Sample<T>[] {
    this.ensureOpen(); integer(max, 1, 65536, 'maxSamples');
    return this.native.discover(this.handle, max, mask, take);
  }
  createReadCondition(filter: StateFilter = {}): ReadCondition<T> {
    this.ensureOpen();
    const mask = stateMask(filter);
    return new ReadCondition(this.native, this.native.condition(this.handle, 'read', mask), this,
      () => undefined, (max, take) => this.access(max, mask, take));
  }
  readWithInfo(max = 32, filter: StateFilter = {}): Sample<T>[] { return this.access(max, stateMask(filter), false); }
  takeWithInfo(max = 32, filter: StateFilter = {}): Sample<T>[] { return this.access(max, stateMask(filter), true); }
  read(max = 32, filter: StateFilter = {}): T[] { return validValues(this.readWithInfo(max, filter)); }
  take(max = 32, filter: StateFilter = {}): T[] { return validValues(this.takeWithInfo(max, filter)); }
}

abstract class Endpoint<T, K extends Partial<T> = Partial<T>> extends ObservableEntity {
  constructor(native: Native, handle: number, parent: Entity, protected readonly type: TypeSupport<T, K>,
              protected readonly representation = type.defaultRepresentation) {
    super(native, handle, parent);
  }
  get guid(): string { this.ensureOpen(); return this.native.guid(this.handle); }
  /** Transport capability, independent of actual routes to individual peers. */
  get sharedMemoryAvailable(): boolean { this.ensureOpen(); return this.native.sharedMemory(this.handle); }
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
  publicationMatchedStatus(): PublicationMatchedStatus { return this.detail('publicationMatched'); }
  offeredDeadlineMissedStatus(): DeadlineMissedStatus { return this.detail('offeredDeadlineMissed'); }
  livelinessLostStatus(): CountStatus { return this.detail('livelinessLost'); }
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
  /** Serialize directly into a native CDR allocation. Capacity includes encapsulation. */
  writeLoaned(value: T, capacity: number): void {
    this.ensureOpen();
    integer(capacity, 4, MAX_SIZE, 'capacity');
    const encode = this.type.serializeInto;
    if (this.type.keyed || !encode) throw TypeError('Direct CDR writes require an unkeyed type with serializeInto');
    this.native.writeLoaned(this.handle, capacity, buffer => {
      return encode.call(this.type, value, Buffer.from(buffer), { representation: this.representation });
    });
  }
  write(value: T): void {
    this.ensureOpen();
    this.native.write(this.handle, this.type.serialize(value, { representation: this.representation }));
  }
}
interface NativeLoan extends Sample<ArrayBuffer> { zeroCopy: boolean; viaPsmx: boolean }
export interface LoanedSample extends Sample<Uint8Array> {
  readonly zeroCopy: boolean;
  /** True when the wrapper reconstructed the frame from serialized PSMX data. */
  readonly viaPsmx: boolean;
}

/** Detached on return. An outstanding batch owns its storage even after reader close. */
export class LoanedSamples implements Disposable {
  readonly samples: readonly LoanedSample[];
  #buffers: ArrayBuffer[] = [];
  #returned = false;
  constructor(private readonly native: Native, loans: NativeLoan[]) {
    this.samples = loans.map(({ data, info, zeroCopy, viaPsmx }) => {
      if (data) {
        this.#buffers.push(data);
      }
      return { data: data && new Uint8Array(data), info, zeroCopy, viaPsmx };
    });
  }
  get returned(): boolean { return this.#returned; }
  returnLoan(): void {
    if (this.#returned) return;
    for (const buffer of this.#buffers) this.native.release(buffer);
    this.#buffers.length = 0;
    this.#returned = true;
  }
  /** Same as returnLoan(), for `using` declarations. */
  [Symbol.dispose](): void { this.returnLoan(); }
}
export interface TakeOneOptions extends DeserializationOptions {
  /** Optional scratch space for serialized CDR. Larger samples use separate storage. */
  receiveBuffer?: Buffer;
}
export interface SamplesOptions { signal?: AbortSignal; pollIntervalMs?: number; maxSamples?: number }
export class DataReader<T, K extends Partial<T> = Partial<T>> extends Endpoint<T, K> {
  subscriptionMatchedStatus(): SubscriptionMatchedStatus { return this.detail('subscriptionMatched'); }
  requestedDeadlineMissedStatus(): DeadlineMissedStatus { return this.detail('requestedDeadlineMissed'); }
  livelinessChangedStatus(): LivelinessChangedStatus { return this.detail('livelinessChanged'); }
  sampleLostStatus(): CountStatus { return this.detail('sampleLost'); }
  sampleRejectedStatus(): SampleRejectedStatus { return this.detail('sampleRejected'); }
  override close(): void {
    super.close();
    this.history = undefined;
  }
  private history: LocalHistory<T> | undefined;
  constructor(native: Native, handle: number, parent: Entity, type: TypeSupport<T, K>,
              private readonly qos: Qos, predicate?: Predicate<T>) {
    super(native, handle, parent, type, qos.dataRepresentation);
    this.qos = { ...qos, ...(qos.resourceLimits && { resourceLimits: { ...qos.resourceLimits } }) };
    if (predicate) this.history = new LocalHistory(type, qos, predicate);
  }
  private refresh(): void {
    this.history!.fill(max => this.native.receive(this.handle, max, anyState, true, true));
    this.ensureOpen();
  }
  protected override statusChanges(mask: number, take: boolean): number {
    if (!this.history || !(mask & statusBits.dataAvailable)) return super.statusChanges(mask, take);
    this.refresh();
    const rest = mask & ~statusBits.dataAvailable;
    return (rest ? super.statusChanges(rest, take) : 0) | (this.history.notify(take) ? statusBits.dataAvailable : 0);
  }
  createReadCondition(filter: StateFilter = {}): ReadCondition<T> {
    return this.makeCondition(filter);
  }
  createQueryCondition(predicate: Predicate<T>, filter: StateFilter = {}): ReadCondition<T> {
    this.ensureOpen();
    if (typeof predicate !== 'function') throw TypeError('Expected query predicate');
    stateMask(filter);
    this.history ??= new LocalHistory(this.type, this.qos);
    return this.makeCondition(filter, predicate);
  }
  private makeCondition(filter: StateFilter, predicate?: Predicate<T>): ReadCondition<T> {
    this.ensureOpen();
    const mask = stateMask(filter);
    const handle = this.native.condition(this.handle, 'read', this.history ? anyState : mask);
    return new ReadCondition(this.native, handle, this, () => {
      if (!this.history) return undefined;
      this.refresh();
      return this.history.matches(mask, predicate);
    }, (max, take) => this.access(max, take, mask, predicate));
  }
  private access(max: number, take: boolean, mask: number, predicate?: Predicate<T>): Sample<T>[] {
    this.ensureOpen(); integer(max, 1, 65536, 'maxSamples');
    if (this.history) {
      this.refresh();
      return this.history.access(max, take, mask, predicate);
    }
    return this.native.receive(this.handle, max, mask, take, true).map(({ data, info }) => ({
      data: data === undefined ? undefined : this.type.deserialize(data), info
    }));
  }
  /** Same selection as take(1), without allocating a JS batch. */
  takeOne(filter?: StateFilter, options?: TakeOneOptions): T | undefined {
    this.ensureOpen();
    const mask = filter ? stateMask(filter) : anyState;
    if (options === undefined) {
      if (this.history) return this.take(1, filter)[0];
      const bytes = this.native.receive(this.handle, 1, mask, true, false, false, true);
      return bytes && this.type.deserialize(bytes);
    }
    const { octets, receiveBuffer, vectorBuffers } = options;
    if (octets !== undefined && octets !== 'array' && octets !== 'copy' && octets !== 'view')
      throw new TypeError('Invalid octet decoding mode');
    const decode = vectorBuffers === undefined ? (octets === undefined ? undefined : { octets })
      : { ...options, vectorBuffers };
    if (receiveBuffer !== undefined) {
      if (!Buffer.isBuffer(receiveBuffer)) throw new TypeError('receiveBuffer must be a Buffer');
      if (octets === 'view') throw new TypeError('Octet views cannot use receiveBuffer');
    }
    if (this.history) {
      this.refresh();
      return validValues(this.history.access(1, true, mask, undefined, decode))[0];
    }
    const received = receiveBuffer === undefined
      ? this.native.receive(this.handle, 1, mask, true, false, false, true)
      : this.native.receive(this.handle, 1, mask, true, false, false, true, receiveBuffer);
    if (received === undefined) return undefined;
    const bytes = typeof received === 'number' ? receiveBuffer!.subarray(0, received) : received;
    return this.type.deserialize(bytes, decode);
  }
  /** Borrow serialized samples. Shared, retained and keyed samples use isolated copies. */
  takeLoaned(max = 32, filter: StateFilter = {}): LoanedSamples {
    this.ensureOpen();
    integer(max, 1, 65536, 'maxSamples');
    if (this.history) throw TypeError('Loans are unavailable for filtered or query history');
    return new LoanedSamples(this.native, this.native.receive(this.handle, max, stateMask(filter), true, true, true));
  }
  private values(max: number, take: boolean, filter: StateFilter): T[] {
    this.ensureOpen(); integer(max, 1, 65536, 'maxSamples');
    const mask = stateMask(filter);
    if (this.history) return validValues(this.access(max, take, mask));
    return this.native.receive(this.handle, max, mask, take, false).map(data => this.type.deserialize(data));
  }
  readWithInfo(maxSamples = 32, filter: StateFilter = {}): Sample<T>[] {
    return this.access(maxSamples, false, stateMask(filter));
  }
  takeWithInfo(maxSamples = 32, filter: StateFilter = {}): Sample<T>[] {
    return this.access(maxSamples, true, stateMask(filter));
  }
  read(maxSamples = 32, filter: StateFilter = {}): T[] { return this.values(maxSamples, false, filter); }
  take(maxSamples = 32, filter: StateFilter = {}): T[] { return this.values(maxSamples, true, filter); }
  samples(options: SamplesOptions = {}): AsyncIterableIterator<T> {
    return this.type.keyed
      ? this.iterate(options, max => this.takeWithInfo(max), validValues)
      : this.iterate(options, max => this.take(max), batch => batch);
  }
}
