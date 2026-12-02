'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function updateError(error, fallback) {
  if (error?.code === 'ENOSPC') return '磁盘空间不足。请清理空间后重试。';
  if (['EPERM', 'EACCES', 'EROFS'].includes(error?.code)) return '无法写入安装目录。可将应用移到自己有写入权限的目录，或从 GitHub 手动更新。';
  const message = error?.message;
  return typeof message === 'string' && /[\u3400-\u9fff]/u.test(message) ? message : fallback;
}

function createUpdateManager({ check, download, prepare, install, cleanup, packaged, notify, restart, restored = false, temp = os.tmpdir() }) {
  let state = restored ? { status: 'error', message: '上次更新未完成，已重新打开原版本。可以检查更新后重试。' } : { status: 'idle' };
  let candidate, prepared, transfer, work;
  let closing = false;

  function publish(next) {
    state = next;
    if (!closing) notify(state);
    return state;
  }

  function available() {
    return { status: 'available', version: candidate.version, canInstall: Boolean(packaged && candidate.asset) };
  }

  async function checkNow() {
    if (closing || work || ['checking', 'ready', 'installing'].includes(state.status)) return state;
    candidate = null;
    publish({ status: 'checking' });
    try {
      if (prepared) {
        const previous = prepared;
        prepared = null;
        work = Promise.resolve().then(() => cleanup(previous));
        try { await work; } finally { work = null; }
        if (closing) return state;
      }
      const result = await check();
      if (closing) return state;
      if (result.status !== 'available') return publish({ status: result.status });
      candidate = result;
      return publish(available());
    } catch {
      return publish({ status: 'error', message: '检查更新失败，请重试。' });
    }
  }

  async function fetchAndPrepare(signal) {
    const { asset, version } = candidate;
    let folder;
    let result;
    try {
      folder = await fs.mkdtemp(path.join(temp, 'mania-overlay-download-'));
      signal.throwIfAborted();
      const archive = path.join(folder, asset.name);
      await download(asset, archive, (received, total) => {
        if (!signal.aborted && !closing) publish({ status: 'downloading', version, received, total });
      }, signal);
      signal.throwIfAborted();
      publish({ status: 'preparing', version });
      prepared = await prepare({ archive, version });
      result = { status: 'ready', version };
    } catch (error) {
      if (signal.aborted) result = available();
      else result = {
        ...available(), status: 'error', retry: 'download',
        message: updateError(error, '下载或准备更新失败，请重试。')
      };
    } finally {
      if (folder) await fs.rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => {});
    }
    return result;
  }

  function downloadNow(autoInstall = false) {
    if (closing || work || !packaged || !candidate?.asset ||
        !(state.status === 'available' || (state.status === 'error' && state.retry === 'download'))) return state;
    transfer = new AbortController();
    publish({ status: 'downloading', version: candidate.version, received: 0, total: candidate.asset.size });
    work = fetchAndPrepare(transfer.signal).then(next => {
      transfer = null;
      work = null;
      if (!closing && next.status === 'ready' && autoInstall === true) {
        state = next;
        return installNow();
      }
      return publish(next);
    });
    return work;
  }

  async function cancel() {
    if (transfer && state.status === 'downloading') {
      transfer.abort();
      await work;
    }
    return state;
  }

  async function handoff() {
    try {
      await install(prepared);
      // The detached installer now owns the staging directory and waits for us to quit.
      prepared = null;
      setImmediate(restart);
    } catch (error) {
      if (error?.requiresDownload) prepared = null;
      return {
        ...available(), status: 'error', retry: prepared ? 'install' : 'download',
        message: updateError(error, '未能启动安装程序，请重试或从 GitHub 手动更新。')
      };
    }
    return state;
  }

  function installNow() {
    if (closing || work || !prepared ||
        !(state.status === 'ready' || (state.status === 'error' && state.retry === 'install'))) return state;
    publish({ status: 'installing', version: candidate.version });
    work = handoff().then(next => {
      work = null;
      return next === state ? state : publish(next);
    });
    return work;
  }

  async function dispose() {
    closing = true;
    transfer?.abort();
    await work;
    if (prepared) {
      const unused = prepared;
      prepared = null;
      await cleanup(unused);
    }
  }

  return { getState: () => state, check: checkNow, download: downloadNow, cancel, install: installNow,
    hasLocalWork: () => Boolean(work || prepared), dispose };
}

module.exports = { createUpdateManager };
