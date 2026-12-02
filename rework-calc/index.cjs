'use strict';

const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Worker } = require('node:worker_threads');
const { normalizeReworkOptions } = require('./options.cjs');

const chartCache = new Map();
const resultCache = new Map();
const queued = [];
const maxBytes = 3 * 1024 * 1024;
const maxChartCacheBytes = 6 * 1024 * 1024;
const cacheMillis = 5 * 60_000;
let active = false;
let nextDownload = 0;

function withAbort(promise, signal, onAbort) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    function cancel() {
      onAbort?.();
      reject(signal.reason);
    }
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    promise.then(value => {
      signal.removeEventListener('abort', cancel);
      resolve(value);
    }, error => {
      signal.removeEventListener('abort', cancel);
      reject(error);
    });
  });
}

function cachedResult(key, transport, signal, load) {
  let record = resultCache.get(key);
  if (!record || record.transport !== transport || record.expires <= Date.now()) {
    resultCache.delete(key);
    if (resultCache.size >= 64) {
      for (const [oldKey, old] of resultCache) {
        if (!old.controller) { resultCache.delete(oldKey); break; }
      }
      if (resultCache.size >= 64) throw new Error('正在处理其他谱面，请稍后重试。');
    }
    const controller = new AbortController();
    record = { transport, controller, expires: Infinity, clients: 0 };
    record.promise = load(controller.signal).then(value => {
      record.controller = null;
      record.expires = Date.now() + cacheMillis;
      return value;
    }, error => {
      record.controller = null;
      if (resultCache.get(key) === record) resultCache.delete(key);
      throw error;
    });
    resultCache.set(key, record);
  }
  if (!record.controller) return withAbort(record.promise, signal);
  record.clients++;
  return withAbort(record.promise, signal, () => {
    // A second caller may still need the same in-flight calculation.
    if (--record.clients !== 0 || !record.controller) return;
    if (resultCache.get(key) === record) resultCache.delete(key);
    record.controller.abort(signal.reason);
  });
}

function schedule(signal, job) {
  if (active && queued.length >= 5) return Promise.reject(new Error('正在计算其他谱面，请稍后再试。'));
  return new Promise((resolve, reject) => {
    function cancel() {
      queued.splice(queued.indexOf(run), 1);
      reject(signal.reason);
    }
    function run() {
      signal.removeEventListener('abort', cancel);
      active = true;
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return job();
      }).then(resolve, reject).finally(() => {
        active = false;
        queued.shift()?.();
      });
    }
    // Keep only one worker (including termination) or chart download active.
    if (!active) run();
    else {
      queued.push(run);
      signal.addEventListener('abort', cancel, { once: true });
    }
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
    signal.throwIfAborted();
    throw new Error('无法连接 osu! 官网下载谱面，请稍后重试。');
  }
  if (signal.aborted) {
    response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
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
      catch {
        signal.throwIfAborted();
        throw new Error('下载 osu! 谱面时连接中断，请重试。');
      }
      signal.throwIfAborted();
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

async function download(id, transport, signal) {
  // Only requests that actually start count toward pacing.
  const wait = Math.ceil(nextDownload - performance.now());
  if (wait > 0) await delay(wait, undefined, { signal });
  signal.throwIfAborted();
  nextDownload = performance.now() + 750;
  const timeout = new AbortController();
  const attempt = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(new Error('从 osu! 官网下载谱面超时，请重试。')), 10_000);
  try {
    return await withAbort(readChart(id, transport, attempt), attempt);
  } finally {
    clearTimeout(timer);
  }
}

async function getChart(id, transport, signal) {
  const now = Date.now();
  for (const [oldId, chart] of chartCache) {
    if (chart.expires <= now) chartCache.delete(oldId);
  }
  const found = chartCache.get(id);
  chartCache.delete(id);
  if (found?.transport === transport) {
    chartCache.set(id, found);
    return found;
  }
  const text = await download(id, transport, signal);
  signal.throwIfAborted();
  const chart = { text, transport, expires: Date.now() + cacheMillis };
  chartCache.set(id, chart);
  // Count two bytes per code unit so the bound also covers non-ASCII charts.
  let bytes = [...chartCache.values()].reduce((total, entry) => total + entry.text.length * 2, 0);
  for (const [oldId, old] of chartCache) {
    if (chartCache.size <= 4 && bytes <= maxChartCacheBytes) break;
    chartCache.delete(oldId);
    bytes -= old.text.length * 2;
  }
  return chart;
}

function calculateInWorker(text, id, rate, options, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'worker.mjs'), {
      workerData: { text, id, rate, options }, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 24 },
    });
    let finished = false;
    const timer = setTimeout(() => finish(new Error('这张谱面的本地计算超时。')), 8_000);
    const cancel = () => finish(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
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

async function calculateRework(id, rate = 1, transport = globalThis.fetch, options, signal) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请输入有效的 osu! 难度 ID。');
  const normalized = normalizeReworkOptions(rate, options);
  signal?.throwIfAborted();
  const key = JSON.stringify([id, rate, normalized.od, normalized.conversion]);
  return cachedResult(key, transport, signal, jobSignal => schedule(jobSignal, async () => {
    const chart = await getChart(id, transport, jobSignal);
    try {
      return await calculateInWorker(chart.text, id, rate, normalized, jobSignal);
    } catch (error) {
      // A truncated or mismatched file must not prevent a fresh download.
      if (error?.code === 'INVALID_CHART' && chartCache.get(id) === chart) chartCache.delete(id);
      throw error;
    }
  }));
}

module.exports = { calculateRework, normalizeReworkOptions, withAbort };
