'use strict';

const { parseBeatmapId, getMapCatalogEntry, getMapChartAnalysis } = require('./map-stats.cjs');
const { normalizeReworkOptions, getEffectiveOd } = require('./rework-calc/options.cjs');
const { calculateRework: calculateFromFile, withAbort } = require('./rework-calc/index.cjs');

const fieldsByRate = new Map([
  [0.75, ['starsHt', 'sunnyHt']],
  [1, ['stars', 'sunnyStars']],
  [1.5, ['starsDt', 'sunnyDt']],
]);

function publishedStars(value) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function ratio(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

function trackerClusters(analysis) {
  const groups = new Map();
  for (const cluster of Array.isArray(analysis?.clusters) ? analysis.clusters : []) {
    const name = text(cluster?.pattern);
    const amount = cluster?.amount;
    if (!name || !Number.isFinite(amount) || amount <= 0) continue;
    const group = groups.get(name) ?? { name, amount: 0, types: [] };
    group.amount += amount;
    groups.set(name, group);
  }
  // Tracker returns BPM-cluster samples without a measured subtype breakdown.
  return [...groups.values()].slice(0, 5);
}

function danLabel(dan) {
  const label = text(dan?.label);
  const family = dan?.family === 'dan' ? 'RC' : text(dan?.family)?.toUpperCase();
  return label && family && !label.toUpperCase().startsWith(family + ' ') ? `${family} ${label}` : label;
}

function trackerDan(rate, analysis, entry) {
  const ready = analysis?.status === 'ready';
  if (rate === 1) {
    const primary = ready && Object.hasOwn(analysis, 'primaryDan') ? analysis.primaryDan : entry?.dan;
    const secondary = ready && analysis.secondaryDan?.family !== primary?.family ? analysis.secondaryDan : null;
    return [danLabel(primary), danLabel(secondary)].filter(Boolean).join(' || ') || null;
  }
  if (ready) return danLabel(analysis.dan);
  if (rate === 1.5 && analysis?.status !== 'unsupported') return danLabel(entry?.danDt);
  return null;
}

async function trackerAnalysis(id, rate, transport) {
  // The rate endpoint uses integer percentages in the 50–200 range.
  if (rate < 0.5 || rate > 2 || Number(rate.toFixed(2)) !== rate) return null;
  const analysis = await getMapChartAnalysis(id, rate, transport);
  return analysis?.beatmapId === id && (rate === 1 || analysis.rate === rate) ? analysis : null;
}

async function calculateMap(id, rate, transport, options, calculate, signal) {
  const file = await calculate(id, rate, transport, options, signal);
  if (file?.id !== id || file.rate !== rate || !Number.isFinite(file.sunnyStars) || file.sunnyStars < 0) {
    throw new Error('未能从所选难度计算出有效星级。');
  }
  return file;
}

async function lookupRework(input, rate = 1, transport = globalThis.fetch, options = {}, calculate = calculateFromFile, signal) {
  const id = parseBeatmapId(input);
  const settings = normalizeReworkOptions(rate, options);
  signal?.throwIfAborted();
  const { od, conversion } = settings;
  const modified = od !== null || conversion !== null;
  const work = Promise.allSettled([
    getMapCatalogEntry(id, transport),
    modified ? null : trackerAnalysis(id, rate, transport),
    calculateMap(id, rate, transport, settings, calculate, signal),
  ]);
  // Tracker requests can be shared with a different tab's map lookup.
  const [catalogResult, analysisResult, fileResult] = await withAbort(work, signal);
  signal?.throwIfAborted();
  const entry = catalogResult.value;
  const analysis = analysisResult.value;
  const detail = analysis?.status === 'ready' ? analysis : null;
  const file = fileResult.value;
  if (!entry && !file) throw new Error(`${catalogResult.reason.message} 本地计算也未完成。${fileResult.reason.message}`);

  const fields = modified ? null : fieldsByRate.get(rate);
  const officialStars = fields ? publishedStars(entry?.[fields[0]]) : null;
  const published = fields ? publishedStars(entry?.[fields[1]]) : null;
  const sunnyStars = published ?? file?.sunnyStars ?? null;
  const baseOd = [file?.baseOd, entry?.od, detail?.od].find(Number.isFinite) ?? null;
  const trackerLnRatio = ratio(detail?.lnRatio) ?? ratio(entry?.lnShare);
  const lnRatio = ratio(file?.lnRatio) ?? (conversion === null ? trackerLnRatio : null);
  const knownDan = modified ? null : trackerDan(rate, analysis, entry);
  const referenceMatches = published === null || file?.sunnyStars.toFixed(2) === published.toFixed(2);
  const referenceDan = referenceMatches ? text(file?.referenceDan) : null;
  const localModeTag = text(file?.modeTag);
  const hasLocalPatterns = localModeTag !== null && Array.isArray(file.clusters);
  const clusters = hasLocalPatterns ? file.clusters : trackerClusters(detail);
  const result = {
    id, rate, od, conversion,
    setId: [entry?.beatmapsetId, file?.setId].find(value => Number.isSafeInteger(value) && value > 0) ?? null,
    title: text(entry?.title) ?? text(file?.title),
    artist: text(entry?.artist) ?? text(file?.artist),
    version: text(entry?.version) ?? text(file?.version),
    creator: text(entry?.creator) ?? text(file?.creator),
    keyCount: [entry?.keyCount, file?.keyCount, detail?.keyCount].find(value => Number.isInteger(value) && value > 0) ?? null,
    lnRatio, baseOd, effectiveOd: file?.effectiveOd ?? getEffectiveOd(baseOd, od),
    modeTag: localModeTag ?? text(detail?.modeTag),
    danLabel: knownDan ?? referenceDan,
    danSource: knownDan ? 'tracker' : referenceDan ? 'rework' : null,
    clusters, clusterSource: clusters.length ? (hasLocalPatterns ? 'calculated' : 'tracker') : null,
    officialStars, sunnyStars,
    source: published !== null || !file ? 'tracker' : 'calculated',
  };
  if (sunnyStars === null) {
    const message = modified ? '无法按所选设置计算这张谱面。' : '这个倍速暂无站方 Rework 星级，本地计算也未完成。';
    result.notice = message + fileResult.reason.message;
  }
  return result;
}

module.exports = { lookupRework };
