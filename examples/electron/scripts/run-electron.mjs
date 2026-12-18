import executable from 'electron';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const env = { ...process.env };
// Some IDE terminals inherit this flag from their own Electron host.
// This child is the desktop app, so it must run in normal Electron mode.
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [fileURLToPath(new URL('../', import.meta.url)), ...process.argv.slice(2)], { env, stdio: 'inherit' });
const deadline = process.argv.includes('--smoke-test') ? setTimeout(() => { console.error('Electron smoke test timed out'); child.kill('SIGKILL'); }, 30000) : undefined;
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('close', code => { clearTimeout(deadline); process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
