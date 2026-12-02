'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { readTosuSelection, requestTosu, startSelection } = require('../selection.cjs');

function map(id = 4321) {
  return {
    state: { number: 5 }, settings: { mode: { number: 3 } },
    beatmap: { id, set: 123, mode: { number: 3 }, title: ' A ', artist: 'B', version: 'Hard' },
    profile: { id: 42 }, directPath: { beatmapFile: 'private-path' },
  };
}

test('reads the online difficulty ID and drops unrelated v2 data', () => {
  assert.deepEqual(readTosuSelection(map()), {
    status: 'selected', source: 'tosu', beatmapId: 4321,
    title: 'A', artist: 'B', version: 'Hard',
  });
  for (const id of [0, -1, '4321', undefined, 2 ** 54]) {
    const data = map();
    data.beatmap.id = id;
    assert.equal(readTosuSelection(data).beatmapId, null);
  }
  assert.equal(readTosuSelection(map(9999)).beatmapId, 9999);
});

test('clears obsolete selections on other screens and ignores converted or non-mania maps', () => {
  assert.equal(readTosuSelection({ error: 'osu is not ready/running' }).status, 'waiting');
  for (const number of [0, 3, 9, 11]) {
    assert.equal(readTosuSelection({ ...map(), state: { number } }).status, 'no-map');
  }
  const data = map();
  data.settings.mode.number = 0;
  assert.equal(readTosuSelection(data).status, 'unsupported');
  data.settings.mode.number = 3;
  data.beatmap.mode = { number: 0 };
  assert.equal(readTosuSelection(data).status, 'unsupported');
  delete data.beatmap.mode;
  data.beatmap.isConvert = true;
  assert.equal(readTosuSelection(data).status, 'unsupported');
  delete data.beatmap.isConvert;
  assert.equal(readTosuSelection(data).status, 'selected');
  delete data.settings;
  assert.equal(readTosuSelection(data).status, 'waiting');
});

test('requests only the local v2 endpoint and rejects redirects, oversized or invalid data', async t => {
  let status = 200, body = JSON.stringify(map()), requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    assert.equal(req.url, '/json/v2');
    res.writeHead(status, status === 302 ? { Location: '/unwanted' } : {});
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const get = http.get;
  t.mock.method(http, 'get', (address, options, handler) => {
    assert.equal(address, 'http://127.0.0.1:24050/json/v2');
    assert.equal(options.agent, false);
    const testAddress = new URL(address);
    testAddress.port = server.address().port;
    return get(testAddress, options, handler);
  });
  assert.equal((await requestTosu()).beatmapId, 4321);
  status = 302;
  assert.equal((await requestTosu()).status, 'waiting');
  status = 200;
  body = '{';
  assert.equal((await requestTosu()).status, 'waiting');
  body = ' '.repeat(4 * 1024 * 1024 + 1);
  await assert.rejects(requestTosu());
  assert.equal(requests, 4);
});

test('deduplicates polls, clears disconnected maps, reconnects and prefers a live lazer source', async () => {
  let emitLazer, stopped = false, polls = 0;
  const events = [];
  const snapshots = [map(1), map(1), null, map(2)];
  const stop = startSelection(value => events.push(value), {
    useTosu: true, startStable: null,
    startLazer(notify) { emitLazer = notify; return () => { stopped = true; }; },
    readTosu() {
      const data = snapshots[Math.min(polls++, snapshots.length - 1)];
      if (!data) throw new Error('disconnected');
      return readTosuSelection(data);
    },
    pollMs: 2, retryMs: 2,
  });
  try {
    for (let attempt = 0; polls < 4 && attempt < 100; attempt++) await delay(5);
    assert.deepEqual(events.map(v => v.beatmapId), [null, 1, null, 2]);
    emitLazer({ status: 'selected', source: 'lazer', beatmapId: 3, artist: '', title: '', version: '' });
    assert.equal(events.at(-1).beatmapId, 3);
    emitLazer({ status: 'no-map', source: 'lazer', beatmapId: null });
    assert.equal(events.at(-1).status, 'no-map');
    emitLazer({ status: 'waiting', source: 'lazer', beatmapId: null });
    assert.equal(events.at(-1).status, 'waiting');
    await delay(5);
    assert.equal(events.at(-1).beatmapId, 2);
  } finally {
    stop();
  }
  assert.equal(stopped, true);
  const count = polls;
  await delay(15);
  assert.equal(polls, count);
});

test('stopping cancels in-flight polling and suppresses late results', async () => {
  let finish, signal;
  const events = [];
  const stop = startSelection(value => events.push(value), {
    useTosu: true, startStable: null,
    startLazer: () => () => {},
    readTosu(requestSignal) {
      signal = requestSignal;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  stop();
  assert.equal(signal.aborted, true);
  finish(readTosuSelection(map()));
  await delay(1);
  assert.deepEqual(events.map(v => v.status), ['waiting']);
});

test('stable works without tosu and releases its reader while lazer is connected', async () => {
  const events = [];
  let lazer, stable, stableStarts = 0, stableStops = 0, tosuReads = 0;
  const stop = startSelection(next => events.push(next), {
    startLazer(notify) { lazer = notify; return () => {}; },
    stableDelayMs: 0,
    startStable(notify) {
      stableStarts++;
      stable = notify;
      return () => { stableStops++; };
    },
    readTosu() { tosuReads++; return readTosuSelection(map()); }
  });
  try {
    stable({ status: 'selected', source: 'stable', beatmapId: 12 });
    assert.equal(events.at(-1).beatmapId, 12);
    stable({ status: 'selected', source: 'stable', beatmapId: 12, playing: true });
    assert.equal(events.at(-1).playing, true);
    lazer({ status: 'no-map', source: 'lazer', beatmapId: null });
    assert.equal(stableStops, 1);
    stable({ status: 'selected', source: 'stable', beatmapId: 13 });
    assert.equal(events.at(-1).source, 'lazer');
    lazer({ status: 'waiting', source: 'lazer', beatmapId: null });
    assert.equal(events.at(-1).status, 'waiting');
    assert.equal(stableStarts, 2);
    stable({ status: 'selected', source: 'stable', beatmapId: 14 });
    assert.equal(events.at(-1).beatmapId, 14);
    stable({ status: 'waiting', source: 'stable', beatmapId: null });
    await delay(1);
    assert.equal(tosuReads, 0);
  } finally {
    stop();
  }
  assert.equal(stableStops, 2);
});

test('optional tosu cannot overwrite native selection with a late response', async () => {
  let lazer, resolve, signal;
  let reads = 0;
  const events = [];
  const stop = startSelection(next => events.push(next), {
    useTosu: true, startStable: null,
    startLazer(notify) { lazer = notify; return () => {}; },
    readTosu(requestSignal) {
      reads++;
      signal = requestSignal;
      return new Promise(finish => { resolve = finish; });
    },
    pollMs: 2,
  });
  try {
    lazer({ status: 'selected', source: 'lazer', beatmapId: 2 });
    assert.ok(signal.aborted);
    resolve(readTosuSelection(map(1)));
    await delay(12);
    assert.equal(events.at(-1).beatmapId, 2);
    assert.equal(reads, 1);
  } finally {
    stop();
  }
});
