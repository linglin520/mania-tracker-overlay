const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tracker', {
  platform: process.platform,
  lookup: query => ipcRenderer.invoke('lookup', query),
  skills: id => ipcRenderer.invoke('skills', id),
  getLast: () => ipcRenderer.invoke('get-last'),
  openProfile: id => ipcRenderer.send('open-profile', id),
  hide: () => ipcRenderer.send('hide'),
  quit: () => ipcRenderer.send('quit'),
  onShow: callback => {
    ipcRenderer.on('show-search', () => callback());
  }
});
