const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const workerPath = path.join(__dirname, '../rework-calc/worker.mjs');
const ids = { id: 557819, setId: 241526 };
const notes = Array.from({ length: 96 }, (_, i) => {
  const head = 1000 + i * 93;
  return i % 7 === 0 ? `${64 + (i % 4) * 128},192,${head},128,0,${head + 140}:0:0:0:0:` :
    `${64 + (i % 4) * 128},192,${head},1,0,0:0:0:0:`;
}).join('\n');
const sample = [
  'osu file format v14', '[General]', 'Mode: 3',
  '[Metadata]', 'Artist: Test', 'Title: Test: Scale', 'Creator: Mapper', 'Version: Example', 'BeatmapID:' + ids.id,
  'BeatmapSetID:' + ids.setId, '[Difficulty]', 'CircleSize:4', 'OverallDifficulty:7',
  '[TimingPoints]', '0,500,4,1,0,100,1,0', '[HitObjects]', notes
].join('\n');

test('results agree with upstream for standard and custom rates, OD and conversions', async () => {
  const { evaluateMap } = await import('../rework-calc/worker.mjs');
  const { calculate } = await import('../rework-calc/upstream/rework/sunnyAlgorithm.js');
  for (const [rate, od, conversion, effectiveOd] of [
    [0.25, null, null, 7], [0.75, null, null, 7], [1, null, null, 7], [1.5, null, null, 7], [3, null, null, 7],
    [1.25, 8.5, null, 8.5], [1.001, -15, null, -15], [1, 15, null, 15],
    [1, 'HR', null, 6.462 + 0.715 * 7], [1, 'EZ', null, -20.761 + 2.566 * 7],
    [1, null, 'IN', 7], [1.25, 'EZ', 'HO', -20.761 + 2.566 * 7],
  ]) {
    const output = evaluateMap('\uFEFF' + sample.replaceAll('\n', '\r\n'), ids.id, rate, { od, conversion });
    const [sunnyStars, lnRatio, keyCount] = calculate(sample, rate, od, conversion);
    for (const [field, value] of Object.entries({
      ...ids, title: 'Test: Scale', artist: 'Test', creator: 'Mapper', version: 'Example', keyCount, rate,
      od, conversion, baseOd: 7, effectiveOd, lnRatio, officialStars: null, sunnyStars, source: 'calculated',
    })) assert.equal(output[field], value, field);
    assert.ok(output.sunnyStars > 0);
    assert.equal(output.referenceDanBasis, 'Sunny');
    assert.ok(output.referenceDan.length > 0);
  }
});

test('inverse conversion uses timing changes while pattern analysis uses the base chart', async () => {
  const { evaluateMap } = await import('../rework-calc/worker.mjs');
  const timeChanges = sample.replace('0,500,4,1,0,100,1,0', [
    '0,800,4,1,0,100,1,0', '3040,200,4,1,0,100,1,0', '4400,-100,4,1,0,100,0,0',
  ].join('\n'));
  const base = evaluateMap(timeChanges, ids.id, 1);
  const inverse = evaluateMap(timeChanges, ids.id, 1, { conversion: 'IN' });
  const inverseOriginalTiming = evaluateMap(sample, ids.id, 1, { conversion: 'IN' });
  assert.notEqual(inverse.sunnyStars, inverseOriginalTiming.sunnyStars);
  assert.equal(inverse.lnRatio, 1);
  assert.equal(inverse.modeTag, base.modeTag);
  assert.deepEqual(inverse.clusters, base.clusters);
});

test('pattern parser rejection preserves the Sunny result and reference difficulty', async () => {
  const { evaluateMap } = await import('../rework-calc/worker.mjs');
  const value = evaluateMap(sample.replace('128,0,1140', '128,0,1500'), ids.id, 1);
  assert.ok(value.sunnyStars > 0);
  assert.ok(value.lnRatio > 0);
  assert.equal(value.referenceDanBasis, 'Sunny');
  assert.equal(value.modeTag, null);
  assert.deepEqual(value.clusters, []);
});

test('rejects ambiguous or mismatched identities, unsupported formats, and malformed notes', async () => {
  const { evaluateMap } = await import('../rework-calc/worker.mjs');
  const run = text => evaluateMap(text, ids.id, 1);
  assert.throws(() => run(sample.replace('BeatmapID:', 'NotBeatmapID:')), /难度 ID/);
  assert.throws(() => run(sample.replace('BeatmapID:', 'BeatmapID:1\nBeatmapID:')), /重复/);
  assert.throws(() => run(sample.replace('Mode: 3', 'Mode: 0')), /osu!mania/);
  assert.throws(() => run(sample.replace('CircleSize:4', 'CircleSize:11')), /10K/);
  assert.throws(() => run(sample.replace('128,0,1140', '128,0,999')), /长条/);
  assert.throws(() => run(sample + '\n64,192,100000000,1,0'), /24 小时/);
  assert.throws(() => evaluateMap(sample, ids.id, 0.01), /倍速/);
  assert.throws(() => run('not an osu file'), /识别/);
  assert.throws(() => run(sample + '\n' + ' '.repeat(3 * 1024 * 1024)), /3 MiB/);
});

test('only the authoritative difficulty section controls lane and OD allocations', async () => {
  const { evaluateMap } = await import('../rework-calc/worker.mjs');
  const fields = sample.replace('Title: Test: Scale', 'Title:CircleSize:999999')
    .replace('BeatmapSetID:241526', 'BeatmapSetID:-1')
    .replace('Version: Example', 'Version:' + 'x'.repeat(600));
  const value = evaluateMap(fields, ids.id, 1);
  assert.equal(value.keyCount, 4);
  assert.equal(value.setId, null);
  assert.equal(value.version.length, 256);
  assert.equal(value.sunnyStars, evaluateMap(sample, ids.id, 1).sunnyStars);
});

test('oversized object counts and pathological overlapping holds are rejected before scoring', async () => {
  const { evaluateMap } = await import('../rework-calc/worker.mjs');
  const header = sample.slice(0, sample.indexOf(notes));
  assert.throws(() => evaluateMap(header + '64,192,100,1,0\n'.repeat(30001), ids.id, 1), /30,000/);
  const holds = Array.from({ length: 6000 }, (_, i) => `64,192,${i},128,0,${i + 100000}:0:`).join('\n');
  assert.throws(() => evaluateMap(header + holds, ids.id, 1), /过于密集/);
  const sparseTaps = Array.from({ length: 6000 }, (_, i) => `${25 + (i % 10) * 51},192,${i * 2000},1,0`).join('\n');
  assert.throws(() => evaluateMap(header.replace('CircleSize:4', 'CircleSize:10') + sparseTaps, ids.id, 1,
    { conversion: 'IN' }), /时间点过多/);
  const twoLanes = header + '64,192,100,1,0\n192,192,100,1,0';
  assert.throws(() => evaluateMap(twoLanes, ids.id, 1, { conversion: 'IN' }), /转换后的音符不足/);
});

test('worker thread returns success or a user-readable failure over its message port', async () => {
  async function run(id) {
    const worker = new Worker(workerPath, { workerData: { id, text: sample, rate: 1 } });
    return new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });
  }
  const good = await run(ids.id);
  assert.equal(good.ok, true);
  assert.equal(good.value.source, 'calculated');
  const bad = await run(1);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /难度 ID/);
});
