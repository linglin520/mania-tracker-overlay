'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getMapScores, drawSimilarMaps } = require('../board-draw.cjs');

const id = 5280625;
const base = { beatmapId: id, beatmapsetId: 2425833, title: 'magical, very magical world', version: 'farewell: to my memories',
  stars: 8.5893, keyCount: 4, primaryPattern: 'ln' };
const response = (value, status = 200) => ({ status, ok: status === 200, json: async () => value });
const entry = n => ({ position: n, user: { id: n, username: 'player ' + n, country_code: 'CN' },
  accuracy: n === 1 ? 0.995 : 0.9, pp: n === 1 ? null : 0, maxCombo: n * 10, grade: 'S', mods: ['MR'], rate: 1 });
const pick = (s, d) => ({ beatmapset: { id: s, maniaBeatmaps: [
  { id: d * 10, cs: 7, difficultyRating: 8.6 },
  { id: d * 100, cs: 4, difficultyRating: 1 },
  { id: d, cs: 4, difficultyRating: 8.5 },
] } });
const verified = (setId, diffId, overrides) => ({ beatmapId: diffId, beatmapsetId: setId, stars: 8.5, keyCount: 4,
  primaryPattern: 'ln', title: 'map ' + setId, version: 'diff ' + diffId, artist: 'Artist', ...overrides });
const page = picks => ({ value: { picks }, isStale: true, refreshQueued: true, refreshedAt: '2026-11-01' });

function fakeDraw(opts = {}) {
  const calls = [];
  const fetch = async (url, request) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ pathname, searchParams, request });
    if (pathname.endsWith('/chart-analysis')) return response(null, 404);
    if (pathname.endsWith('/maps-random-draw')) return response(opts.draw);
    assert.ok(pathname.endsWith('/map-search-entry'));
    const target = Number(searchParams.get('beatmapId'));
    if (target === id) return response({ entry: { ...base, ...opts.base } });
    return opts.read?.(target) ?? response(null, 404);
  };
  return { calls, fetch };
}

test('board uses lazer accuracy, keeps absent PP, and finds the requesting player across the full first page', async () => {
  let calls = 0;
  const fetch = async (u, req) => {
    calls++;
    assert.match(u, /map-scores\?beatmap=5280625&user=12$/);
    assert.equal(req.credentials, 'omit');
    return response({ beatmapId: id, total: 123, entries: Array.from({length: 14}, (_, i) => entry(i + 1)), self: null });
  };
  const [a, b] = await Promise.all([getMapScores(id,12,fetch), getMapScores(id,12,fetch)]);
  assert.equal(calls,1);
  assert.deepEqual(a,b);
  assert.equal(a.total,123);
  assert.equal(a.entries.length,10);
  assert.equal(a.entries[0].accuracy,99.5);
  assert.equal(a.entries[0].pp,null);
  assert.equal(a.entries[1].pp,0);
  assert.equal(a.entries[1].grade,'B');
  assert.equal(a.personal.userId,12);
  assert.deepEqual(a.personal.mods,['MR']);
});

test('board personal row is scoped to the requested player and keeps the empty states distinct', async () => {
  const fetch = async () => response({ beatmapId: id, total: 2, entries: [entry(1)], self: entry(90) });
  assert.equal((await getMapScores(id,90,fetch)).personal.position,90);
  assert.equal((await getMapScores(id,89,fetch)).personal,null);
  assert.equal((await getMapScores(id,null,fetch)).userId,null);
  const empty = await getMapScores(id,90,async () => response(null,404));
  assert.equal(empty.total,0);
  assert.deepEqual(empty.entries,[]);
  await assert.rejects(getMapScores(id,'bad',fetch),/玩家 ID/);
  await assert.rejects(getMapScores(id,null,async () => response(null,429)),/频繁/);
  await assert.rejects(getMapScores(id,null,async () => response({ beatmapId: 2, entries: [], total: 0 })),/不完整/);
});

test('one weighted favourites draw excludes this set, duplicate sets, and mismatched individual difficulties', async () => {
  const { calls, fetch } = fakeDraw({ draw: page([pick(base.beatmapsetId,888),pick(1,101),pick(1,102),pick(2,202),pick(3,303),pick(4,404)]), read(d) {
    if (d === 101) return response({entry:verified(1,101)});
    if (d === 202) return response({entry:verified(2,202,{primaryPattern:'tech', diffs:[verified(2,203), verified(2,204,{stars:11})]})});
    return response({entry:verified(3,303,{primaryPattern:'stamina'})});
  } });
  const result = await drawSimilarMaps(id,fetch);
  assert.deepEqual(result.items.map(x=>x.id),[101,203]);
  assert.equal(result.pending,false);
  assert.equal(result.isStale,true);
  assert.equal(result.refreshQueued,true);
  const drawCalls = calls.filter(c=>c.pathname.endsWith('/maps-random-draw'));
  assert.equal(drawCalls.length,1);
  assert.equal(drawCalls[0].request.cache,'no-store');
  const q=drawCalls[0].searchParams;
  assert.equal(q.get('country'),'GLOBAL');
  assert.equal(q.get('weight'),'favourites');
  assert.equal(q.get('keys'),'4k');
  assert.equal(q.get('patterns'),'ln');
  assert.equal(q.get('excludeSets'),String(base.beatmapsetId));
  assert.ok(Math.abs(Number(q.get('starMin')) - 7.5893) < 1e-8);
  assert.ok(Math.abs(Number(q.get('starMax')) - 9.5893) < 1e-8);
  assert.equal(calls.filter(c=>c.pathname.endsWith('/map-search-entry')).length,4);
});

test('uncached rerolls do not expand a sparse pool, and preserve a snapshot still being prepared', async () => {
  const {calls,fetch}=fakeDraw({draw:{value:null,refreshQueued:true,isStale:true}});
  const a=await drawSimilarMaps(id,fetch);
  await drawSimilarMaps(id,fetch);
  assert.deepEqual(a.items,[]);
  assert.equal(a.pending,true);
  assert.equal(calls.filter(c=>c.pathname.endsWith('/maps-random-draw')).length,2);
  const ready=fakeDraw({draw:page([])});
  assert.equal((await drawSimilarMaps(id,ready.fetch)).pending,false);
});

test('an unavailable candidate cannot erase verified picks, and transport failures are not an empty pool', async () => {
  const {fetch}=fakeDraw({draw:page([pick(1,101),pick(2,202)]),read: d=> d===101 ? response({entry:verified(1,101)}) : response(null,503)});
  const result=await drawSimilarMaps(id,fetch);
  assert.deepEqual(result.items.map(x=>x.id),[101]);
  assert.equal(result.partialError,true);
  const none=fakeDraw({draw:page([pick(2,202)]),read:()=>response(null,503)});
  await assert.rejects(drawSimilarMaps(id,none.fetch),/503/);
});

test('exact keys still matter after the server’s coarse other-key filter', async () => {
  const {calls,fetch}=fakeDraw({base:{keyCount:6,primaryPattern:'bracket'}, draw:page([pick(1,101)])});
  const a=await drawSimilarMaps(id,fetch);
  assert.deepEqual(a.items,[]);
  const draw=calls.find(c=>c.pathname.endsWith('/maps-random-draw'));
  assert.equal(draw.searchParams.get('keys'),'other');
  assert.equal(draw.searchParams.has('patterns'),false);
});
