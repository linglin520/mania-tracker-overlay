'use strict';

const api = 'https://api.mania-tracker.com/api/profiles/';
const cache = new Map();
const cacheMs = 60_000;
const maxEntries = 64;

function numberOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function keyName(value) {
  const match = /^(\d{1,2})k?$/i.exec(String(value));
  return match && Number(match[1]) > 0 ? `${Number(match[1])}K` : null;
}

function normalizeProfile(data) {
  const user = data?.user;
  if (!Number.isSafeInteger(user?.id) || user.id <= 0 || typeof user.username !== 'string') {
    throw new Error('站点返回的玩家资料不完整，请稍后再试。');
  }
  const stats = user.statistics ?? {};
  const variants = (Array.isArray(stats.variants) ? stats.variants : [])
    .filter(item => item && (!item.mode || item.mode === 'mania'))
    .map(item => ({
      key: keyName(item.variant),
      pp: numberOrNull(item.pp),
      globalRank: numberOrNull(item.global_rank),
      countryRank: numberOrNull(item.country_rank),
    }))
    .filter(item => item.key);

  return {
    id: user.id,
    username: user.username,
    country: user.country_code ?? user.country?.code ?? null,
    pp: numberOrNull(stats.pp),
    accuracy: numberOrNull(stats.hit_accuracy) ?? (Number.isFinite(stats.accuracy) ? stats.accuracy * 100 : null),
    globalRank: numberOrNull(stats.global_rank),
    countryRank: numberOrNull(stats.country_rank ?? stats.rank?.country),
    variants,
    fetchedAt: data.userFetchedAt ?? data.fetchedAt ?? null,
    isStale: data.isStale === true,
  };
}

function normalizeSkills(data) {
  if (typeof data?.status !== 'string') {
    throw new Error('站点返回的技能资料不完整，请稍后再试。');
  }
  const modes = (Array.isArray(data.modes) ? data.modes : [])
    .filter(Boolean)
    .map(mode => ({
      key: keyName(mode.keyCount),
      ratings: Object.entries(mode.ratings ?? {})
        .filter(([, value]) => Number.isFinite(value))
        .map(([name, value]) => ({ name, value })),
      rc: mode.dan?.rc?.label ?? null,
      ln: mode.dan?.ln?.label ?? null,
    }))
    .filter(mode => mode.key);
  return { modes, computedAt: data.computedAt ?? null, status: data.status };
}

async function request(path, transport, normalize, isSkillRequest) {
  const signal = AbortSignal.timeout(12_000);
  let response;
  try {
    response = await transport(api + path, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    });
  } catch {
    if (signal.aborted) throw new Error('连接 Mania Tracker 超时，请重试。');
    throw new Error('无法连接 Mania Tracker，请检查网络后重试。');
  }
  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(isSkillRequest ? '暂无公开技能资料。' : 'Mania Tracker 未找到这位玩家，请核对用户名或 ID。');
    }
    if (isSkillRequest && [401, 403].includes(response.status)) throw new Error('这位玩家的技能资料暂不可见。');
    if (response.status === 429) throw new Error('站点请求过于频繁，请稍后重试。');
    throw new Error(`Mania Tracker 暂时无法响应（HTTP ${response.status}）。`);
  }
  let data;
  try {
    data = await response.json();
  } catch {
    if (signal.aborted) throw new Error('读取 Mania Tracker 数据超时，请重试。');
    throw new Error('无法读取 Mania Tracker 的响应，请稍后重试。');
  }
  return normalize(data);
}

function cached(key, load) {
  const previous = cache.get(key);
  if (previous && previous.expires > Date.now()) return previous.promise;
  cache.delete(key);
  if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);

  const promise = load().catch(error => {
    if (cache.get(key)?.promise === promise) cache.delete(key);
    throw error;
  });
  cache.set(key, { promise, expires: Date.now() + cacheMs });
  return promise;
}

async function lookup(query, transport = globalThis.fetch) {
  const byId = Number.isSafeInteger(query) && query > 0;
  const name = byId ? String(query) : typeof query === 'string' ? query.trim() : '';
  if (!name || name.length > 64 || !name.isWellFormed() || /[\/\\\u0000-\u001f\u007f]/.test(name) || /^\.{1,2}$/.test(name)) {
    throw new Error('请输入有效的 osu! 用户名或数字 ID。');
  }
  // A string of digits may itself be a username. Resolve typed searches the
  // same way as the site and pin known numeric IDs when the caller has one.
  const path = `${encodeURIComponent(name)}/snapshot${byId ? '?lookup=id' : ''}`;
  return cached(`profile:${path.toLowerCase()}`, () => request(path, transport, normalizeProfile, false));
}

async function skills(id, transport = globalThis.fetch) {
  const text = String(id);
  if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new Error('无效的 osu! 玩家 ID。');
  }
  return cached(`skills:${text}`, () => request(`${text}/skills`, transport, normalizeSkills, true));
}

module.exports = { lookup, skills };
