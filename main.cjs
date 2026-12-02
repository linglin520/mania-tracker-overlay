const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, net, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const stats = require('./stats.cjs');
const { lookupBeatmap } = require('./map-stats.cjs');
const { getMapScores, drawSimilarMaps } = require('./board-draw.cjs');
const { lookupRework } = require('./rework.cjs');
const { version } = require('./package.json');
const { startSelection } = require('./selection.cjs');
const { launchLazer } = require('./lazer-launch.cjs');
const { pathToFileURL } = require('node:url');
const { checkForUpdates, downloadUpdate, latestReleasePage } = require('./updates.cjs');
const { createUpdateManager } = require('./update-manager.cjs');
const { prepareInstall, beginInstall, cleanupInstall, confirmInstalledUpdate } = require('./update-install/index.cjs');

const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
const ozonePlatform = app.commandLine.getSwitchValue('ozone-platform');
const isWayland = isLinux && (ozonePlatform === 'wayland' ||
  ((!ozonePlatform || ozonePlatform === 'auto') && (process.env.XDG_SESSION_TYPE === 'wayland' ||
    (!process.env.DISPLAY && Boolean(process.env.WAYLAND_DISPLAY)))));
if (isLinux) app.setDesktopName('io.github.linglin520.ManiaTrackerOverlay.desktop');
const restoredAfterUpdate = process.env.MANIA_OVERLAY_UPDATE_RESTORED === '1';
delete process.env.MANIA_OVERLAY_UPDATE_RESTORED;
const shortcut = isMac ? 'Control+Option+M' : 'Control+Alt+M';
const windowLevel = isMac ? 'floating' : 'pop-up-menu';
const reworkRequests = new WeakMap();
let panel;
let lastSearch;
let searchSequence = 0;
let selection = { status: 'waiting', beatmapId: null };
let stopSelection;
let reconnectTimer;
const paused = { status: 'paused', beatmapId: null };

function publishSelection(next) {
  selection = next;
  if (next.playing) cancelRework(panel.webContents);
  panel.webContents.send('selection-changed', next);
}

function resumeSelection() {
  if (stopSelection || !panel || panel.isDestroyed() || !panel.isVisible() || panel.isMinimized() ||
    (isMac && app.isHidden())) return;
  let reconnecting = selection.status !== 'waiting';
  stopSelection = startSelection(next => {
    clearTimeout(reconnectTimer);
    if (reconnecting && next.status === 'waiting' && !next.playing) {
      // Allow the sources to send their first snapshot before discarding the visible card.
      reconnectTimer = setTimeout(() => publishSelection(next), 1500);
    } else {
      publishSelection(next);
    }
    reconnecting = false;
  }, { useTosu: app.commandLine.hasSwitch('tosu') });
}

function suspendSelection() {
  clearTimeout(reconnectTimer);
  if (!stopSelection) return;
  stopSelection();
  stopSelection = null;
  if (!panel || panel.isDestroyed() || panel.webContents.isDestroyed()) return;
  cancelRework(panel.webContents);
  panel.webContents.send('selection-changed', paused);
}

function cancelRework(contents, token) {
  const request = reworkRequests.get(contents);
  if (!request || (token !== undefined && token !== request.token)) return;
  reworkRequests.delete(contents);
  request.controller.abort();
}

function placeOnDisplay(display) {
  const area = display.workArea;
  const current = panel.getBounds();
  const width = Math.min(current.width, area.width);
  const height = Math.min(current.height, area.height);
  panel.setBounds({
    x: area.x + Math.max(0, area.width - width - 20),
    y: area.y + Math.min(20, area.height - height),
    width,
    height
  });
}

function showPanel() {
  if (!panel || panel.isDestroyed()) {
    if (app.isReady()) createPanel();
    return;
  }
  if (isMac && app.isHidden()) app.show();
  if (!isWayland) {
    if (panel.isMinimized()) panel.restore();
    const target = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (screen.getDisplayMatching(panel.getBounds()).id !== target.id) placeOnDisplay(target);
  }
  panel.show();
  resumeSelection();
  if (!isWayland) panel.setAlwaysOnTop(true, windowLevel);
  panel.focus();
  panel.webContents.send('show-search');
}

function hidePanel() {
  suspendSelection();
  if (isMac) app.hide();
  else if (isWayland) panel.hide();
  else panel.minimize();
}

function togglePanel() {
  if (panel && !panel.isDestroyed() && panel.isVisible() && (isWayland || !panel.isMinimized()) && !(isMac && app.isHidden())) {
    hidePanel();
  } else {
    showPanel();
  }
}

function createPanel() {
  panel = new BrowserWindow({
    title: 'Mania Tracker Overlay',
    width: 460,
    height: 610,
    minWidth: 330,
    minHeight: 340,
    frame: false,
    fullscreenable: !isMac,
    show: false,
    icon: path.join(__dirname, 'ui', 'icon.png'),
    backgroundColor: '#211923',
    alwaysOnTop: !isWayland,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: ['--mania-overlay-version=' + version, ...(isWayland ? ['--mania-wayland'] : []),
        ...(restoredAfterUpdate ? ['--mania-update-restored'] : [])],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  if (isMac) {
    // Asking Electron to float over native full-screen apps hides its Dock icon.
    // Joining ordinary Spaces keeps the panel reachable from the Dock.
    panel.setVisibleOnAllWorkspaces(true);
  }
  panel.on('show', resumeSelection);
  panel.on('hide', suspendSelection);
  panel.on('minimize', suspendSelection);
  panel.on('closed', suspendSelection);
  panel.on('restore', () => {
    resumeSelection();
    // A window manager can finish its restore animation after Electron reports it.
    setTimeout(() => {
      if (!isWayland && panel && !panel.isDestroyed() && panel.isVisible() && !panel.isMinimized()) {
        panel.setAlwaysOnTop(true, windowLevel);
      }
    }, 400);
  });
  if (!isWayland) placeOnDisplay(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  panel.webContents.on('will-navigate', event => event.preventDefault());
  const contents = panel.webContents;
  contents.on('render-process-gone', () => cancelRework(contents));
  contents.once('destroyed', () => cancelRework(contents));
  panel.once('ready-to-show', () => {
    showPanel();
    if (!process.env.MANIA_OVERLAY_UPDATE_ACK) return;
    // Only a running instance that has loaded the packaged UI can accept the update.
    void panel.webContents.executeJavaScript("document.readyState !== 'loading' && !!document.querySelector('#about-check-update') && typeof window.tracker?.getUpdateState === 'function'")
      .then(ready => { if (ready) return confirmInstalledUpdate(); }).catch(() => {});
  });
  panel.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function bindUpdates() {
  const userData = app.getPath('userData');
  const relaunchArgs = ['--user-data-dir=' + userData];
  if (app.commandLine.hasSwitch('tosu')) relaunchArgs.push('--tosu');
  if (isLinux && ozonePlatform) relaunchArgs.push('--ozone-platform=' + ozonePlatform);
  const updates = createUpdateManager({
    packaged: app.isPackaged, restored: restoredAfterUpdate,
    check: () => checkForUpdates(version, net.fetch),
    download: (asset, archive, progress, signal) => downloadUpdate(asset, archive, undefined, progress, signal),
    prepare: options => prepareInstall({ ...options, execPath: process.execPath, platform: process.platform, userData, relaunchArgs }),
    install: beginInstall,
    cleanup: cleanupInstall,
    restart: () => app.quit(),
    notify: state => {
      if (panel && !panel.isDestroyed() && !panel.webContents.isDestroyed()) panel.webContents.send('update-state', state);
    }
  });
  const panelFile = path.join(__dirname, 'ui', 'index.html');
  const panelUrls = new Set([panelFile, fs.realpathSync.native(panelFile)].map(file => pathToFileURL(file).href));
  for (const [channel, handler] of Object.entries({
    'get-update-state': updates.getState, 'check-for-updates': updates.check, 'download-update': updates.download,
    'cancel-update': updates.cancel, 'install-update': updates.install,
    'open-latest-release': () => shell.openExternal(latestReleasePage),
  })) {
    ipcMain.handle(channel, ({ sender, senderFrame }, autoInstall) => {
      if (!panel || panel.isDestroyed() || sender !== panel.webContents || !senderFrame ||
          senderFrame !== sender.mainFrame || !panelUrls.has(senderFrame.url)) throw new Error('更新操作仅可从浮窗内执行。');
      return channel === 'download-update' ? handler(autoInstall === true) : handler();
    });
  }
  let shutdown;
  app.on('before-quit', event => {
    if (!updates.hasLocalWork()) return;
    event.preventDefault();
    shutdown ??= updates.dispose().catch(() => {}).finally(() => app.quit());
  });
}

function bindPanel() {
  const stateFile = path.join(app.getPath('userData'), 'last-player.txt');
  const selectedFile = path.join(app.getPath('userData'), 'scoreboard-player.json');
  let selectedPlayer = null;
  let selectedSequence = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(selectedFile, 'utf8'));
    if (Number.isSafeInteger(saved?.id) && saved.id > 0 && typeof saved.username === 'string' && saved.username.trim()) {
      selectedPlayer = { id: saved.id, username: saved.username };
    }
  } catch {
    // The first explicit player search sets the scoreboard player.
  }
  try {
    lastSearch = fs.readFileSync(stateFile, 'utf8').trim().slice(0, 64);
  } catch {
    lastSearch = '';
  }
  ipcMain.handle('get-last', () => lastSearch);
  ipcMain.handle('get-selected-player', () => selectedPlayer);
  ipcMain.handle('get-selection', () => stopSelection ? selection : paused);
  ipcMain.handle('beatmap', (_event, input, rate) => lookupBeatmap(input, net.fetch, rate));
  ipcMain.handle('rework', async ({ sender }, input, rate, options, token) => {
    if (!panel || panel.isDestroyed() || sender !== panel.webContents ||
      !panel.isVisible() || panel.isMinimized() || (isMac && app.isHidden()) || selection.playing === true) return null;
    cancelRework(sender);
    const request = { token, controller: new AbortController() };
    reworkRequests.set(sender, request);
    try {
      return await lookupRework(input, rate, net.fetch, options, undefined, request.controller.signal);
    } catch (error) {
      if (request.controller.signal.aborted) return null;
      throw error;
    } finally {
      if (reworkRequests.get(sender) === request) reworkRequests.delete(sender);
    }
  });
  ipcMain.on('cancel-rework', ({ sender }, token) => {
    if (Number.isSafeInteger(token)) cancelRework(sender, token);
  });
  ipcMain.handle('open-project', () => shell.openExternal('https://github.com/linglin520/mania-tracker-overlay'));
  bindUpdates();
  ipcMain.handle('map-scores', (_event, input, userId) => getMapScores(input, userId, net.fetch));
  ipcMain.handle('recommend-maps', (_event, input) => drawSimilarMaps(input, net.fetch));
  ipcMain.handle('launch-lazer', () => launchLazer(panel));
  ipcMain.on('open-beatmap', (_event, id) => {
    if (Number.isSafeInteger(id) && id > 0) {
      shell.openExternal('https://mania-tracker.com/maps?map=' + id).catch(() => {});
    }
  });
  ipcMain.handle('lookup', async (_event, query, rememberForScores) => {
    const sequence = ++searchSequence;
    const choice = rememberForScores === true ? ++selectedSequence : null;
    const profile = await stats.lookup(query, net.fetch);
    if (choice === selectedSequence) {
      selectedPlayer = { id: profile.id, username: profile.username };
      try {
        fs.writeFileSync(selectedFile, JSON.stringify(selectedPlayer), 'utf8');
      } catch {
        // Keep the selection in memory when the user data directory is read-only.
      }
    }
    if (sequence === searchSequence && lastSearch !== profile.username) {
      lastSearch = profile.username;
      try {
        fs.writeFileSync(stateFile, lastSearch, 'utf8');
      } catch {
        // The in-memory value is still available for this session.
      }
    }
    return profile;
  });
  ipcMain.handle('skills', (_event, id) => stats.skills(id, net.fetch));
  ipcMain.on('open-profile', (_event, id) => {
    if (Number.isSafeInteger(id) && id > 0) {
      shell.openExternal('https://mania-tracker.com/player/' + id).catch(() => {});
    }
  });
  ipcMain.on('hide', hidePanel);
  ipcMain.on('quit', () => app.quit());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showPanel);
  app.whenReady().then(() => {
    bindPanel();
    createPanel();
    if (isMac) {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu', submenu: [
          { label: '显示统计面板', click: showPanel },
          { label: '收起统计面板', accelerator: 'Command+W', click: hidePanel },
          { type: 'separator' },
          { role: 'minimize' },
          { role: 'front' }
        ] }
      ]));
      app.on('activate', showPanel);
      app.on('did-become-active', resumeSelection);
      app.on('did-resign-active', () => {
        setImmediate(() => { if (app.isHidden()) suspendSelection(); });
      });
    }
    if (!globalShortcut.register(shortcut, togglePanel)) {
      dialog.showMessageBox(panel, {
        type: 'info',
        message: (isMac ? 'Control + Option + M' : 'Ctrl + Alt + M') + ' 当前不可用',
        detail: isLinux
          ? '从应用菜单重新打开面板，或再次运行同一个程序。请在系统快捷键设置中检查占用或授权。'
          : '你可以从' + (isMac ? '程序坞' : '任务栏') + '打开面板，按 Esc 收起。释放这个快捷键后，重新启动面板即可。'
      });
    }
  });
  app.on('will-quit', () => {
    suspendSelection();
    globalShortcut.unregisterAll();
  });
  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });
}
