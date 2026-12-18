import test from 'node:test';
import assert from 'node:assert/strict';
import { createTypeSupport } from '../dist/index.js';
const type = schema => createTypeSupport('Test', schema);
const field = (name, kind, id, extra = {}) => ({ name, type: { kind }, ...(id === undefined ? {} : { id }), ...extra });
const struct = (fields, extensibility = 'final') => ({ kind: 'struct', extensibility, fields });
const xcdr2 = { representation: 'xcdr2' };
for (const endianness of ['little', 'big']) {
  test(`XCDR2 final golden bytes and four-byte alignment (${endianness})`, () => {
    const t = type(struct([field('tag', 'uint8'), field('serial', 'uint64')]));
    const value = { tag: 1, serial: 0x0123456789abcdefn };
    const bytes = t.serialize(value, { ...xcdr2, endianness });
    assert.equal(bytes.toString('hex'), endianness === 'little' ? '0007000001000000efcdab8967452301' : '00060000010000000123456789abcdef');
    assert.deepEqual(t.deserialize(bytes), value);
    assert.equal(t.serialize(value).length, 20); // Existing XCDR1 behavior stays available.
  });
  test(`appendable DHEADER golden bytes (${endianness})`, () => {
    const t = type(struct([field('n', 'uint32')], 'appendable'));
    const bytes = t.serialize({ n: 42 }, { endianness });
    assert.equal(bytes.toString('hex'), endianness === 'little' ? '00090000040000002a000000' : '00080000000000040000002a');
    assert.deepEqual(t.deserialize(bytes), { n: 42 });
  });
  test(`mutable EMHEADER/NEXTINT golden bytes (${endianness})`, () => {
    const t = type(struct([field('n', 'uint32', 7)], 'mutable'));
    const bytes = t.serialize({ n: 42 }, { endianness });
    assert.equal(bytes.toString('hex'), endianness === 'little' ? '000b00000c00000007000040040000002a000000' : '000a00000000000c40000007000000040000002a');
    assert.deepEqual(t.deserialize(bytes), { n: 42 });
  });
}
test('appendable schemas accept added/removed trailing members, including nested defaults', () => {
  const old = type(struct([field('n', 'uint32')], 'appendable'));
  const newer = type(struct([field('n', 'uint32'), field('text', 'string'), { name: 'child', type: struct([field('n', 'int64')]) }], 'appendable'));
  assert.deepEqual(old.deserialize(newer.serialize({ n: 7, text: 'future', child: { n: 10n } })), { n: 7 });
  assert.deepEqual(newer.deserialize(old.serialize({ n: 7 })), { n: 7, text: '', child: { n: 0n } });
});
test('mutable IDs allow reordered and added members, and default missing members', () => {
  const first = type(struct([field('n', 'uint32', 10), field('text', 'string', 20)], 'mutable'));
  const second = type(struct([field('unknown', 'boolean', 99), field('text', 'string', 20), field('n', 'uint32', 10)], 'mutable'));
  assert.deepEqual(first.deserialize(second.serialize({ unknown: true, text: 'hello', n: 7 })), { n: 7, text: 'hello' });
  assert.deepEqual(second.deserialize(first.serialize({ n: 7, text: 'hello' })), { unknown: false, n: 7, text: 'hello' });
});
test('unknown or missing must_understand members cause rejection', () => {
  const basic = type(struct([field('n', 'uint32', 1)], 'mutable'));
  const strict = type(struct([field('n', 'uint32', 1), field('important', 'boolean', 7, { mustUnderstand: true })], 'mutable'));
  assert.throws(() => basic.deserialize(strict.serialize({ n: 1, important: true })), /unknown must_understand/);
  assert.throws(() => strict.deserialize(basic.serialize({ n: 1 })), /missing must_understand/);
});
test('XCDR2 collections of non-primitive elements have their own delimiters', () => {
  const s = { kind: 'sequence', element: { kind: 'string' } };
  const bytes = type(s).serialize(['A'], xcdr2);
  assert.equal(bytes.toString('hex'), '000700000a00000001000000020000004100');
  assert.deepEqual(type(s).deserialize(bytes), ['A']);
  const nested = type(struct([{ name: 'items', type: { kind: 'sequence', element: { kind: 'array', length: 2, element: struct([field('n', 'int64')], 'appendable') } } }]));
  const value = { items: [[{ n: 1n }, { n: 2n }]] };
  assert.deepEqual(nested.deserialize(nested.serialize(value)), value);
  assert.equal(nested.defaultRepresentation, 'xcdr2');
});
test('all eight mutable length codes decode with both byte orders', () => {
  const cases = [
    [0, 'uint8', 7], [1, 'uint16', 513], [2, 'uint32', 123456], [3, 'uint64', 42n],
    [4, 'uint32', 7], [5, 'string', 'AB'],
    [6, { kind: 'sequence', element: { kind: 'uint32' } }, [1, 2]],
    [7, { kind: 'sequence', element: { kind: 'uint64' } }, [1n, 2n]]
  ];
  for (const little of [true, false]) for (const [lc, kind, value] of cases) {
    const schema = typeof kind === 'string' ? { kind } : kind;
    const payload = type(schema).serialize(value, { ...xcdr2, endianness: little ? 'little' : 'big' }).subarray(4);
    const headerSize = lc === 4 ? 8 : 4;
    const bytes = Buffer.alloc(8 + headerSize + payload.length);
    bytes[1] = little ? 11 : 10;
    const put = (offset, n) => little ? bytes.writeUInt32LE(n >>> 0, offset) : bytes.writeUInt32BE(n >>> 0, offset);
    put(4, bytes.length - 8); put(8, (lc << 28) + 12); if (lc === 4) put(12, payload.length);
    payload.copy(bytes, 8 + headerSize);
    assert.deepEqual(type(struct([{ name: 'value', type: schema, id: 12 }], 'mutable')).deserialize(bytes), { value });
  }
});
test('delimiters and mutable member lengths cannot escape enclosing boundaries', () => {
  for (const ext of ['appendable', 'mutable']) {
    const t = type(struct([field('text', 'string', 3)], ext));
    const bytes = t.serialize({ text: 'sample' });
    for (let n = 0; n < bytes.length; n++) assert.throws(() => t.deserialize(bytes.subarray(0, n)));
    for (const size of [0, 1, 0xffffffff]) {
      const invalid = Buffer.from(bytes); invalid.writeUInt32LE(size, 4); assert.throws(() => t.deserialize(invalid));
    }
    if (ext === 'mutable') {
      for (const size of [0, 1, 0xffffffff]) {
        const invalid = Buffer.from(bytes); invalid.writeUInt32LE(size, 12); assert.throws(() => t.deserialize(invalid));
      }
    }
  }
});
test('duplicate IDs, inconsistent encodings, and unsupported representations fail', () => {
  assert.throws(() => type(struct([field('a', 'uint32', 1), field('b', 'uint32', 1)], 'mutable')), /duplicate/);
  const t = type(struct([field('n', 'uint32', 1)], 'mutable'));
  assert.deepEqual(t.deserialize(t.serialize({ n: 1 }, { representation: 'xcdr1' })), { n: 1 });
  const bytes = t.serialize({ n: 1 }); const duplicate = Buffer.concat([bytes, bytes.subarray(8)]);
  duplicate.writeUInt32LE(duplicate.length - 8, 4); assert.throws(() => t.deserialize(duplicate), /duplicate/);
  for (const id of [0, 1, 6, 7, 8, 9, 255]) { const invalid = Buffer.from(bytes); invalid[1] = id; assert.throws(() => t.deserialize(invalid)); }
  const strict = type({ ...struct([field('n', 'uint32')]), representations: ['xcdr2'] });
  assert.throws(() => strict.deserialize(type(struct([field('n', 'uint32')])).serialize({ n: 1 })), /encoding/);
});
test('empty delimited bodies default fields, while invalid optimized lengths fail safely', () => {
  for (const kind of ['appendable', 'mutable']) {
    const t = type(struct([field('n', 'uint64', 1), field('text', 'string', 2)], kind));
    const bytes = Buffer.from(kind === 'mutable' ? '000b000000000000' : '0009000000000000', 'hex');
    assert.deepEqual(t.deserialize(bytes), { n: 0n, text: '' });
  }
  const t = type(struct([field('n', 'uint32', 1)], 'mutable'));
  for (const lc of [4, 5, 6, 7]) {
    const bytes = Buffer.alloc(16); bytes[1] = 11;
    bytes.writeUInt32LE(8, 4); bytes.writeUInt32LE((lc << 28) + 999, 8); bytes.writeUInt32LE(0xffffffff, 12);
    assert.throws(() => t.deserialize(bytes), /boundary|bounds/);
  }
});
test('nested delimiters, collection limits and encapsulation padding are checked', () => {
  const t = type(struct([{ name: 'items', type: { kind: 'sequence', bound: 2, element: { kind: 'string' } } }], 'appendable'));
  const bytes = t.serialize({ items: ['a'] });
  const nested = Buffer.from(bytes); nested.writeUInt32LE(0xffffffff, 8);
  assert.throws(() => t.deserialize(nested), /boundary/);
  const huge = Buffer.from(bytes); huge.writeUInt32LE(0xffffffff, 12);
  assert.throws(() => t.deserialize(huge), /length/);
  const padded = Buffer.concat([bytes, Buffer.alloc(2)]); padded[3] = 2;
  assert.deepEqual(t.deserialize(padded), { items: ['a'] });
  const invalid = Buffer.from(padded); invalid[3] = 4;
  assert.throws(() => t.deserialize(invalid), /options/);
});

test('UTF-16 wire bytes, bounds, BOM, unpaired surrogates and unaligned views', () => {
  const wide = type({ kind: 'wstring', bound: 3 });
  const unit = type({ kind: 'wchar' });
  for (const representation of ['xcdr1', 'xcdr2']) for (const endianness of ['little', 'big']) {
    const options = { representation, endianness };
    const bytes = wide.serialize('A🌍', options);
    assert.equal(bytes.subarray(4).toString('hex'), endianness === 'little' ? '0600000041003cd80ddf' : '000000060041d83cdf0d');
    for (const value of ['', 'A🌍', '\ufeff東', 'Ω']) {
      const storage = Buffer.alloc(40, 0xff).subarray(1);
      const n = wide.serializeInto(value, storage, options);
      assert.equal(wide.deserialize(storage.subarray(0, n)), value);
    }
    assert.equal(unit.deserialize(unit.serialize(0xffff, options)), 0xffff);
  }
  for (const text of ['AB🌍', 'x\0', '\ud800', '\udfff']) assert.throws(() => wide.serialize(text));
  for (const code of [-1, 0xd800, 0xdfff, 65536]) assert.throws(() => unit.serialize(code));
  assert.throws(() => unit.deserialize(Buffer.from('0001000000d8', 'hex')), /surrogate/);
  for (const hex of ['0100000041', '0200000000d8', '020000000000', '080000000100020003000400'])
    assert.throws(() => wide.deserialize(Buffer.from('00010000' + hex, 'hex')));
});

test('XCDR1 parameter lists handle short IDs, extended IDs, relative alignment and terminators', () => {
  const schema = struct([field('tag', 'uint8', 7), field('number', 'uint64', 70000)], 'mutable');
  const t = type(schema);
  const value = { tag: 5, number: 9n };
  const encoded = t.serialize(value, { representation: 'xcdr1' });
  assert.equal(encoded.toString('hex'), '00030000017f0800070000000400000005000000017f080070110100080000000900000000000000027f0000');
  const small = type(struct([field('tag', 'uint8', 7)], 'mutable'));
  const read = hex => small.deserialize(Buffer.from('00030000' + hex, 'hex'));
  assert.deepEqual(read('0700010005000000027f0000'), { tag: 5 });
  assert.deepEqual(read('09000400112233440700040005000000027f0000'), { tag: 5 });
  assert.throws(() => read('0940040011223344027f0000'), /must_understand/);
  assert.throws(() => read('07000400050000000700040006000000027f0000'), /duplicate/);
  assert.throws(() => read('017f0400'), /extended/);
  assert.throws(() => read('027f0400'), /terminator/);
  assert.throws(() => read('0700040005000000'), /Truncated/);
  assert.throws(() => read('070008000500000000000000027f0000'), /member length/);
  assert.throws(() => read('0700ffff05000000027f0000'), /boundary/);
  assert.deepEqual(small.deserialize(encoded), { tag: 5 });
});

test('XCDR1 appendable evolution needs a bounded sample or optional parameter', () => {
  const first = struct([field('n', 'uint32')], 'appendable');
  const evolved = struct([...first.fields, field('note', 'wstring')], 'appendable');
  const options = { representation: 'xcdr1' };
  const old = type(first), newer = type(evolved);
  assert.equal(old.serialize({ n: 1 }, options).toString('hex'), '0001000001000000');
  assert.deepEqual(old.deserialize(newer.serialize({ n: 1, note: 'Hi' }, options)), { n: 1 });
  assert.deepEqual(newer.deserialize(old.serialize({ n: 1 }, options)), { n: 1, note: '' });
  const wrap = (type, optional) => struct([{ name: 'child', type, optional }, field('tail', 'uint32')]);
  assert.deepEqual(type(wrap(first, false)).representations, ['xcdr2']);
  const bytes = type(wrap(evolved, true)).serialize({ child: { n: 1, note: 'Hello' }, tail: 2 }, options);
  assert.deepEqual(type(wrap(first, true)).deserialize(bytes), { child: { n: 1 }, tail: 2 });
});
