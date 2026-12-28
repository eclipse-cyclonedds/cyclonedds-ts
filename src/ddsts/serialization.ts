import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { emptyArray, fixedLayout, fixedSpan, LayoutValueError, MAX_SIZE, packedLayout, readFixed, writeFixed, type PackedLayout } from './fixed-layout.js';
import type { GeneratedTypeSupport as TypeSupport, TypedVectorSample } from './index.js';

export type DataRepresentation = 'xcdr1' | 'xcdr2';
export type Extensibility = 'final' | 'appendable' | 'mutable';
/** Hex-encoded XCDR2 metadata provided by Cyclone idlc. */
export interface XTypesMetadata { readonly typeInformation: string; readonly typeMapping: string }
export interface DeserializationOptions {
  /** Plain arrays by default. 'copy' returns owned octets; 'view' borrows the input. */
  octets?: 'array' | 'copy' | 'view';
  /** Optional reusable storage for selected fields on a typed vector mapping. */
  vectorBuffers?: Readonly<Record<string, Float64Array>>;
}
export interface SerializationOptions { representation?: DataRepresentation; endianness?: 'little' | 'big' }
export interface Field { readonly name: string; readonly type: Schema; readonly id?: number; readonly key?: boolean; readonly optional?: boolean; readonly external?: boolean; readonly mustUnderstand?: boolean }
export interface UnionCase {
  name: string; id: number; type: Schema;
  external?: boolean; labels: readonly (number | boolean | string)[]; default: boolean;
}
/** OMG XTypes schemas emitted from Cyclone's IDL AST. */
export type Schema =
  | { kind: 'boolean' | 'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'int64' | 'uint64' | 'float32' | 'float64'; octet?: boolean; char8?: boolean }
  | { kind: 'ref'; typeName: string }
  | { kind: 'bitmask'; typeName: string; bitBound: number; extensibility: Extensibility; positions: Record<string, number> }
  | { kind: 'enum'; typeName: string; bitBound: number; defaultValue: number; extensibility: Extensibility; literals: Record<string, number> }
  | { kind: 'union'; key?: boolean; typeName: string; extensibility: Extensibility; representations: readonly DataRepresentation[];
      discriminator: Schema; cases: readonly UnionCase[] }
  | { kind: 'wchar' }
  | { kind: 'string'; bound?: number }
  | { kind: 'wstring'; bound?: number }
  | { kind: 'sequence'; element: Schema; bound?: number }
  | { kind: 'array'; element: Schema; length: number; dimensions?: readonly number[] }
  | { kind: 'struct'; typeName?: string; extensibility?: Extensibility; representations?: readonly DataRepresentation[]; fields: readonly Field[] };
const utf16le = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
const utf16be = new TextDecoder('utf-16be', { fatal: true, ignoreBOM: true });
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const widths: Record<string, number> = { boolean: 1, wchar: 2, int8: 1, uint8: 1, int16: 2, uint16: 2,
  int32: 4, uint32: 4, int64: 8, uint64: 8, float32: 4, float64: 8 };
type VectorCollection = Extract<Schema, { kind: 'sequence' | 'array' }>;
type VectorField = { name: string; schema: VectorCollection; layout: PackedLayout };
type VectorFields = ReadonlyMap<string, VectorField>;

class Stream {
  offset = 4;
  recursion = 0;
  origin = 4;
  limit: number;
  private numeric: DataView | undefined;
  get view(): DataView {
    return this.numeric ??= new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
  }
  constructor(public data: Buffer, readonly reading: boolean, readonly version: 1 | 2, readonly little: boolean,
              readonly fixed = false, readonly octets: DeserializationOptions['octets'] = 'array',
              readonly vectorBuffers?: DeserializationOptions['vectorBuffers'],
              readonly vectorInputs?: ReadonlyMap<string, unknown>) {
    this.limit = reading ? data.length : MAX_SIZE;
  }
  reserve(size: number, alignment = 1): number {
    alignment = Math.min(alignment, this.version === 2 ? 4 : 8);
    const offset = this.offset + ((alignment - ((this.offset - this.origin) % alignment)) % alignment);
    const end = offset + size;
    if (!Number.isSafeInteger(size) || size < 0 || end > this.limit)
      throw new RangeError(this.reading ? 'Truncated or out-of-bounds CDR sample' : 'CDR sample exceeds 2 GiB');
    if (this.fixed) {
      if (end > this.data.length) throw new RangeError('CDR destination too small');
      // Reused output may contain previous sample bytes in alignment gaps.
      if (offset > this.offset) this.data.fill(0, this.offset, offset);
    }
    if (end > this.data.length) {
      const grown = Buffer.alloc(Math.min(MAX_SIZE, Math.max(end, this.data.length * 2)));
      this.data.copy(grown, 0, 0, this.offset); this.data = grown; this.numeric = undefined;
    }
    this.offset = end; return offset;
  }
  readOctets(count: number): number[] | Uint8Array {
    const offset = this.reserve(count);
    if (this.octets === 'view') return this.data.subarray(offset, offset + count);
    if (this.octets === 'copy') return new Uint8Array(this.data.subarray(offset, offset + count));
    const values = emptyArray(count) as number[];
    const source = this.data;
    let i = 0;
    for (; count <= 4096 && i + 3 < count; i += 4) {
      values[i] = source[offset + i]!;
      values[i + 1] = source[offset + i + 1]!;
      values[i + 2] = source[offset + i + 2]!;
      values[i + 3] = source[offset + i + 3]!;
    }
    for (; i < count; i++) values[i] = source[offset + i]!;
    return values;
  }
  u16(value?: number): number {
    const p = this.reserve(2, 2);
    const view = this.view;
    if (this.reading) return view.getUint16(p, this.little);
    view.setUint16(p, value!, this.little);
    return value!;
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
  if (s.kind === 'bitmask') return s.bitBound > 32 ? 0n : 0;
  if (s.kind === 'enum') return s.defaultValue;
  if (s.kind === 'union') {
    const discriminator = defaults(s.discriminator);
    const branch = activeCase(s, discriminator);
    return branch ? { discriminator, value: defaults(branch.type) } : { discriminator };
  }
  if (s.kind === 'struct') {
    const out = {}; for (const field of s.fields) if (!field.optional) set(out, field.name, defaults(field.type)); return out;
  }
  if (s.kind === 'array') {
    const dims = s.dimensions ?? [s.length];
    const make = (i: number): unknown => i === dims.length ? defaults(s.element) : Array.from({ length: dims[i]! }, () => make(i + 1));
    return make(0);
  }
  if (s.kind === 'sequence') return [];
  if (s.kind === 'string' || s.kind === 'wstring') return '';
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
// XCDR1 parameters restart alignment at the first byte of the value. Cyclone
// emits extended headers and pads mutable values to four bytes for older peers.
function writeParameter(c: Stream, id: number, mustUnderstand: boolean, mutable: boolean, body: () => void) {
  c.reserve(0, 4);
  c.u16(0x7f01); c.u16(8);
  c.u32(id + (mustUnderstand ? 0x40000000 : 0));
  const sizePosition = c.reserve(4, 4);
  const previous = c.origin, start = c.origin = c.offset;
  try {
    body();
    if (mutable) c.reserve(0, 4);
    c.put32(sizePosition, c.offset - start);
  } finally { c.origin = previous; }
}
function endParameters(c: Stream) {
  c.reserve(0, 4); c.u16(0x7f02); c.u16(0);
}
function readMember(c: Stream) {
  if (c.version === 1) {
    c.reserve(0, 4);
    const header = c.u16(), size = c.u16(), id = header & 0x3fff;
    if (header & 0x8000) throw new TypeError('Unsupported implementation-specific parameter');
    if (id === 0x3f02) {
      if (size) throw new TypeError('Invalid XCDR1 list terminator');
      return undefined;
    }
    if (id === 0x3f01) {
      if (size !== 8) throw new TypeError('Invalid extended parameter header');
      const long = c.u32(), n = c.u32();
      if (long & 0x80000000) throw new TypeError('Unsupported implementation-specific parameter');
      return { id: long & 0x0fffffff, mustUnderstand: !!(long & 0x40000000), memberEnd: c.offset + n };
    }
    if (id > 0x3f00) throw new TypeError('Reserved XCDR1 parameter ID');
    return { id, mustUnderstand: !!(header & 0x4000), memberEnd: c.offset + size };
  }
  const header = c.u32(), id = header & 0x0fffffff, lc = (header >>> 28) & 7;
  let size: number;
  if (lc < 4) size = 2 ** lc;
  else if (lc === 4) size = c.u32();
  else { const p = c.offset, n = c.u32(); c.offset = p; size = 4 + n * (lc === 5 ? 1 : lc === 6 ? 4 : 8); }
  return { id, mustUnderstand: !!(header >>> 31), memberEnd: c.offset + size };
}
function readValue(c: Stream, type: Schema, end: number, path: string, mutable: boolean, vector?: VectorField) {
  const previous = c.origin;
  if (c.version === 1) c.origin = c.offset;
  try {
    return c.bounded(end, () => {
      const result = visit(type, c, undefined, path, vector);
      if (c.version === 1 && mutable && c.offset !== end) c.reserve(0, 4);
      if (c.offset !== end) fail(path, 'invalid member length');
      return result;
    });
  } finally { c.origin = previous; }
}
function optional(f: Field, id: number, c: Stream, value: unknown, path: string, vector?: VectorField): unknown {
  if (c.version === 2) {
    const present = visit({ kind: 'boolean' }, c, value !== undefined, path);
    return present ? visit(f.type, c, value, path, vector) : undefined;
  }
  if (!c.reading) {
    writeParameter(c, id, !!f.mustUnderstand, false, () => {
      if (value !== undefined) visit(f.type, c, value, path);
    });
    return;
  }
  const header = readMember(c);
  if (!header || header.id !== id) fail(path, 'unexpected optional member ID');
  if (header.memberEnd === c.offset) return undefined;
  return readValue(c, f.type, header.memberEnd, path, false);
}
function writeMutable(c: Stream, id: number, mustUnderstand: boolean, type: Schema, value: unknown, path: string, vector?: VectorField) {
  const body = () => visit(type, c, value, path, vector);
  if (c.version === 1) writeParameter(c, id, mustUnderstand, true, body);
  else {
    // LC=4 is valid for every supported field, including nested aggregates.
    c.u32((mustUnderstand ? 0x80000000 : 0) + 0x40000000 + id);
    delimited(c, body);
  }
  return value;
}
function activeCase(s: Extract<Schema, { kind: 'union' }>, discriminator: unknown) {
  const label = typeof discriminator === 'bigint' ? String(discriminator) : discriminator;
  return s.cases.find(branch => branch.labels.some(v => v === label)) ?? s.cases.find(branch => branch.default);
}
function union(s: Extract<Schema, { kind: 'union' }>, c: Stream, value: unknown, path: string): unknown {
  const input = value as { discriminator?: unknown; value?: unknown } | undefined;
  const member = (id: number, type: Schema, v: unknown, name: string) => {
    if (s.extensibility !== 'mutable') return visit(type, c, v, name);
    if (!c.reading) return writeMutable(c, id, id === 0, type, v, name);
    const header = readMember(c);
    if (!header || header.id !== id) fail(path, 'unexpected mutable union member');
    return readValue(c, type, header.memberEnd, name, true);
  };
  const body = () => {
    const discriminator = member(0, s.discriminator, input?.discriminator, path + '.discriminator');
    const branch = activeCase(s, discriminator);
    if (!branch) {
      if (input?.value !== undefined) fail(path, 'union has no active branch');
      return { discriminator };
    }
    return { discriminator, value: member(branch.id, branch.type, input?.value, path + '.' + branch.name) };
  };
  if (s.extensibility === 'final') return body();
  if (c.version === 2) return delimited(c, body, s.extensibility === 'appendable');
  const result = body();
  if (s.extensibility === 'mutable') {
    if (!c.reading) endParameters(c);
    else if (readMember(c)) fail(path, 'expected union list terminator');
  } else if (c.reading) c.offset = c.limit;
  return result;
}

function structure(s: Extract<Schema, { kind: 'struct' }>, c: Stream, value: unknown, path: string, vectors?: VectorFields): unknown {
  if (!c.reading && (!value || typeof value !== 'object' || Array.isArray(value))) fail(path, 'expected object');
  const ext = s.extensibility ?? 'final';
  const memberInput = (name: string) => c.reading ? undefined :
    vectors?.has(name) && c.vectorInputs ? c.vectorInputs.get(name) : (value as Record<string, unknown>)[name];
  const missing = (field: Field) => {
    const vector = vectors?.get(field.name);
    if (!vector) return defaults(field.type);
    return new Float64Array(vector.schema.kind === 'array' ? vector.schema.length * vector.layout.columns : 0);
  };
  const members = (end: number) => {
    const out: Record<string, unknown> = {};
    if (ext !== 'mutable') {
      for (const [index, f] of s.fields.entries()) {
        const input = memberInput(f.name);
        const name = path + '.' + f.name;
        if (c.reading && ext === 'appendable' && c.offset === end) {
          if (!f.optional) set(out, f.name, missing(f));
          continue;
        }
        const vector = vectors?.get(f.name);
        const v = f.optional ? optional(f, f.id ?? index, c, input, name, vector) : visit(f.type, c, input, name, vector);
        if (c.reading && v !== undefined) set(out, f.name, v);
      }
    } else if (!c.reading) {
      for (const [index, f] of s.fields.entries()) {
        const input = memberInput(f.name);
        if (f.optional && input === undefined) continue;
        writeMutable(c, f.id ?? index, !!(f.mustUnderstand || f.key), f.type, input, path + '.' + f.name, vectors?.get(f.name));
      }
      if (c.version === 1) endParameters(c);
    } else {
      const fields = new Map(s.fields.map((f, index) => [f.id ?? index, f]));
      const seen = new Set<number>();
      while (c.version === 1 || c.offset < end) {
        const member = readMember(c);
        if (!member) break;
        const { id, mustUnderstand, memberEnd } = member;
        if (seen.has(id)) fail(path, `duplicate mutable member ID ${id}`); seen.add(id);
        const field = fields.get(id);
        if (field) set(out, field.name, readValue(c, field.type, memberEnd, path + '.' + field.name, true, vectors?.get(field.name)));
        else {
          if (mustUnderstand) fail(path, `unknown must_understand member ${id}`);
          c.reserve(memberEnd - c.offset);
        }
      }
      for (const f of s.fields) if (!Object.hasOwn(out, f.name)) {
        if (f.optional) continue;
        if (f.mustUnderstand || f.key) fail(path, `missing must_understand member ${f.id ?? s.fields.indexOf(f)}`);
        set(out, f.name, missing(f));
      }
    }
    if (c.version === 1 && c.reading && ext === 'appendable') c.offset = end;
    return out;
  };
  return c.version === 2 && ext !== 'final' ? delimited(c, members, ext === 'appendable') : members(c.limit);
}
// Resolve named back-references on the private schema copy. The public
// schema remains finite and can be fingerprinted or cloned for native use.
const references = new WeakMap<Schema, Schema>();
const masks = new WeakMap<Schema, bigint>();
// Received counts must be backed by received bytes. Small counts are left to
// the element reads, which also covers elements without a wire representation.
function unbacked(c: Stream, count: number): boolean {
  return c.reading && count > 1_000_000 && count > c.limit - c.offset;
}
function visitPacked(field: VectorField, c: Stream, value: Float64Array | undefined, path: string) {
  const { name, schema, layout } = field;
  const collection = () => {
    const rows = c.reading
      ? (schema.kind === 'sequence' ? c.u32() : schema.length)
      : value!.length / layout.columns;
    if (!Number.isInteger(rows) || unbacked(c, rows) ||
        (schema.kind === 'sequence' && schema.bound !== undefined && rows > schema.bound) ||
        (schema.kind === 'array' && rows !== schema.length)) fail(path, 'invalid typed vector length');
    if (!c.reading && schema.kind === 'sequence') c.u32(rows);
    const length = rows * layout.columns;
    const span = fixedSpan(layout.row, rows);
    const start = rows ? c.reserve(span, layout.row.alignment) : c.offset;
    if (c.reading) {
      const reusable = c.vectorBuffers && Object.hasOwn(c.vectorBuffers, name) ? c.vectorBuffers[name] : undefined;
      const result = reusable && reusable.length >= length && reusable.buffer !== c.data.buffer
        ? (reusable.length === length ? reusable : reusable.subarray(0, length))
        : new Float64Array(length);
      if (rows) layout.read(c.view, start, c.little, result, rows);
      return result;
    }
    if (rows) {
      // Reused output may contain stale inter-member or inter-row padding.
      if (c.fixed) c.data.fill(0, start, start + span);
      try { layout.write(c.view, start, c.little, value!, rows); }
      catch (error) {
        if (error instanceof LayoutValueError) fail(path + error.path, error.message);
        throw error;
      }
    }
    return value;
  };
  return widths[schema.element.kind] ? collection() : delimited(c, collection);
}

function visit(s: Schema, c: Stream, value: unknown, path: string, vector?: VectorField, rootVectors?: VectorFields): unknown {
  if (vector && (c.reading || value instanceof Float64Array))
    return visitPacked(vector, c, value as Float64Array | undefined, path);
  if (s.kind === 'ref') {
    if (c.recursion >= 64) fail(path, 'recursive sample exceeds 64 levels');
    c.recursion++;
    try { return visit(references.get(s)!, c, value, path); }
    finally { c.recursion--; }
  }
  if (s.kind === 'bitmask') {
    const kind = s.bitBound <= 8 ? 'uint8' : s.bitBound <= 16 ? 'uint16' : s.bitBound <= 32 ? 'uint32' : 'uint64';
    const bits = visit({ kind }, c, value, path) as number | bigint;
    if (BigInt(bits) & ~masks.get(s)!) fail(path, 'undeclared bitmask position');
    return bits;
  }
  if (s.kind === 'union') return union(s, c, value, path);
  if (s.kind === 'enum') {
    const kind = s.bitBound <= 8 ? 'uint8' : s.bitBound <= 16 ? 'uint16' : 'uint32';
    const mask = kind === 'uint8' ? 255 : kind === 'uint16' ? 65535 : 0xffffffff;
    const image = (n: number) => (n & mask) >>> 0;
    const literals = Object.values(s.literals);
    if (!c.reading && !literals.includes(value as number)) fail(path, 'invalid enum value');
    const raw = visit({ kind }, c, c.reading ? undefined : image(value as number), path);
    return literals.find(n => image(n) === raw) ?? fail(path, 'invalid enum value');
  }
  if (!rootVectors && c.version === 2 && (s.kind === 'struct' || s.kind === 'array')) {
    const layout = fixedLayout(s);
    if (layout) {
      const start = c.reserve(layout.size, layout.alignment);
      if (c.reading) return layout.read(c.view, start, c.little);
      try { layout.write(c.view, start, c.little, value, c.fixed); }
      catch (error) {
        if (error instanceof LayoutValueError) fail(path + error.path, error.message);
        throw error;
      }
      return value;
    }
  }
  if (s.kind === 'struct') return structure(s, c, value, path, rootVectors);
  if (s.kind === 'wchar') {
    const unit = visit({ kind: 'uint16' }, c, value, path) as number;
    if (unit >= 0xd800 && unit <= 0xdfff) fail(path, 'invalid wchar surrogate');
    return unit;
  }
  if (s.kind === 'wstring') {
    // WSTRING carries a byte count and UTF-16 code units without a terminator.
    if (c.reading) {
      const n = c.u32();
      if (n % 2 || (s.bound !== undefined && n / 2 > s.bound)) fail(path, 'invalid wstring length');
      const start = c.reserve(n);
      const text = (c.little ? utf16le : utf16be).decode(c.data.subarray(start, start + n));
      if (text.includes('\0')) fail(path, 'embedded NUL');
      return text;
    }
    if (typeof value !== 'string' || value.includes('\0') || /[\uD800-\uDFFF]/u.test(value))
      fail(path, 'expected valid Unicode wstring without NUL');
    if (s.bound !== undefined && value.length > s.bound) fail(path, 'wstring bound exceeded');
    const size = value.length * 2;
    c.u32(size);
    const start = c.reserve(size);
    c.data.write(value, start, size, 'utf16le');
    if (!c.little) c.data.subarray(start, start + size).swap16();
    return value;
  }
  if (s.kind === 'string') {
    if (c.reading) {
      const n = c.u32();
      if (n === 0 || (s.bound !== undefined && n - 1 > s.bound)) fail(path, 'invalid string length');
      const p = c.reserve(n);
      if (c.data[p + n - 1] !== 0) fail(path, 'string is not terminated');
      const bytes = c.data.subarray(p, p + n - 1);
      if (bytes.includes(0)) fail(path, 'embedded NUL');
      return decoder.decode(bytes);
    }
    if (typeof value !== 'string' || value.includes('\0')) fail(path, 'expected string without NUL');
    // In Unicode mode a matched surrogate is necessarily unpaired.
    if (/[\uD800-\uDFFF]/u.test(value)) fail(path, 'invalid Unicode');
    const size = Buffer.byteLength(value, 'utf8');
    if (s.bound !== undefined && size > s.bound) fail(path, 'string bound exceeded');
    c.u32(size + 1);
    const start = c.reserve(size + 1);
    c.data.write(value, start, size, 'utf8');
    c.data[start + size] = 0;
    return value;
  }
  if (s.kind === 'sequence' || s.kind === 'array') {
    const collection = () => {
      // A multidimensional array has one wire header for the whole matrix.
      if (s.kind === 'array' && s.dimensions) {
        const dims = s.dimensions;
        if (unbacked(c, s.length)) fail(path, 'invalid collection length');
        const row = (i: number, input: unknown, name: string): unknown => {
          if (i === dims.length) return visit(s.element, c, input, name);
          const n = dims[i]!;
          const bytes = i === dims.length - 1 && s.element.kind === 'uint8' && s.element.octet;
          if (bytes && c.reading) return c.readOctets(n);
          if (!c.reading && ((!Array.isArray(input) && !(bytes && input instanceof Uint8Array)) || input.length !== n))
            fail(name, 'invalid array dimension');
          const result = c.reading ? emptyArray(n) : undefined;
          for (let j = 0; j < n; ++j) {
            const item = row(i + 1, c.reading ? undefined : (input as unknown[])[j], name + '[' + j + ']');
            if (result) result[j] = item;
          }
          return result;
        };
        return row(0, value, path);
      }
      const octets = s.element.kind === 'uint8' && s.element.octet;
      if (!c.reading && !Array.isArray(value) && !(octets && value instanceof Uint8Array)) fail(path, 'expected array');
      const n = c.reading ? (s.kind === 'sequence' ? c.u32() : s.length) : (value as unknown[]).length;
      if (unbacked(c, n) || (s.kind === 'sequence' && s.bound !== undefined && n > s.bound) ||
          (s.kind === 'array' && n !== s.length)) fail(path, 'invalid collection length');
      if (!c.reading && s.kind === 'sequence') c.u32(n);
      if (octets) {
        if (c.reading) return c.readOctets(n);
        const start = c.reserve(n);
        if (value instanceof Uint8Array) {
          c.data.set(value, start);
          return value;
        }
        for (let i = 0; i < n; i++) {
          const byte = (value as number[])[i]!;
          if (!Number.isInteger(byte) || byte < 0 || byte > 255) fail(`${path}[${i}]`, 'integer out of range');
          c.data[start + i] = byte;
        }
        return value;
      }
      const layout = c.version === 2 ? fixedLayout(s.element) : undefined;
      if (layout && n) {
        const start = c.reserve(fixedSpan(layout, n), layout.alignment);
        if (c.reading) return readFixed(layout, n, c.view, start, c.little);
        try { writeFixed(layout, n, c.view, start, c.little, value as unknown[], c.fixed); }
        catch (error) {
          if (error instanceof LayoutValueError) fail(path + error.path, error.message);
          throw error;
        }
        return value;
      }
      const out = c.reading ? emptyArray(n) : undefined;
      for (let i = 0; i < n; i++) {
        const item = visit(s.element, c, c.reading ? undefined : (value as unknown[])[i], `${path}[${i}]`);
        if (out) out[i] = item;
      }
      return out;
    };
    return c.version === 2 && !widths[s.element.kind] ? delimited(c, collection) : collection();
  }
  const width = widths[s.kind]!;
  const p = c.reserve(width, width);
  const view = c.view;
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
function representations(schema: Schema, parents: Schema[] = [], bounded = true): DataRepresentation[] {
  const depth = parents.length;
  if (depth > 128) throw new TypeError('Schema nesting exceeds 128 levels');
  let allowed: DataRepresentation[] = ['xcdr1', 'xcdr2'];
  if (schema.kind === 'ref') {
    let indirect = false;
    for (let i = depth - 1; i >= 0; i--) {
      const parent = parents[i]!;
      const child = parents[i + 1] ?? schema;
      if (parent.kind === 'sequence' || (parent.kind === 'struct' &&
          parent.fields.some(f => f.optional && f.type === child))) indirect = true;
      if ((parent.kind === 'struct' || parent.kind === 'union') && parent.typeName === schema.typeName) {
        if (!indirect) throw new TypeError('Recursive members require a sequence or optional member');
        references.set(schema, parent);
        return parent.extensibility === 'appendable' && !bounded ? ['xcdr2'] : allowed;
      }
    }
    throw new TypeError('Unknown recursive type ' + schema.typeName);
  }
  if (schema.kind === 'bitmask') {
    if (!Number.isInteger(schema.bitBound) || schema.bitBound < 1 || schema.bitBound > 64)
      throw new TypeError('Invalid bitmask bound');
    let mask = 0n;
    for (const pos of Object.values(schema.positions)) {
      if (!Number.isInteger(pos) || pos < 0 || pos >= schema.bitBound || (mask & (1n << BigInt(pos))))
        throw new TypeError('Invalid bitmask position');
      mask |= 1n << BigInt(pos);
    }
    masks.set(schema, mask);
  }
  parents.push(schema);
  // Plain XCDR1 has no DHEADER. Only a top-level sample or optional
  // parameter gives an appendable value its own reliable end position.
  if ((schema.kind === 'union' || schema.kind === 'struct') && schema.extensibility === 'appendable' && !bounded)
    allowed = ['xcdr2'];
  if (schema.kind === 'union') {
    allowed = allowed.filter(r => schema.representations.includes(r));
    const ids = new Set<number>(), labels = new Set<unknown>();
    let fallback = false;
    for (const branch of schema.cases) {
      if (ids.has(branch.id) || branch.id <= 0 || branch.id > 0x0fffffff || (branch.default && fallback))
        throw new TypeError('Invalid union member ID or default');
      ids.add(branch.id);
      fallback ||= branch.default;
      for (const label of branch.labels) {
        if (labels.has(label)) throw new TypeError('Duplicate union label');
        labels.add(label);
      }
      const child = representations(branch.type, parents, false);
      allowed = allowed.filter(r => child.includes(r));
    }
  } else if (schema.kind === 'struct') {
    const ext = schema.extensibility ?? 'final';
    if (!['final', 'appendable', 'mutable'].includes(ext)) throw new TypeError('Invalid extensibility');
    if (schema.representations) allowed = allowed.filter(r => schema.representations!.includes(r));
    const ids = new Set<number>(), names = new Set<string>();
    for (const [index, field] of schema.fields.entries()) {
      const id = field.id ?? index;
      if (!Number.isInteger(id) || id < 0 || id > 0x0fffffff || ids.has(id) || names.has(field.name))
        throw new TypeError('Invalid or duplicate struct member ID/name');
      if (field.optional && field.key) throw new TypeError('Key fields cannot be optional');
      ids.add(id); names.add(field.name);
      const child = representations(field.type, parents, !!field.optional); allowed = allowed.filter(r => child.includes(r));
    }
  } else if (schema.kind === 'array' || schema.kind === 'sequence') {
    if (schema.kind === 'array' && schema.dimensions) {
      const dims = schema.dimensions;
      if (dims.length < 2 || dims.length + depth >= 128 || dims.some(n => !Number.isInteger(n) || n < 1) ||
          dims.reduce((a, b) => a * b, 1) !== schema.length || schema.length > 0xffffffff)
        throw new TypeError('Invalid array dimensions');
    }
    allowed = representations(schema.element, parents, false);
  }
  parents.pop();
  if (!allowed.length) throw new TypeError('Type has no supported common data representation');
  return allowed;
}
function prefersXcdr2(s: Schema): boolean {
  if (s.kind === 'struct') return (s.extensibility ?? 'final') !== 'final' || s.fields.some(f => prefersXcdr2(f.type));
  if (s.kind === 'union') return s.extensibility !== 'final' || s.cases.some(f => prefersXcdr2(f.type));
  return (s.kind === 'array' || s.kind === 'sequence') && prefersXcdr2(s.element);
}
function encoding(schema: Schema, representation: DataRepresentation): number {
  if (representation === 'xcdr1') return (schema.kind === 'struct' || schema.kind === 'union') && schema.extensibility === 'mutable' ? 2 : 0;
  return (schema.kind === 'struct' || schema.kind === 'union') && schema.extensibility === 'appendable' ? 8 :
    (schema.kind === 'struct' || schema.kind === 'union') && schema.extensibility === 'mutable' ? 10 : 6;
}
export function createTypeSupport<T>(typeName: string, schema: Schema, metadata?: XTypesMetadata): TypeSupport<T>;
export function createTypeSupport<T>(typeName: string, fingerprint: string, schema: Schema): TypeSupport<T>;
export function createTypeSupport<T>(typeName: string, identity: string | Schema, third?: Schema | XTypesMetadata): TypeSupport<T> {
  const schema = structuredClone(typeof identity === 'string' ? third as Schema : identity);
  const metadata = typeof identity !== 'string' && third && 'typeInformation' in third ? Object.freeze({ ...third }) : undefined;
  if (metadata && ![metadata.typeInformation, metadata.typeMapping].every(hex =>
    typeof hex === 'string' && hex.length > 0 && hex.length % 2 === 0 && !/[^0-9a-f]/i.test(hex)))
    throw new TypeError('Invalid XTypes metadata');
  return makeSupport(typeName, schema, metadata, typeof identity === 'string' ? identity : undefined);
}

function makeSupport<T>(typeName: string, schema: Schema, metadata?: XTypesMetadata, identity?: string,
                        vectors?: VectorFields): TypeSupport<T> {
  const allowed = Object.freeze(representations(schema).filter(r => !vectors || r === 'xcdr2'));
  if (!allowed.length) throw new TypeError('Typed vectors require XCDR2 support');
  const defaultRepresentation = allowed.includes('xcdr2') && prefersXcdr2(schema) ? 'xcdr2' : allowed[0]!;
  const extensibility = schema.kind === 'struct' || schema.kind === 'union' ? schema.extensibility ?? 'final' : 'final';
  const fingerprint = identity ??
    createHash('sha256').update(JSON.stringify([typeName, schema])).digest('hex');
  const keyed = schema.kind === 'union' ? !!schema.key : schema.kind === 'struct' && schema.fields.some(field => field.key);
  // Reuse a bounded size hint, never a buffer retained by the application.
  let capacity = 256;
  function encode(value: T, options: SerializationOptions, target?: Buffer): Stream {
    const representation = options.representation ?? defaultRepresentation;
    if (!allowed.includes(representation)) throw new TypeError(`Unsupported representation ${representation} for ${typeName}`);
    if (options.endianness !== undefined && !['little', 'big'].includes(options.endianness)) throw new TypeError('Invalid endianness');
    const little = options.endianness !== 'big';
    let vectorInputs: Map<string, unknown> | undefined;
    if (vectors && target && value && typeof value === 'object') {
      vectorInputs = new Map();
      for (const name of vectors.keys()) {
        const input = (value as Record<string, unknown>)[name];
        if (input instanceof Float64Array && input.buffer === target.buffer)
          throw new TypeError('Typed vectors and the CDR destination require separate storage');
        vectorInputs.set(name, input);
      }
    }
    const stream = new Stream(target ?? Buffer.alloc(capacity), false, representation === 'xcdr1' ? 1 : 2,
      little, !!target, undefined, undefined, vectorInputs);
    if (target) target.fill(0, 0, 4);
    stream.data[1] = encoding(schema, representation) + (little ? 1 : 0);
    visit(schema, stream, value, typeName, undefined, vectors);
    return stream;
  }
  return Object.freeze({ typeName, fingerprint, keyed, ...(metadata && { xtypes: metadata }),
    getKeyedSchema: () => keyed ? structuredClone(schema) : undefined,
    withTypedVectors<F extends Extract<keyof T, string>>(...fields: F[]) {
      if (schema.kind !== 'struct' || !fields.length) throw new TypeError('Select at least one typed vector struct field');
      const selected = new Map(vectors);
      for (const name of fields) {
        const entry = schema.fields.find(field => field.name === name);
        const collection = entry?.type;
        if (!collection || (collection.kind !== 'array' && collection.kind !== 'sequence') ||
            (collection.element.kind === 'uint8' && collection.element.octet))
          fail(name, 'expected a numeric vector collection');
        const layout = packedLayout(collection.element);
        if (!layout) fail(name, 'collection elements require a fixed numeric XCDR2 layout');
        selected.set(name, { name, schema: collection, layout });
      }
      return makeSupport<TypedVectorSample<T, F>>(typeName, schema, metadata, fingerprint, selected);
    },
    // Use a full sample with default payload for the native DDS key operations.
    // Cyclone extracts the key and handles representation-specific key ordering.
    serializeInstance(value: Partial<T>, representation: DataRepresentation): Buffer {
      if (schema.kind === 'union' && schema.key) {
        const discriminator = (value as { discriminator?: unknown }).discriminator;
        const branch = activeCase(schema, discriminator);
        return this.serialize({ discriminator, value: branch && defaults(branch.type) } as T, { representation });
      }
      if (!keyed || schema.kind !== 'struct') throw new TypeError('Expected a keyed topic');
      const sample = {};
      for (const field of schema.fields) {
        if (field.optional) continue;
        set(sample, field.name, field.key ? (value as Record<string, unknown>)[field.name] : defaults(field.type));
      }
      return this.serialize(sample as T, { representation });
    }, representations: allowed, defaultRepresentation, extensibility,
    serialize(value: T, options: SerializationOptions = {}): Buffer {
      const stream = encode(value, options);
      capacity = Math.min(65536, Math.max(256, stream.offset));
      return stream.data.subarray(0, stream.offset);
    },
    serializeInto(value: T, destination: Uint8Array, options: SerializationOptions = {}): number {
      if (!(destination instanceof Uint8Array) || destination.byteLength < 4)
        throw new RangeError('CDR destination too small');
      const target = Buffer.isBuffer(destination) ? destination :
        Buffer.from(destination.buffer, destination.byteOffset, destination.byteLength);
      return encode(value, options, target).offset;
    },
    deserialize(data: Uint8Array, options?: DeserializationOptions): T {
      if (options?.octets !== undefined && options.octets !== 'array' && options.octets !== 'copy' && options.octets !== 'view')
        throw new TypeError('Invalid octet decoding mode');
      if (data.byteLength < 4 || data.byteLength > MAX_SIZE || data[0] !== 0)
        throw new TypeError('Invalid CDR encapsulation');
      const identifier = data[1]!, format = identifier & ~1;
      const representation = format === 0 || format === 2 ? 'xcdr1' : 'xcdr2';
      if (!allowed.includes(representation) || format !== encoding(schema, representation)) throw new TypeError('Unexpected CDR encoding for type');
      if (data[2] !== 0 || (data[3]! & ~3) !== 0) throw new TypeError('Unsupported CDR encapsulation options');
      // Only borrow the input during this synchronous call. Decoded values own their data.
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const buffers = options?.vectorBuffers;
      if (buffers) {
        const used: Float64Array[] = [];
        for (const [name, buffer] of Object.entries(buffers)) {
          if (!vectors?.has(name) || !(buffer instanceof Float64Array)) fail(name, 'invalid typed vector receive buffer');
          if (used.some(other => other.buffer === buffer.buffer &&
              other.byteOffset < buffer.byteOffset + buffer.byteLength &&
              buffer.byteOffset < other.byteOffset + other.byteLength))
            fail(name, 'typed vector receive buffers overlap');
          used.push(buffer);
        }
      }
      const stream = new Stream(bytes, true, representation === 'xcdr1' ? 1 : 2, (identifier & 1) === 1,
        false, options?.octets, buffers);
      // RTPS encapsulation options can explicitly identify trailing padding.
      stream.limit -= data[3]! & 3;
      if (stream.limit < 4) throw new TypeError('Invalid CDR encapsulation padding');
      const result = visit(schema, stream, undefined, typeName, undefined, vectors) as T;
      if (stream.limit - stream.offset > 3) throw new TypeError('Unexpected trailing CDR data');
      return result;
    }
  });
}
