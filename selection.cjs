'use strict';

const http = require('node:http');
const { startLazerSelection } = require('./lazer-selection.cjs');

// tosu's GameState enum: play, selectPlay, resultScreen and multiplayer
// selection / play results. Other screens can retain the previous map ID.
const mapScreens = new Set([2, 5, 7, 12, 13, 14, 17, 18]);
const waiting = { status: 'waiting', beatmapId: null, source: 'tosu' };

function label(value) {
  return typeof value === 'string' ? value.trim().slice(0, 250) : '';
}

function readTosuSelection(data) {
  if (!Number.isInteger(data?.state?.number)) return waiting;
  const map = data.beatmap;
  const activity = data.state.number === 2 ? { playing: true } : {};
  if (!mapScreens.has(data.state.number) || !Number.isSafeInteger(map?.id) || map.id <= 0) {
    return { status: 'no-map', beatmapId: null, source: 'tosu', ...activity };
  }
  // Older v2 builds had only settings.mode. A known source ruleset takes
  // precedence so an osu!standard convert cannot open a native mania board.
  const selectedMode = data.settings?.mode?.number;
  const mode = map.mode?.number ?? selectedMode;
  if (!Number.isInteger(mode)) return waiting;
  if (mode !== 3 || (Number.isInteger(selectedMode) && selectedMode !== 3) || map.isConvert === true) {
    return { status: 'unsupported', beatmapId: null, source: 'tosu', ...activity };
  }
  return {
    status: 'selected', source: 'tosu', beatmapId: map.id,
    title: label(map.title), artist: label(map.artist), version: label(map.version),
    ...activity,
  };
}

// Use a direct socket to the fixed loopback endpoint; local responses may
// contain file paths, player details and chat. Return only the fields above.
function requestTosu(signal) {
  return new Promise((resolve, reject) => {
    const request = http.get('http://127.0.0.1:24050/json/v2', { agent: false, signal }, response => {
      if (response.statusCode !== 200) {
        response.destroy();
        resolve(waiting);
        return;
      }
      const chunks = [];
      let bytes = 0;
      response.on('error', reject);
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 4 * 1024 * 1024) {
          request.destroy(new Error('tosu response exceeds 4 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          resolve(readTosuSelection(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
        } catch {
          resolve(waiting);
        }
      });
    });
    request.on('error', reject);
  });
}

function startSelection(onChange, {
  useTosu = false, readTosu = requestTosu, startLazer = startLazerSelection,
  startStable = process.platform === 'win32' ? require('./stable-selection.cjs').startStableSelection : null,
  pollMs = 800, playPollMs = 4000, retryMs = 3000, timeoutMs = 2000, stableDelayMs = 250,
} = {}) {
  let stopped = false;
  const disconnected = { status: 'waiting', beatmapId: null };
  let lazer, stable, stopStable, stableTimer, tosu = disconnected, lastKey, timer, request;

  function hasLazer() {
    return lazer && (lazer.status !== 'waiting' || lazer.playing === true);
  }

  function hasStable() {
    return stable && (stable.status !== 'waiting' || stable.playing === true);
  }

  function publish() {
    const selection = hasLazer() ? lazer : hasStable() ? stable : tosu;
    const key = JSON.stringify(selection);
    if (!stopped && key !== lastKey) {
      lastKey = key;
      onChange(selection);
    }
  }

  async function poll() {
    if (!useTosu || stopped || hasLazer() || hasStable() || request) return;
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let next;
    try {
      next = await readTosu(controller.signal);
    } catch {
      next = waiting;
    } finally {
      clearTimeout(timeout);
    }
    if (request !== controller || stopped) return;
    request = null;
    tosu = next;
    publish();
    if (stopped || hasLazer() || hasStable()) return;
    const delay = tosu.status === 'waiting' ? retryMs : tosu.playing ? playPollMs : pollMs;
    timer = setTimeout(() => { timer = null; void poll(); }, delay);
    timer.unref?.();
  }

  function stopPoll() {
    clearTimeout(timer);
    timer = null;
    request?.abort();
    request = null;
  }

  function resumeFallbacks() {
    if (startStable && !stopStable) {
      stopStable = startStable(value => {
        if (stopped || hasLazer()) return;
        const wasStable = hasStable();
        stable = value;
        if (hasStable()) {
          stopPoll();
          tosu = disconnected;
        }
        publish();
        if (wasStable && !hasStable()) void poll();
      });
    }
    if (!timer) void poll();
  }

  publish();
  const stopLazer = startLazer(value => {
    if (stopped) return;
    const wasLazer = hasLazer();
    lazer = value;
    if (hasLazer()) {
      clearTimeout(stableTimer);
      stopPoll();
      stopStable?.();
      stopStable = null;
      stable = null;
      tosu = disconnected;
      publish();
    } else if (wasLazer) {
      publish();
      resumeFallbacks();
    }
  });
  if (!hasLazer()) {
    // Give an already-running lazer time to respond before launching a Windows helper.
    if (startStable && stableDelayMs > 0) stableTimer = setTimeout(resumeFallbacks, stableDelayMs);
    else resumeFallbacks();
  }
  return () => {
    stopped = true;
    clearTimeout(stableTimer);
    stopPoll();
    stopStable?.();
    stopLazer();
  };
}

module.exports = { readTosuSelection, requestTosu, startSelection };
