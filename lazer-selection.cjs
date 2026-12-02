const endpoint = 'ws://127.0.0.1:49727/';
const gameplay = new Set(['InSoloGame', 'InMultiplayerGame', 'InPlaylistGame', 'PlayingDailyChallenge',
  'WatchingReplay', 'SpectatingUser', 'SpectatingMultiplayerGame', 'TestingBeatmap']);

function state(status) {
  return { status, beatmapId: null, source: 'lazer' };
}

function readLazerSelection(message) {
  if (message?.type !== 'BeatmapStateWebSocketMessage') return null;
  const map = message.beatmap;
  if (map === null) return state('no-map');
  if (!Number.isInteger(map?.ruleset_id) || !Number.isInteger(message.ruleset_id) ||
      !Number.isSafeInteger(map.beatmap_id)) return state('waiting');
  if (map.beatmap_id <= 0) return state('no-map');
  if (map.ruleset_id !== 3 || message.ruleset_id !== 3) return state('unsupported');

  const label = value => typeof value === 'string' ? value.trim().slice(0, 256) : '';
  return {
    status: 'selected',
    beatmapId: map.beatmap_id,
    source: 'lazer',
    artist: label(map.metadata?.artist_unicode) || label(map.metadata?.artist),
    title: label(map.metadata?.title_unicode) || label(map.metadata?.title),
    version: label(map.difficulty_name)
  };
}

function startLazerSelection(onChange, {
  openSocket = url => new WebSocket(url),
  retryMs = 2000,
  timeoutMs = 5000,
  initialActivityMs = 150
} = {}) {
  let socket, timer, firstMapTimer, lastState;
  let stopped = false;

  function notify(selection) {
    const key = JSON.stringify(selection);
    if (lastState === key) return;
    lastState = key;
    onChange(selection);
  }

  function connect() {
    if (stopped) return;
    notify(state('waiting'));
    let current;
    try {
      current = openSocket(endpoint);
    } catch {
      timer = setTimeout(connect, retryMs);
      return;
    }
    socket = current;
    firstMapTimer = null;
    let map;
    let playing = false;
    let haveActivity = false;

    function publishMap() {
      clearTimeout(firstMapTimer);
      firstMapTimer = null;
      if (map && socket === current && !stopped) notify(playing ? { ...map, playing: true } : map);
    }

    function reconnect() {
      if (stopped || socket !== current) return;
      socket = null;
      clearTimeout(firstMapTimer);
      clearTimeout(timer);
      current.close();
      notify(state('waiting'));
      timer = setTimeout(connect, retryMs);
    }

    timer = setTimeout(reconnect, timeoutMs);
    current.addEventListener('open', () => {
      if (socket === current) clearTimeout(timer);
    });
    current.addEventListener('message', event => {
      if (socket !== current || stopped) return;
      let message;
      try {
        if (typeof event.data !== 'string' || event.data.length > 65536) {
          reconnect();
          return;
        }
        message = JSON.parse(event.data);
      } catch {
        reconnect();
        return;
      }
      if (message?.type === 'UserActivityWebSocketMessage' && typeof message.status === 'string') {
        playing = gameplay.has(message.status);
        haveActivity = true;
      } else {
        const selection = readLazerSelection(message);
        if (!selection) return;
        map = selection;
      }
      if (haveActivity) publishMap();
      else if (map && !firstMapTimer) {
        // On reconnect the game can send its map before its current activity.
        // Coalesce the two frames, with a fallback for older game versions.
        firstMapTimer = setTimeout(() => { haveActivity = true; publishMap(); }, initialActivityMs);
      }
    });
    current.addEventListener('error', reconnect);
    current.addEventListener('close', reconnect);
  }

  connect();
  return () => {
    stopped = true;
    clearTimeout(firstMapTimer);
    clearTimeout(timer);
    if (socket) socket.close();
    socket = null;
  };
}

module.exports = { readLazerSelection, startLazerSelection };
