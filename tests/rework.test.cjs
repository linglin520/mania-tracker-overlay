'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { lookupRework } = require('../rework.cjs');
const { lookupBeatmap } = require('../map-stats.cjs');

const id = 5280625;
const api = 'https://api.mania-tracker.com/api/';
const endpoint = api + 'snapshots/map-search-entry?beatmapId=' + id;
const analysisEndpoint = api + 'chart-analysis?beatmapId=' + id;
const rateEndpoint = rate => api + 'chart-analysis/rate?beatmapId=' + id + '&rate=' + rate.toFixed(2);
const catalogEntry = {
  beatmapId: id,
  beatmapsetId: 2425833,
  title: 'magical, very magical world',
  artist: 'Camellia',
  version: '[4K] farewell: to my memories',
  creator: 'AelSan',
  keyCount: 4,
  od: 7.2,
  lnShare: 0.4757,
  stars: 8.5893,
  sunnyStars: 7.69,
  starsHt: 7.06,
  sunnyHt: 6.14,
  starsDt: 10.09,
  sunnyDt: 10.09,
  dan: { label: '13++', family: 'ln' },
};
const baseAnalysis = {
  beatmapId: id,
  status: 'ready',
  modeTag: 'Mix',
  primaryDan: { label: '13++', family: 'ln' },
  secondaryDan: { label: 'gamma', family: 'dan' },
  clusters: [
    { label: '781BPM Coordination', pattern: 'Coordination', amount: 25566 },
    { label: '~278BPM Mixed Speedy WC', pattern: 'Wildcard', amount: 87278 },
    { label: '195BPM Shield', pattern: 'Coordination', amount: 66566 },
    { label: '195BPM JS Density', pattern: 'Density', amount: 45670 },
  ],
};
const localClusters = [{ name: 'Coordination', amount: 800, types: [{ name: 'Shield', share: 0.7 }] }];

function response(data, status = 200) {
  return { ok: status === 200, status, json: async () => data };
}

async function missingMapFile() {
  throw new Error('未找到官方谱面文件。');
}

test('the published stars remain exact when local chart analysis also succeeds', async () => {
  const requests = [];
  const transport = async (url, options) => {
    requests.push(url);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Accept, 'application/json');
    return url === endpoint ? response({ entry: catalogEntry }) : response(null, 404);
  };
  const calculate = async (beatmapId, rate, fetch, settings) => {
    assert.equal(beatmapId, id);
    assert.equal(fetch, transport);
    assert.deepEqual(settings, { od: null, conversion: null });
    return { id, rate, sunnyStars: 1, lnRatio: 0.45, modeTag: 'Mix', clusters: localClusters };
  };
  const [nm, ht, dt] = await Promise.all([
    lookupRework(id, 1, transport, {}, calculate),
    lookupRework(id, 0.75, transport, {}, calculate),
    lookupRework(id, 1.5, transport, {}, calculate),
  ]);
  assert.deepEqual(requests, [endpoint, analysisEndpoint, rateEndpoint(0.75), rateEndpoint(1.5)]);
  assert.deepEqual([nm, ht, dt].map(row => [row.rate, row.officialStars, row.sunnyStars]), [
    [1, 8.5893, 7.69], [0.75, 7.06, 6.14], [1.5, 10.09, 10.09],
  ]);
  assert.deepEqual(nm, {
    id, rate: 1, od: null, conversion: null, setId: 2425833, title: catalogEntry.title, artist: 'Camellia',
    version: catalogEntry.version, creator: 'AelSan', keyCount: 4, lnRatio: 0.45, baseOd: 7.2, effectiveOd: 7.2,
    modeTag: 'Mix', danLabel: 'LN 13++', danSource: 'tracker', clusters: localClusters, clusterSource: 'calculated',
    officialStars: 8.5893, sunnyStars: 7.69, source: 'tracker',
  });
});

test('Rework and the map view share the cached catalog and chart analysis', async () => {
  const requests = [];
  const transport = async url => {
    requests.push(url);
    return url === endpoint ? response({ entry: catalogEntry }) : response(baseAnalysis);
  };
  const [rework, map] = await Promise.all([
    lookupRework('https://osu.ppy.sh/beatmapsets/2425833#mania/5280625', 1, transport, {}, missingMapFile),
    lookupBeatmap(id, transport),
  ]);
  assert.equal(rework.sunnyStars, 7.69);
  assert.equal(map.stars, 8.5893);
  assert.equal(map.analysisStatus, 'ready');
  assert.deepEqual(requests, [endpoint, analysisEndpoint]);
});

test('verified Tracker data stays usable when osu! and then Tracker are offline', async () => {
  let trackerReads = 0;
  let offline = false;
  const transport = async url => {
    trackerReads++;
    if (offline) throw new Error('Offline');
    return url === endpoint ? response({ entry: catalogEntry }) : response(baseAnalysis);
  };
  const result = await lookupRework(id, 1, transport, {}, missingMapFile);
  assert.equal(result.creator, 'AelSan');
  assert.equal(result.lnRatio, 0.4757);
  assert.equal(result.modeTag, 'Mix');
  assert.equal(result.danLabel, 'LN 13++ || RC gamma');
  assert.equal(result.danSource, 'tracker');
  assert.equal(result.clusterSource, 'tracker');
  assert.deepEqual(result.clusters, [
    { name: 'Coordination', amount: 92132, types: [] },
    { name: 'Wildcard', amount: 87278, types: [] },
    { name: 'Density', amount: 45670, types: [] },
  ]);
  assert.equal(result.sunnyStars, 7.69);
  assert.equal(result.notice, undefined);
  offline = true;
  assert.deepEqual(await lookupRework(id, 1, transport, {}, missingMapFile), result);
  assert.equal(trackerReads, 2);
});

test('Tracker pattern samples fill a failed local analysis but keep a valid empty report empty', async () => {
  const transport = async url => url === endpoint
    ? response({ entry: { ...catalogEntry, sunnyStars: null } }) : response(baseAnalysis);
  const lookup = modeTag => lookupRework(id, 1, transport, {}, async () => ({
    id, rate: 1, sunnyStars: 7.68, modeTag, clusters: [],
  }));

  const failed = await lookup(null);
  assert.equal(failed.sunnyStars, 7.68);
  assert.equal(failed.source, 'calculated');
  assert.equal(failed.modeTag, 'Mix');
  assert.equal(failed.clusterSource, 'tracker');
  assert.equal(failed.clusters[0].name, 'Coordination');

  const empty = await lookup('RC');
  assert.equal(empty.modeTag, 'RC');
  assert.equal(empty.clusterSource, null);
  assert.deepEqual(empty.clusters, []);
});

test('only known Tracker rates produce Tracker dan labels and no variant borrows base patterns', async () => {
  const requests = [];
  const transport = async url => {
    requests.push(url);
    if (url === endpoint) return response({ entry: catalogEntry });
    if (url === rateEndpoint(0.75)) return response({ beatmapId: id, rate: 0.75, status: 'ready', dan: { label: '9', family: 'ln' } });
    if (url === rateEndpoint(1.5)) return response({ beatmapId: id, rate: 1, status: 'ready', dan: { label: 'wrong', family: 'ln' } });
    if (url === rateEndpoint(1.25)) return response({ beatmapId: id, rate: 1.25, status: 'ready', dan: { label: 'epsilon', family: 'dan' } });
    return response(baseAnalysis);
  };
  const calculate = async (_, rate) => ({ id, rate, sunnyStars: 8, referenceDan: 'Beta mid' });
  const ht = await lookupRework(id, 0.75, transport, {}, missingMapFile);
  assert.equal(ht.danLabel, 'LN 9');
  assert.equal(ht.danSource, 'tracker');
  assert.equal(ht.modeTag, null);
  assert.deepEqual(ht.clusters, []);
  const dt = await lookupRework(id, 1.5, transport, {}, missingMapFile);
  assert.equal(dt.danLabel, null);
  assert.equal(dt.sunnyStars, 10.09);
  const custom = await lookupRework(id, 1.25, transport, {}, calculate);
  assert.equal(custom.danLabel, 'RC epsilon');
  assert.equal(custom.danSource, 'tracker');
  assert.equal(custom.officialStars, null);
  assert.equal(custom.sunnyStars, 8);
  for (const rate of [0.25, 1.125, 3]) {
    const result = await lookupRework(id, rate, transport, {}, calculate);
    assert.equal(result.danLabel, 'Beta mid');
    assert.equal(result.danSource, 'rework');
    assert.equal(result.officialStars, null);
  }
  assert.deepEqual(requests, [endpoint, rateEndpoint(0.75), rateEndpoint(1.5), rateEndpoint(1.25)]);
});

test('OD and conversion overrides use the calculation even at a published rate', async () => {
  const requests = [];
  const transport = async url => {
    requests.push(url);
    return url === endpoint ? response({ entry: catalogEntry }) : response(baseAnalysis);
  };
  const calculate = async (_, rate, _fetch, settings) => {
    assert.deepEqual(settings, { od: 'HR', conversion: 'HO' });
    return {
      id, rate, sunnyStars: 6.11, effectiveOd: 11.61, lnRatio: 0, modeTag: 'Mix', clusters: localClusters,
      referenceDan: 'Reform 8 high',
    };
  };
  const result = await lookupRework(id, 1, transport, { od: 'HR', conversion: 'HO' }, calculate);
  assert.deepEqual(requests, [endpoint]);
  assert.equal(result.source, 'calculated');
  assert.equal(result.officialStars, null);
  assert.equal(result.sunnyStars, 6.11);
  assert.equal(result.baseOd, 7.2);
  assert.equal(result.effectiveOd, 11.61);
  assert.equal(result.lnRatio, 0);
  assert.equal(result.modeTag, 'Mix');
  assert.deepEqual(result.clusters, localClusters);
  assert.equal(result.danLabel, 'Reform 8 high');
  assert.equal(result.danSource, 'rework');

  const partial = await lookupRework(id, 1, transport, { od: -3, conversion: 'IN' }, missingMapFile);
  assert.equal(partial.officialStars, null);
  assert.equal(partial.sunnyStars, null);
  assert.equal(partial.effectiveOd, -3);
  assert.equal(partial.lnRatio, null);
  assert.equal(partial.danLabel, null);
  assert.deepEqual(partial.clusters, []);
  assert.match(partial.notice, /所选设置.*未找到官方谱面/);
});

test('missing published stars can be filled only by a matching local calculation', async () => {
  const transport = async url => url === endpoint ? response({ entry: {
    ...catalogEntry, stars: null, sunnyHt: 0, starsDt: -3, sunnyDt: '10.09', msd: { Overall: 30 },
  } }) : response(null, 404);
  const nm = await lookupRework(id, 1, transport, {}, missingMapFile);
  assert.deepEqual([nm.officialStars, nm.sunnyStars], [null, 7.69]);
  for (const calculate of [missingMapFile, async () => ({ id, rate: 1, sunnyStars: 3 })]) {
    const partial = await lookupRework(id, 0.75, transport, {}, calculate);
    assert.deepEqual([partial.officialStars, partial.sunnyStars, partial.source], [7.06, null, 'tracker']);
    assert.match(partial.notice, /本地计算/);
  }
  const calculate = async (_, rate) => ({ id, rate, title: 'File title', officialStars: 123, sunnyStars: 6.11 });
  const ht = await lookupRework(id, 0.75, transport, {}, calculate);
  const dt = await lookupRework(id, 1.5, transport, {}, calculate);
  assert.deepEqual([ht.officialStars, ht.sunnyStars, ht.source], [7.06, 6.11, 'calculated']);
  assert.equal(ht.title, catalogEntry.title);
  assert.deepEqual([dt.officialStars, dt.sunnyStars, dt.source], [null, 6.11, 'calculated']);
});

test('a missing, invalid or unreachable catalog can fall back to the verified file', async () => {
  const calculate = async () => ({
    id, rate: 1.5, setId: 42, title: 'From osu!', artist: 'Composer', version: 'This difficulty', creator: 'Mapper',
    keyCount: 7, baseOd: 4, effectiveOd: 4, officialStars: null, sunnyStars: 5.28,
  });
  for (const catalog of [404, 429, 503, 200]) {
    const transport = async url => url === endpoint ? response({ entry: { ...catalogEntry, beatmapId: 111 } }, catalog) : response(null, 404);
    const map = await lookupRework(id, 1.5, transport, {}, calculate);
    assert.deepEqual(map, {
      id, rate: 1.5, od: null, conversion: null, setId: 42, title: 'From osu!', artist: 'Composer',
      version: 'This difficulty', creator: 'Mapper', keyCount: 7, lnRatio: null, baseOd: 4, effectiveOd: 4,
      modeTag: null, danLabel: null, danSource: null, clusters: [], clusterSource: null,
      officialStars: null, sunnyStars: 5.28, source: 'calculated',
    });
  }
});

test('catalog absence, difficulty mismatch and network outage remain distinguishable on failure', async () => {
  await assert.rejects(lookupRework(id, 1, async () => response(null, 404), {}, missingMapFile), /未收录.*未找到官方谱面/);
  await assert.rejects(lookupRework(id, 1, async () => response({ entry: { ...catalogEntry, beatmapId: 111 } }), {}, missingMapFile), /不匹配/);
  let attempts = 0;
  const transport = async url => {
    if (url !== endpoint) return response(null, 404);
    if (++attempts === 1) throw new Error('Offline');
    return response({ entry: catalogEntry });
  };
  await assert.rejects(lookupRework(id, 1, transport, {}, missingMapFile), /无法连接.*未找到官方谱面/);
  assert.equal((await lookupRework(id, 1, transport, {}, missingMapFile)).officialStars, 8.5893);
});

test('invalid inputs and options reach neither the transport nor the calculator', async () => {
  let calls = 0;
  const called = async () => { calls++; };
  for (const rate of [0.249, 3.01, 1.0123, NaN, Infinity, '1.25']) {
    await assert.rejects(lookupRework(id, rate, called, {}, called), /倍速/);
  }
  for (const od of [15.1, -15.1, NaN, Infinity, '7', 'DT']) {
    await assert.rejects(lookupRework(id, 1, called, { od }, called), /OD/);
  }
  await assert.rejects(lookupRework(id, 1, called, { conversion: 'INHO' }, called), /转换/);
  await assert.rejects(lookupRework(id, 1, called, null, called), /参数/);
  for (const input of ['file:///tmp/map.osu', 'https://localhost/beatmaps/123', 'https://osu.ppy.sh/beatmapsets/123']) {
    await assert.rejects(lookupRework(input, 1, called, {}, called), /难度/);
  }
  assert.equal(calls, 0);
});

test('canceling a Rework lookup stops waiting while preserving its shared Tracker request', { timeout: 3000 }, async () => {
  const catalog = Promise.withResolvers();
  const controller = new AbortController();
  let catalogCalls = 0;
  const transport = url => {
    if (url !== endpoint) return response(baseAnalysis);
    catalogCalls++;
    return catalog.promise;
  };
  let calculationSignal;
  const obsolete = assert.rejects(lookupRework(id, 1, transport, {}, (_id, _rate, _fetch, _options, signal) => {
    calculationSignal = signal;
    return missingMapFile();
  }, controller.signal), { name: 'AbortError' });
  controller.abort();
  await obsolete;
  assert.equal(calculationSignal, controller.signal);
  assert.equal(calculationSignal.aborted, true);

  const retry = lookupRework(id, 1, transport, {}, missingMapFile);
  catalog.resolve(response({ entry: catalogEntry }));
  assert.equal((await retry).sunnyStars, catalogEntry.sunnyStars);
  assert.equal(catalogCalls, 1);
});
