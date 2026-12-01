'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const bundleId = 'sh.ppy.osu.lazer';
const variable = 'OSU_WEBSOCKET_SERVER';
let chosenPath;
let pending;

async function isFile(file) {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}

async function windowsGame(candidate) {
  if (path.basename(candidate).toLowerCase() !== 'osu!.exe' || !await isFile(candidate)) return null;
  const parent = path.dirname(candidate);
  // The launcher in the installation root can point to Velopack's current build.
  for (const dir of [parent, path.join(parent, 'current')]) {
    const exe = path.join(dir, 'osu!.exe');
    try {
      const metadata = await fs.readFile(path.join(dir, 'sq.version'), 'utf8');
      if (/<id>osulazer<\/id>/i.test(metadata) && /<mainExe>osu!\.exe<\/mainExe>/i.test(metadata) &&
          await isFile(exe) && await isFile(path.join(dir, 'osu.Game.dll'))) return exe;
    } catch { /* stable and installer stubs do not contain a lazer package manifest */ }
  }
  return null;
}

async function macGame(candidate) {
  if (path.extname(candidate).toLowerCase() !== '.app') return null;
  try {
    const info = path.join(candidate, 'Contents', 'Info.plist');
    const { stdout } = await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', info]);
    const plist = JSON.parse(stdout);
    if (plist.CFBundleIdentifier !== bundleId || plist.CFBundleExecutable !== 'osu!') return null;
    const executable = path.join(candidate, 'Contents/MacOS/osu!');
    await fs.access(executable, fs.constants.X_OK);
    return await isFile(executable) ? candidate : null;
  } catch { return null; }
}

async function isRunning(platform) {
  if (platform === 'darwin') {
    // Query AppKit directly without sending Apple Events to osu! or System Events.
    const script = `ObjC.import('AppKit'); String($.NSRunningApplication.runningApplicationsWithBundleIdentifier('${bundleId}').count)`;
    const { stdout } = await exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 10000 });
    if (!/^\d+$/.test(stdout.trim())) throw new Error('无法读取游戏进程');
    return Number(stdout) > 0;
  }

  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$games = @(Get-CimInstance Win32_Process -Filter "Name = \'osu!.exe\'" | ForEach-Object { if ($_.ExecutablePath) { $_.ExecutablePath } else { \'?\' } })',
    'ConvertTo-Json -InputObject $games -Compress'
  ].join('\n');
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
  const games = JSON.parse(stdout.replace(/^\uFEFF/, ''));
  for (const game of games) {
    if (game === '?') throw new Error('无法读取游戏进程');
    // This also catches running development builds and older lazer installations.
    const dir = path.dirname(game);
    if (await isFile(path.join(dir, 'osu.Game.dll')) && await isFile(path.join(dir, 'osu!.runtimeconfig.json'))) return true;
    if (await windowsGame(game)) return true;
  }
  return false;
}

function defaults(platform) {
  if (platform === 'darwin') return ['/Applications/osu!.app', path.join(os.homedir(), 'Applications/osu!.app')];
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const install = path.join(local, 'osulazer');
  return [path.join(install, 'current', 'osu!.exe'), path.join(install, 'osu!.exe')];
}

async function pick(parentWindow, platform) {
  const { dialog } = require('electron');
  const mac = platform === 'darwin';
  const options = {
    title: mac ? '选择 osu!lazer 的应用程序' : '选择 osu!lazer 安装目录中的 osu!.exe',
    filters: [{ name: 'osu!lazer', extensions: [mac ? 'app' : 'exe'] }],
    properties: ['openFile']
  };
  const result = parentWindow ? await dialog.showOpenDialog(parentWindow, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : result.filePaths[0];
}

async function startGame(platform, game) {
  if (platform === 'darwin') {
    // Launch Services passes this variable to this app launch only.
    await exec('/usr/bin/open', ['--env', variable + '=1', '-a', game], { timeout: 15000 });
  } else {
    const child = spawn(game, [], { cwd: path.dirname(game), detached: true, stdio: 'ignore', env: { ...process.env, [variable]: '1' } });
    await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
    child.unref();
  }
}

const native = { platform: process.platform, isRunning, defaults, pick, validate: (p, file) => p === 'darwin' ? macGame(file) : windowsGame(file), startGame };

async function launch(parentWindow, api = native) {
  const platform = api.platform;
  if (!['win32', 'darwin'].includes(platform)) throw new Error('请在 Windows 或 macOS 上启动 osu!lazer。');
  async function running() {
    try { return await api.isRunning(platform); }
    catch { throw new Error('无法确认 osu!lazer 的运行状态。请确认游戏已退出后再试。'); }
  }
  const alreadyRunning = { status: 'running', message: 'osu!lazer 正在运行。请从游戏菜单正常退出，再点此启动以连接选图。' };
  if (await running()) return alreadyRunning;
  let game;
  for (const candidate of [chosenPath, ...api.defaults(platform)].filter(Boolean)) {
    game = await api.validate(platform, candidate);
    if (game) break;
  }
  if (!game) {
    let selected;
    try { selected = await api.pick(parentWindow, platform); }
    catch { throw new Error('无法打开文件选择器，请稍后重试。'); }
    if (!selected) return { status: 'cancelled', message: '已取消选择游戏。' };
    game = await api.validate(platform, selected);
    if (!game) throw new Error(platform === 'darwin' ? '请选择官方 osu!lazer 的 .app。' : '请选择 osu!lazer 安装目录 current 中的 osu!.exe。');
    if (await running()) return alreadyRunning;
  }
  try { await api.startGame(platform, game); }
  catch { throw new Error('启动 osu!lazer 失败。请确认游戏已正常安装且可以打开。'); }
  chosenPath = game;
  return { status: 'started', message: '已请求启动 osu!lazer，选图后会自动连接。' };
}

function launchLazer(parentWindow) {
  if (!pending) pending = launch(parentWindow).finally(() => { pending = null; });
  return pending;
}

module.exports = { launchLazer, launch, windowsGame, macGame, isRunning, startGame };
