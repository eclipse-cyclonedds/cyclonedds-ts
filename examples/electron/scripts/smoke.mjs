import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cwd = fileURLToPath(new URL('../', import.meta.url));
const env = { ...process.env, DDS_TOPIC: `ElectronChat_Test_${process.pid}` };
delete env.ELECTRON_RUN_AS_NODE;
const peer = spawn(process.execPath, ['dist/peer.js'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
let peerExited = false;
const peerExit = new Promise(resolve => {
  peer.once('exit', () => { peerExited = true; resolve(); });
  peer.once('error', () => { peerExited = true; resolve(); });
});
peer.stderr.pipe(process.stderr);
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Node peer startup timeout')), 10000);
    peer.once('error', error => { clearTimeout(timer); reject(error); });
    peer.once('exit', code => { clearTimeout(timer); reject(new Error(`Node peer exited with ${code}`)); });
    peer.stdout.on('data', bytes => { if (bytes.toString().includes('Node peer ')) { clearTimeout(timer); resolve(); } });
  });
  const packaged = process.argv[2];
  const command = packaged ?? process.execPath;
  const args = [...(packaged ? [] : ['scripts/run-electron.mjs']), '--smoke-test', '--expect-peer'];
  const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
  const deadline = setTimeout(() => child.kill('SIGKILL'), 30000);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Electron smoke test exited with ${code}`)));
    });
  } finally { clearTimeout(deadline); }
} finally {
  if (!peerExited) peer.kill('SIGTERM');
  const force = setTimeout(() => peer.kill('SIGKILL'), 5000);
  await peerExit; clearTimeout(force);
}
