'use strict';

const assert = require('node:assert/strict');

// The deterministic pool includes three different, matching 4K LN difficulties.
const candidates = [1, 2, 3].map(i => ({
  id: 8100000 + i, set: 7100000 + i, title: 'Practice chart ' + i, artist: 'Fixture composer',
  version: '4K LN ' + i
}));

function extrasResponse(url) {
  if (url.pathname === '/api/snapshots/maps-random-draw') {
    const picks = url.searchParams.get('keys') === '4k' ? candidates.map(map => ({
      beatmapset: {
        id: map.set, title: map.title, artist: map.artist, creator: 'Mapper', patterns: ['ln'],
        maniaBeatmaps: [{ id: map.id, version: map.version, cs: 4, difficultyRating: 8.5 }]
      }
    })) : [];
    return Response.json({ value: { picks }, isStale: false });
  }
  if (url.pathname === '/api/snapshots/map-scores') {
    const beatmapId = Number(url.searchParams.get('beatmap'));
    const row = {
      position: 1, user: { id: 102, username: 'Fixture player', country_code: 'CN' },
      accuracy: 0.9892, grade: 'S', pp: 500.25, maxCombo: 321, mods: [],
      scoreId: 318602, rate: 1, totalScore: 972000, playedAt: '2026-01-02T12:00:00Z'
    };
    const self = beatmapId === 5280625 && url.searchParams.get('user') === '35411168'
      ? { ...row, position: 17, user: { id: 35411168, username: 'linknm', country_code: 'CN' }, accuracy: 0.9641 }
      : null;
    return Response.json({ beatmapId, total: beatmapId === 5280625 ? 200 : 0,
      entries: beatmapId === 5280625 ? [row] : [], self });
  }
  return null;
}

async function exerciseExtras({ js, until, visible, click, capture, win, live }) {
  await click('map-scores-tab');
  await until(visible('map-scores-view') + " && document.querySelectorAll('#map-score-rows tr').length > 0", 'public leaderboard');
  assert.equal(await js(visible('map-score-choose-player')), true, 'Personal score prompts for a player');
  const rows = await js("document.querySelectorAll('#map-score-rows tr').length");
  if (!live) assert.match(await js("document.querySelector('#map-score-rows').textContent"), /98\.92/);
  if (capture) {
    await js("document.querySelector('#map-scores-view').scrollIntoView({block:'start'})");
    await capture('map-scores');
  }
  await click('map-score-choose-player');
  assert.equal(await js(visible('player-panel')), true);
  await click('tab-map');
  await click('map-info-tab');
  await click('map-draw');
  await until("!document.querySelector('#map-draw').disabled && ['ready', 'empty', 'error', 'pending'].includes(document.querySelector('#map-draw-status').dataset.state)", 'completed draw', 35_000);
  const ids = await js("Array.from(document.querySelectorAll('#map-draw-rows button[data-map-id]'), b => Number(b.dataset.mapId))");
  const state = await js("document.querySelector('#map-draw-status').dataset.state");
  assert.notEqual(state, 'error', 'An API error must not masquerade as an empty pool');
  assert.ok(ids.length <= 3);
  if (!live) assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => Number.isSafeInteger(id) && id > 0 && id !== 5280625));
  console.log('Map leaderboard rows displayed: ' + rows + '. Distinct similar difficulties available: ' + ids.length + ' (' + state + ').');

  const [width, height] = win.getContentSize();
  win.setContentSize(330, height);
  await until("innerWidth === 330", 'compact draw results');
  assert.equal(await js("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1"), true);
  await click('map-scores-tab');
  await until(visible('map-scores-view'), 'compact scores view');
  assert.equal(await js("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1"), true);
  win.setContentSize(width, height);
  await until(`innerWidth === ${width}`, 'full panel width');
  await click('map-info-tab');
  if (ids.length) {
    if (capture) {
      await js("document.querySelector('#map-draw-rows').scrollIntoView({block:'center'})");
      await capture('similar-maps');
    }
    await js("document.querySelector('#map-draw-rows button[data-map-id]').click()");
    await until(visible('map-card') + ` && document.querySelector('#map-id').textContent === '#${ids[0]}'`, 'open a recommended difficulty');
    assert.equal(await js(visible('map-follow')), true, 'Recommendation opens a manual lookup');
    await click('map-follow');
    await until(visible('map-card') + " && document.querySelector('#map-id').textContent === '#5280625'", 'resume original game selection');
  }
}

async function exercisePersonal({ feed, js, until, visible, click, live }, example) {
  // The first guide lookup is a demo. Confirm it did not select a personal account.
  await click('tab-map');
  await click('map-scores-tab');
  await until(visible('map-score-choose-player') + " && document.querySelector('#map-score-choose-player').textContent === '选择玩家'", 'demo player was not claimed');
  await click('map-score-choose-player');
  await js("document.querySelector('#query').value='linknm'; document.querySelector('#lookup').requestSubmit()");
  await until(visible('profile') + " && document.querySelector('#username').textContent === 'linknm'", 'explicit player selection');
  await click('tab-map');
  await click('map-scores-tab');
  await until("['ready','empty'].includes(document.querySelector('#map-scores-status').dataset.state) && document.querySelector('#map-score-personal').textContent.includes('linknm')", 'chosen player is identified');
  if (!live) {
    await until("document.querySelector('#map-score-personal').textContent.includes('暂无')", 'unranked player');
    assert.equal(await js("document.querySelectorAll('#map-score-rows tr').length"), 0);
  }
  feed.select(example);
  await until(visible('map-card') + " && document.querySelector('#map-id').textContent === '#5280625'", 'return to ranked difficulty');
  await click('map-scores-tab');
  await until("document.querySelectorAll('#map-score-rows tr').length > 0 && document.querySelector('#map-score-personal').textContent.includes('linknm')", 'independent personal result and global standings');
  if (!live) {
    assert.match(await js("document.querySelector('#map-score-personal').textContent"), /17/);
    assert.match(await js("document.querySelector('#map-score-personal').textContent"), /96\.41/);
  }
  await click('tab-player');
}

module.exports = { candidates, extrasResponse, exerciseExtras, exercisePersonal };
