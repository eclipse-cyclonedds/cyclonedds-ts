#!/usr/bin/env node
// npm convenience launcher. Cyclone idlc performs normal IDL parsing and generation.
import { spawnSync } from 'node:child_process';
import { resolveCompiler } from '../../dist/platform.js';
const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage: idlts <file.idl> [-o <directory>] [-I <directory>] [-D <macro>] [--runtime <module>] [--lower-bitsets]');
  process.exit(1);
}
try {
  const { idlc, backend } = resolveCompiler();
  const forwarded = [];
  let bitsets = false;
  const inputs = [];
  const takesValue = new Set(['-o', '-I', '-D', '-f', '-x', '-b', '-W', '-n', '-l']);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--lower-bitsets') bitsets = true;
    else if (args[i] === '--runtime') {
      if (!args[i + 1]) throw new Error('--runtime requires a module specifier');
      forwarded.push('-f', `ts-runtime=${args[++i]}`);
    } else if (args[i].startsWith('-')) {
      forwarded.push(args[i] === '--help' ? '-h' : args[i]);
      if (takesValue.has(args[i])) {
        if (!args[i + 1]) throw new Error(`${args[i]} requires a value`);
        forwarded.push(args[++i]);
      }
    } else inputs.push(args[i]);
  }
  if (bitsets) {
    const { compileBitsets } = await import('./bitsets.mjs');
    compileBitsets(idlc, backend, forwarded, inputs);
  } else {
    const result = spawnSync(idlc, ['-l', backend, '-x', 'final', ...forwarded, ...inputs], { stdio: 'inherit' });
    if (result.error) throw new Error(`Cannot run Cyclone idlc: ${result.error.message}. Build with CMake or set CYCLONEDDS_IDLC and CYCLONEDDS_IDLTS_BACKEND.`);
    process.exitCode = result.status ?? 1;
  }
} catch (error) { console.error(`idlts: ${error.message}`); process.exitCode = 1; }
