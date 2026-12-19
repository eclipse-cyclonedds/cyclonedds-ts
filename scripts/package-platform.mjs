#!/usr/bin/env node
import { readFile, readdir, mkdir, copyFile, writeFile, chmod, rm, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkInterpreter, checkPE, layout } from './platform-files.mjs';
import { platformKey } from '../dist/platform.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1];
  if (!['--artifacts', '--core-source', '--out'].includes(key) || !value) throw new Error('Usage: package-platform.mjs --artifacts <native-artifacts.json> --core-source <core source directory> [--out build/npm]');
  options[key] = resolve(value);
}
if (!options['--artifacts'] || !options['--core-source']) throw new Error('--artifacts and --core-source are required');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const platforms = JSON.parse(await readFile(join(root, 'npm/platforms.json'), 'utf8'));
const key = platformKey(), platform = platforms[key];
if (!platform) throw new Error(`Platform packaging is not supported for ${key}`);
if (pkg.optionalDependencies?.[platform.name] !== pkg.version) throw new Error('Main optional dependency must pin the shared platform version');
const artifacts = JSON.parse(await readFile(options['--artifacts'], 'utf8'));
if (artifacts.version !== pkg.version) throw new Error('Wrapper and platform package versions must match');
// Development builds use core master at any version; release builds use the identical core tag.
if (artifacts.coreRef !== 'master' && artifacts.coreVersion !== pkg.version) throw new Error('Release builds require the core version ' + pkg.version);
const source = options['--core-source'];
const coreCmake = await readFile(join(source, 'CMakeLists.txt'), 'utf8');
if (!coreCmake.includes(`project(CycloneDDS VERSION ${artifacts.coreVersion} `)) throw new Error('Core source notices must come from the core version that was built');
const output = join(options['--out'] ?? join(root, 'build/npm'), key);
try {
  const entries = await readdir(output);
  if (entries.length) {
    let previous;
    try { previous = JSON.parse(await readFile(join(output, 'package.json'), 'utf8')); }
    catch { throw new Error(`Refusing to replace non-package directory ${output}`); }
    if (previous.name !== platform.name || previous.cyclonedds?.generatedBy !== 'package-platform.mjs') throw new Error(`Refusing to replace ${output}`);
    await rm(output, { recursive: true });
  }
} catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(join(output, 'native'), { recursive: true });
await mkdir(join(output, 'bin'), { recursive: true });
await mkdir(join(output, 'lib'), { recursive: true });
await mkdir(join(output, 'licenses'), { recursive: true });
const { native, idlc, backend, libraries } = layout(platform.os);
const files = [
  { source: artifacts.native, target: native },
  { source: artifacts.idlc, target: idlc },
  { source: artifacts.backend, target: backend, library: true },
  ...artifacts.libraries.map(lib => ({ source: lib.source, target: libraries + '/' + lib.name, library: true }))
];
if (platform.os === 'linux') checkInterpreter(run('patchelf', ['--print-interpreter', artifacts.idlc]), platform);
const relocations = new Map();
for (const file of files) {
  if (!file.source || !(await stat(file.source)).isFile()) throw new Error(`Missing build artifact ${file.source}`);
  if (process.platform === 'darwin') {
    const arches = run('lipo', ['-archs', file.source]).split(/\s+/);
    if (!arches.includes(platform.cpu === 'x64' ? 'x86_64' : platform.cpu)) throw new Error(`Incorrect binary architecture in ${file.source}`);
  } else if (platform.os === 'win32') {
    checkPE(await readFile(file.source), platform.cpu, file.source);
  } else {
    const elf = await readFile(file.source);
    const machine = elf[5] === 1 ? elf.readUInt16LE(18) : elf.readUInt16BE(18);
    if (elf.subarray(0, 4).toString('hex') !== '7f454c46' || machine !== (platform.cpu === 'x64' ? 62 : 183))
      throw new Error(`Incorrect ELF architecture in ${file.source}`);
  }
  const dest = join(output, file.target);
  await copyFile(file.source, dest); await chmod(dest, 0o755);
  if (platform.os === 'win32') continue;
  relocations.set(basename(file.source), basename(dest));
  relocations.set(basename(dest), basename(dest));
  if (file.library) {
    const soname = process.platform === 'darwin' ? run('otool', ['-D', file.source]).split('\n')[1]?.trim() : run('patchelf', ['--print-soname', file.source]);
    if (soname) relocations.set(basename(soname), basename(dest));
  }
}
for (const file of files) {
  if (platform.os === 'win32') continue;
  const dest = join(output, file.target);
  if (process.platform === 'darwin') {
    // Remove build-machine paths, then resolve both direct and transitive dependencies locally.
    const commands = run('otool', ['-l', dest]);
    const rpaths = [...commands.matchAll(/cmd LC_RPATH\s+cmdsize \d+\s+path (.+?) \(offset/g)].map(match => match[1]);
    for (const rpath of rpaths) run('install_name_tool', ['-delete_rpath', rpath, dest]);
    const dependencies = run('otool', ['-L', dest]).split('\n').slice(1).map(line => line.trim().split(' (')[0]);
    for (const dependency of dependencies) {
      const replacement = relocations.get(basename(dependency));
      if (replacement) run('install_name_tool', ['-change', dependency, `@rpath/${replacement}`, dest]);
      else if (!dependency.startsWith('/usr/lib/') && !dependency.startsWith('/System/Library/'))
        throw new Error(`Unbundled dependency ${dependency} in ${dest}`);
    }
    if (file.library) run('install_name_tool', ['-id', `@rpath/${basename(dest)}`, dest]);
    run('install_name_tool', ['-add_rpath', file.library ? '@loader_path' : '@loader_path/../lib', dest]);
    run('codesign', ['--force', '--sign', '-', dest]);
  } else {
    const dependencies = run('patchelf', ['--print-needed', dest]).split('\n').filter(Boolean);
    for (const dependency of dependencies) {
      const replacement = relocations.get(dependency);
      if (replacement && replacement !== dependency) run('patchelf', ['--replace-needed', dependency, replacement, dest]);
      else if (!replacement && !(platform.libc === 'musl' && /^libc\.musl-(aarch64|x86_64)\.so\.1$/.test(dependency))
          && !/^(lib(c|m|dl|pthread|rt|gcc_s|stdc\+\+|atomic)\.so|ld-linux)/.test(dependency))
        throw new Error(`Unbundled dependency ${dependency} in ${dest}`);
    }
    if (file.library) run('patchelf', ['--set-soname', basename(dest), dest]);
    run('patchelf', ['--set-rpath', file.library ? '$ORIGIN' : '$ORIGIN/../lib', dest]);
  }
}
await copyFile(join(root, 'LICENSE'), join(output, 'LICENSE'));
await copyFile(join(root, 'NOTICE.md'), join(output, 'NOTICE.md'));
await copyFile(join(root, 'node_modules/node-addon-api/LICENSE.md'), join(output, 'licenses/node-addon-api-LICENSE.md'));
await copyFile(join(source, 'LICENSE'), join(output, 'licenses/CycloneDDS-LICENSE'));
await copyFile(join(source, 'NOTICE.md'), join(output, 'licenses/CycloneDDS-NOTICE.md'));
const metadata = {
  name: platform.name, version: pkg.version, repository: pkg.repository,
  description: `Native Cyclone DDS runtime and IDL tools for ${key}`,
  license: pkg.license, os: [platform.os], cpu: [platform.cpu],
  ...(platform.libc ? { libc: platform.libc } : {}),
  engines: pkg.engines, exports: { './package.json': './package.json' },
  files: ['native', 'bin', 'lib', 'licenses', 'NOTICE.md'],
  cyclonedds: {
    generatedBy: 'package-platform.mjs', coreVersion: artifacts.coreVersion, platform: key,
    napi: 8, native, idlc, backend,
    ...(platform.libc === 'glibc' ? { glibcMinimum: process.report.getReport().header.glibcVersionRuntime } : {})
  }
};
await writeFile(join(output, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
await writeFile(join(output, 'README.md'), `# ${platform.name}\n\nNative companion for ${pkg.name} ${pkg.version}. Install the main package to select the correct platform automatically.\n\nIncludes the Node-API addon, Cyclone DDS core and IDL libraries, idlc, and the TypeScript backend. Core licensing and notices are in licenses/.\n`);
console.log(output);
