import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
const config = JSON.parse(readFileSync(process.env.CYCLONEDDS_IDLTS_CONFIG ?? new URL('../build/idlts-config.json', import.meta.url), 'utf8'));
const runtime = pathToFileURL(resolve('dist/index.js')).href;
async function fixture(fn) {
  const dir = await mkdtemp(resolve('test/.idlts-'));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function generate(dir, source, importPath = runtime, extra = []) {
  const input = join(dir, 'Demo.idl'); await writeFile(input, source);
  execFileSync(config.idlc, ['-l', config.backend, '-x', 'final', '-f', `ts-runtime=${importPath}`, ...extra, '-o', dir, input], { stdio: 'pipe' });
  return { ts: await readFile(join(dir, 'Demo.ts'), 'utf8'), js: await readFile(join(dir, 'Demo.mjs'), 'utf8') };
}
test('C backend emits deterministic mappings for modules and nested structs', async () => fixture(async dir => {
  const idl = 'module Demo { struct Point { double x; }; @final struct Msg { Point p; sequence<long, 4> values; octet tag[2]; }; };';
  const first = await generate(dir, idl);
  assert.deepEqual(await generate(dir, idl), first);
  assert.match(first.ts, /Demo_MsgType: TypeSupport<Demo_Msg>/);
  const { Demo_MsgType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(Demo_MsgType.typeName, 'Demo::Msg');
  const value = { p: { x: 1.25 }, values: [1, -2], tag: [0, 255] };
  assert.deepEqual(Demo_MsgType.deserialize(Demo_MsgType.serialize(value)), value);
  assert.notEqual((await generate(dir, idl.replace('double', 'float'))).js, first.js);
}));
test('Cyclone preprocessing resolves includes, macro expressions and scoped constants', async () => fixture(async dir => {
  const includes = join(dir, 'includes'); await mkdir(includes);
  await writeFile(join(includes, 'common.idl'), '#ifndef COMMON_IDL\n#define COMMON_IDL\nmodule Shared { const long Bound = LIMIT + 1; @final struct Point { double x; }; };\n#endif\n');
  await generate(dir, '#include "common.idl"\nmodule Demo { @final struct Msg { ::Shared::Point p; sequence<long, Shared::Bound> values; octet tag[LIMIT]; long a, b; }; };', runtime, ['-I', includes, '-D', 'LIMIT=2']);
  const { Demo_MsgType, Shared_PointType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(Shared_PointType.typeName, 'Shared::Point');
  const value = { p: { x: 2.5 }, values: [1, 2, 3], tag: [0, 255], a: 4, b: 5 };
  assert.deepEqual(Demo_MsgType.deserialize(Demo_MsgType.serialize(value)), value);
  assert.throws(() => Demo_MsgType.serialize({ ...value, values: [1, 2, 3, 4] }), /length/);
}));
test('frontend and backend reject unsupported or invalid IDL with source diagnostics', async () => fixture(async dir => {
  const cases = ['@appendable struct A { long n; }; @data_representation(XCDR1) struct X { A nested; long tail; };',
    'struct X { @key @optional long n; };', 'struct X { long n; };\n#pragma keylist X missing\n',
    'union U switch(long) { case 0: long n; case 0: long m; };', 'struct X { Missing x; };',
    'struct X { X recursive; };', 'struct X { long n; long n; };', 'struct X { sequence<long,0> x; };',
    'struct X { long a; }; struct XType { long b; };',
    'module A { struct B { long n; }; }; struct A_B { long n; };',
    'struct X { long values[65536][65536]; };', 'enum E { A, A };'];
  for (let i = 0; i < cases.length; i++) {
    const out = join(dir, `bad-${i}`); await mkdir(out);
    await assert.rejects(generate(out, cases[i]), error => {
      assert.match(error.stderr.toString(), /Demo.idl:[0-9]+:/);
      return true;
    });
    await assert.rejects(readFile(join(out, 'Demo.ts')), { code: 'ENOENT' });
  }
}));
test('bounds above one million elements are generated and enforced', async () => fixture(async dir => {
  await generate(dir, '@final struct Msg { sequence<octet, 1500000> image; octet planes[2][750000]; string<1500000> text; };');
  const { MsgType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  const value = { image: Buffer.alloc(1500000, 1), planes: [Buffer.alloc(750000, 2), Buffer.alloc(750000, 3)], text: 'x'.repeat(1500000) };
  const decoded = MsgType.deserialize(MsgType.serialize(value), { octets: 'view' });
  assert.equal(value.image.compare(decoded.image), 0);
  value.planes.forEach((plane, i) => assert.equal(plane.compare(decoded.planes[i]), 0));
  assert.ok(decoded.text === value.text);
  assert.throws(() => MsgType.serialize({ ...value, image: Buffer.alloc(1500001) }), /length/);
}));
test('generated TypeScript compiles against runtime declarations', async () => fixture(async dir => {
  await generate(dir, 'module Demo { struct Msg { @key long n; string text; @key long long serial; sequence<octet> bytes; }; };', '../../dist/index.js');
  await writeFile(join(dir, 'usage.ts'), `
    import { DomainParticipant } from '../../dist/index.js';
    import { Demo_MsgType } from './Demo.js';
    const topic = new DomainParticipant().createTopic('Demo', Demo_MsgType);
    const writer = topic.createWriter();
    const reader = topic.createReader();
    reader.setListener({ dataAvailable: r => r.take() });
    const filtered = topic.createContentFilteredTopic('active', s => s.n > 0);
    filtered.createReader().createReadCondition({ sampleState: 'not-read' });
    writer.write({ n: 1, text: '', serial: 2n, bytes: new Uint8Array([1, 2]) });
    const handle: bigint = writer.registerInstance({ n: 1, serial: 2n });
    writer.dispose(handle);
    writer.unregisterInstance({ n: 1, serial: 2n, text: 'full value', bytes: [] });
    // @ts-expect-error Both key fields are required.
    writer.registerInstance({ n: 1 });
    // @ts-expect-error Full payload is required for writes.
    writer.write({ n: 1, serial: 2n });
  `);
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--skipLibCheck', '--target', 'ES2022',
    '--module', 'NodeNext', '--moduleResolution', 'NodeNext', join(dir, 'usage.ts')], { stdio: 'pipe' });
}));
test('the standard idlc -l ts command loads the TypeScript backend', async () => fixture(async dir => {
  const input = join(dir, 'Demo.idl'); await writeFile(input, '@final struct Msg { long n; };');
  const variable = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : process.platform === 'win32' ? 'PATH' : 'LD_LIBRARY_PATH';
  const separator = process.platform === 'win32' ? ';' : ':';
  const env = { ...process.env, [variable]: `${dirname(config.backend)}${separator}${process.env[variable] ?? ''}` };
  execFileSync(config.idlc, ['-l', 'ts', '-o', dir, input], { env, stdio: 'pipe' });
  for (const ext of ['ts', 'mjs']) {
    const generated = await readFile(join(dir, 'Demo.' + ext), 'utf8');
    assert.match(generated, /MsgType/);
    assert.match(generated, /from ["']@eclipse-cyclonedds\/cyclonedds["']/);
  }
}));
test('npm launcher delegates IDL generation and options to Cyclone idlc', async () => fixture(async dir => {
  execFileSync(process.execPath, ['src/idlts/cli.mjs', 'examples/helloworld/HelloWorld.idl', '-o', dir, '--runtime', runtime], { stdio: 'pipe' });
  assert.match(await readFile(join(dir, 'HelloWorld.ts'), 'utf8'), /HelloWorld_MsgType/);
  assert.throws(() => execFileSync(process.execPath, ['src/idlts/cli.mjs', 'examples/helloworld/HelloWorld.idl', '--unknown', 'x'], { stdio: 'pipe' }));
  const help = execFileSync(process.execPath, ['src/idlts/cli.mjs', '--help'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(help, /ts-runtime/);
}));
test('Cyclone AST preserves extensibility, member IDs, autoid(hash), and must_understand', async () => fixture(async dir => {
  const generated = await generate(dir, `
    @appendable struct App { long value; };
    @mutable @autoid(HASH) struct Hashed { @must_understand long alpha; string beta; };
    @mutable struct Explicit { @id(91) App nested; @id(3) long value; };
    @final struct Final { Explicit nested; };
    @final @data_representation(XCDR2) struct OnlyV2 { long n; };`);
  assert.match(generated.js, /"extensibility":"appendable"/);
  assert.match(generated.js, /"id":91/);
  assert.match(generated.js, /"mustUnderstand":true/);
  const { AppType, HashedType, ExplicitType, FinalType, OnlyV2Type } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.deepEqual(AppType.representations, ['xcdr1', 'xcdr2']);
  assert.deepEqual(FinalType.representations, ['xcdr2']);
  assert.equal(HashedType.defaultRepresentation, 'xcdr2');
  assert.deepEqual(OnlyV2Type.representations, ['xcdr2']);
  assert.deepEqual(ExplicitType.deserialize(ExplicitType.serialize({ nested: { value: 7 }, value: 4 })), { nested: { value: 7 }, value: 4 });
}));
test('key fields survive generation and payload defaults do not affect instance operations', async () => fixture(async dir => {
  const { ts } = await generate(dir, 'struct Device { @key long id; string label; @key string<8> site; };');
  assert.match(ts, /"key":true/);
  const { DeviceType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(DeviceType.keyed, true);
  const key = { id: 7, site: 'north' };
  const instance = DeviceType.serializeInstance({ ...key, label: 'ignored' }, 'xcdr1');
  assert.deepEqual(DeviceType.deserialize(instance), { ...key, label: '' });
  assert.throws(() => DeviceType.serializeInstance({ id: 7 }, 'xcdr1'));
  assert.throws(() => DeviceType.serializeInstance({ ...key, site: 'too long!' }, 'xcdr1'));
}));

test('enum aliases, explicit values, array typedefs and union branches compile and round trip', async () => fixture(async dir => {
  await generate(dir, `
    module Demo {
      @bit_bound(8) enum State { @value(-2) Low, @default_literal @value(2) High, Other };
      typedef State Alias;
      typedef Alias More;
      typedef short Pair[2];
      typedef sequence<Pair, 2> Pairs;
      union Choice switch(More) {
        case Low: case High: Pairs points;
        default: string label;
      };
      struct Report { Choice result; @optional Alias previous; };
    };
  `, '../../dist/index.js');
  await writeFile(join(dir, 'usage.ts'), `
    import { Demo_State, Demo_ReportType, type Demo_Choice, type Demo_More } from './Demo.js';
    const state: Demo_More = Demo_State.High;
    const result: Demo_Choice = { discriminator: state, value: [[1, 2]] };
    Demo_ReportType.serialize({ result });
    // @ts-expect-error The default string branch cannot be selected by High.
    const wrong: Demo_Choice = { discriminator: Demo_State.High, value: 'bad' };
    // @ts-expect-error No enumerator has value 1.
    const unknownState: Demo_More = 1;
  `);
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--skipLibCheck',
    '--target', 'ES2022', '--module', 'NodeNext', join(dir, 'usage.ts')], { stdio: 'pipe' });
  const { Demo_State, Demo_ReportType: t } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.deepEqual(Demo_State, { Low: -2, High: 2, Other: 3 });
  for (const representation of ['xcdr1', 'xcdr2']) for (const endianness of ['little', 'big']) {
    for (const report of [
      { result: { discriminator: -2, value: [[1, 2]] }, previous: 2 },
      { result: { discriminator: 2, value: [] } },
      { result: { discriminator: 3, value: 'fallback' }, previous: -2 }
    ]) {
      const bytes = t.serialize(report, { representation, endianness });
      assert.deepEqual(t.deserialize(bytes), report);
      bytes[4] = 1;
      assert.throws(() => t.deserialize(bytes), /enum/);
    }
  }
  assert.throws(() => t.serialize({ result: { discriminator: 1, value: 'bad' } }), /enum/);
  assert.throws(() => t.serialize({ result: { discriminator: 2, value: 'bad' } }), /array/);
  assert.throws(() => t.serialize({ result: { discriminator: 2, value: [[1]] } }), /length/);
}));

test('mutable and appendable unions, implicit no-value cases and 64-bit labels', async () => fixture(async dir => {
  await generate(dir, `
    @mutable union Result switch(long) { case -2: case 4: @id(12) long code; default: @id(8) string why; };
    @appendable union Flag switch(boolean) { case TRUE: long n; };
    union Wide switch(unsigned long long) { case 9007199254740993: short n; };
    union Letter switch(char) { case 'a': long n; };
    @mutable struct Row { @optional Flag flag; @optional Result result; };
  `);
  const { ResultType, FlagType, WideType, LetterType, RowType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(WideType.xtypes, undefined);
  assert.ok(FlagType.xtypes);
  for (const [t, value] of [
    [FlagType, { discriminator: false }], [WideType, { discriminator: 9007199254740993n, value: -7 }],
    [LetterType, { discriminator: 97, value: 31 }],
    [ResultType, { discriminator: -2, value: 9 }], [ResultType, { discriminator: 99, value: 'default' }],
    [RowType, {}], [RowType, { flag: { discriminator: false }, result: { discriminator: 4, value: 10 } }]
  ]) assert.deepEqual(t.deserialize(t.serialize(value)), value);
  assert.throws(() => FlagType.serialize({ discriminator: false, value: 1 }), /no active branch/);
  assert.throws(() => FlagType.serialize({ discriminator: true }), /number/);
  const bytes = ResultType.serialize({ discriminator: 4, value: 1 });
  bytes[20] = 77;
  assert.throws(() => ResultType.deserialize(bytes), /union member/);
}));

test('optional headers, presence flags and omitted members preserve following fields', async () => fixture(async dir => {
  await generate(dir, `
    struct Opt { @optional @id(7) long num; boolean tail; };
    @appendable struct Added { long id; @optional string description; };
    @mutable struct Update { @optional @must_understand boolean enabled; };
  `);
  const { OptType, AddedType, UpdateType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  const absent = { tail: true };
  assert.deepEqual(OptType.deserialize(Buffer.from('000100000700000001', 'hex')), absent);
  assert.deepEqual(OptType.deserialize(Buffer.from('00010000070004002a00000001', 'hex')), { num: 42, tail: true });
  const bytes = OptType.serialize({ num: 0, tail: true });
  assert.equal(bytes.toString('hex'), '00010000017f080007000000040000000000000001');
  bytes.writeUInt32LE(12, 12);
  assert.throws(() => OptType.deserialize(bytes), /boundary/);
  const xcdr2 = OptType.serialize(absent, { representation: 'xcdr2' });
  assert.equal(xcdr2.toString('hex'), '000700000001');
  xcdr2[4] = 2;
  assert.throws(() => OptType.deserialize(xcdr2), /boolean/);
  assert.deepEqual(AddedType.deserialize(Buffer.from('00090000040000002a000000', 'hex')), { id: 42 });
  for (const value of [{}, { enabled: false }])
    assert.deepEqual(UpdateType.deserialize(UpdateType.serialize(value)), value);
}));

test('XTypes metadata includes nested dependencies and honors idlc -t', async () => fixture(async dir => {
  const idl = 'module Meta { struct Point { long x; }; struct Frame { Point p; }; };';
  const file = pathToFileURL(join(dir, 'Demo.mjs'));
  await generate(dir, idl);
  const { Meta_PointType: point, Meta_FrameType: frame } = await import(file.href + '?with');
  assert.match(frame.xtypes.typeInformation, /^[0-9a-f]+$/);
  assert.ok(frame.xtypes.typeMapping.length > point.xtypes.typeMapping.length);
  assert.notEqual(frame.xtypes.typeInformation, point.xtypes.typeInformation);
  assert.ok(Object.isFrozen(frame.xtypes));
  await generate(dir, idl, runtime, ['-t']);
  const { Meta_FrameType: bare } = await import(file.href + '?without');
  assert.equal(bare.xtypes, undefined);
  const sample = { p: { x: 9 } };
  assert.deepEqual(frame.serialize(sample), bare.serialize(sample));
}));

test('forward references preserve recursive sequences and limit sample recursion', async () => fixture(async dir => {
  const { ts } = await generate(dir, `
    module Graph {
      struct Node;
      @final struct Node { long id; sequence<Node, 2> children; };
    };
  `);
  assert.match(ts, /Array<Graph_Node>/);
  const { Graph_NodeType: tree } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  const leaf = { id: 2, children: [] };
  const root = { id: 1, children: [leaf, leaf] };
  for (const representation of tree.representations) {
    const bytes = tree.serialize(root, { representation });
    assert.deepEqual(tree.deserialize(bytes), root);
    assert.throws(() => tree.deserialize(bytes.subarray(0, -1)));
  }
  assert.throws(() => tree.serialize({ id: 0, children: [leaf, leaf, leaf] }), /length/);
  root.children = [root];
  assert.throws(() => tree.serialize(root), /recursive sample/);
}));

test('inherited keys, sparse bitmasks, 64-bit flags and array shapes', async () => fixture(async dir => {
  const { ts } = await generate(dir, `
    @bit_bound(8) bitmask Flags { First, @position(7) Last };
    @bit_bound(64) bitmask Wide { @position(63) High };
    @final struct Base { @key long id; };
    @final struct Middle : Base { Flags bits; };
    @final struct Child : Middle { Wide mask; octet pixels[2][3]; };
  `);
  assert.match(ts, /Partial<Child> & Pick<Child, "id">/);
  const { ChildType: child, Flags, Wide } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(Flags.Last, 128);
  assert.equal(Wide.High, 1n << 63n);
  const value = { id: 1, bits: 129, mask: Wide.High, pixels: [[1, 2, 3], [4, 5, 6]] };
  for (const representation of child.representations) {
    const bytes = child.serialize({ ...value, pixels: value.pixels.map(row => Buffer.from(row)) }, { representation });
    assert.deepEqual(child.deserialize(bytes), value);
    bytes[8] = 2;
    assert.throws(() => child.deserialize(bytes), /bitmask/);
    assert.doesNotThrow(() => child.serializeInstance({ id: 1 }, representation));
  }
  assert.throws(() => child.serialize({ ...value, bits: 2 }), /bitmask/);
  assert.throws(() => child.serialize({ ...value, mask: 1 }), /bigint/);
  assert.throws(() => child.serialize({ ...value, pixels: [[1], [2]] }), /dimension/);
}));

test('opt-in bitsets emit typed helpers and a matching IDL wire definition', async () => fixture(async dir => {
  const input = join(dir, 'Packed.idl');
  const output = join(dir, 'nested');
  const compile = () => execFileSync(process.execPath, ['src/idlts/cli.mjs', '--lower-bitsets', '-D', 'SIZE=3',
    '--runtime', '../../../dist/index.js', '-o', output, input], { stdio: 'pipe' });
  await writeFile(input, `module Demo {
    bitset Mode { bitfield<1> active; bitfield<SIZE, int8> delta; bitfield<4>; };
    bitset Extended : Mode { bitfield<40> count; };
    struct Record { Extended bits; };
  };`);
  compile();
  const wire = join(output, 'Packed.wire.idl');
  assert.match(await readFile(wire, 'utf8'), /typedef unsigned long long Extended;/);
  execFileSync(config.idlc, ['-x', 'final', '-o', output, wire], { stdio: 'pipe' });
  const { Demo_Mode, Demo_Extended: layout, Demo_RecordType: record } =
    await import(pathToFileURL(join(output, 'Packed.mjs')));
  assert.equal(Demo_Mode.pack({ active: true, delta: -1 }), 15);
  const fields = { active: true, delta: -4, count: (1n << 40n) - 1n };
  const bits = layout.pack(fields);
  assert.equal(bits, 0xffffffffff09n);
  assert.deepEqual(layout.unpack(record.deserialize(record.serialize({ bits })).bits), fields);
  assert.throws(() => layout.pack({ ...fields, delta: 4 }), /range/);
  assert.throws(() => layout.pack({ ...fields, active: 1 }), /boolean/);
  assert.throws(() => layout.unpack(1n << 48n), /range/);
  await writeFile(join(output, 'use.ts'), `
    import { Demo_Extended } from './Packed.js';
    const bits: bigint = Demo_Extended.pack({ active: true, delta: -2, count: 4n });
    const delta: number = Demo_Extended.unpack(bits).delta;
    // @ts-expect-error a 40-bit field requires bigint
    Demo_Extended.pack({ active: true, delta: -2, count: 4 });
  `);
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--skipLibCheck',
    '--target', 'ES2022', '--module', 'NodeNext', join(output, 'use.ts')], { stdio: 'pipe' });
  await writeFile(input, 'bitset Bad { bitfield<64> a; bitfield<1> b; };');
  assert.throws(compile, /1 to 64/);
}));

test('module constants export evaluated values without losing integer precision', async () => fixture(async dir => {
  await generate(dir, `module Values {
    const double Pi = 3.141592653589793;
    const string Label = "sensor";
    const boolean Ready = TRUE;
    const unsigned long long High = 0x8000000000000000;
    const long Bound = 3 * 7;
    enum Mode { Idle, Active };
    const Mode Start = Active;
  };`);
  const constants = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(constants.Values_Pi, Math.PI);
  assert.equal(constants.Values_Label, 'sensor');
  assert.equal(constants.Values_Ready, true);
  assert.equal(constants.Values_High, 1n << 63n);
  assert.equal(constants.Values_Bound, 21);
  assert.equal(constants.Values_Start, constants.Values_Mode.Active);
}));

test('mutually recursive structs and a recursive union resolve to the right ancestor', async () => fixture(async dir => {
  await generate(dir, `module Graph {
    struct Branch;
    struct Leaf { sequence<Branch,2> links; };
    struct Branch { sequence<Leaf,2> leaves; };
    union Choice;
    @final union Choice switch(long) { case 0: long leaf; default: sequence<Choice> nodes; };
  };`);
  const { Graph_ChoiceType, Graph_BranchType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  for (const [support, sample] of [
    [Graph_BranchType, { leaves: [{ links: [{ leaves: [] }] }] }],
    [Graph_ChoiceType, { discriminator: 1, value: [{ discriminator: 0, value: 22 }] }]
  ]) {
    for (const representation of support.representations)
      assert.deepEqual(support.deserialize(support.serialize(sample, { representation })), sample);
  }
}));

test('wide typedefs, external fields, union branches and recursive optional links', async () => fixture(async dir => {
  const generated = await generate(dir, `
    typedef wstring<4> Title;
    struct Link;
    struct Link { Title title; @external @optional Link next; };
    union Choice switch(long) { case 1: @external Link value; default: wchar code; };
    @appendable @data_representation(XCDR1) struct OnlyOne { @external long count; };
  `);
  assert.match(generated.ts, /type Title = string/);
  assert.match(generated.js, /"name":"value","external":true/);
  const { ChoiceType, LinkType, OnlyOneType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.deepEqual(OnlyOneType.representations, ['xcdr1']);
  assert.throws(() => OnlyOneType.serialize({}), /finite/);
  const link = { title: '🌍', next: { title: '東京' } };
  for (const representation of ChoiceType.representations) {
    for (const value of [{ discriminator: 1, value: link }, { discriminator: 2, value: 937 }])
      assert.deepEqual(ChoiceType.deserialize(ChoiceType.serialize(value, { representation })), value);
  }
  link.next.next = link;
  assert.throws(() => LinkType.serialize(link), /recursive sample/);
}));

test('pragma keylist accepts dotted paths and empty lists and honors the frontend keylist switch', async () => fixture(async dir => {
  const generated = await generate(dir, `
    struct Location { long id; string label; };
    struct Report { Location site; long count; };
    #pragma keylist Report site.id
    struct EmptyKey { long item; };
    #pragma keylist EmptyKey
  `);
  assert.match(generated.ts, /Pick<Report, "site">/);
  const { ReportType, EmptyKeyType } = await import(pathToFileURL(join(dir, 'Demo.mjs')));
  assert.equal(EmptyKeyType.keyed, false);
  const [site, count] = ReportType.getKeyedSchema().fields;
  assert.ok(site.key && site.type.fields[0].key);
  assert.ok(!site.type.fields[1].key && !count.key);
  const mixed = await generate(dir, '@final struct Mixed { long first; long second; };\n#pragma keylist Mixed second\n',
    runtime, ['-f', 'keylist']);
  assert.match(mixed.ts, /Pick<Mixed, "second">/);
}));
