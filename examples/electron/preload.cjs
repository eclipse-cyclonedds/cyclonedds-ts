const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') throw new TypeError('Expected callback');
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
contextBridge.exposeInMainWorld('dds', {
  getState: () => ipcRenderer.invoke('dds:get-state'),
  publish: text => ipcRenderer.invoke('dds:publish', text),
  onMessage: callback => subscribe('dds:message', callback),
  onState: callback => subscribe('dds:state', callback)
});
