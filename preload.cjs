const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tracker', {
  platform: process.platform,
  lookup: query => ipcRenderer.invoke('lookup', query),
  skills: id => ipcRenderer.invoke('skills', id),
  getLast: () => ipcRenderer.invoke('get-last'),
  getSelection: () => ipcRenderer.invoke('get-selection'),
  beatmap: (input, rate = 1) => ipcRenderer.invoke('beatmap', input, rate),
  launchLazer: () => ipcRenderer.invoke('launch-lazer'),
  openBeatmap: id => ipcRenderer.send('open-beatmap', id),
  onSelection: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('selection-changed', listener);
    return () => ipcRenderer.removeListener('selection-changed', listener);
  },
  openProfile: id => ipcRenderer.send('open-profile', id),
  hide: () => ipcRenderer.send('hide'),
  quit: () => ipcRenderer.send('quit'),
  onShow: callback => {
    ipcRenderer.on('show-search', () => callback());
  }
});
