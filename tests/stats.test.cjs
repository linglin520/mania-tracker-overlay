'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lookup, skills } = require('../stats.cjs');

test('normalizes a snapshot, encodes player names and coalesces simultaneous requests', async () => {
  let calls = 0;
  const transport = async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.mania-tracker.com/api/profiles/%5Bkey%5D%20player/snapshot');
    assert.equal(options.credentials, 'omit');
    return Response.json({
      user: {
        id: 123,
        username: '[key] player',
        country_code: 'CN',
        statistics: {
          pp: 0, accuracy: 0.985, global_rank: null,
          variants: [{ variant: '4k', mode: 'mania', pp: 42 }],
        },
        discord: 'not returned by the overlay',
      },
      isStale: true,
      userFetchedAt: '2025-02-01T00:00:00Z',
    });
  };
  const [a, b] = await Promise.all([lookup('[key] player', transport), lookup('[KEY] player', transport)]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  assert.deepEqual(a, {
    id: 123, username: '[key] player', country: 'CN', pp: 0, accuracy: 98.5, globalRank: null, countryRank: null,
    variants: [{ key: '4K', pp: 42, globalRank: null, countryRank: null }],
    fetchedAt: '2025-02-01T00:00:00Z', isStale: true,
  });
});

test('represents pending skill ratings and missing values without inventing a rating', async () => {
  const pending = await skills(321, async () => Response.json({ status: 'pending', modes: [] }));
  assert.deepEqual(pending, { status: 'pending', computedAt: null, modes: [] });
  const ready = await skills(322, async () => Response.json({
    status: 'ready', modes: [{ keyCount: 7, ratings: { Overall: 0, Technical: null }, dan: { rc: { label: '3+' } } }],
  }));
  assert.deepEqual(ready.modes, [{ key: '7K', ratings: [{ name: 'Overall', value: 0 }], rc: '3+', ln: null }]);
});

test('rejects path-like inputs before connecting', async () => {
  const transport = () => assert.fail('unexpected network request');
  for (const name of ['..', '', '/', 'x\\y', 'a'.repeat(65), '\uD800', -1, NaN]) {
    await assert.rejects(lookup(name, transport), /用户名/);
  }
  await assert.rejects(skills('2?viewer=3', transport), /玩家 ID/);
});

test('a failed request can be retried, and a missing statistics object is tolerated', async () => {
  await assert.rejects(lookup('retry', async () => new Response(null, { status: 404 })), /未找到/);
  const data = await lookup('retry', async () => Response.json({ user: { id: 999, username: 'retry' } }));
  assert.equal(data.accuracy, null);
  assert.deepEqual(data.variants, []);
});

test('typed numeric names retain website lookup semantics and known IDs are exact', async () => {
  const requests = [];
  const transport = async url => {
    requests.push(url);
    const byId = new URL(url).searchParams.get('lookup') === 'id';
    return Response.json({ user: { id: byId ? 51423 : 654321, username: byId ? 'Aria' : '51423' } });
  };
  const typed = await lookup(' 51423 ', transport);
  const byId = await lookup(51423, transport);
  assert.deepEqual(requests, [
    'https://api.mania-tracker.com/api/profiles/51423/snapshot',
    'https://api.mania-tracker.com/api/profiles/51423/snapshot?lookup=id',
  ]);
  assert.equal(typed.username, '51423');
  assert.equal(byId.id, 51423);
});

test('normalizes documented profile fields and ignores malformed or non-mania variants', async () => {
  const result = await lookup('stats-fields', async () => Response.json({
    user: {
      id: 4001, username: 'stats-fields', country: { code: 'KR' },
      statistics: {
        hit_accuracy: 98.01, accuracy: 0.51, global_rank: 315, rank: { country: 16 },
        variants: [
          null, { variant: '4k', mode: 'osu', pp: 45 }, { variant: 'unknown', pp: 5 },
          { variant: '7k', mode: 'mania', country_rank: 1, global_rank: 12, pp: 154.75 },
        ],
      },
    },
    fetchedAt: '2026-10-20T05:00:00Z',
  }));
  assert.equal(result.country, 'KR');
  assert.equal(result.accuracy, 98.01);
  assert.equal(result.globalRank, 315);
  assert.equal(result.countryRank, 16);
  assert.equal(result.fetchedAt, '2026-10-20T05:00:00Z');
  assert.deepEqual(result.variants, [{ key: '7K', pp: 154.75, countryRank: 1, globalRank: 12 }]);
});

test('reports rate limiting without caching the failed response', async () => {
  let attempts = 0;
  const transport = async () => {
    attempts++;
    if (attempts === 1) return new Response(null, { status: 429 });
    return Response.json({ status: 'ready', modes: [] });
  };
  await assert.rejects(skills(4002, transport), /请求过于频繁/);
  const retry = await skills(4002, transport);
  assert.equal(attempts, 2);
  assert.deepEqual(retry.modes, []);
});

test('distinguishes unavailable, private and failed skill breakdowns', async () => {
  await assert.rejects(skills(4003, async () => new Response(null, { status: 404 })), /暂无公开技能/);
  await assert.rejects(skills(4003, async () => new Response(null, { status: 403 })), /暂不可见/);
  assert.deepEqual(await skills(4003, async () => Response.json({ status: 'failed' })), {
    status: 'failed', computedAt: null, modes: [],
  });
});

test('keeps keymode ratings without a dan or a rating vector', async () => {
  const result = await skills(4004, async () => Response.json({
    status: 'ready',
    computedAt: '2026-11-30T12:30:00Z',
    modes: [null, { keyCount: null }, { keyCount: 6 }, { keyCount: 7, dan: { ln: { label: '5+' } } }],
  }));
  assert.equal(result.computedAt, '2026-11-30T12:30:00Z');
  assert.deepEqual(result.modes, [
    { key: '6K', ratings: [], rc: null, ln: null },
    { key: '7K', ratings: [], rc: null, ln: '5+' },
  ]);
});

test('translates network, invalid JSON and incomplete responses into retryable errors', async () => {
  await assert.rejects(lookup('unavailable', async () => { throw new TypeError('network'); }), /无法连接/);
  await assert.rejects(lookup('unavailable', async () => new Response('<html>')), /无法读取/);
  await assert.rejects(lookup('unavailable', async () => Response.json({ user: {} })), /资料不完整/);
  await assert.rejects(skills(4005, async () => Response.json({})), /技能资料不完整/);
  await assert.rejects(skills(4005, async () => new Response(null, { status: 503 })), /HTTP 503/);
});

test('serves repeat queries from cache for a minute before fetching updated values', async t => {
  let calls = 0;
  const transport = async () => Response.json({
    user: { id: 4006, username: 'cache-age', statistics: { pp: ++calls } },
  });
  const start = Date.now();
  const clock = t.mock.method(Date, 'now', () => start);
  assert.equal((await lookup('cache-age', transport)).pp, 1);
  clock.mock.mockImplementation(() => start + 59_999);
  assert.equal((await lookup('CACHE-AGE', transport)).pp, 1);
  clock.mock.mockImplementation(() => start + 60_000);
  assert.equal((await lookup('cache-age', transport)).pp, 2);
});
