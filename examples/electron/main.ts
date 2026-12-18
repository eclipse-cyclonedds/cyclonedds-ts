import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { DdsService, settingsFromEnvironment } from './dds-service.js';
import type { PublishResult } from './contracts.js';

const page = new URL('../renderer/index.html', import.meta.url);
const preload = fileURLToPath(new URL('../preload.cjs', import.meta.url));
const smoke = process.argv.includes('--smoke-test');
let window: BrowserWindow | undefined;
let service: DdsService | undefined;
let shutdown: Promise<void> | undefined;
const stop = () => shutdown ??= service?.stop() ?? Promise.resolve();

function authorize(event: IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== page.href)
    throw new Error('IPC request rejected');
}
ipcMain.handle('dds:get-state', event => { authorize(event); return service!.state(); });
ipcMain.handle('dds:publish', (event, text: unknown): PublishResult => {
  authorize(event);
  try { service!.publish(text); return { ok: true }; }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
});

async function createWindow(): Promise<void> {
  window = new BrowserWindow({
    width: 960, height: 720, minWidth: 640, minHeight: 560, show: !smoke,
    title: 'Cyclone DDS Chat', backgroundColor: '#f4f6fa',
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('closed', () => { window = undefined; void stop().catch(console.error); });
  shutdown = undefined;
  service = new DdsService(settingsFromEnvironment(),
    message => { if (window && !window.webContents.isDestroyed()) window.webContents.send('dds:message', message); },
    state => { if (window && !window.webContents.isDestroyed()) window.webContents.send('dds:state', state); });
  service.start();
  await window.loadURL(page.href);
}

/** Exercises actual renderer events, the preload bridge, native DDS, and receive delivery. */
async function smokeTest(): Promise<void> {
  const result = await window!.webContents.executeJavaScript(`(async () => {
    const deadline = Date.now() + 15000;
    while (document.body.dataset.connection !== 'connected') {
      if (Date.now() > deadline) throw new Error(document.querySelector('#error').textContent || 'DDS connection timeout');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (typeof window.require !== 'undefined') throw new Error('Renderer has Node integration enabled');
    const invalid = await window.dds.publish('x'.repeat(257));
    if (invalid.ok) throw new Error('Invalid IPC payload was accepted');
    document.querySelector('#message').value = 'Electron DDS smoke test';
    document.querySelector('#message').dispatchEvent(new Event('input'));
    document.querySelector('#publish-form').requestSubmit();
    while (![...document.querySelectorAll('.message-text')].some(item => item.textContent === 'Electron DDS smoke test')) {
      if (Date.now() > deadline) throw new Error('Renderer did not receive the published DDS sample');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (${process.argv.includes('--expect-peer')}) {
      while (!document.querySelector('#messages li:not(.own)')) {
        if (Date.now() > deadline) throw new Error('Renderer did not receive a sample from the separate Node.js peer');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    return { received: true, isolated: true, externalPeer: ${process.argv.includes('--expect-peer')} };
  })()`, true);
  if (process.env.ELECTRON_DDS_SCREENSHOT) await writeFile(process.env.ELECTRON_DDS_SCREENSHOT, (await window!.webContents.capturePage()).toPNG());
  console.log('ELECTRON_DDS_SMOKE_OK', JSON.stringify(result));
}

// Let the entry module finish loading before waiting for Electron's ready event.
void app.whenReady().then(async () => {
  await createWindow();
  if (smoke) {
    try { await smokeTest(); await stop(); app.exit(0); }
    catch (error) { console.error(error); await stop(); app.exit(1); }
  }
}).catch(async error => { console.error(error); await stop(); app.exit(1); });
app.on('activate', () => { if (!window && !smoke) void createWindow().catch(console.error); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
let quitting = false;
app.on('before-quit', event => {
  if (!quitting) { quitting = true; event.preventDefault(); void stop().finally(() => app.quit()); }
});
