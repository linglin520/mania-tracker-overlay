import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { analyzePatterns } from '../rework-patterns/index.mjs';
import { normalizeReworkOptions, getEffectiveOd } from './options.cjs';
import { sunnyDanIntervals } from './sunny-dan-intervals.mjs';
import { OsuFileParser } from './upstream/parser/osuFileParser.js';
import { calculate } from './upstream/rework/sunnyAlgorithm.js';
import { getCorners } from './upstream/rework/sunnyCore.js';
import { bisectLeft, bisectRight } from './upstream/rework/reworkMathCore.js';

const maxTimestamp = 24 * 60 * 60 * 1000;
const metadataKeys = new Set(['BeatmapID', 'BeatmapSetID', 'Title', 'TitleUnicode', 'Artist', 'ArtistUnicode', 'Version', 'Creator']);
const difficultyKeys = new Set(['CircleSize', 'OverallDifficulty']);

function integer(value) {
  return typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : NaN;
}

function label(value) {
  return (value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 256);
}

function parseObject(line) {
  const [x, , start, type, , tail] = line.split(',', 6);
  const position = integer(x);
  const time = integer(start);
  const flags = integer(type);
  const hold = (flags & 128) !== 0;
  if (!Number.isInteger(position) || position < 0 || position > 512 ||
      !Number.isSafeInteger(flags) || flags < 0 || flags > 255 ||
      (flags & 139) !== (hold ? 128 : 1)) throw new Error('谱面含有无效的 osu!mania 物件。');
  const end = hold ? integer(tail?.split(':', 1)[0]) : time;
  if (!Number.isInteger(time) || !Number.isInteger(end) || time < 0 || end < time || end > maxTimestamp) {
    throw new Error('音符或长条的时间无效，或超过 24 小时的本地计算范围。');
  }
  return { position, time, end, hold };
}

function parseBeatTiming(line) {
  const [rawTime, rawLength, , , , , inherited] = line.split(',', 7).map(field => field.trim());
  if (!rawTime || !rawLength || (inherited && integer(inherited) !== 1)) return null;
  const time = Number(rawTime);
  const beatLength = Number(rawLength);
  return Number.isFinite(time) && Number.isFinite(beatLength) && beatLength > 0 ? `${time},${beatLength}` : null;
}

function parseMap(text, id) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 3 * 1024 * 1024 ||
      !/^\uFEFF?osu file format v\d+\s*(?:\r?\n|$)/i.test(text)) {
    throw new Error('无法识别 .osu 文件，或文件超过 3 MiB。');
  }
  const fields = new Map();
  const notes = [];
  const timings = [];
  let section = '';
  for (const [raw] of text.matchAll(/[^\r\n]+/g)) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line;
      continue;
    }
    if (section === '[HitObjects]') {
      if (notes.length >= 30000) throw new Error('谱面超过本地计算支持的 30,000 个物件。');
      notes.push(parseObject(line));
      continue;
    }
    if (section === '[TimingPoints]') {
      const timing = parseBeatTiming(line);
      if (timing !== null) timings.push(timing);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    if ((section === '[General]' && key === 'Mode') ||
        (section === '[Difficulty]' && difficultyKeys.has(key)) ||
        (section === '[Metadata]' && metadataKeys.has(key))) {
      if (fields.has(key)) throw new Error('谱面文件含有重复的 ' + key + ' 字段。');
      fields.set(key, line.slice(colon + 1).trim());
    }
  }
  if (!Number.isSafeInteger(id) || id <= 0 || integer(fields.get('BeatmapID')) !== id) {
    throw new Error('谱面文件的难度 ID 与请求不符。');
  }
  if (integer(fields.get('Mode')) !== 3) throw new Error('本地星数计算仅支持原生 osu!mania 谱面。');
  const keyCount = Number(fields.get('CircleSize'));
  if (!fields.get('CircleSize') || !Number.isInteger(keyCount) || keyCount < 1 || keyCount > 10) {
    throw new Error('本地星数计算仅支持 1K 至 10K 谱面。');
  }
  const baseOd = fields.has('OverallDifficulty') ? Number(fields.get('OverallDifficulty')) : -1;
  if (!Number.isFinite(baseOd)) throw new Error('谱面的 OD 数值无效。');
  if (notes.length < 2) throw new Error('谱面中的音符不足，无法计算星数。');
  return { notes, timings, fields, keyCount, baseOd };
}

function boundWork(chart, rate) {
  // The estimator allocates several per-lane arrays at each deduplicated corner
  // and revisits corners surrounding every head and hold body.
  const timeScale = 1 / rate;
  const spans = chart.noteStarts.map((time, i) => [
    chart.columns[i], Math.floor(time * timeScale),
    (chart.noteTypes[i] & 128) !== 0 ? Math.floor(chart.noteEnds[i] * timeScale) : -1,
  ]);
  const last = spans.reduce((max, [, head, end]) => Math.max(max, head, end), 0);
  const { baseCorners } = getCorners(last + 1, spans);
  if (chart.getColumnCount() * baseCorners.length > 350000) throw new Error('谱面的时间点过多，超出本地计算范围。');
  let visits = 0;
  for (const [, head, end] of spans) {
    visits += bisectRight(baseCorners, Math.max(head, end) + 550) - bisectLeft(baseCorners, head - 550);
    if (visits > 8000000) throw new Error('音符或长条过于密集，超出本地计算范围。');
  }
}

function intervalLabel(stars, table, fallback) {
  const match = table.find(([lower, upper]) => lower <= stars && stars <= upper);
  if (match) return match[2];
  if (stars < table[0][0]) return `< ${table[0][2]}`;
  if (stars > table.at(-1)[1]) return `> ${table.at(-1)[2]}`;
  return fallback;
}

function getReferenceDan(stars, lnRatio, keyCount) {
  const table = sunnyDanIntervals.get(keyCount);
  if (!table) return null;
  const rc = intervalLabel(stars, table.rc, 'Unknown RC difficulty');
  if (lnRatio < 0.15) return rc;
  return `${rc} || ${intervalLabel(stars, table.ln, 'Unknown LN difficulty')}`;
}

export function evaluateMap(text, id, rate, options) {
  const { od, conversion } = normalizeReworkOptions(rate, options);
  let map;
  try {
    map = parseMap(text, id);
  } catch (error) {
    error.code = 'INVALID_CHART';
    throw error;
  }
  const { notes, timings, fields, keyCount, baseOd } = map;
  const effectiveOd = getEffectiveOd(baseOd, od);

  // The upstream parser scans all lines for difficulty fields. Pass only the
  // scoring data so a song title, comment or storyboard cannot change a setting.
  const osuText = [
    'osu file format v14', '[General]', 'Mode:3', '[Difficulty]', 'CircleSize:' + keyCount,
    'OverallDifficulty:' + baseOd, '[TimingPoints]', ...timings, '[HitObjects]',
    ...notes.map(({ position, time, end, hold }) =>
      hold ? `${position},192,${time},128,0,${end}:0:0:0:0:` : `${position},192,${time},1,0`)
  ].join('\n');
  const chart = new OsuFileParser(osuText);
  chart.process();
  if (conversion === 'IN') chart.modIN();
  if (conversion === 'HO') chart.modHO();
  if (chart.noteStarts.length < 2) throw new Error('转换后的音符不足，无法计算星数。');
  boundWork(chart, rate);
  const result = calculate(osuText, rate, effectiveOd, null, {}, chart);
  const sunnyStars = result?.[0];
  if (!Number.isFinite(sunnyStars) || sunnyStars < 0) throw new Error('这张谱面的重构星数无法计算。');
  const lnRatio = result[1];
  const referenceDan = getReferenceDan(sunnyStars, lnRatio, keyCount);
  let patterns = { modeTag: null, clusters: [] };
  try {
    patterns = analyzePatterns(text, rate);
  } catch {
    // Sunny accepts charts with lane overlaps that the pattern parser rejects.
  }
  const setId = integer(fields.get('BeatmapSetID'));
  return {
    id, setId: Number.isSafeInteger(setId) && setId > 0 ? setId : null,
    title: label(fields.get('Title')) || label(fields.get('TitleUnicode')),
    artist: label(fields.get('Artist')) || label(fields.get('ArtistUnicode')),
    creator: label(fields.get('Creator')), version: label(fields.get('Version')),
    keyCount, rate, od, conversion, baseOd, effectiveOd, lnRatio, ...patterns,
    referenceDan, referenceDanBasis: referenceDan === null ? null : 'Sunny',
    officialStars: null, sunnyStars, source: 'calculated',
  };
}

if (!isMainThread) {
  try {
    const { text, id, rate, options } = workerData;
    parentPort.postMessage({ ok: true, value: evaluateMap(text, id, rate, options) });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: error.message, code: error.code });
  }
}
