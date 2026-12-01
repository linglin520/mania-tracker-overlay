'use strict';

const { parseBeatmapId, lookupBeatmap } = require('./map-stats.cjs');

const api = 'https://api.mania-tracker.com/api/snapshots/';
const boardCache = new Map();
const drawPatterns = new Set(['jack', 'chordjack', 'longjack', 'speedjack', 'minijack', 'stream', 'jumpstream',
  'chordstream', 'handstream', 'dumpstream', 'stamina', 'tech', 'ln', 'sv', 'tiebreaker']);
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const number = value => Number.isFinite(value) ? value : null;

async function getJson(path, transport, uncached = false) {
  const signal = AbortSignal.timeout(12_000);
  let response;
  try {
    response = await transport(api + path, {
      signal, redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' },
      ...(uncached ? { cache: 'no-store' } : {}),
    });
  } catch {
    throw new Error(signal.aborted ? 'Mania Tracker 请求超时，请重试。' : '无法连接 Mania Tracker，请检查网络后重试。');
  }
  if (response.status === 404) return null;
  if (response.status === 429) throw new Error('Mania Tracker 请求过于频繁，请稍后重试。');
  if (!response.ok) throw new Error(`Mania Tracker 暂时无法响应（HTTP ${response.status}）。`);
  try { return await response.json(); }
  catch { throw new Error('无法读取 Mania Tracker 的响应，请稍后重试。'); }
}

function scoreRow(entry) {
  if (!positiveId(entry?.user?.id) || typeof entry.user.username !== 'string') return null;
  const accuracy = number(entry.accuracy);
  const mods = Array.isArray(entry.mods) ? entry.mods.filter(mod => typeof mod === 'string') : [];
  // Like the site's Scores tab, grade the accuracy shown here. Some stable
  // SS plays include 300s and are an S under the board's lazer weighting.
  let grade = typeof entry.grade === 'string' ? entry.grade : null;
  if (accuracy > 0 && accuracy <= 1) {
    const silver = mods.some(mod => ['HD', 'FI', 'FL'].includes(mod));
    if (accuracy === 1) grade = silver ? 'XH' : 'X';
    else if (accuracy > 0.95) grade = silver ? 'SH' : 'S';
    else if (accuracy > 0.9) grade = 'A';
    else if (accuracy > 0.8) grade = 'B';
    else if (accuracy > 0.7) grade = 'C';
    else grade = 'D';
  }
  return {
    position: positiveId(entry.position) ? entry.position : null, userId: entry.user.id, username: entry.user.username,
    country: typeof entry.user.country_code === 'string' ? entry.user.country_code : null,
    accuracy: accuracy !== null && accuracy >= 0 && accuracy <= 1 ? accuracy * 100 : null,
    pp: number(entry.pp), combo: number(entry.maxCombo), grade, mods,
    rate: number(entry.rate), playedAt: typeof entry.playedAt === 'string' ? entry.playedAt : null,
  };
}

async function getMapScores(input, userId = null, transport = globalThis.fetch) {
  const id = parseBeatmapId(input);
  if (userId !== null && !positiveId(userId)) throw new Error('玩家 ID 无效，请重新选择玩家。');
  const params = new URLSearchParams({ beatmap: String(id) });
  if (userId !== null) params.set('user', String(userId));
  const key = params.toString();
  const existing = boardCache.get(key);
  if (existing?.transport === transport && existing.until > Date.now()) return existing.result;
  boardCache.delete(key);
  if (boardCache.size >= 48) boardCache.delete(boardCache.keys().next().value);
  const record = { transport, until: Infinity };
  record.result = getJson('map-scores?' + key, transport).then(body => {
    if (body && (body.beatmapId !== id || !Array.isArray(body.entries) || !Number.isSafeInteger(body.total) || body.total < 0)) {
      throw new Error('Mania Tracker 成绩榜数据不完整，请重试。');
    }
    const rows = (body?.entries ?? []).map(scoreRow).filter(Boolean);
    const self = scoreRow(body?.self);
    const personal = userId === null ? null : rows.find(row => row.userId === userId) ?? (self?.userId === userId ? self : null);
    record.until = Date.now() + 30_000;
    return { id, total: body?.total ?? 0, entries: rows.slice(0, 10), userId, personal };
  }).catch(error => {
    if (boardCache.get(key) === record) boardCache.delete(key);
    throw error;
  });
  boardCache.set(key, record);
  return record.result;
}

function nearby(stars, range) {
  return Number.isFinite(stars) && stars > 0 && stars >= range.starMin && stars <= range.starMax;
}

// The draw's tags and stars describe an entire set. A set may contain
// several otherwise similar diffs with different main patterns.
function seedsFromDraw(picks, base, range) {
  const seenSets = new Set([base.setId]);
  const seeds = [];
  for (const pick of picks) {
    const set = pick?.beatmapset;
    if (!positiveId(set?.id) || seenSets.has(set.id) || !Array.isArray(set.maniaBeatmaps)) continue;
    const eligible = set.maniaBeatmaps.filter(diff => positiveId(diff?.id)
      && diff.cs === base.keyCount && nearby(diff.difficultyRating, range));
    eligible.sort((a, b) => Math.abs(a.difficultyRating - base.stars) - Math.abs(b.difficultyRating - base.stars));
    if (!eligible.length) continue;
    seenSets.add(set.id);
    seeds.push({ setId: set.id, difficultyId: eligible[0].id });
    if (seeds.length === 3) break;
  }
  return seeds;
}

async function verifyDifficulty(seed, base, range, transport) {
  const catalog = await getJson('map-search-entry?beatmapId=' + seed.difficultyId, transport);
  const entry = catalog?.entry;
  if (!entry || entry.beatmapsetId !== seed.setId || entry.beatmapId !== seed.difficultyId) return null;
  const diffs = [entry, ...(Array.isArray(entry.diffs) ? entry.diffs : [])];
  const matching = diffs.filter(diff => positiveId(diff?.beatmapId) && diff.beatmapsetId === seed.setId && diff.keyCount === base.keyCount
    && diff.primaryPattern === base.primaryPattern && nearby(diff.stars, range)
    && typeof diff.title === 'string' && typeof diff.version === 'string');
  matching.sort((a, b) => Math.abs(a.stars - base.stars) - Math.abs(b.stars - base.stars));
  const diff = matching[0];
  return diff ? { id: diff.beatmapId, setId: seed.setId, title: diff.title, artist: diff.artist ?? null,
    version: diff.version, keyCount: diff.keyCount, stars: diff.stars, pattern: diff.primaryPattern } : null;
}

async function drawSimilarMaps(input, transport = globalThis.fetch) {
  const id = parseBeatmapId(input);
  // Always compare catalog stars at 1.00x. HT/DT preview ratings are separate.
  const base = await lookupBeatmap(id, transport);
  if (!positiveId(base.setId) || !positiveId(base.keyCount) || !(base.stars > 0) || !base.primaryPattern) {
    throw new Error('这张谱面缺少原速星级、键数或主键型，暂无相似谱面推荐。');
  }
  const range = { starMin: Math.max(0, base.stars - 1), starMax: base.stars + 1 };
  // The site's Random tab supports 4k, 7k and other. Verify the exact key
  // count below for other modes; a set-level filter cannot do that.
  const keys = base.keyCount === 4 || base.keyCount === 7 ? base.keyCount + 'k' : 'other';
  const query = new URLSearchParams({ country: 'GLOBAL', count: '8', weight: 'favourites', keys, excludeSets: String(base.setId),
    starMin: String(range.starMin), starMax: String(range.starMax) });
  if (drawPatterns.has(base.primaryPattern)) query.set('patterns', base.primaryPattern);
  const page = await getJson('maps-random-draw?' + query, transport, true);
  if (!page || !Object.hasOwn(page, 'value') || (page.value != null && !Array.isArray(page.value.picks))) {
    throw new Error('无法读取 Mania Tracker 收藏池，请稍后再抽。');
  }
  const pending = !page.value && (page.refreshQueued === true || ['queued', 'running'].includes(page.progress?.status));
  const seeds = seedsFromDraw(page.value?.picks ?? [], base, range);
  // One draw; at most three catalog reads. A missing or off-pattern chart
  // produces fewer recommendations instead of silently widening the criteria.
  const verified = await Promise.allSettled(seeds.map(seed => verifyDifficulty(seed, base, range, transport)));
  const items = verified.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  const failed = verified.find(result => result.status === 'rejected');
  if (!items.length && failed) throw failed.reason;
  return { id, keyCount: base.keyCount, pattern: base.primaryPattern, ...range, items, partialError: !!failed,
    isStale: page.isStale === true, refreshQueued: page.refreshQueued === true,
    refreshedAt: typeof page.refreshedAt === 'string' ? page.refreshedAt : null, pending };
}

module.exports = { getMapScores, drawSimilarMaps };
