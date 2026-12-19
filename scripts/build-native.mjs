#!/usr/bin/env node
// Build the core, binding and independent C peers in one isolated tree.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const [, , source, directory = 'build'] = process.argv;
if (!source) throw Error('Usage: npm run build:native -- CORE_SOURCE [BUILD_DIR]');
const out = resolve(directory), prefix = join(out, 'core-install');
const windows = process.platform === 'win32';
const options = ['-DCMAKE_BUILD_TYPE=Release'];
const binding = [];
let headers = process.env.NODE_INCLUDE_DIR ?? resolve(dirname(process.execPath), '../include/node');
if (windows) {
  const arch = { arm64: 'ARM64', x64: 'x64' }[process.arch];
  if (!arch) throw Error('Windows builds require x64 or ARM64 Node.js');
  // CMake discovers the installed Visual Studio version on the runner.
  options.push('-A', arch);
  let library = process.env.NODE_LIBRARY;
  if (!process.env.NODE_INCLUDE_DIR || !library) {
    const cache = join(out, 'node-dev');
    const gyp = process.env.npm_config_node_gyp ?? (process.env.npm_execpath &&
      resolve(dirname(process.env.npm_execpath), '../node_modules/node-gyp/bin/node-gyp.js'));
    if (!gyp || !existsSync(gyp)) throw Error('Run via npm or set NODE_INCLUDE_DIR and NODE_LIBRARY');
    execFileSync(process.execPath, [gyp, 'install', '--ensure', '--devdir=' + cache, '--arch=' + process.arch,
      '--target=' + process.versions.node], { stdio: 'inherit' });
    const dev = join(cache, process.versions.node);
    headers = process.env.NODE_INCLUDE_DIR ?? join(dev, 'include', 'node');
    library ??= join(dev, process.arch, 'node.lib');
  }
  if (!existsSync(library)) throw Error('Missing Node import library ' + library);
  binding.push('-DNODE_LIBRARY=' + library);
} else if (process.platform === 'darwin') {
  options.push('-DCMAKE_OSX_ARCHITECTURES=' + (process.arch === 'x64' ? 'x86_64' : process.arch),
    '-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0');
}
if (!existsSync(join(headers, 'node_api.h'))) throw Error('Set NODE_INCLUDE_DIR to the directory containing node_api.h');
const cmake = (...args) => execFileSync('cmake', args, { stdio: 'inherit' });
function build(src, dest, ...args) {
  cmake('-S', src, '-B', dest, ...options, ...args);
  cmake('--build', dest, '--config', 'Release', '--parallel');
}
const core = join(out, 'core');
build(source, core, '-DCMAKE_INSTALL_PREFIX=' + prefix, '-DBUILD_TESTING=OFF', '-DBUILD_EXAMPLES=OFF',
  '-DBUILD_DDSPERF=OFF', '-DBUILD_IDLC=ON', '-DINSTALL_IDLC=ON', '-DENABLE_SECURITY=OFF', '-DENABLE_SSL=OFF');
cmake('--install', core, '--config', 'Release');
options.push('-DCMAKE_PREFIX_PATH=' + prefix);
if (process.env.DDSTS_COVERAGE) {
  // gcov instrumentation for the binding only (GCC/Clang); the core stays an optimized Release build.
  if (windows) throw Error('DDSTS_COVERAGE requires GCC or Clang');
  const flags = '-O1 -g -DNDEBUG --coverage';
  binding.push('-DCMAKE_C_FLAGS_RELEASE=' + flags, '-DCMAKE_CXX_FLAGS_RELEASE=' + flags,
    '-DCMAKE_SHARED_LINKER_FLAGS=--coverage', '-DCMAKE_MODULE_LINKER_FLAGS=--coverage');
}
build('.', out, ...binding, '-DNODE_INCLUDE_DIR=' + headers);
build('test/interop', join(out, 'interop'));
