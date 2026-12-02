'use strict';

const { execFile, spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const waiting = { status: 'waiting', beatmapId: null, source: 'stable' };
const maxLineLength = 512;

function readerExecutable() {
  const packaged = path.join(__dirname, 'stable-reader.exe');
  return existsSync(packaged) ? packaged : path.join(__dirname, 'stable', 'reader.exe');
}

function readStableSelection(line) {
  if (typeof line !== 'string' || line.length > maxLineLength) return null;
  let snapshot;
  try { snapshot = JSON.parse(line); }
  catch { return null; }
  const { status, beatmapId, playing } = snapshot ?? {};
  const activity = playing === true ? { playing: true } : {};
  if (['waiting', 'no-map', 'unsupported'].includes(status)) return { ...waiting, status, ...activity };
  if (status !== 'selected' || !Number.isInteger(beatmapId) || beatmapId <= 0 || beatmapId > 0x7fffffff) return null;
  return { status, beatmapId, source: 'stable', ...activity };
}

async function readStableOnce() {
  const { stdout } = await promisify(execFile)(readerExecutable(), ['--once'], {
    windowsHide: true, timeout: 8000, maxBuffer: 1024,
  });
  const state = readStableSelection(stdout.trim());
  if (!state) throw new Error('Invalid osu!stable reader response');
  return state;
}

function startStableSelection(onChange, {
  platform = process.platform,
  launch = () => spawn(readerExecutable(), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }),
  retryMs = 3000,
  responseTimeoutMs = 12000,
} = {}) {
  let child, retry, timeout, stopped = false, last;

  function publish(value) {
    const key = JSON.stringify(value);
    if (key === last || stopped) return;
    last = key;
    onChange(value);
  }

  function close() {
    clearTimeout(timeout);
    const current = child;
    child = null;
    if (current) {
      current.stdin.destroy();
      current.kill();
    }
  }

  function reconnect() {
    close();
    publish(waiting);
    if (!stopped) retry = setTimeout(connect, retryMs);
  }

  function connect() {
    if (stopped) return;
    try { child = launch(); }
    catch { reconnect(); return; }
    const current = child;
    let pending = '';
    function disconnect() {
      if (child === current) reconnect();
    }
    function watchResponse() {
      clearTimeout(timeout);
      timeout = setTimeout(disconnect, responseTimeoutMs);
    }
    current.stdin.on('error', disconnect);
    current.once('error', disconnect);
    current.once('close', disconnect);
    current.stdout.setEncoding('utf8');
    current.stdout.on('data', chunk => {
      if (child !== current) return;
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const state = readStableSelection(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (!state) { disconnect(); return; }
        watchResponse();
        publish(state);
        if (child !== current) return;
      }
      if (pending.length > maxLineLength) disconnect();
    });
    watchResponse();
  }

  publish(waiting);
  if (platform === 'win32') connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    close();
  };
}

module.exports = { readStableSelection, readStableOnce, startStableSelection };
