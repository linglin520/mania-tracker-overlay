'use strict';

function createReworkPanel(bridge) {
  const get = id => document.getElementById(id);
  const card = get('rework-card');
  const status = get('rework-status');
  const message = get('rework-message');
  const rateInput = get('rework-rate');
  const presets = get('rework-rates');
  const odMode = get('rework-od-mode');
  const odInput = get('rework-od');
  const conversion = get('rework-conversion');
  const validation = get('rework-validation');
  const cover = get('rework-cover');
  const formatRate = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  const formatOd = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
  const formatShare = new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, roundingMode: 'halfEven' });
  const presetMod = new Map([[0.75, 'HT'], [1, 'NM'], [1.5, 'DT']]);
  let active = false;
  let selection = { status: 'waiting', beatmapId: null };
  let id = null;
  let generation = 0;
  let pendingToken = null;
  let requested = '';
  let timer = null;
  let baseOd = null;

  function invalidate() {
    generation++;
    requested = '';
    clearTimeout(timer);
    timer = null;
    if (pendingToken !== null) {
      bridge.cancelRework(pendingToken);
      pendingToken = null;
    }
    card.hidden = true;
    get('rework-feedback').hidden = true;
  }

  function resetOptions() {
    rateInput.value = '1';
    odMode.value = 'default';
    odInput.value = '';
    conversion.value = '';
  }

  function setStatus(state, feedback = '') {
    const source = selection.source === 'lazer' ? 'osu!lazer' : selection.source === 'stable' ? 'osu!stable' : selection.source === 'tosu' ? 'tosu' : '游戏';
    const label = state === 'waiting' ? '等待连接游戏' : id ? '跟随 ' + source : '已连接 ' + source;
    status.dataset.state = state;
    if (status.textContent !== label) status.textContent = label;
    if (message.textContent !== feedback) message.textContent = feedback;
    message.hidden = !feedback;
    message.classList.toggle('loading', state === 'loading');
    card.setAttribute('aria-busy', String(state === 'loading'));
  }

  function getOptions() {
    get('rework-id').textContent = id ? '#' + id : '';
    get('rework-controls').hidden = !id;
    get('rework-reset').hidden = !id;
    const customOd = odMode.value === 'custom';
    get('rework-od-field').hidden = !customOd;
    odInput.disabled = !customOd;
    const rate = rateInput.valueAsNumber;
    const rateValid = rateInput.validity.valid && Math.round(rate * 1000) / 1000 === rate;
    const odValid = !customOd || odInput.validity.valid;
    const validationMessage = !rateValid ? '倍速须在 0.25× 至 3× 之间，最多三位小数。' :
      !odValid ? '自定义 OD 须在 −15 至 15 之间。' : '';
    rateInput.setAttribute('aria-invalid', String(!rateValid));
    odInput.setAttribute('aria-invalid', String(!odValid));
    if (validation.textContent !== validationMessage) validation.textContent = validationMessage;
    validation.hidden = !validationMessage;
    for (const button of presets.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(rateValid && Number(button.dataset.rate) === rate));
    }
    if (!rateValid || !odValid) return null;
    const od = customOd ? odInput.valueAsNumber : odMode.value === 'default' ? null : odMode.value;
    return { rate, od, conversion: conversion.value || null };
  }

  function setOptionalText(node, text) {
    node.textContent = text || '';
    node.hidden = !text;
  }

  function showPatterns(clusters) {
    const list = get('rework-clusters');
    const rows = Array.isArray(clusters) ? clusters.filter(row =>
      row?.name && Number.isFinite(row.amount) && row.amount > 0).slice(0, 5) : [];
    const max = Math.max(0, ...rows.map(row => row.amount));
    list.replaceChildren(...rows.map(row => {
      const item = document.createElement('li');
      const label = document.createElement('b');
      label.textContent = row.name;
      const track = document.createElement('div');
      track.className = 'rw-track';
      const width = ((row.amount / max) * 100).toFixed(1);
      track.setAttribute('role', 'img');
      track.setAttribute('aria-label', '相对强度 ' + width + '%');
      const fill = document.createElement('span');
      fill.style.setProperty('--rw-fill-width', width + '%');
      track.append(fill);
      item.append(label, track);
      const subtypes = Array.isArray(row.types) ? row.types.filter(type =>
        type?.name && Number.isFinite(type.share) && type.share > 0 && type.share <= 1) : [];
      if (subtypes.length) {
        const detail = document.createElement('p');
        detail.textContent = subtypes.map(type => type.name + ' (' + formatShare.format(type.share) + ')').join(' · ');
        item.append(detail);
      }
      return item;
    }));
    list.hidden = !rows.length;
    get('rework-pattern-scale').hidden = list.hidden;
    get('rework-pattern-empty').hidden = !list.hidden;
  }

  function showEstimate(data) {
    const dan = get('rework-dan');
    const parts = typeof data.danLabel === 'string' ? data.danLabel.split('||').map(part => part.trim()).filter(Boolean) : [];
    get('rework-dan-caption').textContent = parts.length && data.danSource === 'tracker' ? 'Mania Tracker 段位' : '预估难度';
    dan.dataset.available = String(Boolean(parts.length));
    dan.replaceChildren(...(parts.length ? parts : ['—']).map(part => {
      const line = document.createElement('span');
      line.textContent = part;
      return line;
    }));
  }

  function render(data, settings) {
    const official = Number.isFinite(data.officialStars);
    const revised = Number.isFinite(data.sunnyStars);
    get('rework-title').textContent = data.title || selection.title || '难度 #' + id;
    setOptionalText(get('rework-artist'), data.artist || selection.artist);
    const version = data.version || selection.version;
    const chartInfo = [version, data.creator].filter(Boolean).join(' // ');
    setOptionalText(get('rework-version'), chartInfo);
    const mode = get('rework-mode');
    setOptionalText(mode, data.modeTag);
    mode.dataset.tag = mode.textContent.toLowerCase();
    mode.title = settings.conversion ? '原谱键型分类' : '键型分类';
    if (Number.isSafeInteger(data.setId) && data.setId > 0) {
      const source = 'https://assets.ppy.sh/beatmaps/' + data.setId + '/covers/cover.jpg';
      if (cover.getAttribute('src') !== source) cover.src = source;
    }

    const ln = data.lnRatio;
    get('rework-ln').textContent = Number.isFinite(ln) && ln >= 0 && ln <= 1 ? (ln * 100).toFixed(2) + '%' : '—';
    get('rework-keys').textContent = Number.isInteger(data.keyCount) && data.keyCount > 0 ? data.keyCount + 'K' : '—';
    baseOd = Number.isFinite(data.baseOd) ? data.baseOd : baseOd;
    const effectiveOd = get('rework-effective-od');
    effectiveOd.textContent = Number.isFinite(data.effectiveOd) ? formatOd.format(data.effectiveOd) : '—';
    effectiveOd.title = Number.isFinite(data.baseOd) ? '谱面原始 OD ' + formatOd.format(data.baseOd) : '';
    const odMod = typeof settings.od === 'number' ? '自定 OD' : settings.od;
    const mods = [presetMod.get(settings.rate), odMod, settings.conversion].filter(Boolean);
    if (mods.length > 1 && mods[0] === 'NM') mods.shift();
    get('rework-mods').textContent = [...(mods.length ? [mods.join(' ')] : []), formatRate.format(settings.rate) + '×'].join(' · ');
    const stars = get('rework-stars');
    stars.textContent = revised ? data.sunnyStars.toFixed(2) : '—';
    const thresholds = [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 8, Infinity];
    stars.dataset.tier = revised ? String(thresholds.findIndex(limit => data.sunnyStars < limit)) : 'unknown';
    showEstimate(data);
    get('rework-pattern-title').textContent = settings.conversion ? '原谱键型' : '键型分布';
    showPatterns(data.clusters);

    const officialStars = get('rework-official');
    officialStars.textContent = official ? data.officialStars.toFixed(2) + ' ★' : '—';
    officialStars.title = official ? '' : '该设置暂无 osu! 星级';
    const diff = official && revised ? Number((data.sunnyStars - data.officialStars).toFixed(2)) : null;
    const delta = get('rework-delta');
    delta.textContent = diff === null ? '—' : (diff > 0 ? '+' : '') + diff.toFixed(2) + ' ★';
    delta.dataset.direction = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
    const source = [data.source === 'calculated' && revised ? 'Rework 星级按谱面文件计算' : '',
      data.source === 'tracker' && (official || revised) ? '星级来自 Mania Tracker' : '',
      data.source === 'calculated' && official ? 'osu! 星级来自 Mania Tracker' : '',
      data.clusterSource === 'calculated' ? '键型按谱面文件分析' : '',
      data.clusterSource === 'tracker' ? '键型来自 Mania Tracker' : ''].filter(Boolean);
    setOptionalText(get('rework-source'), source.join(' · '));

    const reason = typeof data.notice === 'string' ? data.notice.replace(/sunny/gi, 'Rework') : '';
    const feedback = !revised ? reason || (official ? '该设置暂无 Rework 星级。' : '该设置暂无星级数据。') : '';
    setStatus(!official && !revised ? 'empty' : official && revised ? 'ready' : 'partial', feedback);
    get('rework-feedback').hidden = !feedback;
    card.hidden = false;
    enterMotion(card);
  }

  function sync(delay = 250) {
    if (!active) return;
    const settings = getOptions();
    if (!id) {
      const reasons = {
        waiting: '连接游戏并选择谱面后，这里会显示 Rework 分析。',
        unsupported: '当前游戏模式不支持 Rework，请选择 osu!mania 谱面。',
        'no-map': '请在游戏里选择有线上难度 ID 的 osu!mania 谱面。'
      };
      const state = Object.hasOwn(reasons, selection.status) ? selection.status : 'no-map';
      setStatus(state, reasons[state]);
      return;
    }
    if (!settings) {
      invalidate();
      setStatus('invalid');
      return;
    }
    const { rate, od, conversion } = settings;
    const key = JSON.stringify([id, rate, od, conversion]);
    if (key === requested) {
      setStatus(status.dataset.state, message.textContent);
      return;
    }
    invalidate();
    requested = key;
    const token = generation;
    const requestedId = id;
    setStatus('loading', '正在分析 ' + formatRate.format(rate) + '× 的谱面…');
    timer = setTimeout(async () => {
      timer = null;
      pendingToken = token;
      try {
        const data = await bridge.rework(requestedId, rate, { od, conversion }, token);
        if (token !== generation) return;
        if (data === null) {
          invalidate();
          return;
        }
        if (data?.id !== requestedId || data.rate !== rate || data.od !== od || data.conversion !== conversion) {
          throw new Error('返回的数据与本次谱面设置不符，请重试。');
        }
        render(data, settings);
      } catch (error) {
        if (token !== generation) return;
        const offline = !navigator.onLine;
        const reason = offline ? '当前网络离线，恢复连接后可重新读取。' :
          errorMessage(error, '暂时无法分析这张谱面，请重试。').replace(/sunny/gi, 'Rework');
        setStatus(offline ? 'offline' : 'error', reason);
        get('rework-feedback').hidden = false;
      } finally {
        if (pendingToken === token) pendingToken = null;
      }
    }, delay);
  }

  function retry() {
    invalidate();
    sync(0);
  }
  get('rework-retry').addEventListener('click', retry);
  get('rework-reset').addEventListener('click', () => {
    resetOptions();
    sync(0);
  });
  window.addEventListener('online', () => {
    if (active && id && status.dataset.state === 'offline') retry();
  });
  cover.addEventListener('load', () => { cover.hidden = !cover.hasAttribute('src'); });
  cover.addEventListener('error', () => { cover.hidden = true; });
  presets.addEventListener('click', event => {
    const button = event.target.closest('button[data-rate]');
    if (!button || !id) return;
    rateInput.value = button.dataset.rate;
    sync(0);
  });
  for (const input of [rateInput, odInput]) {
    input.addEventListener('input', () => sync());
    input.addEventListener('change', () => sync());
  }
  odMode.addEventListener('change', () => {
    if (odMode.value === 'custom' && !odInput.value && Number.isFinite(baseOd) && baseOd >= -15 && baseOd <= 15) {
      odInput.value = String(baseOd);
    }
    sync();
  });
  conversion.addEventListener('change', () => sync());

  return {
    setActive(value) {
      active = value;
      if (!active && status.dataset.state === 'loading') invalidate();
      if (active && id && navigator.onLine && status.dataset.state === 'offline') retry();
      else if (active) sync(0);
    },
    setSelection(next) {
      const nextId = next.status === 'selected' && Number.isSafeInteger(next.beatmapId) && next.beatmapId > 0 ? next.beatmapId : null;
      if (nextId !== id || next.status !== selection.status) {
        invalidate();
        resetOptions();
        baseOd = null;
        cover.removeAttribute('src');
        cover.hidden = true;
      }
      selection = next;
      id = nextId;
      sync();
    }
  };
}
