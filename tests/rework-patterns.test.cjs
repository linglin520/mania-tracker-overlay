'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const analyzer = import('../rework-patterns/index.mjs');

function chart(rows, keys = 4) {
  const objects = rows.flatMap(([time, ...notes]) => notes.map(note => {
    const [lane, duration = 0] = Array.isArray(note) ? note : [note];
    const x = Math.floor((lane + 0.5) * 512 / keys);
    const sample = duration ? `${time + duration}:0:0:0:0:` : '0:0:0:0:';
    return [x, 192, time, duration ? 128 : 1, 0, sample].join(',');
  }));
  return [
    'osu file format v14', '[General]', 'Mode:3', '[Difficulty]', `CircleSize:${keys}`,
    '[TimingPoints]', '0,500,4,1,0,70,1,0', '[HitObjects]', ...objects,
  ].join('\n');
}

function section(count, start, interval, notes) {
  return Array.from({ length: count }, (_, index) => [start + index * interval, ...notes(index)]);
}

test('matches the NoneBot top five pattern groups and weighted subtype percentages', async () => {
  const { analyzePatterns } = await analyzer;
  const osu = chart([
    ...section(12, 1000, 70, i => [i % 2]),
    ...section(16, 3000, 90, i => [i % 4]),
    ...section(16, 5100, 105, i => i % 2 === 0 ? [0, 2] : [1, 3]),
    ...section(20, 8000, 70, i => [[i % 4, 135], (i + 1) % 4]),
    ...section(16, 10050, 95, i => [[i % 2, 65], [2 + i % 2, 65]]),
    ...section(14, 12810, 95, () => [0, 1, 2, 3]),
    [15000, 0],
  ]);
  const originalRate = analyzePatterns(osu);
  assert.equal(originalRate.modeTag, 'HB');
  // Golden rows from NoneBot's original service and _merge_duplicate_clusters.
  assert.deepEqual(originalRate.clusters.map(({ name, amount, types }) => [
    name, amount, types.map(type => [type.name, type.share]),
  ]), [
    ['Density', 2145, []],
    ['Coordination', 4025, []],
    ['Wildcard', 7150, [['Speedy WC', 0.5892857142857143], ['Jacky WC', 0.4107142857142857]]],
    ['Jacks', 5135, [['Longjacks', 0.75]]],
    ['Chordstream', 10580, [['Split Trill', 0.6189035916824197]]],
  ]);
  for (const rate of [0.75, 1.25, 1.5]) {
    assert.deepEqual(analyzePatterns(osu, rate), originalRate);
  }
});

test('detects 7K subtypes without padding missing groups', async () => {
  const { analyzePatterns } = await analyzer;
  const osu = chart(section(16, 1000, 90, i => i % 2 === 0 ? [0, 2, 4] : [1, 3, 5, 6]), 7);
  assert.deepEqual(analyzePatterns(osu), {
    modeTag: 'RC',
    clusters: [{
      name: 'Chordstream',
      amount: 3960,
      types: [{ name: 'Brackets', share: 0.5 }, { name: 'Dense Chordstream', share: 0.5 }],
    }],
  });
});

test('uses NoneBot mode thresholds for the original chart', async () => {
  const { analyzePatterns } = await analyzer;
  function holdChart(holdCount) {
    return chart(section(20, 1000, 120, i => i < holdCount ? [[i % 4, 80]] : [i % 4]));
  }
  assert.equal(analyzePatterns(holdChart(2)).modeTag, 'RC');
  assert.equal(analyzePatterns(holdChart(3)).modeTag, 'Mix');
  assert.equal(analyzePatterns(holdChart(18)).modeTag, 'LN');
});
