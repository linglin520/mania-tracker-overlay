'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { normalizeReworkOptions } = require('./options.cjs');

const chartCache = new Map();
const resultCache = new Map();
const queued = [];
const maxBytes = 3 * 1024 * 1024;
const cacheMillis = 5 * 60_000;
let active = 0;
let nextDownload = 0;

// Coalesce in-flight requests before queueing. Each transport has its own
// results; retries can recover immediately after a failed request.
function cached(cache, key, transport, capacity, load) {
  const found = cache.get(key);
  if (found?.transport === transport && found.expires > Date.now()) return found.promise;
  cache.delete(key);
  if (cache.size >= capacity) {
    for (const [oldKey, record] of cache) {
      if (Number.isFinite(record.expires)) { cache.delete(oldKey); break; }
    }
    if (cache.size >= capacity) return Promise.reject(new Error('正在处理其他谱面，请稍后重试。'));
  }
  const record = { transport, expires: Infinity };
  record.promise = load().then(value => {
    record.expires = Date.now() + cacheMillis;
    return value;
  }).catch(error => {
    if (cache.get(key) === record) cache.delete(key);
    throw error;
  });
  cache.set(key, record);
  return record.promise;
}

function schedule(job) {
  if (active >= 2 && queued.length >= 4) return Promise.reject(new Error('正在计算其他谱面，请稍后再试。'));
  return new Promise((resolve, reject) => {
    function run() {
      active++;
      Promise.resolve().then(job).then(resolve, reject).finally(() => {
        active--;
        queued.shift()?.();
      });
    }
    if (active < 2) run();
    else queued.push(run);
  });
}

async function readChart(id, transport, signal) {
  let response;
  try {
    response = await transport('https://osu.ppy.sh/osu/' + id, {
      method: 'GET', redirect: 'error', credentials: 'omit', signal,
      headers: { Accept: 'text/plain' },
    });
  } catch {
    throw new Error('无法连接 osu! 官网下载谱面，请稍后重试。');
  }
  if (response.status !== 200 || Number(response.headers.get('content-length')) > maxBytes) {
    response.body?.cancel().catch(() => {});
    if (response.status === 404) throw new Error('osu! 官网没有这张公开难度。');
    if (response.status === 429) throw new Error('osu! 官网请求过于频繁，请稍后重试。');
    if (response.status !== 200) throw new Error('osu! 官网暂时无法提供这张谱面，请稍后重试。');
    throw new Error('谱面文件超过 3 MiB，无法在面板中计算。');
  }
  if (!response.body) throw new Error('osu! 官网没有返回谱面文件。');
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      let part;
      try { part = await reader.read(); }
      catch { throw new Error('下载 osu! 谱面时连接中断，请重试。'); }
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        cancel();
        throw new Error('谱面文件超过 3 MiB，无法在面板中计算。');
      }
      chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

async function download(id, transport) {
  // Space requests to the public file endpoint even when several different
  // selections miss the Tracker cache at the same time.
  const now = performance.now();
  const start = Math.max(now, nextDownload);
  nextDownload = start + 750;
  if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      readChart(id, transport, controller.signal),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('从 osu! 官网下载谱面超时，请重试。'));
          controller.abort();
        }, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function calculateInWorker(text, id, rate, options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'worker.mjs'), {
      workerData: { text, id, rate, options }, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 24 },
    });
    let finished = false;
    const timer = setTimeout(() => finish(new Error('这张谱面的本地计算超时。')), 8_000);
    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate().then(() => {
        if (error) reject(error);
        else resolve(value);
      }, () => reject(new Error('本地计算未能正常结束。')));
    }
    worker.once('message', message => {
      if (message?.ok === true) finish(null, message.value);
      else {
        const error = new Error(message?.error || '无法计算这张谱面的 Rework 星数。');
        error.code = message?.code;
        finish(error);
      }
    });
    worker.once('error', () => finish(new Error('本地计算遇到运行或内存限制。')));
    worker.once('exit', () => finish(new Error('本地计算意外停止。')));
  });
}

async function calculateRework(id, rate = 1, transport = globalThis.fetch, options) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请输入有效的 osu! 难度 ID。');
  const normalized = normalizeReworkOptions(rate, options);
  const key = JSON.stringify([id, rate, normalized.od, normalized.conversion]);
  return cached(resultCache, key, transport, 64, () => schedule(async () => {
    const response = cached(chartCache, id, transport, 4, () => download(id, transport));
    const text = await response;
    try {
      return await calculateInWorker(text, id, rate, normalized);
    } catch (error) {
      // A truncated or mismatched file must not prevent a fresh download.
      if (error.code === 'INVALID_CHART' && chartCache.get(id)?.promise === response) chartCache.delete(id);
      throw error;
    }
  }));
}

module.exports = { calculateRework, normalizeReworkOptions };
