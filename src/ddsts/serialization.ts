import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { TypeSupport } from './index.js';

export type DataRepresentation = 'xcdr1' | 'xcdr2';
export type Extensibility = 'final' | 'appendable' | 'mutable';
export interface SerializationOptions { representation?: DataRepresentation; endianness?: 'little' | 'big' }
export interface Field { readonly name: string; readonly type: Schema; readonly id?: number; readonly key?: boolean; readonly mustUnderstand?: boolean }
/** OMG XTypes schemas emitted from Cyclone's IDL AST. */
export type Schema =
  | { kind: 'boolean' | 'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'int64' | 'uint64' | 'float32' | 'float64'; octet?: boolean }
  | { kind: 'string'; bound?: number }
  | { kind: 'sequence'; element: Schema; bound?: number }
  | { kind: 'array'; element: Schema; length: number }
  | { kind: 'struct'; typeName?: string; extensibility?: Extensibility; representations?: readonly DataRepresentation[]; fields: readonly Field[] };
const MAX_SIZE = 16 * 1024 * 1024;
const widths: Record<string, number> = { boolean: 1, int8: 1, uint8: 1, int16: 2, uint16: 2,
  int32: 4, uint32: 4, int64: 8, uint64: 8, float32: 4, float64: 8 };
class Stream {
  offset = 4;
  limit: number;
  constructor(public data: Buffer, readonly reading: boolean, readonly version: 1 | 2, readonly little: boolean) {
    this.limit = reading ? data.length : MAX_SIZE;
  }
  reserve(size: number, alignment = 1): number {
    alignment = Math.min(alignment, this.version === 2 ? 4 : 8);
    const offset = this.offset + ((alignment - ((this.offset - 4) % alignment)) % alignment);
    const end = offset + size;
    if (!Number.isSafeInteger(size) || size < 0 || end > this.limit)
      throw new RangeError(this.reading ? 'Truncated or out-of-bounds CDR sample' : 'CDR sample exceeds 16 MiB');
    if (end > this.data.length) {
      const grown = Buffer.alloc(Math.min(MAX_SIZE, Math.max(end, this.data.length * 2)));
      this.data.copy(grown); this.data = grown;
    }
    this.offset = end; return offset;
  }
  put32(offset: number, value: number): void {
    if (this.little) this.data.writeUInt32LE(value >>> 0, offset); else this.data.writeUInt32BE(value >>> 0, offset);
  }
  u32(value?: number): number {
    const p = this.reserve(4, 4);
    if (this.reading) return this.little ? this.data.readUInt32LE(p) : this.data.readUInt32BE(p);
    this.put32(p, value!); return value!;
  }
  bounded<T>(end: number, fn: () => T): T {
    if (end < this.offset || end > this.limit) throw new RangeError('CDR length exceeds enclosing boundary');
    const previous = this.limit; this.limit = end;
    try { return fn(); } finally { this.limit = previous; }
  }
}
function fail(path: string, message: string): never { throw new TypeError(`${path}: ${message}`); }
function set(object: Record<string, unknown>, name: string, value: unknown): void {
  Object.defineProperty(object, name, { value, enumerable: true, writable: true, configurable: true });
}
function defaults(s: Schema): unknown {
  if (s.kind === 'struct') {
    const out = {}; for (const field of s.fields) set(out, field.name, defaults(field.type)); return out;
  }
  if (s.kind === 'array') return Array.from({ length: s.length }, () => defaults(s.element));
  if (s.kind === 'sequence') return [];
  if (s.kind === 'string') return '';
  if (s.kind === 'boolean') return false;
  if (s.kind === 'int64' || s.kind === 'uint64') return 0n;
  return 0;
}
function delimited(c: Stream, fn: (end: number) => unknown, allowTrailing = false): unknown {
  if (!c.reading) {
    const header = c.reserve(4, 4); const start = c.offset;
    const result = fn(MAX_SIZE); c.put32(header, c.offset - start); return result;
  }
  const size = c.u32(), end = c.offset + size;
  return c.bounded(end, () => {
    const result = fn(end);
    if (!allowTrailing && c.offset !== end) throw new TypeError('Invalid CDR delimiter length');
    c.offset = end; return result;
  });
}
function structure(s: Extract<Schema, { kind: 'struct' }>, c: Stream, value: unknown, path: string): unknown {
  if (!c.reading && (!value || typeof value !== 'object' || Array.isArray(value))) fail(path, 'expected object');
  const ext = s.extensibility ?? 'final';
  const members = (end: number) => {
    const out: Record<string, unknown> = {};
    if (ext !== 'mutable') {
      for (const f of s.fields) {
        const v = c.reading && ext === 'appendable' && c.offset === end ? defaults(f.type) :
          visit(f.type, c, c.reading ? undefined : (value as Record<string, unknown>)[f.name], `${path}.${f.name}`);
        set(out, f.name, v);
      }
    } else if (!c.reading) {
      for (const [index, f] of s.fields.entries()) {
        // LC=4 is valid for every supported field, including nested aggregates.
        c.u32((f.mustUnderstand || f.key ? 0x80000000 : 0) + 0x40000000 + (f.id ?? index));
        const sizePosition = c.reserve(4, 4), start = c.offset;
        visit(f.type, c, (value as Record<string, unknown>)[f.name], `${path}.${f.name}`);
        c.put32(sizePosition, c.offset - start);
      }
    } else {
      const fields = new Map(s.fields.map((f, index) => [f.id ?? index, f]));
      const seen = new Set<number>();
      while (c.offset < end) {
        const header = c.u32(), id = header & 0x0fffffff, lc = (header >>> 28) & 7;
        if (seen.has(id)) fail(path, `duplicate mutable member ID ${id}`); seen.add(id);
        let size: number;
        if (lc < 4) size = 2 ** lc;
        else if (lc === 4) size = c.u32();
        else { const p = c.offset, n = c.u32(); c.offset = p; size = 4 + n * (lc === 5 ? 1 : lc === 6 ? 4 : 8); }
        const memberEnd = c.offset + size, field = fields.get(id);
        c.bounded(memberEnd, () => {
          if (field) {
            set(out, field.name, visit(field.type, c, undefined, `${path}.${field.name}`));
            if (c.offset !== memberEnd) fail(path, `invalid length for mutable member ${id}`);
          } else if (header >>> 31) fail(path, `unknown must_understand member ${id}`);
          c.offset = memberEnd;
        });
      }
      for (const f of s.fields) if (!Object.hasOwn(out, f.name)) {
        if (f.mustUnderstand || f.key) fail(path, `missing must_understand member ${f.id ?? s.fields.indexOf(f)}`);
        set(out, f.name, defaults(f.type));
      }
    }
    return out;
  };
  return c.version === 2 && ext !== 'final' ? delimited(c, members, ext === 'appendable') : members(c.limit);
}
function visit(s: Schema, c: Stream, value: unknown, path: string): unknown {
  if (s.kind === 'struct') return structure(s, c, value, path);
  if (s.kind === 'string') {
    if (c.reading) {
      const n = c.u32();
      if (n === 0 || (s.bound !== undefined && n - 1 > s.bound)) fail(path, 'invalid string length');
      const p = c.reserve(n);
      if (c.data[p + n - 1] !== 0) fail(path, 'string is not terminated');
      const bytes = c.data.subarray(p, p + n - 1);
      if (bytes.includes(0)) fail(path, 'embedded NUL');
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    if (typeof value !== 'string' || value.includes('\0')) fail(path, 'expected string without NUL');
    if (new TextDecoder().decode(Buffer.from(value, 'utf8')) !== value) fail(path, 'invalid Unicode');
    const bytes = Buffer.from(value, 'utf8');
    if (s.bound !== undefined && bytes.length > s.bound) fail(path, 'string bound exceeded');
    c.u32(bytes.length + 1); const p = c.reserve(bytes.length + 1); bytes.copy(c.data, p); c.data[p + bytes.length] = 0;
    return value;
  }
  if (s.kind === 'sequence' || s.kind === 'array') {
    const collection = () => {
      if (!c.reading && !Array.isArray(value)) fail(path, 'expected array');
      const n = c.reading ? (s.kind === 'sequence' ? c.u32() : s.length) : (value as unknown[]).length;
      if (n > 1_000_000 || (s.kind === 'sequence' && s.bound !== undefined && n > s.bound) ||
          (s.kind === 'array' && n !== s.length)) fail(path, 'invalid collection length');
      if (!c.reading && s.kind === 'sequence') c.u32(n);
      const out = [];
      for (let i = 0; i < n; i++) out.push(visit(s.element, c, c.reading ? undefined : (value as unknown[])[i], `${path}[${i}]`));
      return out;
    };
    return c.version === 2 && !widths[s.element.kind] ? delimited(c, collection) : collection();
  }
  const width = widths[s.kind]!;
  const p = c.reserve(width, width);
  const view = new DataView(c.data.buffer, c.data.byteOffset, c.data.byteLength);
  if (s.kind === 'boolean') {
    if (c.reading) { const v = c.data[p]; if (v !== 0 && v !== 1) fail(path, 'invalid boolean'); return v === 1; }
    if (typeof value !== 'boolean') fail(path, 'expected boolean');
    c.data[p] = value ? 1 : 0; return value;
  }
  const suffix = { int8: 'Int8', uint8: 'Uint8', int16: 'Int16', uint16: 'Uint16',
    int32: 'Int32', uint32: 'Uint32', int64: 'BigInt64', uint64: 'BigUint64',
    float32: 'Float32', float64: 'Float64' }[s.kind];
  if (c.reading) return (view[`get${suffix}` as keyof DataView] as Function).call(view, p, c.little);
  if (s.kind === 'int64' || s.kind === 'uint64') {
    const min = s.kind === 'int64' ? -(1n << 63n) : 0n;
    const max = s.kind === 'int64' ? (1n << 63n) - 1n : (1n << 64n) - 1n;
    if (typeof value !== 'bigint' || value < min || value > max) fail(path, 'expected in-range bigint');
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'expected finite number');
    if (s.kind.startsWith('float')) {
      if (s.kind === 'float32' && !Number.isFinite(Math.fround(value))) fail(path, 'float32 overflow');
    } else {
      const signed = s.kind.startsWith('int'); const bits = width * 8;
      if (!Number.isInteger(value) || value < (signed ? -(2 ** (bits - 1)) : 0) || value > 2 ** (bits - (signed ? 1 : 0)) - 1)
        fail(path, 'integer out of range');
    }
  }
  (view[`set${suffix}` as keyof DataView] as Function).call(view, p, value, c.little);
  return value;
}
function representations(schema: Schema, depth = 0): DataRepresentation[] {
  if (depth > 128) throw new TypeError('Schema nesting exceeds 128 levels');
  let allowed: DataRepresentation[] = ['xcdr1', 'xcdr2'];
  if (schema.kind === 'struct') {
    const ext = schema.extensibility ?? 'final';
    if (!['final', 'appendable', 'mutable'].includes(ext)) throw new TypeError('Invalid extensibility');
    if (ext !== 'final') allowed = ['xcdr2'];
    if (schema.representations) allowed = allowed.filter(r => schema.representations!.includes(r));
    const ids = new Set<number>(), names = new Set<string>();
    for (const [index, field] of schema.fields.entries()) {
      const id = field.id ?? index;
      if (!Number.isInteger(id) || id < 0 || id > 0x0fffffff || ids.has(id) || names.has(field.name))
        throw new TypeError('Invalid or duplicate struct member ID/name');
      ids.add(id); names.add(field.name);
      const child = representations(field.type, depth + 1); allowed = allowed.filter(r => child.includes(r));
    }
  } else if (schema.kind === 'array' || schema.kind === 'sequence') allowed = representations(schema.element, depth + 1);
  if (!allowed.length) throw new TypeError('Type has no supported common data representation');
  return allowed;
}
function encoding(schema: Schema, representation: DataRepresentation): number {
  if (representation === 'xcdr1') return 0;
  return schema.kind === 'struct' && schema.extensibility === 'appendable' ? 8 :
    schema.kind === 'struct' && schema.extensibility === 'mutable' ? 10 : 6;
}
export function createTypeSupport<T>(typeName: string, schema: Schema): TypeSupport<T>;
export function createTypeSupport<T>(typeName: string, fingerprint: string, schema: Schema): TypeSupport<T>;
export function createTypeSupport<T>(typeName: string, identity: string | Schema, explicitSchema?: Schema): TypeSupport<T> {
  const schema = structuredClone(typeof identity === 'string' ? explicitSchema! : identity);
  const allowed = Object.freeze(representations(schema));
  const defaultRepresentation = allowed[0]!;
  const extensibility = schema.kind === 'struct' ? schema.extensibility ?? 'final' : 'final';
  const fingerprint = typeof identity === 'string' ? identity :
    createHash('sha256').update(JSON.stringify([typeName, schema])).digest('hex');
  const keyed = schema.kind === 'struct' && schema.fields.some(field => field.key);
  return Object.freeze({ typeName, fingerprint, keyed,
    getKeyedSchema: () => keyed ? structuredClone(schema) : undefined,
    // Use a full sample with default payload for the native DDS key operations.
    // Cyclone extracts the key and handles representation-specific key ordering.
    serializeInstance(value: Partial<T>, representation: DataRepresentation): Buffer {
      if (!keyed || schema.kind !== 'struct') throw new TypeError('Expected a keyed topic');
      const sample = {};
      for (const field of schema.fields) {
        set(sample, field.name, field.key ? (value as Record<string, unknown>)[field.name] : defaults(field.type));
      }
      return this.serialize(sample as T, { representation });
    }, representations: allowed, defaultRepresentation, extensibility,
    serialize(value: T, options: SerializationOptions = {}): Buffer {
      const representation = options.representation ?? defaultRepresentation;
      if (!allowed.includes(representation)) throw new TypeError(`Unsupported representation ${representation} for ${typeName}`);
      if (options.endianness !== undefined && !['little', 'big'].includes(options.endianness)) throw new TypeError('Invalid endianness');
      const little = options.endianness !== 'big';
      const stream = new Stream(Buffer.alloc(256), false, representation === 'xcdr1' ? 1 : 2, little);
      stream.data[1] = encoding(schema, representation) + (little ? 1 : 0);
      visit(schema, stream, value, typeName);
      return Buffer.from(stream.data.subarray(0, stream.offset));
    },
    deserialize(data: Uint8Array): T {
      if (data.byteLength < 4 || data.byteLength > MAX_SIZE || data[0] !== 0)
        throw new TypeError('Invalid CDR encapsulation');
      const identifier = data[1]!, format = identifier & ~1;
      const representation = format === 0 ? 'xcdr1' : 'xcdr2';
      if (!allowed.includes(representation) || format !== encoding(schema, representation)) throw new TypeError('Unexpected CDR encoding for type');
      if (data[2] !== 0 || (data[3]! & ~3) !== 0) throw new TypeError('Unsupported CDR encapsulation options');
      const stream = new Stream(Buffer.from(data), true, representation === 'xcdr1' ? 1 : 2, (identifier & 1) === 1);
      // RTPS encapsulation options can explicitly identify trailing padding.
      stream.limit -= data[3]! & 3;
      if (stream.limit < 4) throw new TypeError('Invalid CDR encapsulation padding');
      const result = visit(schema, stream, undefined, typeName) as T;
      if (stream.limit - stream.offset > 3) throw new TypeError('Unexpected trailing CDR data');
      return result;
    }
  });
}
