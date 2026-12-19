export function archiveName(name, version) {
  return name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz';
}

// Windows resolves the addon's dependent DLLs relative to the loaded module.
// Keep the compiler and plugin in that same directory for direct idlc use.
export function layout(os) {
  if (os === 'win32') return {
    native: 'bin/ddsts.node', idlc: 'bin/idlc.exe', backend: 'bin/cycloneddsidlts.dll', libraries: 'bin'
  };
  return {
    native: 'native/ddsts.node', idlc: 'bin/idlc',
    backend: 'lib/libcycloneddsidlts.' + (os === 'darwin' ? 'dylib' : 'so'), libraries: 'lib'
  };
}

export function checkPE(bytes, cpu, name) {
  const offset = bytes.length >= 64 ? bytes.readUInt32LE(60) : 0;
  if (bytes.toString('ascii', 0, 2) !== 'MZ' || offset < 64 || offset + 26 > bytes.length ||
      bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 24) !== 0x20b ||
      bytes.readUInt16LE(offset + 4) !== ({ arm64: 0xaa64, x64: 0x8664 })[cpu])
    throw new Error('Invalid Windows PE architecture in ' + name);
}

export function checkInterpreter(interpreter, { cpu, libc }) {
  const arch = cpu === 'x64' ? 'x86_64' : 'aarch64';
  const loader = libc === 'musl' ? 'ld-musl-' + arch + '.so.1'
    : cpu === 'x64' ? 'ld-linux-x86-64.so.2' : 'ld-linux-aarch64.so.1';
  if (!interpreter.endsWith('/' + loader)) throw new Error('Unexpected Linux interpreter ' + interpreter);
}
