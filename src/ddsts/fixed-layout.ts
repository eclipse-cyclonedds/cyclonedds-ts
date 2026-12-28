import type { Schema } from './serialization.js';

// Not a policy limit: Cyclone DDS cannot carry samples of 2 GiB or more.
// Rounded down so transport padding still fits.
export const MAX_SIZE = 0x7ffffffc;

export interface FixedLayout {
  alignment: number;
  size: number;
  read(view: DataView, offset: number, little: boolean): unknown;
  write(view: DataView, offset: number, little: boolean, value: unknown, clear: boolean): void;
}

export class LayoutValueError extends TypeError {
  path = '';
}

function invalid(message: string): never { throw new LayoutValueError(message); }

function fieldError(error: unknown, field: string): never {
  if (error instanceof LayoutValueError) error.path = field + error.path;
  throw error;
}

export function aligned(offset: number, alignment: number): number {
  return Math.ceil(offset / alignment) * alignment;
}

function zero(view: DataView, start: number, end: number) {
  for (let offset = start; offset < end; offset++) view.setUint8(offset, 0);
}

type ReadScalar = (this: DataView, offset: number, little: boolean) => number;
type WriteScalar = (this: DataView, offset: number, value: number, little: boolean) => void;

function numeric(size: number, read: ReadScalar, write: WriteScalar, validate: (value: number) => void): FixedLayout {
  return {
    alignment: Math.min(size, 4), size,
    read(view, offset, little) { return read.call(view, offset, little); },
    write(view, offset, little, value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) invalid('expected finite number');
      validate(value);
      write.call(view, offset, value, little);
    }
  };
}

function integer(size: number, read: ReadScalar, write: WriteScalar, min: number, max: number): FixedLayout {
  return numeric(size, read, write, value => {
    if (!Number.isInteger(value) || value < min || value > max) invalid('integer out of range');
  });
}

const v = DataView.prototype;
const scalars: Partial<Record<Schema['kind'], FixedLayout>> = {
  int8: integer(1, v.getInt8, v.setInt8, -128, 127),
  uint8: integer(1, v.getUint8, v.setUint8, 0, 255),
  int16: integer(2, v.getInt16, v.setInt16, -32768, 32767),
  uint16: integer(2, v.getUint16, v.setUint16, 0, 65535),
  int32: integer(4, v.getInt32, v.setInt32, -2147483648, 2147483647),
  uint32: integer(4, v.getUint32, v.setUint32, 0, 4294967295),
  float32: numeric(4, v.getFloat32, v.setFloat32, value => {
    if (!Number.isFinite(Math.fround(value))) invalid('float32 overflow');
  }),
  float64: numeric(8, v.getFloat64, v.setFloat64, () => {})
};

export function fixedSpan(layout: FixedLayout, count: number): number {
  return count ? aligned(layout.size, layout.alignment) * (count - 1) + layout.size : 0;
}

/** V8 falls back to slow dictionary storage when a huge length is preallocated. */
export function emptyArray(length: number): unknown[] {
  return length <= 0x1000000 ? new Array<unknown>(length) : [];
}

export function readFixed(layout: FixedLayout, count: number, view: DataView, offset: number, little: boolean): unknown[] {
  const values = emptyArray(count);
  const stride = aligned(layout.size, layout.alignment);
  for (let i = 0; i < count; i++, offset += stride) values[i] = layout.read(view, offset, little);
  return values;
}

export function writeFixed(layout: FixedLayout, count: number, view: DataView, offset: number,
                           little: boolean, values: readonly unknown[], clear: boolean): void {
  const stride = aligned(layout.size, layout.alignment);
  for (let i = 0; i < count; i++, offset += stride) {
    if (clear && i) zero(view, offset - stride + layout.size, offset);
    try { layout.write(view, offset, little, values[i], clear); }
    catch (error) { fieldError(error, '[' + i + ']'); }
  }
}

function arrayReader(layout: FixedLayout, count: number): FixedLayout['read'] {
  const { read, size } = layout;
  const stride = aligned(size, layout.alignment);
  // Short fixed vectors are common. Array literals let V8 create packed
  // arrays directly, and the offsets are invariant across samples.
  if (count === 2) return (view, offset, little) =>
    [read(view, offset, little), read(view, offset + stride, little)];
  if (count === 3) return (view, offset, little) =>
    [read(view, offset, little), read(view, offset + stride, little), read(view, offset + 2 * stride, little)];
  if (count === 4) return (view, offset, little) =>
    [read(view, offset, little), read(view, offset + stride, little),
      read(view, offset + 2 * stride, little), read(view, offset + 3 * stride, little)];
  return (view, offset, little) => readFixed(layout, count, view, offset, little);
}

function array(layout: FixedLayout, count: number, multidimensional: boolean): FixedLayout {
  return {
    alignment: layout.alignment, size: fixedSpan(layout, count),
    read: arrayReader(layout, count),
    write(view, offset, little, value, clear) {
      if (!Array.isArray(value) || value.length !== count)
        invalid(multidimensional ? 'invalid array dimension' : 'invalid collection length');
      writeFixed(layout, count, view, offset, little, value, clear);
    }
  };
}

interface FixedMember { name: string; offset: number; padding: number; layout: FixedLayout }

function structReader(members: readonly FixedMember[]): FixedLayout['read'] {
  // Seed the own properties once, including names such as "__proto__".
  const shape: Record<string, unknown> = Object.fromEntries(members.map(({ name }) => [name, undefined]));
  const [a, b, c] = members;
  if (members.length === 3 && a && b && c) {
    const { name: an, offset: ao, layout: al } = a;
    const { name: bn, offset: bo, layout: bl } = b;
    const { name: cn, offset: co, layout: cl } = c;
    return (view, start, little) => {
      const result = { ...shape };
      result[an] = al.read(view, start + ao, little);
      result[bn] = bl.read(view, start + bo, little);
      result[cn] = cl.read(view, start + co, little);
      return result;
    };
  }
  return (view, start, little) => {
    const result = { ...shape };
    for (const member of members) result[member.name] = member.layout.read(view, start + member.offset, little);
    return result;
  };
}

function structure(schema: Extract<Schema, { kind: 'struct' }>): FixedLayout | undefined {
  if (!schema.fields.length || (schema.extensibility ?? 'final') !== 'final') return;
  const members: FixedMember[] = [];
  let size = 0;
  let alignment = 0;
  for (const field of schema.fields) {
    if (field.optional) return;
    const layout = fixedLayout(field.type);
    if (!layout) return;
    alignment ||= layout.alignment;
    // The first field determines CDR alignment. A later field with greater
    // alignment would make its offset depend on where this struct starts.
    if (layout.alignment > alignment) return;
    const offset = aligned(size, layout.alignment);
    members.push({ name: field.name, offset, padding: offset - size, layout });
    size = offset + layout.size;
  }
  return {
    alignment, size, read: structReader(members),
    write(view, offset, little, value, clear) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('expected object');
      const input = value as Record<string, unknown>;
      for (const member of members) {
        const start = offset + member.offset;
        if (clear && member.padding) zero(view, start - member.padding, start);
        try { member.layout.write(view, start, little, input[member.name], clear); }
        catch (error) { fieldError(error, '.' + member.name); }
      }
    }
  };
}

const layouts = new WeakMap<Schema, FixedLayout | null>();

/** Fixed-width XCDR2 values whose offsets are independent of their enclosing layout. */
export function fixedLayout(schema: Schema): FixedLayout | undefined {
  const cached = layouts.get(schema);
  if (cached !== undefined) return cached ?? undefined;
  let result: FixedLayout | undefined;
  if (schema.kind === 'struct') result = structure(schema);
  else if (schema.kind === 'array') {
    // An array of aggregates adds its own XCDR2 delimiter.
    let element = scalars[schema.element.kind];
    // Preserve the codec's optional zero-copy octet views in every context.
    if (schema.element.kind === 'uint8' && schema.element.octet) element = undefined;
    if (element && Number.isInteger(schema.length) && schema.length > 0) {
      result = element;
      const dimensions = schema.dimensions ?? [schema.length];
      for (let i = dimensions.length - 1; i >= 0; i--) result = array(result, dimensions[i]!, !!schema.dimensions);
    }
  } else result = scalars[schema.kind];
  layouts.set(schema, result ?? null);
  return result;
}

export interface PackedLayout {
  readonly row: FixedLayout;
  readonly columns: number;
  read(view: DataView, start: number, little: boolean, values: Float64Array, rows: number): void;
  write(view: DataView, start: number, little: boolean, values: Float64Array, rows: number): void;
}

/** Flatten fixed numeric declarations into scalar offsets in IDL field order. */
export function packedLayout(schema: Schema): PackedLayout | undefined {
  const row = fixedLayout(schema);
  if (!row) return;
  const lanes: { offset: number; scalar: FixedLayout }[] = [];
  function collect(node: Schema, start: number): void {
    if (node.kind === 'struct') {
      let offset = start;
      for (const field of node.fields) {
        const layout = fixedLayout(field.type)!;
        offset = aligned(offset, layout.alignment);
        collect(field.type, offset);
        offset += layout.size;
      }
    } else if (node.kind === 'array') {
      const scalar = fixedLayout(node.element)!;
      for (let i = 0; i < node.length; i++) collect(node.element, start + i * scalar.size);
    } else lanes.push({ offset: start, scalar: fixedLayout(node)! });
  }
  collect(schema, 0);
  const columns = lanes.length;
  const stride = aligned(row.size, row.alignment);
  return {
    row, columns,
    read(view, start, little, values, rows) {
      // Keep each inner loop on a single scalar reader, even for mixed-width rows.
      for (let column = 0; column < columns; column++) {
        const { scalar, offset } = lanes[column]!;
        let field = start + offset;
        for (let i = 0, index = column; i < rows; i++, field += stride, index += columns)
          values[index] = scalar.read(view, field, little) as number;
      }
    },
    write(view, start, little, values, rows) {
      for (let column = 0; column < columns; column++) {
        const { scalar, offset } = lanes[column]!;
        let field = start + offset;
        for (let i = 0, index = column; i < rows; i++, field += stride, index += columns) {
          try { scalar.write(view, field, little, values[index], false); }
          catch (error) { fieldError(error, '[' + i + '][' + column + ']'); }
        }
      }
    }
  };
}
