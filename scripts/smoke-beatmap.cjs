'use strict';

const assert = require('node:assert/strict');
const { startLazerSelection } = require('../lazer-selection.cjs');
const { candidates, extrasResponse, exerciseExtras } = require('./smoke-map-extras.cjs');
const { sampleStars, reworkFixture } = require('./smoke-rework.cjs');

const example = { id: 5280625, set: 2425833, artist: 'Camellia', title: 'magical, very magical world', version: '[4K] farewell: to my memories' };
const second = { id: 3758815, set: 1831212, artist: 'Hatsuki Yura', title: 'Black Princess', version: '[6K] Darkness' };

// Feed the production lazer protocol handler the same frames a local game sends.
function startFeed() {
  let map, socket, playing = false, online = true;

  function send(data) {
    socket?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  }
  function updateMap() {
    send({ type: 'BeatmapStateWebSocketMessage', ruleset_id: 3, beatmap: map ? {
      beatmap_id: map.id, ruleset_id: 3, metadata: { title: map.title, artist: map.artist },
      difficulty_name: map.version
    } : null });
  }
  function updateActivity() {
    send({ type: 'UserActivityWebSocketMessage', status: playing ? 'InSoloGame' : 'ChoosingBeatmap' });
  }
  function openSocket() {
    if (!online) throw new Error('Game disconnected');
    const current = new EventTarget();
    socket = current;
    current.close = () => { if (socket === current) socket = null; };
    queueMicrotask(() => {
      if (socket !== current) return;
      socket.dispatchEvent(new Event('open'));
      updateActivity();
      updateMap();
    });
    return current;
  }
  return {
    start: notify => startLazerSelection(notify, { openSocket, retryMs: 100 }),
    connect() { online = true; },
    disconnect() { online = false; socket?.dispatchEvent(new Event('close')); },
    select(value) { map = value; updateMap(); },
    play(value) { playing = value; updateActivity(); },
    get listening() { return Boolean(socket); }
  };
}

function mapResponse(url) {
  const rework = reworkFixture(url);
  if (rework) return rework;
  const extra = extrasResponse(url);
  if (extra) return extra;
  const id = Number(url.searchParams.get('beatmapId'));
  const map = [example, second, ...candidates].find(item => item.id === id);
  if (!map) return null;
  const primaryDan = { family: 'ln', label: '13++' };
  const msd = map === example
    ? { Overall: 29.93, LN: 32.527, Stamina: 29.431, Technical: 29.302 }
    : { Overall: 27.57, LN: 26.61, Stamina: 0, Technical: 22.257 };
  if (url.pathname === '/api/snapshots/map-search-entry') {
    return Response.json({ entry: {
      beatmapId: map.id, beatmapsetId: map.set, artist: map.artist, title: map.title,
      version: map.version, keyCount: map === second ? 6 : 4, status: 'ranked',
      ...sampleStars, ...(map === second ? { stars: 6.68393, sunnyStars: 7.37 } : {}),
      msd, primaryPattern: 'ln', patternTags: ['lntechnical'], dan: primaryDan
    } });
  }
  if (url.pathname === '/api/chart-analysis') {
    return Response.json({ beatmapId: map.id, status: 'ready', msd, lnIdentity: true,
      primaryDan, secondaryDan: { family: 'dan', label: 'gamma' } });
  }
  if (url.pathname === '/api/chart-analysis/rate' && Number(url.searchParams.get('rate')) === 0.75) {
    return Response.json({ beatmapId: map.id, rate: 0.75, ratePercent: 75, status: 'ready',
      dan: { family: 'ln', label: '9', rawDan: 9 },
      msd: { Overall: 23.887, LN: 27.603, Stamina: 22.56, Technical: 21.12 } });
  }
  return null;
}

async function exerciseMaps({ feed, js, until, visible, click, capture, win, live }) {
  const shown = map => until(visible('map-card') +
    ` && document.querySelector('#map-title').textContent.includes(${JSON.stringify(map.title)})`, 'map ' + map.id);
  assert.equal(await js(visible('map-panel')), true, 'Current map is the initial view');
  assert.equal(await js(visible('player-panel')), false);

  feed.select(example);
  await shown(example);
  await until("document.querySelector('#map-ratings').textContent.includes('29.43')", 'verified example skill rating');
  assert.match(await js("document.querySelector('#map-stars').textContent"), /8\.59/);
  assert.match(await js("document.querySelector('#map-rating').textContent"), /32\.5/);
  assert.equal(await js("document.querySelector('#map-hero-rating').textContent"), '32.5');
  assert.equal(await js("document.querySelector('#map-keys').textContent"), '4K');
  assert.equal(await js("document.querySelector('#map-status').textContent"), '上架');
  assert.match(await js("document.querySelector('#map-ratings').textContent"), /29\.43/);
  assert.match(await js("document.querySelector('#map-dans').textContent"), /13\+\+/);
  const original = await js("document.querySelector('#map-rating').textContent");
  await js(`document.querySelector('#map-speeds [data-rate="0.75"]').click()`);
  await until(visible('map-card') + ` && document.querySelector('#map-speeds [data-rate="0.75"]').getAttribute('aria-pressed') === 'true' && /^\\d/.test(document.querySelector('#map-rating').textContent) && document.querySelector('#map-rating').textContent !== ${JSON.stringify(original)}`, 'HT-specific rating');
  if (!live) assert.equal(await js("document.querySelector('#map-rating').textContent"), '27.60');
  await js(`document.querySelector('#map-speeds [data-rate="1"]').click()`);
  await until(visible('map-card') + ` && document.querySelector('#map-rating').textContent === ${JSON.stringify(original)}`, 'original rating restored');
  const [width, height] = win.getContentSize();
  win.setContentSize(330, height);
  await until("innerWidth === 330", 'compact layout');
  assert.equal(await js("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1"), true);
  win.setContentSize(width, height);
  await until(`innerWidth === ${width}`, 'restore panel width');
  if (capture) {
    await until("document.querySelector('#map-cover').naturalWidth > 1 && !document.querySelector('#map-cover').hidden", 'public beatmap cover');
    await capture('beatmap');
  }
  await exerciseExtras({ js, until, visible, click, capture, win, live });

  feed.play(true);
  await until(visible('playback-note'), 'gameplay pauses automatic work');
  feed.select(second);
  await until("document.querySelector('#selection-status').textContent.includes('3758815')", 'latest ID during gameplay');
  await new Promise(resolve => setTimeout(resolve, 380));
  assert.equal(await js("document.querySelector('#map-id').textContent"), '#' + example.id, 'retain the first card during gameplay');
  feed.play(false);
  await shown(second);
  await until("document.querySelector('#map-ratings').textContent.includes('22.26')", 'ratings for the second difficulty');
  assert.match(await js("document.querySelector('#map-version').textContent"), /Darkness/);
  if (!live) {
    await click('map-draw');
    await until("document.querySelector('#map-draw-status').dataset.state === 'empty'", 'no matches in this fixture pool');
    assert.equal(await js("document.querySelectorAll('#map-draw-rows button[data-map-id]').length"), 0);
  }
  win.hide();
  assert.equal(feed.listening, false, 'hidden panel closes the selection connection');
  feed.select(example);
  win.show();
  await shown(example);
  feed.select(second);
  await shown(second);
  await feed.disconnect();
  await until('!' + visible('map-card'), 'disconnected source clears stale map');

  await js("document.querySelector('#map-query').value='https://osu.ppy.sh/beatmapsets/2425833#mania/5280625'; document.querySelector('#map-lookup').requestSubmit()");
  await shown(example);
  await feed.connect();
  await click('map-follow');
  await shown(second);
  await click('tab-player');
  assert.equal(await js(visible('player-panel')), true);
  await click('tab-map');
  await shown(second);
}

module.exports = { startFeed, mapResponse, exerciseMaps, example, second };
