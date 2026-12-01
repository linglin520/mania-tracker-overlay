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
  if (!mapScreens.has(data.state.number) || !Number.isSafeInteger(map?.id) || map.id <= 0) {
    return { status: 'no-map', beatmapId: null, source: 'tosu' };
  }
  // Older v2 builds had only settings.mode. A known source ruleset takes
  // precedence so an osu!standard convert cannot open a native mania board.
  const selectedMode = data.settings?.mode?.number;
  const mode = map.mode?.number ?? selectedMode;
  if (!Number.isInteger(mode)) return waiting;
  if (mode !== 3 || (Number.isInteger(selectedMode) && selectedMode !== 3) || map.isConvert === true) {
    return { status: 'unsupported', beatmapId: null, source: 'tosu' };
  }
  return {
    status: 'selected', source: 'tosu', beatmapId: map.id,
    title: label(map.title), artist: label(map.artist), version: label(map.version),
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
  readTosu = requestTosu, startLazer = startLazerSelection,
  pollMs = 800, retryMs = 3_000, timeoutMs = 2_000,
} = {}) {
  const lifetime = new AbortController();
  let lazer, tosu = waiting, lastKey, timer;
  function publish() {
    if (lifetime.signal.aborted) return;
    const selection = lazer && lazer.status !== 'waiting' ? lazer : tosu;
    const key = JSON.stringify(selection);
    if (key !== lastKey) {
      lastKey = key;
      onChange(selection);
    }
  }
  publish();
  const stopLazer = startLazer(value => {
    lazer = value;
    publish();
  });
  async function poll() {
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMs)]);
      tosu = await readTosu(signal);
    } catch {
      tosu = waiting;
    }
    if (lifetime.signal.aborted) return;
    publish();
    if (lifetime.signal.aborted) return;
    timer = setTimeout(poll, tosu.status === 'waiting' ? retryMs : pollMs);
    timer.unref?.();
  }
  void poll();
  return () => {
    lifetime.abort();
    clearTimeout(timer);
    stopLazer();
  };
}

module.exports = { readTosuSelection, requestTosu, startSelection };
