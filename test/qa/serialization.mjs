import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { HelloWorld_MsgType } from '../../examples/helloworld/generated/HelloWorld.mjs';
import { Complete_TextType, Complete_ParametersType, Advanced_DerivedType, Advanced_TreeType, Xcdr_PlainType, Xcdr_AppType, Devices_StatusType, Mapping_PacketType, Mapping_UpdateType }
  from '../../build/xcdr-generated/Xcdr.mjs';

const { values } = parseArgs({ options: {
  seed: { type: 'string', default: '0xc0ffee' },
  iterations: { type: 'string', default: '10000' }
} });
const seed = Number(values.seed), iterations = Number(values.iterations);
assert(Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff, 'Expected nonzero uint32 seed');
assert(Number.isSafeInteger(iterations) && iterations > 0, 'Expected positive iteration count');

// xorshift32 keeps failures reproducible across Node versions.
let state = seed;
function random() {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return state >>> 0;
}
const pick = items => items[random() % items.length];
const length = max => pick([0, 1, max, random() % (max + 1)]);
const list = (max, make) => Array.from({ length: length(max) }, () => make());
const int = () => pick([-2147483648, 2147483647, 0, random() | 0]);
const wide = () => (BigInt(random()) << 32n) | BigInt(random());
const signed = () => BigInt.asIntN(64, wide());
const real = () => pick([-0, Number.MIN_VALUE, Number.MAX_VALUE, int() / 17]);
const flag = () => Boolean(random() & 1);
const string = max => pick(['', 'α🌍', 'x'.repeat(length(max)), 'é'.repeat(length(max / 2))]);
const point = () => ({ tag: random() & 255, serial: signed(), amount: real() });
const mode = () => pick([0, 4, 5]);
const tree = (depth = 0) => ({ id: int(), children: depth < 3 ? list(4, () => tree(depth + 1)) : [] });
const flags = () => pick([0, 1, 512, 513]);
const cases = [
  [Complete_TextType, () => ({ letter: pick([0, 0x3a9, 0x6771, 0xffff]), title: string(12), body: string(128), count: int() })],
  [Complete_ParametersType, () => ({ tag: random() & 255, serial: signed(), ...(flag() && { note: string(16) }) })],
  [Advanced_TreeType, tree],
  [Advanced_DerivedType, () => ({ id: int(), flags: flags(), history: list(4, flags),
    wide: pick([0n, 1n, 1n << 63n, (1n << 63n) | 1n]), grid: [[int(), int(), int()], [int(), int(), int()]] })],
  [Xcdr_PlainType, () => ({ ...point(), numbers: list(8, signed) })],
  [Xcdr_AppType, () => ({ id: int(), text: string(64), point: point(), labels: list(8, () => string(32)),
    points: list(4, point), names: [string(16), string(16)] })],
  [Devices_StatusType, () => ({ serial: pick([0n, 0xffffffffffffffffn, wide()]), online: flag() })],
  [Mapping_PacketType, () => {
    const discriminator = mode();
    const value = discriminator === 0 ? int() : discriminator === 4 ? string(32) : [int(), int()];
    return { selection: { discriminator, value }, modes: list(4, mode), tail: int(),
      ...(flag() && { measurement: real() }), ...(flag() && { comment: string(24) }) };
  }],
  [Mapping_UpdateType, () => {
    const discriminator = pick([-1, 4, 7]);
    return { change: { discriminator, value: discriminator === 7 ? int() : mode() },
      ...(flag() && { previous: mode() }), ...(flag() && { enabled: flag() }) };
  }],
  [HelloWorld_MsgType, () => ({ userID: int(), message: string(256), payload: list(1024, () => random() & 255) })]
];
let roundTrips = 0;
for (let i = 0; i < iterations; i++) {
  const [type, generate] = pick(cases);
  const value = generate();
  for (const representation of type.representations) for (const endianness of ['little', 'big']) {
    try {
      const options = { representation, endianness };
      const bytes = type.serialize(value, options);
      const offset = 1 + random() % 7;
      const frame = Buffer.alloc(bytes.length + offset + 1, 0xa5);
      bytes.copy(frame, offset);
      const view = frame.subarray(offset, offset + bytes.length);
      const decoded = type.deserialize(view);
      assert.deepEqual(decoded, value);
      assert.deepEqual(type.serialize(decoded, options), bytes);
      const cut = random() % bytes.length;
      // An XCDR1 appendable prefix ending at a field boundary can be a valid older sample.
      if (representation === 'xcdr1' && type.extensibility === 'appendable') {
        assert.throws(() => type.deserialize(view.subarray(0, 5)), /Truncated/);
      } else assert.throws(() => type.deserialize(view.subarray(0, cut)),
        /Invalid CDR encapsulation|Truncated or out-of-bounds CDR sample|CDR length exceeds enclosing boundary/);
      if (type === HelloWorld_MsgType) {
        assert.deepEqual(type.serialize({ ...value, payload: Buffer.from(value.payload) }, options), bytes);
        assert.throws(() => type.serialize({ ...value, payload: Buffer.alloc(1025) }, options), /invalid collection length/);
      }
      roundTrips++;
    } catch (error) {
      console.error({ seed, iteration: i + 1, type: type.typeName, representation, endianness, value });
      throw error;
    }
  }
}
console.log(JSON.stringify({ seed, iterations, roundTrips }));
