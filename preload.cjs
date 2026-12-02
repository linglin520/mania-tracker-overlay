const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tracker', {
  platform: process.platform,
  version: process.argv.find(arg => arg.startsWith('--mania-overlay-version='))?.split('=')[1],
  nativeWayland: process.argv.includes('--mania-wayland'),
  lookup: (query, rememberForScores = false) => ipcRenderer.invoke('lookup', query, rememberForScores),
  skills: id => ipcRenderer.invoke('skills', id),
  getLast: () => ipcRenderer.invoke('get-last'),
  getSelectedPlayer: () => ipcRenderer.invoke('get-selected-player'),
  getSelection: () => ipcRenderer.invoke('get-selection'),
  beatmap: (input, rate = 1) => ipcRenderer.invoke('beatmap', input, rate),
  rework: (input, rate = 1, options = {}, token) => ipcRenderer.invoke('rework', input, rate, options, token),
  cancelRework: token => ipcRenderer.send('cancel-rework', token),
  openProject: () => ipcRenderer.invoke('open-project'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  openLatestRelease: () => ipcRenderer.invoke('open-latest-release'),
  mapScores: (id, userId = null) => ipcRenderer.invoke('map-scores', id, userId),
  recommendMaps: id => ipcRenderer.invoke('recommend-maps', id),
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
