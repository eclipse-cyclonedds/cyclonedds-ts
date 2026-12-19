// Explicit compatibility mode for the Cyclone 11.1 frontend, which has no
// bitset AST. Let idlc handle preprocessing and all other IDL declarations.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';

function layout(body, inherited) {
  const fields = [...inherited];
  for (const declaration of body.split(';').slice(0, -1)) {
    const match = /^\s*bitfield\s*<\s*(\d+)\s*(?:,\s*([\w ]+)\s*)?>\s*(.*?)\s*$/s.exec(declaration);
    if (!match) throw Error('Expected bitfield<width[, type]> [names];');
    const width = Number(match[1]);
    const type = match[2]?.trim().replace(/\s+/g, ' ');
    const sizes = { boolean: 1, octet: 8, short: 16, 'unsigned short': 16, long: 32, 'unsigned long': 32,
      'long long': 64, 'unsigned long long': 64 };
    const size = type ? sizes[type] ?? Number(/^u?int(8|16|32|64)$/.exec(type)?.[1]) : 64;
    if (!Number.isInteger(size) || width < 1 || width > size) throw Error('Invalid bitfield width or type');
    const kind = type === 'boolean' || (!type && width === 1) ? 'boolean' :
      type && /^(?:short|long|int)/.test(type) ? 'signed' : 'unsigned';
    for (const name of match[3].split(',').map(x => x.trim())) {
      if ((!name && match[3]) || (name && !/^[a-zA-Z_]\w*$/.test(name)) ||
          (name && fields.some(f => f.name?.toLowerCase() === name.toLowerCase())))
        throw Error('Invalid or duplicate bitfield name ' + name);
      if (fields.length >= 64) throw Error('Packed bitsets require 1 to 64 bits');
      fields.push({ ...(name && { name }), width, kind });
    }
  }
  if (!body.trimEnd().endsWith(';')) throw Error('Missing bitfield terminator');
  return fields;
}

function lower(source) {
  const modules = [], layouts = new Map();
  // Ignore quoted literals and consume module braces separately from other scopes.
  const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\bmodule\s+(\w+)\s*\{|\bbitset\s+(\w+)\s*(?::\s*([\w:]+)\s*)?\{([^{}]*)\}\s*;|[{}]/g;
  const wire = source.replace(tokens, (token, module, name, base, body) => {
    if (module || token === '{') modules.push(module);
    if (token === '}') modules.pop();
    if (!name) return token;
    if (modules.includes(undefined)) throw Error('Declare bitsets at module scope');
    const scoped = [...modules, name].join('::');
    if (layouts.has(scoped)) throw Error('Duplicate bitset ' + scoped);
    let inherited = [];
    if (base) {
      const absolute = base.startsWith('::');
      const target = base.replace(/^::/, '');
      for (let i = absolute ? 0 : modules.length; i >= 0; --i) {
        const parent = layouts.get([...modules.slice(0, i), target].join('::'));
        if (parent) { inherited = parent.fields; break; }
      }
      if (!inherited.length) throw Error('Unknown bitset base ' + base);
    }
    const fields = layout(body, inherited);
    const bits = fields.reduce((n, field) => n + field.width, 0);
    if (!bits || bits > 64) throw Error('Packed bitsets require 1 to 64 bits');
    layouts.set(scoped, { fields, wide: bits > 32 });
    const storage = bits <= 8 ? 'octet' : bits <= 16 ? 'unsigned short' : bits <= 32 ? 'unsigned long' : 'unsigned long long';
    return 'typedef ' + storage + ' ' + name + ';';
  });
  if (!layouts.size) throw Error('No supported bitset declarations found');
  return { wire, layouts };
}

export function compileBitsets(idlc, backend, args, inputs) {
  if (inputs.length !== 1 || args.includes('-b') || args.includes('-E'))
    throw Error('--lower-bitsets requires one input without -b or -E');
  const output = args.includes('-o') ? args[args.indexOf('-o') + 1] : '.';
  const base = parse(inputs[0]).name;
  const flags = [], options = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-o') i++;
    else if (arg === '-I' || arg === '-D') flags.push(arg, args[++i]);
    else if (/^-[ID]/.test(arg)) flags.push(arg);
    else options.push(arg);
  }
  const source = execFileSync(idlc, ['-E', ...flags, inputs[0]], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const { wire, layouts } = lower(source.replace(/^\s*#\s*\d+.*$/gm, ''));
  const temp = mkdtempSync(join(tmpdir(), 'idlts-'));
  try {
    const path = join(temp, base + '.idl');
    writeFileSync(path, wire);
    const input = process.platform === 'win32' ? realpathSync.native(path).replaceAll('\\', '/') : path;
    const outputDir = process.platform === 'win32' ? realpathSync.native(temp) : temp;
    execFileSync(idlc, ['-l', backend, '-x', 'final', ...options, '-o', outputDir, input], { stdio: 'inherit' });
    const generated = ['ts', 'mjs'].map(ext => {
      const file = base + '.' + ext;
      let code = readFileSync(join(temp, file), 'utf8');
      if (/export (?:type|const) createBitset\b/.test(code)) throw Error('Reserved helper name createBitset');
      code = code.replace('import { createTypeSupport }', 'import { createTypeSupport, createBitset }');
      for (const [name, { fields, wide }] of layouts) {
        const id = name.replaceAll('::', '_');
        code += 'export const ' + id + ' = createBitset(' + JSON.stringify(fields) + ', ' + wide + ');\n';
      }
      return { file, code };
    });
    mkdirSync(output, { recursive: true });
    for (const { file, code } of generated) writeFileSync(join(output, file), code);
    writeFileSync(join(output, base + '.wire.idl'), wire);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
