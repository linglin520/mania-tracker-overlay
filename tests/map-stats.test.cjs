'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBeatmapId, lookupBeatmap } = require('../map-stats.cjs');

const id = 5280625;
const entry = {
  beatmapId: id, beatmapsetId: 2425833, title: 'magical, very magical world', artist: 'Camellia',
  creator: 'AelSan', version: '[4K] farewell: to my memories', keyCount: 4, status: 'ranked',
  stars: 8.5893, starsHt: 7.06, starsDt: 10.09, bpm: 195, noteBpm: 195, od: 7.2, length: 242,
  lnCount: 1949, lnShare: 0.4757139, primaryPattern: 'ln', patternTags: ['lntechnical'],
  dan: { label: '13++', family: 'ln', rawDan: 13.4 },
  patterns: { ln: 1, stamina: 1, tech: 0.99561927333, stream: 0.9317759, jumpstream: 0.802543, handstream: 0.67207, jack: 0.51985, chordjack: 0.68566 },
  msd: { Overall: 29.9256, LN: 32.52706, Stamina: 29.43143, Technical: 29.3025 },
};
const analysis = {
  beatmapId: id, status: 'ready', lnIdentity: true, primaryDan: entry.dan,
  secondaryDan: { label: 'gamma', family: 'dan', rawDan: 13.07 }, msd: entry.msd,
  clusters: [
    { label: '781BPM Coordination', bpm: 781, mixed: false },
    { label: '~278BPM Mixed Speedy WC', bpm: 278, mixed: true },
  ],
};

function response(body, status = 200) {
  return { ok: status === 200, status, json: async () => body };
}

function transportFor(catalog, detail) {
  return async path => path.includes('map-search-entry') ? catalog : detail;
}

test('an osu! URL must point to a difficulty rather than a beatmapset', () => {
  for (const input of [id, String(id), 'https://osu.ppy.sh/b/5280625', 'https://osu.ppy.sh/beatmaps/5280625',
    'https://osu.ppy.sh/beatmapsets/2425833#mania/5280625', 'https://mania-tracker.com/maps?map=5280625']) {
    assert.equal(parseBeatmapId(input), id);
  }
  for (const input of [null, 0, -3, true, [], 2.5, '9007199254740992', 'https://osu.ppy.sh/beatmapsets/2425833',
    'https://osu.ppy.sh/beatmapsets/2425833#osu/5280625', 'https://mania-tracker.com@elsewhere.com/maps?map=5280625',
    'https://mania-tracker.com/maps?map=1&map=2', 'https://elsewhere.com/b/5280625']) {
    assert.throws(() => parseBeatmapId(input));
  }
});

test('joins the selected catalog entry and analysis, coalescing simultaneous lookups', async () => {
  const urls = [];
  const transport = async (path, options) => {
    urls.push(path);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers.Accept, 'application/json');
    return response(path.includes('map-search-entry') ? { entry } : analysis);
  };
  const [map, again] = await Promise.all([lookupBeatmap(id, transport), lookupBeatmap(String(id), transport)]);
  assert.deepEqual(again, map);
  assert.deepEqual(await lookupBeatmap(id, transport), map);
  assert.deepEqual(urls.sort(), [
    'https://api.mania-tracker.com/api/chart-analysis?beatmapId=5280625',
    'https://api.mania-tracker.com/api/snapshots/map-search-entry?beatmapId=5280625',
  ]);
  assert.equal(map.id, id);
  assert.equal(map.rating, 32.52706);
  assert.deepEqual(map.dans, [{ label: '13++', family: 'ln', value: 13.9 }, { label: 'gamma', family: 'dan', value: 13.57 }]);
  assert.deepEqual(map.ratings.map(skill => skill.name), ['LN', 'Stamina', 'Technical']);
  assert.deepEqual(map.clusters[1], { name: 'Speedy WC', bpmMin: 278, bpmMax: 278, mixed: true });
  assert.equal(map.sourceUrl, 'https://mania-tracker.com/maps?map=5280625');
  assert.deepEqual(map.patternMix.slice(0, 3).map(({pattern, share}) => [pattern, Math.round(share * 100)]),
    [['ln', 26], ['stamina', 26], ['tech', 25]]);
  assert.ok(Math.abs(map.patternMix.reduce((sum, family) => sum + family.share, 0) - 1) < 1e-9);
});

test('rates reuse base requests and keep the selected rate’s own rating, dan and timing', async () => {
  const requested = [];
  const http = async path => {
    requested.push(path);
    if (path.includes('/rate?')) return response({ beatmapId: id, rate: 0.75, status: 'ready',
      msd: { Overall: 23.8872, LN: 27.602656 }, dan: { family: 'ln', label: '9', rawDan: 9 } });
    return response(path.includes('map-search-entry') ? { entry } : analysis);
  };
  await lookupBeatmap(id, http);
  const ht = await lookupBeatmap(id, http, 0.75);
  assert.equal(requested.length, 3);
  assert.match(requested[2], /rate\?beatmapId=5280625&rate=0\.75$/);
  assert.equal(ht.rating, 27.602656);
  assert.equal(ht.stars, 7.06);
  assert.equal(ht.bpm, 146.25);
  assert.equal(ht.length, 323);
  assert.equal(ht.verdictText, null);
  assert.equal(ht.clusters[0].bpmMax, 586);
  assert.deepEqual(ht.dans, [{ family: 'ln', label: '9', value: 9.5 }]);
  await assert.rejects(lookupBeatmap(id, http, 1.5), /其他难度或倍速/);
  await assert.rejects(lookupBeatmap(id, http, 9), /仅支持/);
});

test('an unrated speed never inherits the base map’s MSD or dan', async () => {
  const http = async path => path.includes('/rate?') ? response(null, 404)
    : response(path.includes('map-search-entry') ? { entry } : analysis);
  const dt = await lookupBeatmap(id, http, 1.5);
  assert.equal(dt.analysisStatus, 'missing');
  assert.equal(dt.rating, null);
  assert.deepEqual(dt.dans, []);
  assert.deepEqual(dt.ratings, []);
});

test('catalog data remains accessible if analysis is missing, with no invented second dan', async () => {
  const map = await lookupBeatmap(id, transportFor(response({ entry }), response(null, 404)));
  assert.equal(map.analysisStatus, 'missing');
  assert.equal(map.rating, entry.msd.LN);
  assert.deepEqual(map.clusters, []);
  assert.equal(map.dans.length, 1);
});

test('missing maps, rate limits and mismatching difficulties produce distinct errors', async () => {
  await assert.rejects(lookupBeatmap(id, transportFor(response(null, 404), response(null, 404))), /未收录/);
  await assert.rejects(lookupBeatmap(id, transportFor(response(null, 429), response(null, 404))), /频繁/);
  await assert.rejects(lookupBeatmap(id, transportFor(response({ entry: { ...entry, beatmapId: 42 } }), response(analysis))), /不匹配/);
  await assert.rejects(lookupBeatmap(id, transportFor(response({ entry }), response({ ...analysis, beatmapId: 42 }))), /其他难度/);
});

test('prism skill names and a fresh analysis take priority over stale catalog ratings', async () => {
  const seven = { ...entry, keyCount: 7, primaryPattern: 'stream', covers: { cover: 'https://elsewhere.com/cover' } };
  const details = { ...analysis, lnIdentity: false, primaryDan: null, secondaryDan: null,
    msdLn: { Overall: 22, LN: 23, Jumpstream: 21.8, Handstream: 19, Speed: 18, Chordjack: 11, JackSpeed: 10, Technical: 0.1 } };
  const map = await lookupBeatmap(id, transportFor(response({ entry: seven }), response(details)));
  assert.equal(map.rating, 22);
  assert.deepEqual(map.ratings.map(x => x.name), ['LN', 'Chordstream', 'Bracket', 'Delay', 'Jack']);
  assert.deepEqual(map.dans, []);
  assert.match(map.coverUrl, /^https:\/\/assets\.ppy\.sh\//);
});

test('an analysis outage can be retried right away and unrated maps keep their metadata', async () => {
  let available = false;
  const empty = { ...entry, msd: { Overall: 0, LN: 0 } };
  const load = async path => path.includes('map-search-entry') ? response({ entry: empty })
    : available ? response(analysis) : response(null, 503);
  const partial = await lookupBeatmap(id, load);
  assert.equal(partial.analysisStatus, 'unavailable');
  assert.equal(partial.rating, null);
  assert.deepEqual(partial.ratings, []);
  assert.deepEqual(partial.dans, []);
  available = true;
  assert.equal((await lookupBeatmap(id, load)).rating, 32.52706);
});
