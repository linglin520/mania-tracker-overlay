const { app, BrowserWindow, dialog, globalShortcut, ipcMain, net, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const stats = require('./stats.cjs');

const shortcut = 'Control+Alt+M';
let panel;
let lastSearch;
let searchSequence = 0;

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
  if (!panel || panel.isDestroyed()) return;
  const target = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (panel.isMinimized()) panel.restore();
  if (screen.getDisplayMatching(panel.getBounds()).id !== target.id) placeOnDisplay(target);
  panel.show();
  panel.setAlwaysOnTop(true, 'pop-up-menu');
  panel.focus();
  panel.webContents.send('show-search');
}

function createPanel() {
  panel = new BrowserWindow({
    title: 'Mania Tracker Overlay',
    width: 460,
    height: 610,
    minWidth: 330,
    minHeight: 340,
    frame: false,
    show: false,
    icon: path.join(__dirname, 'ui', 'icon.png'),
    backgroundColor: '#211923',
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  panel.on('restore', () => {
    // A window manager can finish its restore animation after Electron reports it.
    setTimeout(() => {
      if (!panel.isDestroyed() && panel.isVisible() && !panel.isMinimized()) {
        panel.setAlwaysOnTop(true, 'pop-up-menu');
      }
    }, 400);
  });
  placeOnDisplay(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  panel.webContents.on('will-navigate', event => event.preventDefault());
  panel.once('ready-to-show', showPanel);
  panel.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function bindPanel() {
  const stateFile = path.join(app.getPath('userData'), 'last-player.txt');
  try {
    lastSearch = fs.readFileSync(stateFile, 'utf8').trim().slice(0, 64);
  } catch {
    lastSearch = '';
  }
  ipcMain.handle('get-last', () => lastSearch);
  ipcMain.handle('lookup', async (_event, query) => {
    const sequence = ++searchSequence;
    const profile = await stats.lookup(query, net.fetch);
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
  ipcMain.on('hide', () => panel.minimize());
  ipcMain.on('quit', () => app.quit());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showPanel);
  app.whenReady().then(() => {
    bindPanel();
    createPanel();
    if (!globalShortcut.register(shortcut, () => {
      if (panel.isVisible() && !panel.isMinimized()) panel.minimize();
      else showPanel();
    })) {
      dialog.showMessageBox(panel, {
        type: 'info',
        message: 'Ctrl + Alt + M 当前不可用',
        detail: '你可以用任务栏打开面板，按 Esc 收起。释放这个快捷键后，重新启动面板即可。'
      });
    }
  });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
