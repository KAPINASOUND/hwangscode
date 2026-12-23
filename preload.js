const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hwangsApp', {
  winBuild: ipcRenderer.sendSync('build'),
  sources: () => ipcRenderer.invoke('sources'),
  pick: (id, audio) => ipcRenderer.invoke('pick', id, audio),
  pipPrepare: (o) => ipcRenderer.invoke('pip-prepare', o),
  pipSet: (o) => ipcRenderer.send('pip-set', o),
  pipAspect: (a) => ipcRenderer.send('pip-aspect', a),
  overPrepare: (corner) => ipcRenderer.invoke('over-prepare', corner),
  muteKey: (key) => ipcRenderer.invoke('mute-key', key),
  onMute: (fn) => ipcRenderer.on('mute', () => fn()),
  autostart: (on) => ipcRenderer.send('autostart', on),
  onUpdate: (fn) => ipcRenderer.on('update', (_e, v) => fn(v)),
  version: ipcRenderer.sendSync('version'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  onUpdateError: (fn) => ipcRenderer.on('update-error', () => fn()),
  install: () => ipcRenderer.send('install'),
  onPip: (fn) => ipcRenderer.on('pip', (_e, type, v) => fn(type, v)),
});
