import type { DeserializationOptions } from './serialization.js';
import type { InstanceHandle, Predicate, Qos, Sample, SampleInfo, TypeSupport } from './index.js';

/** State dimensions are intersected. Omitted dimensions match any state. */
export type StateFilter = Partial<Pick<SampleInfo, 'sampleState' | 'viewState' | 'instanceState'>>;
const stateBits = {
  sampleState: { read: 1, 'not-read': 2 },
  viewState: { new: 4, 'not-new': 8 },
  instanceState: { alive: 16, disposed: 32, 'no-writers': 64 }
};
export function stateMask(filter: StateFilter): number {
  let mask = 0;
  for (const key of Object.keys(stateBits) as (keyof StateFilter)[]) {
    const value = filter[key];
    const bits: Record<string, number> = stateBits[key];
    if (value !== undefined && !Object.hasOwn(bits, value)) throw new TypeError('Invalid ' + key);
    mask |= value === undefined ? Object.values(bits).reduce((a, b) => a | b) : bits[value]!;
  }
  return mask;
}
export const anyState = stateMask({});

/**
 * JavaScript predicates cannot run on DDS receive threads. Only readers using
 * predicates move samples into this shared history. Store wire buffers so a
 * caller modifying a read result cannot mutate subsequent reads.
 */
export class LocalHistory<T> {
  private readonly cache = new Set<Sample<Buffer>>();
  private readonly instances = new Map<InstanceHandle, Set<Sample<Buffer>>>();
  private readonly accepted = new Set<InstanceHandle>();
  private pending = false;
  private busy = false;
  private readonly depth: number;
  private readonly limit: number;
  constructor(private readonly type: Pick<TypeSupport<T>, 'deserialize'>, qos: Qos,
              private readonly filter?: Predicate<T>) {
    this.depth = qos.history === 'keep-all' ? qos.resourceLimits?.maxSamplesPerInstance ?? Infinity : qos.historyDepth ?? 1;
    this.limit = qos.resourceLimits?.maxSamples ?? Infinity;
  }
  notify(take: boolean): boolean {
    const pending = this.pending;
    if (take) this.pending = false;
    return pending;
  }
  private test(predicate: Predicate<T>, data: Buffer): boolean {
    if (this.busy) throw Error('Reentrant reader predicate');
    this.busy = true;
    try {
      const match = predicate(this.type.deserialize(data));
      if (typeof match !== 'boolean') throw TypeError('Expected synchronous boolean predicate');
      return match;
    } finally { this.busy = false; }
  }
  fill(take: (max: number) => Sample<Buffer>[]): void {
    if (this.busy) throw Error('Reentrant reader predicate');
    // Bound a single turn even if a remote producer is continuously writing.
    for (let n = 0; n < 65536; n += 256) {
      const batch = take(256);
      for (const sample of batch) {
        const { instanceHandle: id, instanceState } = sample.info;
        if (this.filter) {
          if (sample.data) {
            if (!this.test(this.filter, sample.data)) continue;
            this.accepted.add(id);
          } else if (!this.accepted.has(id)) continue;
          if (instanceState !== 'alive') this.accepted.delete(id);
        }
        const instance = this.instances.get(id) ?? new Set<Sample<Buffer>>();
        const previous = instance.values().next().value;
        if (previous && previous.info.instanceState !== instanceState) {
          for (const other of instance) other.info.instanceState = instanceState;
        }
        if (instance.size >= this.depth) this.remove(previous!);
        if (this.cache.size >= this.limit) this.remove(this.cache.values().next().value!);
        instance.add(sample);
        this.instances.set(id, instance);
        this.cache.add(sample);
        this.pending = true;
      }
      if (batch.length < 256) break;
    }
  }
  private remove(sample: Sample<Buffer>): void {
    const id = sample.info.instanceHandle;
    const instance = this.instances.get(id)!;
    instance.delete(sample);
    if (!instance.size) this.instances.delete(id);
    this.cache.delete(sample);
  }
  private selected(sample: Sample<Buffer>, mask: number, predicate?: Predicate<T>): boolean {
    const { sampleState, viewState, instanceState } = sample.info;
    const bits = stateBits.sampleState[sampleState] | stateBits.viewState[viewState] | stateBits.instanceState[instanceState];
    return (bits & mask) === bits && (!predicate || (!!sample.data && this.test(predicate, sample.data)));
  }
  matches(mask: number, predicate?: Predicate<T>): boolean {
    for (const s of this.cache) if (this.selected(s, mask, predicate)) return true;
    return false;
  }
  access(max: number, take: boolean, mask: number, predicate?: Predicate<T>, decode?: DeserializationOptions): Sample<T>[] {
    const selected = new Set<Sample<Buffer>>();
    const viewed = new Set<InstanceHandle>();
    const result: Sample<T>[] = [];
    for (const sample of this.cache) {
      if (!this.selected(sample, mask, predicate)) continue;
      selected.add(sample);
      viewed.add(sample.info.instanceHandle);
      result.push({ info: { ...sample.info }, data: sample.data && this.type.deserialize(sample.data, decode) });
      if (result.length === max) break;
    }
    if (take) for (const s of selected) this.remove(s);
    else for (const s of selected) s.info.sampleState = 'read';
    for (const id of viewed) {
      for (const sample of this.instances.get(id) ?? []) sample.info.viewState = 'not-new';
    }
    this.pending = false;
    return result;
  }
}
