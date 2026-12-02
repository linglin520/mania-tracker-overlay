const test = require('node:test');
const assert = require('node:assert/strict');
const { readLazerSelection, startLazerSelection } = require('../lazer-selection.cjs');

function frame(beatmapId, version = 'Normal') {
  return {
    type: 'BeatmapStateWebSocketMessage', ruleset_id: 3, mods: [],
    beatmap: {
      beatmap_id: beatmapId, beatmapset_id: 241526, ruleset_id: 3,
      metadata: { artist: 'Soleily', title: 'Renatus' }, difficulty_name: version
    }
  };
}

test('native lazer protocol distinguishes difficulties of the same set', () => {
  assert.deepEqual(readLazerSelection(frame(557820)), {
    status: 'selected', beatmapId: 557820, source: 'lazer',
    artist: 'Soleily', title: 'Renatus', version: 'Normal'
  });
  assert.equal(readLazerSelection(frame(557813, 'Hyper')).beatmapId, 557813);
  const converted = frame(557819);
  converted.beatmap.ruleset_id = 0;
  assert.equal(readLazerSelection(converted).status, 'unsupported');
  assert.equal(readLazerSelection({ ...frame(557813), ruleset_id: 0 }).status, 'unsupported');
});

test('missing difficulty IDs never fall back to the set or another message', () => {
  assert.equal(readLazerSelection(frame(-1)).status, 'no-map');
  assert.equal(readLazerSelection({ ...frame(0), ruleset_id: 0 }).status, 'no-map');
  assert.equal(readLazerSelection(frame(undefined)).status, 'waiting');
  assert.equal(readLazerSelection(frame('557820')).status, 'waiting');
  assert.equal(readLazerSelection({ type: 'UserActivityWebSocketMessage' }), null);
});

test('lazer watcher drops stale events and reconnects after a startup timeout or disconnect', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [];
  const changes = [];
  function openSocket(url) {
    assert.equal(url, 'ws://127.0.0.1:49727/');
    const socket = new EventTarget();
    socket.close = () => { socket.closed = true; };
    sockets.push(socket);
    return socket;
  }
  function send(socket, data) {
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  }
  const stop = startLazerSelection(value => changes.push(value), { openSocket, timeoutMs: 30, retryMs: 10 });
  assert.equal(changes.at(-1).status, 'waiting');
  t.mock.timers.tick(30);
  assert.ok(sockets[0].closed);
  t.mock.timers.tick(10);
  const live = sockets[1];
  live.dispatchEvent(new Event('open'));
  send(live, { type: 'UserActivityWebSocketMessage', status: 'ChoosingBeatmap' });
  send(live, frame(557820));
  send(live, frame(557820));
  send(live, { type: 'UserActivityWebSocketMessage' });
  send(live, frame(557813, 'Hyper'));
  send(sockets[0], frame(557819));
  assert.deepEqual(changes.map(change => change.beatmapId), [null, 557820, 557813]);
  send(live, { type: 'UserActivityWebSocketMessage', status: 'InSoloGame' });
  assert.equal(changes.at(-1).playing, true);
  send(live, frame(557819, 'Hard'));
  assert.deepEqual([changes.at(-1).beatmapId, changes.at(-1).playing], [557819, true]);
  send(live, { type: 'UserActivityWebSocketMessage', status: 'ChoosingBeatmap' });
  assert.equal(changes.at(-1).beatmapId, 557819);
  assert.ok(!changes.at(-1).playing);
  live.dispatchEvent(new Event('close'));
  assert.equal(changes.at(-1).status, 'waiting');
  t.mock.timers.tick(10);
  sockets[2].dispatchEvent(new MessageEvent('message', { data: 'invalid' }));
  assert.ok(sockets[2].closed);
  stop();
  t.mock.timers.tick(50);
  assert.equal(sockets.length, 3);
});

test('a reconnect during play emits one accurate initial snapshot in either protocol order', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const order of ['map-first', 'activity-first', 'legacy']) {
    const socket = new EventTarget();
    socket.close = () => {};
    const changes = [];
    const stop = startLazerSelection(value => changes.push(value), { openSocket: () => socket, initialActivityMs: 20 });
    const send = data => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
    const activity = { type: 'UserActivityWebSocketMessage', status: 'InSoloGame' };
    socket.dispatchEvent(new Event('open'));
    if (order === 'activity-first') send(activity);
    send(frame(123));
    if (order === 'map-first') send(activity);
    t.mock.timers.tick(20);
    assert.deepEqual(changes.map(v => [v.beatmapId, Boolean(v.playing)]), [[null, false], [123, order !== 'legacy']]);
    stop();
  }
});
