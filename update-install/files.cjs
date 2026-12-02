'use strict';

const fs = require('node:fs');
const path = require('node:path');

function samePath(a, b, platform = process.platform) {
  a = path.normalize(a);
  b = path.normalize(b);
  if (platform === 'win32' || platform === 'darwin') return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
  return a === b;
}

function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function releaseLock(lock) {
  await fs.promises.unlink(path.join(lock, 'owner.json')).catch(() => {});
  await fs.promises.rmdir(lock).catch(() => {});
}

async function inventory(root, platform = process.platform) {
  const contents = [];
  async function scan(directory, prefix) {
    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const child = path.join(directory, entry.name);
      const kind = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : entry.isSymbolicLink() && platform === 'darwin' ? 'link' : null;
      if (!kind || contents.length >= 4096 || /[\\:\u0000-\u001f]/.test(name)) {
        throw new Error('安装目录含有不支持的文件或链接，请下载发行包手动更新。');
      }
      const key = platform === 'linux' ? name : name.normalize('NFC').toLowerCase();
      contents.push([key, kind]);
      if (kind === 'directory') await scan(child, name + '/');
    }
  }
  await scan(root, '');
  contents.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return contents;
}

function confirmInstalledUpdate() {
  const { MANIA_OVERLAY_UPDATE_ACK: ack, MANIA_OVERLAY_UPDATE_TOKEN: token } = process.env;
  if (!ack || !path.isAbsolute(ack) || !/^[0-9a-f]{64}$/.test(token ?? '')) return false;
  const stage = path.dirname(ack);
  if (path.basename(ack) !== 'health' || !/^\.mania-overlay-update-[a-z0-9]{6}$/i.test(path.basename(stage))) return false;
  try {
    if (!fs.lstatSync(stage).isDirectory() || !samePath(fs.realpathSync(stage), stage)) return false;
    const planFile = path.join(stage, 'plan.json');
    const info = fs.lstatSync(planFile);
    if (!info.isFile() || info.size > 1024 * 1024) return false;
    const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
    if (plan.token !== token || !samePath(plan.stage, stage) || !samePath(plan.executable, process.execPath)) return false;
    fs.writeFileSync(ack, token, { flag: 'wx', mode: 0o600 });
    return true;
  } catch { return false; }
}

module.exports = { confirmInstalledUpdate, inventory, processExists, releaseLock, samePath };
