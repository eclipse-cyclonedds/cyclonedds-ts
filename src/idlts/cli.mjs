#!/usr/bin/env node
// npm convenience launcher. Cyclone idlc performs normal IDL parsing and generation.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { resolveCompiler } from '../../dist/platform.js';
const args = process.argv.slice(2);
const usage = `Usage: idlts <file.idl> [-o <directory>] [-I <directory>] [-D <macro>]
  --runtime <module>  Set the generated runtime import (-f ts-runtime=<module>)
  --lower-bitsets     Generate a packed wire IDL and bitset helpers
  --check             Generate in a temporary directory and discard the output
  --version           Show the wrapper version
  --help              Show this help; use -h for the full Cyclone idlc options`;
if (args.includes('--help')) { console.log(usage); process.exit(0); }
if (args.includes('--version')) {
  console.log(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version);
  process.exit(0);
}
let temp;
try {
  if (!args.length) throw Error(usage);
  let check = false;
  const forwarded = [];
  let bitsets = false;
  const inputs = [];
  const takesValue = new Set(['-o', '-I', '-D', '-f', '-x', '-b', '-W', '-n', '-l']);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--check') check = true;
    else if (args[i] === '--lower-bitsets') bitsets = true;
    else if (args[i] === '--runtime') {
      if (!args[i + 1] || args[i + 1].startsWith('-')) throw new Error('--runtime requires a module specifier');
      forwarded.push('-f', `ts-runtime=${args[++i]}`);
    } else if (args[i].startsWith('-')) {
      forwarded.push(args[i]);
      if (takesValue.has(args[i])) {
        if (!args[i + 1] || args[i + 1].startsWith('-')) throw new Error(`${args[i]} requires a value`);
        forwarded.push(args[++i]);
      }
    } else inputs.push(args[i]);
  }
  if (check && (inputs.length !== 1 || forwarded.some(arg => /^-[oblEhv]/.test(arg))))
    throw Error('--check requires one input without output, backend, help or preprocessing options');
  const { idlc, backend } = resolveCompiler();
  // idlc's Windows path normalizer requires long names for existing files.
  const compilerInputs = process.platform === 'win32'
    ? inputs.map(file => realpathSync.native(file).replaceAll('\\', '/'))
    : inputs;
  if (check) {
    temp = mkdtempSync(join(tmpdir(), 'idlts-check-'));
    forwarded.push('-o', process.platform === 'win32' ? realpathSync.native(temp) : temp);
  }
  if (bitsets) {
    const { compileBitsets } = await import('./bitsets.mjs');
    compileBitsets(idlc, backend, forwarded, compilerInputs);
  } else {
    const result = spawnSync(idlc, ['-l', backend, '-x', 'final', ...forwarded, ...compilerInputs], { stdio: 'inherit' });
    if (result.error) throw new Error(`Cannot run Cyclone idlc: ${result.error.message}. Build with CMake or set CYCLONEDDS_IDLC and CYCLONEDDS_IDLTS_BACKEND.`);
    process.exitCode = result.status ?? 1;
  }
  if (temp && !process.exitCode) {
    for (const ext of ['ts', 'mjs']) {
      const file = parse(inputs[0]).name + '.' + ext;
      if (!existsSync(join(temp, file))) throw Error('Compiler did not generate ' + file);
    }
  }
} catch (error) { console.error(`idlts: ${error.message}`); process.exitCode = 1; }
finally { if (temp) rmSync(temp, { recursive: true, force: true }); }
