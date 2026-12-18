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
  const cases = ['@appendable @data_representation(XCDR1) struct X { long n; };',
    'struct X { @key @optional long n; };', 'struct X { @external string n; };',
    'union U switch(long) { case 0: long n; case 0: long m; };', 'struct X { Missing x; };',
    'struct X { X recursive; };', 'struct X { long n; long n; };', 'struct X { sequence<long,0> x; };',
    'struct X { long a; }; struct XType { long b; };',
    'module A { struct B { long n; }; }; struct A_B { long n; };',
    'struct X { long values[2][2]; };', 'enum E { A, A };'];
  for (let i = 0; i < cases.length; i++) {
    const out = join(dir, `bad-${i}`); await mkdir(out);
    await assert.rejects(generate(out, cases[i]), error => {
      assert.match(error.stderr.toString(), /Demo.idl:[0-9]+:/);
      return true;
    });
    await assert.rejects(readFile(join(out, 'Demo.ts')), { code: 'ENOENT' });
  }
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
  assert.match(await readFile(join(dir, 'Demo.ts'), 'utf8'), /MsgType/);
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
  assert.deepEqual(AppType.representations, ['xcdr2']);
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
