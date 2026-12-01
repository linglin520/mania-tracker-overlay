'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateRework } = require('../rework-calc/index.cjs');

function chart(id) {
  const header = [
    'osu file format v14', '[General]', 'Mode: 3', '[Metadata]', 'Title:Local Fixture',
    'Artist:Guest', 'Creator:Mapper', 'Version:Solo', 'BeatmapID:' + id, 'BeatmapSetID:123',
    '[Difficulty]', 'CircleSize:4', 'OverallDifficulty:7', '[TimingPoints]', '0,500,4,1,0,70,1,0', '[HitObjects]',
  ];
  const notes = Array.from({ length: 210 }, (_, i) => [64 + 128 * (i % 4), 192, 1000 + i * 105, 1, 0, '0:0:0:0:'].join(','));
  return [...header, ...notes].join('\n');
}

test('rejects invalid input before downloading a file', async () => {
  const noNetwork = () => assert.fail('invalid input must not trigger network access');
  for (const id of ['12345', 0, -1, 1.1, Infinity, 'https://example.com/123']) {
    await assert.rejects(calculateRework(id, 1, noNetwork), /难度 ID/);
  }
  for (const rate of [0.24, 3.01, 1.2345, '1.25', Infinity]) {
    await assert.rejects(calculateRework(12345, rate, noNetwork), /倍速/);
  }
  for (const od of [-15.001, 15.001, Infinity, NaN, 'HR+EZ', '7']) {
    await assert.rejects(calculateRework(12345, 1, noNetwork, { od }), /OD/);
  }
  await assert.rejects(calculateRework(12345, 1, noNetwork, { conversion: 'INHO' }), /转换/);
  await assert.rejects(calculateRework(12345, 1, noNetwork, null), /参数/);
});

test('three real worker calculations share one .osu file and coalesce repeated rates', async () => {
  let calls = 0;
  const transport = async (url, options) => {
    assert.equal(url, 'https://osu.ppy.sh/osu/12345');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.method, 'GET');
    assert.ok(options.signal instanceof AbortSignal);
    calls++;
    return new Response(chart(12345));
  };
  const [half, normal, double, again] = await Promise.all(
    [0.75, 1, 1.5, 1].map(rate => calculateRework(12345, rate, transport)));
  assert.equal(calls, 1);
  assert.deepEqual(again, normal);
  assert.equal(normal.id, 12345);
  assert.equal(normal.setId, 123);
  assert.equal(normal.title, 'Local Fixture');
  assert.equal(normal.artist, 'Guest');
  assert.equal(normal.creator, 'Mapper');
  assert.equal(normal.version, 'Solo');
  assert.equal(normal.keyCount, 4);
  assert.equal(normal.officialStars, null);
  assert.equal(normal.source, 'calculated');
  assert.ok(half.sunnyStars > 0 && half.sunnyStars < normal.sunnyStars && normal.sunnyStars < double.sunnyStars);
  assert.deepEqual(await calculateRework(12345, 1, transport), normal);
  assert.equal(calls, 1);
});

test('different modifiers keep separate results while reusing the same chart download', async () => {
  let calls = 0;
  const transport = async () => {
    calls++;
    return new Response(chart(34567));
  };
  const [base, hardRock, inverse, repeated] = await Promise.all([
    calculateRework(34567, 1.25, transport),
    calculateRework(34567, 1.25, transport, { od: 'HR' }),
    calculateRework(34567, 1.25, transport, { od: 'HR', conversion: 'IN' }),
    calculateRework(34567, 1.25, transport, { conversion: null, od: 'HR' }),
  ]);
  assert.equal(calls, 1);
  assert.equal(base.baseOd, 7);
  assert.equal(base.effectiveOd, 7);
  assert.equal(hardRock.effectiveOd, 6.462 + 0.715 * 7);
  assert.equal(base.lnRatio, 0);
  assert.equal(inverse.lnRatio, 1);
  assert.notEqual(base.sunnyStars, hardRock.sunnyStars);
  assert.notEqual(hardRock.sunnyStars, inverse.sunnyStars);
  assert.deepEqual(hardRock, repeated);
  assert.deepEqual(base.clusters, inverse.clusters);
});

test('rejects bad or incomplete HTTP responses, including undeclared oversize files', async () => {
  for (const [code, headers, body, expected] of [
    [404, {}, null, /没有这张/],
    [302, { Location: 'https://example.com' }, null, /无法提供/],
    [429, {}, null, /频繁/],
    [200, { 'Content-Length': String(4 * 1024 * 1024) }, 'short', /3 MiB/],
    [200, {}, new Uint8Array(3 * 1024 * 1024 + 1), /3 MiB/],
  ]) {
    await assert.rejects(calculateRework(23456, 1, async () => new Response(body, { status: code, headers })), expected);
  }
});

test('a mismatched file can be retried with a corrected download', async () => {
  let calls = 0;
  const transport = async () => new Response(chart(++calls === 1 ? 111 : 222));
  await assert.rejects(calculateRework(222, 1, transport), /ID/);
  assert.equal((await calculateRework(222, 1, transport)).id, 222);
  assert.equal(calls, 2);
});

test('limits outstanding jobs even before the first download finishes', async () => {
  let close;
  const gate = new Promise(resolve => { close = resolve; });
  const transport = async () => { await gate; return new Response(null, { status: 404 }); };
  // Three rates of each chart still share their download.
  const pending = [300, 301].flatMap(id => [0.75, 1, 1.5].map(rate => calculateRework(id, rate, transport)));
  const results = Promise.allSettled(pending);
  try {
    await assert.rejects(calculateRework(302, 1, transport), /正在计算其他谱面/);
  } finally {
    close();
    await results;
  }
});
