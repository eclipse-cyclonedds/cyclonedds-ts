import test from 'node:test';
import assert from 'node:assert/strict';
import { createTypeSupport } from '../dist/index.js';
const struct = fields => ({ kind: 'struct', fields: Object.entries(fields).map(([name, type]) => ({ name, type })) });
const type = schema => createTypeSupport('Test', '0'.repeat(64), schema);
test('XCDR1 golden bytes: encapsulation, payload alignment, and string terminator', () => {
  const support = type(struct({ a: { kind: 'uint8' }, b: { kind: 'uint32' }, c: { kind: 'string' } }));
  const value = { a: 7, b: 0x12345678, c: 'Hi' };
  const bytes = support.serialize(value);
  assert.equal(bytes.toString('hex'), '00010000070000007856341203000000486900');
  assert.deepEqual(support.deserialize(bytes), value);
});
test('big endian peer data and 64-bit alignment relative to encapsulation', () => {
  const support = type(struct({ a: { kind: 'uint8' }, b: { kind: 'uint64' } }));
  const bytes = Buffer.from('0000000001000000000000000123456789abcdef', 'hex');
  assert.deepEqual(support.deserialize(bytes), { a: 1, b: 0x0123456789abcdefn });
  assert.equal(support.serialize({ a: 1, b: 0xffffffffffffffffn }).length, 20);
});
test('nested structs, bounded sequences, fixed arrays, Unicode, and growth', () => {
  const support = type(struct({ items: { kind: 'sequence', bound: 2, element: struct({ s: { kind: 'string' }, n: { kind: 'int64' } }) },
    fixed: { kind: 'array', length: 3, element: { kind: 'int16' } } }));
  const value = { items: [{ s: 'ä😀'.repeat(200), n: -(2n ** 63n) }], fixed: [-32768, 0, 32767] };
  assert.deepEqual(support.deserialize(support.serialize(value)), value);
});
test('all numeric and boolean primitives round trip', () => {
  const values = { boolean: true, int8: -128, uint8: 255, int16: -32768, uint16: 65535,
    int32: -2147483648, uint32: 4294967295, int64: -(1n << 63n), uint64: (1n << 64n) - 1n, float32: 1.25, float64: Math.PI };
  const support = type(struct(Object.fromEntries(Object.keys(values).map(kind => [kind, { kind }]))));
  assert.deepEqual(support.deserialize(support.serialize(values)), values);
});
test('invalid values cannot be silently truncated or coerced', () => {
  for (const [kind, value] of [['uint8', 256], ['int16', 1.5], ['uint64', 1], ['int64', 1n << 63n],
    ['boolean', 1], ['float32', 1e100], ['float64', NaN]]) {
    assert.throws(() => type({ kind }).serialize(value));
  }
  const support = type({ kind: 'string', bound: 2 });
  for (const s of ['abc', 'a\0', '\ud800']) assert.throws(() => support.serialize(s));
  assert.throws(() => type({ kind: 'array', length: 2, element: { kind: 'int32' } }).serialize([1]));
});
test('truncated, invalid encapsulation and oversized collections are rejected', () => {
  const support = type(struct({ s: { kind: 'string' } }));
  const bytes = support.serialize({ s: 'hello' });
  for (let n = 0; n < bytes.length; n++) assert.throws(() => support.deserialize(bytes.subarray(0, n)));
  assert.throws(() => support.deserialize(Buffer.from('00070000', 'hex')));
  assert.throws(() => type({ kind: 'sequence', element: { kind: 'uint8' } }).deserialize(Buffer.from('00010000ffffffff', 'hex')));
  assert.throws(() => type({ kind: 'boolean' }).deserialize(Buffer.from('0001000002', 'hex')));
});
test('schema mutation cannot change an existing type support', () => {
  const schema = struct({ n: { kind: 'int32' } });
  const support = type(schema);
  schema.fields[0].type.kind = 'string';
  assert.deepEqual(support.deserialize(support.serialize({ n: 42 })), { n: 42 });
});
test('IDL member names cannot mutate decoded object prototypes', () => {
  const support = type(struct({ ['__proto__']: { kind: 'int32' }, constructor: { kind: 'string' } }));
  const value = JSON.parse('{"__proto__":42,"constructor":"data"}');
  const decoded = support.deserialize(support.serialize(value));
  assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
  assert.equal(Object.hasOwn(decoded, '__proto__'), true);
  assert.deepEqual(decoded, value);
});

test('octet fast path preserves byte order, bounds, offsets and buffer ownership', () => {
  for (const kind of ['sequence', 'array']) {
    const support = type(struct({ bytes: { kind, length: 3, bound: 3, element: { kind: 'uint8', octet: true } } }));
    for (const representation of ['xcdr1', 'xcdr2']) for (const endianness of ['little', 'big']) {
      const expected = { bytes: [0, 128, 255] };
      const input = new Uint8Array([99, 0, 128, 255, 66]).subarray(1, 4);
      const encoded = support.serialize({ bytes: input }, { representation, endianness });
      input.fill(1);
      assert.deepEqual(encoded, support.serialize(expected, { representation, endianness }));
      assert.deepEqual(encoded, support.serialize({ bytes: Buffer.from(expected.bytes) }, { representation, endianness }));
      const backing = new Uint8Array(encoded.length + 10);
      backing.set(encoded, 5);
      const result = support.deserialize(backing.subarray(5, 5 + encoded.length));
      backing.fill(7);
      assert.deepEqual(result, expected);
      assert.throws(() => support.deserialize(encoded.subarray(0, -1)));
    }
    for (const bytes of [[0, 256, 1], [1, -1, 2], [1, , 2], [0, 1.2, 2], Buffer.alloc(4), new Uint16Array(3)])
      assert.throws(() => support.serialize({ bytes }));
  }
});

test('numeric views follow buffer growth and strings preserve valid Unicode', () => {
  const support = type(struct({ n: { kind: 'float64' }, text: { kind: 'string' }, last: { kind: 'uint64' } }));
  for (const text of ['\ufeffok', '𐀀'.repeat(4096), '', 'small']) {
    const sample = { n: 1.5, text, last: 0x123456789abcn };
    assert.deepEqual(support.deserialize(support.serialize(sample)), sample);
  }
  for (const text of ['a\ud800x', '\udfff', '\ud800\ud800']) assert.throws(() => type({ kind: 'string' }).serialize(text));
});

test('serializeInto reuses offset shared memory, clears alignment gaps and bounds writes', () => {
  const support = type(struct({ tag: { kind: 'uint8' }, id: { kind: 'uint64' },
    bytes: { kind: 'sequence', element: { kind: 'uint8', octet: true } } }));
  const value = { tag: 1, id: 8n, bytes: [0, 127, 255] };
  for (const representation of support.representations) for (const endianness of ['little', 'big']) {
    const options = { representation, endianness };
    const expected = support.serialize(value, options);
    const storage = new Uint8Array(new SharedArrayBuffer(expected.length + 8)).fill(0xcc);
    const destination = storage.subarray(3, -2);
    const count = support.serializeInto(value, destination, options);
    assert.equal(count, expected.length);
    assert.deepEqual(Buffer.from(destination.subarray(0, count)), expected);
    assert.equal(storage[2], 0xcc);
    assert.equal(storage[3 + count], 0xcc);
    const data = destination.subarray(0, count);
    const view = support.deserialize(data, { octets: 'view' });
    const copy = support.deserialize(data);
    assert.equal(view.bytes.buffer, storage.buffer);
    data[count - 1] = 9;
    assert.equal(view.bytes[2], 9);
    assert.deepEqual(copy, value);
    assert.throws(() => support.serializeInto(value, data.subarray(0, -1), options), /too small/);
    assert.throws(() => support.deserialize(data, { octets: 'invalid' }), /octet/);
  }
});

test('fixed numeric vectors retain XCDR2 alignment, strides and validation', () => {
  const vector = struct({ xyz: { kind: 'array', length: 2, element: { kind: 'float64' } },
    tag: { kind: 'uint8' } });
  const support = type(struct({ lead: { kind: 'uint8' }, vectors: { kind: 'sequence', element: vector },
    tail: { kind: 'uint16' } }));
  const value = { lead: 9, vectors: [{ xyz: [1, -2.5], tag: 7 }, { xyz: [3, 4], tag: 8 }], tail: 0x1234 };
  const expected = {
    little: '00070000090000002900000002000000000000000000f03f00000000000004c0070000000000000000000840000000000000104008003412',
    big: '000600000900000000000029000000023ff0000000000000c004000000000000070000004008000000000000401000000000000008001234'
  };
  for (const endianness of ['little', 'big']) {
    const options = { representation: 'xcdr2', endianness };
    const encoded = support.serialize(value, options);
    assert.equal(encoded.toString('hex'), expected[endianness]);
    const target = Buffer.alloc(encoded.length + 2, 0xff).subarray(1);
    const length = support.serializeInto(value, target, options);
    assert.deepEqual(target.subarray(0, length), encoded);
    assert.deepEqual(support.deserialize(target.subarray(0, length)), value);
    assert.throws(() => support.deserialize(encoded.subarray(0, encoded.length - 4)));
    assert.throws(() => support.serialize({ ...value, vectors: [{ xyz: [1, 2], tag: 256 }] }, options),
      /vectors\[0\]\.tag: integer out of range/);
  }
  assert.deepEqual(support.deserialize(support.serialize({ ...value, vectors: [] }, { representation: 'xcdr2' })),
    { ...value, vectors: [] });
});

test('octet modes preserve arrays and distinguish owned and borrowed storage', () => {
  const octet = { kind: 'uint8', octet: true };
  const support = type(struct({
    bytes: { kind: 'sequence', element: octet },
    matrix: { kind: 'array', dimensions: [2, 3], length: 6, element: octet }
  }));
  const original = { bytes: [9, 8, 7, 6, 5], matrix: [[1, 2, 3], [4, 5, 6]] };
  for (const representation of ['xcdr1', 'xcdr2']) {
    const wire = support.serialize(original, { representation });
    assert.deepEqual(support.deserialize(wire), original);
    const copied = support.deserialize(wire, { octets: 'copy' });
    const viewed = support.deserialize(wire, { octets: 'view' });
    assert.ok(copied.bytes instanceof Uint8Array);
    assert.ok(copied.matrix[0] instanceof Uint8Array);
    viewed.matrix[0][0] = 100;
    wire.fill(0);
    assert.deepEqual([...copied.bytes], original.bytes);
    assert.deepEqual(copied.matrix.map(row => [...row]), original.matrix);
    assert.equal(viewed.matrix[0][0], 0);
  }
});

test('typed vectors preserve mixed-width XCDR2 bytes and reuse caller-owned output', () => {
  const vector = struct({ xyz: { kind: 'array', element: { kind: 'float64' }, length: 3 },
    quality: { kind: 'float32' }, category: { kind: 'uint8', octet: true } });
  const vectors = { kind: 'sequence', element: vector, bound: 2 };
  const schema = struct({ lead: { kind: 'uint8' }, vectors, tail: { kind: 'uint32' } });
  const ordinary = type(schema);
  const packed = ordinary.withTypedVectors('vectors');
  const data = { lead: 9, vectors: [{ xyz: [1, -2, 3], quality: 0.75, category: 42 },
    { xyz: [4, 5, 6], quality: 1.25, category: 0 }], tail: 0x1234 };
  const flat = Float64Array.of(1, -2, 3, 0.75, 42, 4, 5, 6, 1.25, 0);
  assert.deepEqual(packed.representations, ['xcdr2']);
  assert.equal(packed.fingerprint, ordinary.fingerprint);
  for (const endianness of ['little', 'big']) {
    const options = { representation: 'xcdr2', endianness };
    const wire = ordinary.serialize(data, options);
    const scratch = Buffer.alloc(wire.length + 2, 0xff).subarray(1);
    const packedData = { ...data, vectors: flat };
    assert.deepEqual(packed.serialize(packedData, options), wire);
    assert.deepEqual(ordinary.deserialize(wire), data);
    assert.equal(packed.serializeInto(packedData, scratch, options), wire.length);
    assert.deepEqual(scratch.subarray(0, wire.length), wire);
    const oversized = new Float64Array(14);
    oversized.fill(99);
    const decoded = packed.deserialize(wire, { vectorBuffers: { vectors: oversized } });
    assert.equal(decoded.vectors.buffer, oversized.buffer);
    assert.deepEqual(decoded.vectors, flat);
    assert.deepEqual([...oversized.subarray(10)], [99, 99, 99, 99]);
    const tiny = new Float64Array(3);
    const fallback = packed.deserialize(wire, { vectorBuffers: { vectors: tiny } });
    assert.notEqual(fallback.vectors.buffer, tiny.buffer);
    assert.deepEqual(fallback.vectors, flat);
    assert.throws(() => packed.deserialize(wire.subarray(0, wire.length - 6)));
  }
  assert.throws(() => packed.serialize({ ...data, vectors: Float64Array.of(1, 2) }), /invalid typed vector length/);
  assert.throws(() => packed.serialize({ ...data, vectors: new Float64Array(15) }), /invalid typed vector length/);
  assert.throws(() => packed.serialize({ ...data, vectors: Float64Array.of(1, 2, 3, 4, 256) }), /integer out of range/);
  assert.throws(() => packed.serialize({ ...data, vectors: Float64Array.of(NaN, 2, 3, 4, 0) }), /finite/);
  const overlap = new ArrayBuffer(512);
  assert.throws(() => packed.serializeInto({ ...data, vectors: new Float64Array(overlap, 0, 5) },
    new Uint8Array(overlap)), /separate storage/);
  assert.throws(() => packed.deserialize(ordinary.serialize(data, { representation: 'xcdr1' })), /Unexpected CDR encoding/);
  assert.throws(() => ordinary.withTypedVectors('tail'), /numeric vector collection/);
});

test('typed fixed arrays work in mutable member headers and default missing fields', () => {
  const vectors = { kind: 'array', element: { kind: 'float32' }, dimensions: [2, 2], length: 4 };
  const ordinary = type({ kind: 'struct', extensibility: 'mutable', fields: [{ name: 'axes', id: 8, type: vectors }] });
  const packed = ordinary.withTypedVectors('axes');
  const flat = Float64Array.of(1.25, 2.5, 3.75, 4);
  const data = packed.serialize({ axes: flat });
  assert.deepEqual(data, ordinary.serialize({ axes: [[1.25, 2.5], [3.75, 4]] }));
  const reused = new Float64Array(4);
  assert.equal(packed.deserialize(data, { vectorBuffers: { axes: reused } }).axes, reused);
  assert.deepEqual(reused, flat);

  const old = type({ kind: 'struct', extensibility: 'mutable', fields: [{ name: 'other', id: 9, type: { kind: 'uint8' } }] });
  assert.deepEqual(packed.deserialize(old.serialize({ other: 2 })).axes, new Float64Array(4));
});

test('samples and collections are not capped below the transport maximum', () => {
  const octets = type(struct({ data: { kind: 'sequence', element: { kind: 'uint8', octet: true } } }));
  const data = Buffer.alloc(40 * 1024 * 1024, 7);
  for (const representation of ['xcdr1', 'xcdr2']) {
    const bytes = octets.serialize({ data }, { representation });
    assert.equal(data.compare(octets.deserialize(bytes, { octets: 'view' }).data), 0);
    // Exceeds the length up to which V8 preallocates fast array storage.
    const list = octets.deserialize(bytes).data;
    assert.equal(list.length, data.length);
    assert.equal(list.at(-1), 7);
  }
  const count = 1_500_000;
  for (const kind of ['sequence', 'array']) for (const representation of ['xcdr1', 'xcdr2']) {
    const support = type(struct({ data: { kind, length: count, element: { kind: 'float64' } } }));
    const value = { data: Array.from({ length: count }, (_, i) => i) };
    const decoded = support.deserialize(support.serialize(value, { representation })).data;
    assert.equal(decoded.length, count);
    assert.ok(decoded.every((n, i) => n === i));
  }
  const vectors = type(struct({ data: { kind: 'sequence', element: { kind: 'float64' } } })).withTypedVectors('data');
  const input = new Float64Array(count).fill(1.5);
  assert.deepEqual(vectors.deserialize(vectors.serialize({ data: input })).data, input);
  const text = type({ kind: 'string' });
  const long = 'x'.repeat(20 * 1024 * 1024);
  assert.ok(text.deserialize(text.serialize(long)) === long);
});

test('huge received counts without matching bytes fail before allocation or iteration', () => {
  const empty = struct({}), hex = '00010000ffffffff';
  for (const element of [{ kind: 'uint8' }, { kind: 'uint8', octet: true }, { kind: 'float64' }, empty])
    assert.throws(() => type({ kind: 'sequence', element }).deserialize(Buffer.from(hex, 'hex')), /invalid collection length/);
  for (const dimensions of [undefined, [65535, 65537]])
    assert.throws(() => type({ kind: 'array', length: 0xffffffff, dimensions, element: empty })
      .deserialize(Buffer.from(hex, 'hex')), /invalid collection length/);
  const vectors = type(struct({ data: { kind: 'sequence', element: { kind: 'float64' } } })).withTypedVectors('data');
  assert.throws(() => vectors.deserialize(Buffer.from('00070000ffffffff', 'hex')), /invalid typed vector length/);
});
