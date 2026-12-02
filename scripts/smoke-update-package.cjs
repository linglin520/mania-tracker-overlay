'use strict';

// Use the built archive for both the disposable old installation and the update.
// Only the old installation's entry point and version are changed.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const manifest = require('../package.json');

const product = 'Mania-Tracker-Overlay';
const platform = process.platform;
const archiveName = {
  win32: `${product}-Windows-x64.zip`,
  darwin: `${product}-macOS-${process.arch}.zip`,
  linux: `${product}-Linux-x64.tar.gz`,
}[platform];
const previousVersion = '0.0.0';
const savedPlayer = { id: 42, username: 'PackageUpgradeSmoke' };
const savedState = { lastPlayer: savedPlayer.username, selectedPlayer: savedPlayer };

async function runOldApp(resources, restoredFile, expectedProfile) {
  const { app } = require('electron');
  const config = process.env.MANIA_PACKAGE_UPDATE_SMOKE;
  delete process.env.MANIA_PACKAGE_UPDATE_SMOKE;
  if (!config && !restoredFile) return app.exit(0);
  try {
    const { version } = require(path.join(resources, 'package.json'));
    assert.equal(version, previousVersion);
    const profile = fs.realpathSync(app.getPath('userData'));
    assert.equal(profile, fs.realpathSync(expectedProfile));
    assert.ok(app.requestSingleInstanceLock(), 'The old packaged app acquired the profile lock');
    await app.whenReady();
    const lastPlayerFile = path.join(profile, 'last-player.txt');
    const selectedPlayerFile = path.join(profile, 'scoreboard-player.json');
    if (config) {
      const { archive, stateFile, relaunchArgs } = JSON.parse(config);
      fs.writeFileSync(lastPlayerFile, savedPlayer.username);
      fs.writeFileSync(selectedPlayerFile, JSON.stringify(savedPlayer));

      const { prepareInstall, beginInstall } = require(path.join(resources, 'update-install', 'index.cjs'));
      const prepared = await prepareInstall({ archive, version: manifest.version, execPath: process.execPath, platform, relaunchArgs });
      // The new app's exclusive write cannot replace this incorrect acknowledgment.
      if (restoredFile) fs.writeFileSync(path.join(prepared.stage, 'health'), 'invalid test acknowledgment', { flag: 'wx' });
      fs.writeFileSync(stateFile, JSON.stringify({ stage: prepared.stage, lock: prepared.lock }));
      await beginInstall(prepared);
    } else {
      // This process was relaunched by rollback. Read the profile without changing it.
      const receipt = {
        pid: process.pid, version,
        profile: app.commandLine.getSwitchValue('user-data-dir'),
        debugPort: app.commandLine.getSwitchValue('remote-debugging-port'),
        lastPlayer: fs.readFileSync(lastPlayerFile, 'utf8'),
        selectedPlayer: JSON.parse(fs.readFileSync(selectedPlayerFile, 'utf8')),
      };
      fs.writeFileSync(restoredFile + '.tmp', JSON.stringify(receipt));
      fs.renameSync(restoredFile + '.tmp', restoredFile);
    }
    app.quit();
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
}

function extract(archive, destination) {
  const options = { stdio: 'inherit' };
  if (platform === 'win32') {
    // Use the two-argument API available in Windows PowerShell 5.1 and .NET Framework.
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
      '[IO.Compression.ZipFile]::ExtractToDirectory($env:MANIA_SMOKE_ZIP, $env:MANIA_SMOKE_DIR)'], {
      ...options, env: { ...process.env, MANIA_SMOKE_ZIP: archive, MANIA_SMOKE_DIR: destination },
    });
  } else if (platform === 'darwin') {
    execFileSync('/usr/bin/ditto', ['-x', '-k', archive, destination], options);
  } else {
    execFileSync('tar', ['-xzf', archive, '-C', destination], options);
  }
}

async function waitFor(check, description, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + description);
}

function pageScript(url, expression) {
  const socket = new WebSocket(url);
  const { promise, resolve, reject } = Promise.withResolvers();
  const signal = AbortSignal.timeout(5_000);
  socket.addEventListener('open', () => socket.send(JSON.stringify({
    id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true },
  })), { once: true });
  socket.addEventListener('message', event => {
    const { id, result, error } = JSON.parse(event.data);
    if (id !== 1) return;
    if (error || result?.exceptionDetails) reject(new Error(JSON.stringify(error ?? result.exceptionDetails)));
    else resolve(result.result.value);
  });
  socket.addEventListener('close', () => reject(new Error('The DevTools connection closed')));
  socket.addEventListener('error', () => reject(new Error('Could not connect to the packaged app through DevTools')));
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  return promise.finally(() => socket.close());
}

async function debugTargets(port) {
  const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1000) }).catch(() => null);
  return response?.ok ? response.json() : [];
}

async function findPanel(profile) {
  const portFile = path.join(profile, 'DevToolsActivePort');
  if (!fs.existsSync(portFile)) return null;
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
  if (!/^\d+$/.test(port)) return null;
  const targets = await debugTargets(port);
  return targets.find(target => target.type === 'page' && target.title.startsWith('Mania Tracker') &&
    /^file:\/\/.*\/ui\/index\.html$/.test(target.url))?.webSocketDebuggerUrl;
}

async function verifyNewPanel(profile) {
  return waitFor(async () => {
    const panel = await findPanel(profile);
    if (!panel) return null;
    const result = await pageScript(panel, `(async () => window.tracker && ({
      version: window.tracker.version,
      updater: (await window.tracker.getUpdateState()).status,
      lastPlayer: await window.tracker.getLast(),
      selectedPlayer: await window.tracker.getSelectedPlayer(),
    }))()`);
    if (!result) return null;
    assert.deepEqual(result, { version: manifest.version, updater: 'idle', ...savedState });
    return panel;
  }, 'the updated app to open its panel with the previous profile');
}

function stopTestApp(executable, profileArg) {
  // Fallback for a failed startup with no usable DevTools connection. Match both
  // the executable under this test's temporary directory and its unique profile.
  if (platform === 'win32') {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process -Filter "Name = \'ManiaTrackerOverlay.exe\'" | Where-Object { $_.ExecutablePath -eq $env:MANIA_SMOKE_EXE -and $_.CommandLine.Contains($env:MANIA_SMOKE_PROFILE) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'], {
      env: { ...process.env, MANIA_SMOKE_EXE: executable, MANIA_SMOKE_PROFILE: profileArg },
    });
  } else {
    const processes = execFileSync('ps', ['-ax', '-ww', '-o', 'pid=,command='], { encoding: 'utf8' });
    for (const line of processes.trim().split('\n')) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (match?.[2].startsWith(executable + ' ') && match[2].includes(profileArg)) {
        try { process.kill(Number(match[1])); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
  }
}

async function run({ rollback }) {
  assert.ok(archiveName, 'Run on a supported package platform');
  const archive = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'dist', archiveName));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mania package update ')));
  const bundle = path.join(root, product);
  const profile = path.join(root, 'existing profile');
  const profileArg = '--user-data-dir=' + profile;
  const stateFile = path.join(root, 'installer-state.json');
  const restoredFile = rollback ? path.join(root, 'restored.json') : null;
  const macBundle = path.join(bundle, manifest.productName + '.app');
  const resources = platform === 'darwin' ? path.join(macBundle, 'Contents', 'Resources', 'app') : path.join(bundle, 'resources', 'app');
  const appManifest = path.join(resources, 'package.json');
  const entry = path.join(resources, 'main.cjs');
  let executable, oldApp, panel;
  try {
    extract(archive, root);
    const originalManifest = JSON.parse(fs.readFileSync(appManifest, 'utf8'));
    const originalEntry = fs.readFileSync(entry, 'utf8');
    assert.equal(originalManifest.version, manifest.version);
    const oldManifest = { ...originalManifest, version: previousVersion };
    const oldEntry = 'require(' + JSON.stringify(__filename) + ').runOldApp(__dirname, ' +
      JSON.stringify(restoredFile) + ', ' + JSON.stringify(profile) + ');\n';
    fs.writeFileSync(appManifest, JSON.stringify(oldManifest));
    fs.writeFileSync(entry, oldEntry);
    fs.mkdirSync(profile);
    if (platform === 'darwin') {
      const plist = path.join(macBundle, 'Contents', 'Info.plist');
      const name = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
      executable = path.join(macBundle, 'Contents', 'MacOS', name);
      for (const key of ['CFBundleVersion', 'CFBundleShortVersionString']) {
        execFileSync('/usr/bin/plutil', ['-replace', key, '-string', previousVersion, plist]);
      }
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', macBundle], { stdio: 'inherit' });
    } else {
      executable = path.join(bundle, platform === 'win32' ? 'ManiaTrackerOverlay.exe' : 'ManiaTrackerOverlay');
    }
    const args = [profileArg];
    if (platform === 'linux' && process.env.SMOKE_NO_SANDBOX === '1') args.push('--no-sandbox');
    const relaunchArgs = [...args, '--remote-debugging-port=0'];
    const options = { cwd: root, stdio: 'inherit', env: {
      ...process.env, MANIA_PACKAGE_UPDATE_SMOKE: JSON.stringify({ archive, stateFile, relaunchArgs }),
    } };
    oldApp = spawn(executable, args, options);
    let spawnError;
    oldApp.on('error', error => { spawnError = error; });
    await waitFor(() => {
      if (spawnError) throw spawnError;
      return oldApp.exitCode !== null || oldApp.signalCode !== null;
    }, 'the old packaged process to exit');
    assert.equal(oldApp.exitCode, 0, 'The old app handed off to the installer and exited cleanly');
    const { stage, lock } = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.ok(stage && lock, 'The installer created a workspace and obtained its lock');
    if (rollback) {
      panel = await verifyNewPanel(profile);
      console.log('The candidate is running. Waiting for its blocked startup confirmation to time out.');
    }
    const log = path.join(stage, 'failure.log');
    await waitFor(() => !fs.existsSync(lock), 'the installer to release its lock').catch(error => {
      if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8').trim());
      throw error;
    });
    if (rollback) {
      const reason = fs.readFileSync(log, 'utf8');
      assert.match(reason, /did not confirm startup|未在时限内确认启动/, 'The candidate reached the health check timeout');
      assert.equal(fs.existsSync(path.join(stage, 'backup')), false, 'The backup was restored to the install path');
      assert.deepEqual(JSON.parse(fs.readFileSync(appManifest, 'utf8')), oldManifest, 'The previous version was restored');
      assert.equal(fs.readFileSync(entry, 'utf8'), oldEntry, 'The previous entry point was restored');
      await waitFor(() => fs.existsSync(restoredFile), 'the previous app to relaunch', 15_000);
      const { pid, ...receipt } = JSON.parse(fs.readFileSync(restoredFile, 'utf8'));
      assert.ok(Number.isInteger(pid) && pid !== oldApp.pid, 'The installer launched a new process for the old version');
      assert.deepEqual(receipt, { version: previousVersion, profile, debugPort: '0', ...savedState });
      const targets = await debugTargets(new URL(panel).port);
      assert.ok(targets.every(target => target.webSocketDebuggerUrl !== panel), 'The failed candidate process stopped');
      panel = null;
    } else {
      if (fs.existsSync(stage)) {
        const reason = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : 'The installer workspace was not removed.';
        throw new Error(reason);
      }
      assert.deepEqual(JSON.parse(fs.readFileSync(appManifest, 'utf8')), originalManifest, 'The updated package was committed');
      assert.equal(fs.readFileSync(entry, 'utf8'), originalEntry, 'The candidate archive replaced the old entry point');
      panel = await verifyNewPanel(profile);
    }
  } finally {
    if (oldApp?.exitCode === null && oldApp.signalCode === null) oldApp.kill();
    if (panel) await pageScript(panel, 'window.tracker.quit()').catch(() => {});
    if (executable) stopTestApp(executable, profileArg);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  const outcome = rollback ? 'the failed candidate stopped and the previous app relaunched with its profile' :
    'the new app confirmed startup and retained the previous profile';
  console.log('PASS: ' + archiveName + ': ' + outcome + '.');
}

if (require.main === module) {
  run({ rollback: false }).then(() => run({ rollback: true })).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  module.exports = { runOldApp };
}
