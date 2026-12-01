'use strict';

const api = 'https://api.mania-tracker.com/api/';
const cache = new Map();
const skills = ['Stream', 'Jumpstream', 'Handstream', 'Stamina', 'JackSpeed', 'Chordjack', 'Technical'];
const prismSkills = { Speed: 'Delay', Jumpstream: 'Chordstream', Handstream: 'Bracket', Chordjack: 'Jack', Technical: 'Technical' };
const patternFamilies = ['stream', 'jumpstream', 'handstream', 'stamina', 'jack', 'chordjack', 'tech'];
const knownPatterns = new Set([...patternFamilies, 'ln', 'speedjack', 'handjack', 'dumpstream', 'quadstream',
  'chordstream', 'delay', 'bracket', 'lngeneral', 'lnrelease', 'lninverse', 'lntech', 'lnhybrid', 'lntechnical', 'lnwalls', 'lnspeed']);
const inputError = '请输入谱面难度 ID，或带具体难度的 osu! / Mania Tracker 链接。';

function parseBeatmapId(input) {
  let value = typeof input === 'string' ? input.trim() : input;
  if (typeof value === 'string' && !/^\d+$/.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(inputError);
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error(inputError);
    if (url.hostname === 'osu.ppy.sh') {
      const direct = /^\/(?:b|beatmaps)\/(\d+)\/?$/.exec(url.pathname);
      const fromSet = /^\/beatmapsets\/\d+\/?$/.test(url.pathname) && /^#mania\/(\d+)\/?$/.exec(url.hash);
      value = direct?.[1] ?? fromSet?.[1];
    } else if (url.hostname === 'mania-tracker.com' && /^\/maps\/?$/.test(url.pathname)) {
      const ids = url.searchParams.getAll('map');
      value = ids.length === 1 ? ids[0] : null;
    } else {
      throw new Error(inputError);
    }
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(inputError);
  return value;
}

function number(value) {
  return Number.isFinite(value) ? value : null;
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function mapCover(entry) {
  const setId = entry.beatmapsetId;
  const fallback = Number.isSafeInteger(setId) && setId > 0 ? `https://assets.ppy.sh/beatmaps/${setId}/covers/cover.jpg` : null;
  const cover = entry.covers?.cover ?? entry.covers?.['cover@2x'];
  if (typeof cover !== 'string') return fallback;
  try {
    const url = new URL(cover);
    if (url.origin === 'https://assets.ppy.sh' && !url.username && !url.password) return url.href;
  } catch { /* Use the set cover if the API returns a malformed URL. */ }
  return fallback;
}

// Match the map card in Mania Tracker (aleju03/mania-hub, MIT, © 2026 aleju03).
// Its patternMix uses relative pattern evidence instead of raw MSD or note counts.
function patternMix(entry) {
  const weights = new Map();
  for (const family of patternFamilies) {
    const strength = number(entry.patterns?.[family]) ?? 0;
    const weight = Math.pow(Math.max(0, strength - 0.6) / 0.4, 2.2);
    if (weight > 0.03) weights.set(family, weight);
  }
  if (number(entry.lnShare) >= 0.15) weights.set('ln', entry.lnShare * 1.2);
  if (knownPatterns.has(entry.primaryPattern)) {
    weights.set(entry.primaryPattern, Math.max(0, ...weights.values()) || 1);
  }
  const sum = [...weights.values()].reduce((total, weight) => total + weight, 0);
  return [...weights].map(([pattern, weight]) => ({ pattern, share: weight / sum }))
    .sort((a, b) => b.share - a.share || Number(b.pattern === entry.primaryPattern) - Number(a.pattern === entry.primaryPattern));
}

function patternClusters(clusters, rate) {
  const groups = new Map();
  for (const cluster of Array.isArray(clusters) ? clusters : []) {
    const name = text(cluster?.label)?.replace(/^~?\d+\s*BPM\s+/i, '').replace(/^Mixed\s+/i, '').trim() || text(cluster?.pattern);
    if (!name) continue;
    const group = groups.get(name) ?? { name, bpmMin: 0, bpmMax: 0, mixed: false };
    const bpm = Math.round((number(cluster.bpm) ?? 0) * rate);
    if (bpm > 0) {
      group.bpmMin = group.bpmMin > 0 ? Math.min(group.bpmMin, bpm) : bpm;
      group.bpmMax = Math.max(group.bpmMax, bpm);
    }
    group.mixed ||= cluster.mixed === true;
    groups.set(name, group);
  }
  return [...groups.values()].slice(0, 4);
}

function normalizeMap(id, entry, detail, variant, rate, analysisStatus) {
  const keyCount = number(entry.keyCount) ?? number(detail?.keyCount);
  const prism = [6, 7, 8].includes(keyCount);
  const hasLn = keyCount === 4 || prism;
  const isBase = rate === 1;
  const msd = (isBase ? detail?.msdLn ?? detail?.msd ?? entry.msdLn ?? entry.msd : variant?.msd) ?? {};
  const lnIdentity = isBase ? detail?.lnIdentity ?? (entry.primaryPattern === 'ln' || entry.dan?.family === 'ln')
    : !variant?.dan || variant.dan.family === 'ln';
  // Mania Tracker lets the 4K LN rating headline a chart with LN identity.
  const overall = Math.max(number(msd.Overall) ?? 0, keyCount === 4 && lnIdentity ? number(msd.LN) ?? 0 : 0);
  const names = prism ? Object.keys(prismSkills) : [...skills];
  if (hasLn) names.push('LN');
  const ratings = names.filter(key => Number.isFinite(msd[key]) && msd[key] >= 1)
    .map(key => ({ name: prism ? prismSkills[key] ?? key : key, value: msd[key] }))
    .sort((a, b) => b.value - a.value);
  const baseDan = detail?.status === 'ready' && Object.hasOwn(detail, 'primaryDan') ? detail.primaryDan : entry.dan;
  const primaryDan = isBase ? baseDan : variant?.dan;
  const secondaryDan = isBase ? detail?.secondaryDan : detail?.secondaryDan && variant?.secondaryDan;
  const dans = (primaryDan ? [primaryDan, secondaryDan?.family !== primaryDan.family ? secondaryDan : null] : [])
    .filter(dan => text(dan?.family) && text(dan?.label))
    .map(dan => ({ family: dan.family, label: dan.label, value: Number.isFinite(dan.rawDan) ? dan.rawDan + 0.5 : null }));
  return {
    id, rate, setId: number(entry.beatmapsetId), title: entry.title, artist: text(entry.artist),
    version: entry.version, creator: text(entry.creator), coverUrl: mapCover(entry), keyCount,
    status: text(entry.status), stars: number(isBase ? entry.stars : rate === 0.75 ? entry.starsHt : entry.starsDt),
    bpm: Number.isFinite(entry.bpm) ? entry.bpm * rate : null, noteBpm: Number.isFinite(entry.noteBpm) ? entry.noteBpm * rate : null,
    od: number(entry.od) ?? number(detail?.od), length: Number.isFinite(entry.length) ? Math.round(entry.length / rate) : null, playCount: number(entry.playCount),
    rankedDate: text(entry.rankedDate), lnShare: number(entry.lnShare) ?? number(detail?.lnRatio), lnCount: number(entry.lnCount),
    primaryPattern: text(entry.primaryPattern), patternTags: Array.isArray(entry.patternTags) ? entry.patternTags.filter(text) : [],
    patternMix: patternMix(entry), modeTag: text(detail?.modeTag), clusterCategory: text(detail?.clusterCategory), verdictText: isBase ? text(detail?.verdictText) : null,
    rating: overall > 0 ? overall : null, ratings: overall > 0 ? ratings : [], dans: overall > 0 ? dans : [],
    clusters: patternClusters(detail?.clusters, rate), analysisStatus, sourceUrl: `https://mania-tracker.com/maps?map=${id}`,
  };
}

async function getJson(path, transport) {
  const signal = AbortSignal.timeout(12_000);
  let response;
  try {
    response = await transport(api + path, { headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error', signal });
  } catch {
    throw new Error(signal.aborted ? '连接 Mania Tracker 超时，请重试。' : '无法连接 Mania Tracker，请检查网络后重试。');
  }
  if (response.status === 404) return null;
  if (response.status === 429) throw new Error('Mania Tracker 请求过于频繁，请稍后重试。');
  if (!response.ok) throw new Error(`无法获取谱面数据（HTTP ${response.status}）。`);
  try {
    return await response.json();
  } catch {
    throw new Error('无法读取 Mania Tracker 的谱面响应，请重试。');
  }
}

// Keep each of the two base resources and the requested rate responses warm.
// Failed requests are removed so opening the same map can retry immediately.
function cachedJson(path, transport) {
  const existing = cache.get(path);
  if (existing?.transport === transport && existing.until > Date.now()) return existing.result;
  cache.delete(path);
  if (cache.size >= 64) cache.delete(cache.keys().next().value);
  const record = { transport, until: Infinity };
  record.result = getJson(path, transport).then(value => {
    record.until = Date.now() + (value?.status === 'unavailable' ? 0 : 60_000);
    return value;
  }).catch(error => {
    if (cache.get(path) === record) cache.delete(path);
    throw error;
  });
  cache.set(path, record);
  return record.result;
}

async function getMapCatalogEntry(input, transport = globalThis.fetch) {
  const id = parseBeatmapId(input);
  const catalog = await cachedJson(`snapshots/map-search-entry?beatmapId=${id}`, transport);
  if (!catalog || catalog.entry === null) {
    throw new Error('Mania Tracker 尚未收录这个难度，请核对谱面 ID。');
  }
  const entry = catalog.entry;
  if (entry?.beatmapId !== id || !text(entry.title) || !text(entry.version)) {
    const error = new Error('Mania Tracker 返回的谱面难度不匹配或资料不完整。');
    error.code = 'INVALID_CATALOG_ENTRY';
    throw error;
  }
  return entry;
}

function getMapChartAnalysis(id, rate, transport) {
  const query = `beatmapId=${id}`;
  const path = rate === 1 ? `chart-analysis?${query}` : `chart-analysis/rate?${query}&rate=${rate.toFixed(2)}`;
  return cachedJson(path, transport);
}

async function lookupBeatmap(input, transport = globalThis.fetch, rate = 1) {
  const id = parseBeatmapId(input);
  if (![0.75, 1, 1.5].includes(rate)) throw new Error('仅支持 0.75×、1.00×、1.50× 倍速。');
  const [catalog, analysis] = await Promise.allSettled([
    getMapCatalogEntry(id, transport),
    getMapChartAnalysis(id, 1, transport),
  ]);
  if (catalog.status === 'rejected') throw catalog.reason;
  const entry = catalog.value;
  const detail = analysis.status === 'fulfilled' ? analysis.value : null;
  if (detail && detail.beatmapId !== id) throw new Error('Mania Tracker 返回了其他难度的分析，请重试。');
  const status = analysis.status === 'rejected' ? 'unavailable' : text(detail?.status) ?? 'missing';
  if (rate === 1) return normalizeMap(id, entry, detail, null, rate, status);
  let variant = null;
  let variantStatus;
  try {
    variant = await getMapChartAnalysis(id, rate, transport);
    variantStatus = text(variant?.status) ?? 'missing';
  } catch {
    variantStatus = 'unavailable';
  }
  if (variant && (variant.beatmapId !== id || variant.rate !== rate)) throw new Error('Mania Tracker 返回了其他难度或倍速的分析，请重试。');
  if (variantStatus !== 'ready') {
    // A few DT charts have a sweep result in the catalog even before the
    // rate detail has been calculated. It belongs specifically to 1.50x.
    variant = rate === 1.5 && variantStatus !== 'unsupported' && entry.msdDt
      ? { msd: entry.msdDt, dan: entry.danDt } : null;
    if (variant) variantStatus = 'ready';
  }
  return normalizeMap(id, entry, detail, variant, rate, variantStatus);
}

module.exports = { parseBeatmapId, getMapCatalogEntry, getMapChartAnalysis, lookupBeatmap };
