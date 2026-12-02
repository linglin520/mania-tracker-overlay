'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { extractArchive, powershellPath, product } = require('./archive.cjs');
const { canonicalPath, confirmInstalledUpdate, inventory, processExists, releaseLock, samePath, windowsPath } = require('./files.cjs');

const run = promisify(execFile);
const packageName = 'mania-tracker-overlay';
const appName = 'Mania Tracker Overlay';
const bundleId = 'io.github.linglin520.maniatrackeroverlay';
const numericVersion = /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}$/;
const installations = new WeakMap();
const metadataOptions = { timeout: 45_000, windowsHide: true, maxBuffer: 1024 * 1024 };
const diagnosticLimit = 4096;

function manual(reason, options) {
  return new Error(reason + ' 请下载发行包手动更新。', options);
}

async function readJson(file) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > 512 * 1024) throw manual('应用文件清单无效。');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function validateMetadata(target, platform, expected) {
  const appDir = path.join(target, platform === 'darwin' ? 'Contents/Resources/app' : 'resources/app');
  const [manifest, main] = await Promise.all([readJson(path.join(appDir, 'package.json')), fs.lstat(path.join(appDir, 'main.cjs'))]);
  if (manifest.name !== packageName || manifest.productName !== appName || manifest.main !== 'main.cjs' || !main.isFile() || !main.size ||
      !numericVersion.test(manifest.version) || (expected !== undefined && manifest.version !== expected)) {
    throw manual('无法确认应用身份或发行包版本。');
  }
  return manifest.version;
}

async function validateExecutable(file, platform) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size < 64 || (platform !== 'win32' && !(info.mode & 0o100))) {
    throw manual('发行包缺少可运行的入口。');
  }
  if (platform === 'darwin') {
    const { stdout } = await run('/usr/bin/lipo', ['-archs', file], metadataOptions);
    if (stdout.trim() !== { x64: 'x86_64', arm64: 'arm64' }[process.arch]) throw manual('发行包 CPU 架构与当前程序不匹配。');
    return;
  }
  const fd = await fs.open(file, 'r');
  try {
    const header = Buffer.alloc(64);
    await fd.read(header, 0, 64, 0);
    if (platform === 'linux' && (header.toString('hex', 0, 6) !== '7f454c460201' || header.readUInt16LE(18) !== 62)) {
      throw manual('发行包缺少 Linux x86-64 入口。');
    }
    if (platform === 'win32') {
      const offset = header.readUInt32LE(60);
      const signature = Buffer.alloc(6);
      if (header.readUInt16LE(0) !== 0x5a4d || offset < 64 || offset > info.size - 6) throw manual('发行包缺少 Windows x64 入口。');
      await fd.read(signature, 0, 6, offset);
      if (signature.readUInt32LE(0) !== 0x4550 || signature.readUInt16LE(4) !== 0x8664) throw manual('发行包缺少 Windows x64 入口。');
    }
  } finally { await fd.close(); }
}

async function verifyBundle(bundle, expectedVersion) {
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], metadataOptions);
  const info = JSON.parse(stdout);
  if (info.CFBundleIdentifier !== bundleId || info.CFBundleExecutable !== 'Electron' ||
      info.CFBundleVersion !== expectedVersion || info.CFBundleShortVersionString !== expectedVersion) {
    throw manual('macOS 应用标识或发行包版本不匹配。');
  }
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], metadataOptions);
}

async function findTarget(execPath, platform) {
  let executable = path.resolve(execPath);
  const entry = platform === 'darwin' ? 'Contents/MacOS/Electron' : platform === 'win32' ? 'ManiaTrackerOverlay.exe' : 'ManiaTrackerOverlay';
  let target = platform === 'darwin' ? path.resolve(executable, '../../..') : path.dirname(executable);
  const invalidTarget = () => manual('应用没有位于可独立替换的安装位置。Windows 或 Linux 请解压到 Mania-Tracker-Overlay 文件夹。');
  if (!(await fs.lstat(target)).isDirectory()) throw invalidTarget();
  if (platform === 'win32') {
    // Windows may launch from an 8.3 path. Resolve long names only after checking
    // the original directory and file themselves, so links cannot become targets.
    if (!(await fs.lstat(executable)).isFile()) throw invalidTarget();
    for (let directory = path.dirname(target); directory !== path.dirname(directory); directory = path.dirname(directory)) {
      if (!(await fs.lstat(directory)).isDirectory()) throw invalidTarget();
    }
    [target, executable] = await Promise.all([canonicalPath(target, platform), canonicalPath(executable, platform)]);
  } else if (!samePath(await canonicalPath(target, platform), target, platform)) throw invalidTarget();
  if (!samePath(path.join(target, entry), executable, platform) ||
      (platform === 'darwin' ? path.extname(target) !== '.app' : !samePath(path.basename(target), product, platform))) {
    throw invalidTarget();
  }
  await validateExecutable(executable, platform);
  return { target, executable, entry };
}

async function verifyProfile(target, args, userData, platform) {
  const profiles = args.flatMap((arg, index) => arg === '--user-data-dir' ? [args[index + 1]] :
    arg.startsWith('--user-data-dir=') ? [arg.slice('--user-data-dir='.length)] : []);
  if (userData !== undefined) profiles.push(userData);
  const key = location => platform === 'win32' ? windowsPath(location).toLowerCase() :
    platform === 'darwin' ? location.toLowerCase() : location;
  const targetKey = key(target);
  const inside = location => {
    const relative = path.relative(targetKey, key(location));
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
  };
  for (const profile of profiles) {
    if (typeof profile !== 'string' || !profile) throw manual('无法确认用户数据目录。');
    let existing = path.resolve(profile);
    if (inside(existing)) throw manual('用户数据位于安装目录内。');
    while (true) {
      const parent = path.dirname(existing);
      try {
        if (inside(await canonicalPath(existing, platform))) throw manual('用户数据位于安装目录内。');
        if (platform !== 'win32') break;
      } catch (error) {
        if (error.code !== 'ENOENT' || parent === existing) throw error;
      }
      if (parent === existing) break;
      existing = parent;
    }
  }
}

async function ownedPaths(target, platform, incoming) {
  try {
    const owned = await readJson(path.join(target, 'resources/app/installed-files.json'));
    if (owned.schema !== 1 || !Array.isArray(owned.paths) || owned.paths.length > 4096 || owned.paths.some(name =>
      typeof name !== 'string' || name.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part)))) {
      throw manual('本机应用文件清单无法验证。');
    }
    return new Set(owned.paths.map(name => platform === 'win32' ? name.normalize('NFC').toLowerCase() : name));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return new Set((await inventory(incoming, platform)).map(item => item[0]));
  }
}

async function recoverOrphan(lock, target) {
  const lockInfo = await fs.lstat(lock);
  if (!lockInfo.isDirectory() || !samePath(await canonicalPath(lock), lock)) return false;
  const guard = path.join(lock, 'recovering');
  const stale = info => Date.now() - info.mtimeMs > 120_000;
  try {
    await fs.mkdir(guard, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST' || !stale(await fs.lstat(guard))) return false;
    await fs.rmdir(guard);
    await fs.mkdir(guard, { mode: 0o700 });
  }
  let abandoned = false;
  try {
    const entries = await fs.readdir(lock);
    if (entries.some(name => name !== 'recovering' && name !== 'owner.json')) return false;
    const owner = await readJson(path.join(lock, 'owner.json')).catch(error => {
      if (error.code === 'ENOENT' && stale(lockInfo)) return null;
      throw error;
    });
    if (owner) {
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
          !samePath(owner.target, target) || !/^\.mania-overlay-update-[a-z0-9]{6}$/i.test(owner.stage)) return false;
      if (processExists(owner.pid)) return false;
      const stage = path.join(path.dirname(lock), owner.stage);
      const stageInfo = await fs.lstat(stage).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (stageInfo) {
        if (!stageInfo.isDirectory() || !samePath(await canonicalPath(stage), stage)) return false;
        const helper = await fs.readFile(path.join(stage, 'helper.pid'), 'utf8').catch(error => {
          if (error.code === 'ENOENT') return '';
          throw error;
        });
        if (processExists(Number(helper))) return false;
        const backupExists = await fs.lstat(path.join(stage, 'backup')).then(() => true, error => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        // A backup may be the only intact copy of the user's old installation.
        if (!backupExists) await fs.rm(stage, { recursive: true, force: true });
      }
    }
    abandoned = true;
  } catch { return false; }
  finally {
    if (abandoned) await fs.unlink(path.join(lock, 'owner.json')).catch(() => {});
    await fs.rmdir(guard).catch(() => {});
  }
  await fs.rmdir(lock);
  return true;
}

async function acquireLock(lock, target) {
  try { await fs.mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw manual('无法写入安装位置。');
    if (!await recoverOrphan(lock, target).catch(() => false)) throw manual('此位置已有更新正在进行。');
    await fs.mkdir(lock, { mode: 0o700 }).catch(() => { throw manual('此位置已有更新正在进行。'); });
  }
}

async function prepareInstall({ archive, version, execPath = process.execPath, platform = process.platform, relaunchArgs = [], userData }) {
  if (!['linux', 'win32', 'darwin'].includes(platform) || platform !== process.platform || !numericVersion.test(version)) {
    throw manual('当前系统或发行版本不支持原位更新。');
  }
  if (!Array.isArray(relaunchArgs) || relaunchArgs.length > 20 || relaunchArgs.some(arg =>
    typeof arg !== 'string' || arg.length > 4096 || /[\u0000\r\n]/.test(arg))) throw manual('无法保留当前程序的启动参数。');
  const args = relaunchArgs.map((arg, index) => {
    if (relaunchArgs[index - 1] === '--user-data-dir' && arg) return path.resolve(arg);
    const prefix = '--user-data-dir=';
    return arg.startsWith(prefix) && arg.length > prefix.length ? prefix + path.resolve(arg.slice(prefix.length)) : arg;
  });
  const { target, executable, entry } = await findTarget(execPath, platform);
  await verifyProfile(target, args, userData, platform);
  const oldVersion = await validateMetadata(target, platform);
  const oldParts = oldVersion.split('.').map(Number);
  const difference = version.split('.').map((n, index) => Number(n) - oldParts[index]).find(n => n !== 0) ?? 0;
  if (difference <= 0) throw manual('请选择较新的正式发行版本。');
  if (platform === 'darwin') await verifyBundle(target, oldVersion);

  const parent = path.dirname(target);
  const key = crypto.createHash('sha256').update(path.basename(target).toLowerCase()).digest('hex').slice(0, 16);
  const lock = path.join(parent, '.mania-overlay-update-lock-' + key);
  await acquireLock(lock, target);
  let stage;
  try {
    stage = await fs.mkdtemp(path.join(parent, '.mania-overlay-update-'));
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, stage: path.basename(stage), target }), {
      flag: 'wx', mode: 0o600,
    });
    const extracted = path.join(stage, 'extracted');
    await fs.mkdir(extracted, { mode: 0o700 });
    await extractArchive(path.resolve(archive), extracted, platform);
    const candidate = path.join(extracted, product, ...(platform === 'darwin' ? [appName + '.app'] : []));
    if (!(await fs.lstat(candidate)).isDirectory() || !samePath(await canonicalPath(candidate, platform), candidate, platform)) {
      throw manual('发行包没有有效的应用目录。');
    }
    await validateMetadata(candidate, platform, version);
    await validateExecutable(path.join(candidate, entry), platform);
    if (platform === 'darwin') await verifyBundle(candidate, version);
    const installedPaths = await inventory(target, platform);
    const owned = platform === 'darwin' ? new Set((await inventory(candidate, platform)).map(item => item[0])) :
      await ownedPaths(target, platform, candidate);
    if (installedPaths.some(([name]) => !owned.has(name))) throw manual('安装目录内含有额外文件，原有文件已保留。');
    const token = crypto.randomBytes(32).toString('hex');
    const targetInfo = await fs.lstat(target);
    const plan = { stage, lock, target, executable, candidate, oldPid: process.pid, args, token, installedPaths,
      targetIno: targetInfo.ino, targetDev: targetInfo.dev };
    const prepared = Object.freeze({ stage, lock });
    installations.set(prepared, { plan, status: 'prepared' });
    return prepared;
  } catch (error) {
    if (stage) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    await releaseLock(lock);
    throw error;
  }
}

async function readHelperFailure(stage) {
  const file = await fs.open(path.join(stage, 'failure.log'), 'r').catch(() => null);
  if (!file) return '';
  try {
    const buffer = Buffer.alloc(diagnosticLimit);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.toString('utf8', 0, bytesRead).trim();
  } catch {
    return '';
  } finally { await file.close().catch(() => {}); }
}

function captureDiagnostic(stream) {
  const buffer = Buffer.alloc(diagnosticLimit);
  let written = 0;
  stream.on('data', chunk => {
    written += chunk.copy(buffer, written, 0, Math.min(chunk.length, buffer.length - written));
  });
  stream.on('error', () => {});
  return () => buffer.toString('utf8', 0, written).trim();
}

async function beginInstall(prepared) {
  const state = installations.get(prepared);
  if (state?.status !== 'prepared') {
    const error = new Error('更新安装未准备完成，或安装已经开始。');
    error.requiresDownload = state === undefined;
    throw error;
  }
  state.status = 'starting';
  const { plan } = state;
  let child;
  try {
    const config = path.join(plan.stage, 'plan.json');
    await fs.writeFile(config, JSON.stringify(plan), { flag: 'wx', mode: 0o600 });
    const windows = process.platform === 'win32';
    const helper = path.join(plan.stage, windows ? 'install.ps1' : 'helper.cjs');
    await fs.copyFile(path.join(__dirname, path.basename(helper)), helper);
    if (!windows) await fs.copyFile(path.join(__dirname, 'files.cjs'), path.join(plan.stage, 'files.cjs'));
    const env = { ...process.env, MANIA_OVERLAY_UPDATE_PLAN: config };
    if (windows) env.MANIA_OVERLAY_UPDATE_POWERSHELL = powershellPath();
    if (!windows) env.ELECTRON_RUN_AS_NODE = '1';
    const args = windows ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      await fs.readFile(path.join(__dirname, 'launch.ps1'), 'utf8')] : [helper];
    child = spawn(windows ? env.MANIA_OVERLAY_UPDATE_POWERSHELL : plan.executable, args, {
      cwd: windows ? path.dirname(plan.target) : plan.stage, env,
      stdio: ['ignore', 'pipe', 'pipe'], detached: !windows, windowsHide: true,
    });
    const stdout = captureDiagnostic(child.stdout);
    const stderr = captureDiagnostic(child.stderr);
    let exited = false;
    let exitDetail = '';
    let spawnError;
    child.once('error', error => {
      exited = true;
      spawnError = error;
      exitDetail = 'Helper could not start: ' + error.message;
    });
    child.once('exit', (code, signal) => {
      exited = true;
      exitDetail ||= `Helper exited (${signal ?? code}).`;
    });
    const closed = new Promise(resolve => child.once('close', resolve));
    child.unref();
    const deadline = Date.now() + (windows ? 32_000 : 12_000);
    while (Date.now() < deadline) {
      try {
        if (await fs.readFile(path.join(plan.stage, 'ready'), 'utf8') === plan.token) {
          await fs.writeFile(path.join(plan.stage, 'go'), plan.token, { flag: 'wx', mode: 0o600 });
          state.status = 'begun';
          return;
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (exited) break;
      await delay(70);
    }
    if (exited) await Promise.race([closed, delay(200)]);
    const failure = await readHelperFailure(plan.stage);
    const markers = windows ? await Promise.all(['launcher', 'helper'].map(async name =>
      name + (await fs.stat(path.join(plan.stage, name + '.started')).then(() => true, () => false) ? ' entered' : ' did not enter'))) : [];
    const detail = [exitDetail || 'Helper did not become ready before the deadline.', ...markers, failure, stderr(), stdout()]
      .filter(Boolean).join('\n').replaceAll(plan.token, '[token omitted]');
    throw manual('无法启动独立的更新程序，当前安装已保留。', { cause: new Error(detail, { cause: spawnError }) });
  } catch (error) {
    state.status = 'prepared';
    await cleanupInstall(prepared);
    error.requiresDownload = true;
    throw error;
  } finally {
    child?.stderr?.destroy();
    child?.stdout?.destroy();
  }
}

async function cleanupInstall(prepared) {
  const state = installations.get(prepared);
  if (state?.status !== 'prepared') return;
  installations.delete(prepared);
  await fs.rm(prepared.stage, { recursive: true, force: true }).catch(() => {});
  await releaseLock(prepared.lock);
}

module.exports = { beginInstall, cleanupInstall, confirmInstalledUpdate, prepareInstall };
