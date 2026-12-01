'use strict';

// The score tab and recommendation list are scoped to the currently displayed difficulty.
function createMapResults({ bridge, viewIsActive, choosePlayer, openRecommendation, onTabChange }) {
  const get = id => document.getElementById(id);
  const personal = get('map-score-personal');
  const scoreStatus = get('map-scores-status');
  const drawStatus = get('map-draw-status');
  const drawButton = get('map-draw');
  const rows = get('map-score-rows');
  const recommendations = get('map-draw-rows');
  const precision = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const patternNames = {
    ln: 'LN', tech: '技巧', stamina: '耐力', stream: '切', jumpstream: '双押切',
    chordjack: '大叠', handstream: '三押切', jack: '速叠'
  };
  let tab = 'info';
  let mapId = null;
  let player = null;
  let loadedScoreKey = '';
  let scoreRequest = 0;
  let drawRequest = 0;

  function message(node, state, text) {
    node.dataset.state = state;
    node.textContent = text;
    node.hidden = !text;
    node.classList.toggle('loading', state === 'loading');
  }

  function accuracy(value) {
    return Number.isFinite(value) ? precision.format(value) + '%' : '—';
  }

  function scoreMods(score) {
    const mods = score.mods.length ? score.mods.join(' · ') : 'NM';
    return Number.isFinite(score.rate) && score.rate !== 1 ? mods + ' ' + score.rate.toFixed(2) + '×' : mods;
  }

  function renderPersonal(score, state) {
    personal.replaceChildren();
    get('map-score-choose-player').textContent = player ? '更换玩家' : '选择玩家';
    if (!player) {
      personal.textContent = '在「玩家统计」查询自己的用户名或 ID，即可查看这张图的成绩。';
    } else if (state === 'loading') {
      personal.textContent = '正在读取 ' + player.username + ' 的成绩…';
    } else if (state === 'error') {
      personal.textContent = player.username + ' 的成绩暂时无法读取。';
    } else if (!score) {
      personal.textContent = '站方常规榜暂无 ' + player.username + ' 的成绩。';
    } else {
      const identity = element('p', player.username);
      identity.className = 'personal-name';
      if (Number.isFinite(score.position)) identity.append(element('span', '#' + score.position));
      const values = document.createElement('dl');
      addMetric(values, '准确率', accuracy(score.accuracy));
      addMetric(values, 'PP', number(score.pp));
      addMetric(values, 'Mods', scoreMods(score));
      personal.append(identity, values);
      const when = score.playedAt ? new Date(score.playedAt) : null;
      const detail = [
        Number.isFinite(score.combo) ? number(score.combo) + ' 连击' : '',
        when && Number.isFinite(when.getTime()) ? when.toLocaleDateString('zh-CN') : ''
      ].filter(Boolean).join(' · ');
      if (detail) personal.append(element('small', detail));
    }
  }

  function renderRows(entries) {
    rows.replaceChildren();
    for (const score of entries.slice(0, 10)) {
      const row = document.createElement('tr');
      const position = element('td', Number.isFinite(score.position) ? '#' + score.position : '—');
      const user = document.createElement('td');
      user.append(element('strong', score.username || '玩家 #' + score.userId), element('small', scoreMods(score)));
      row.append(position, user, element('td', accuracy(score.accuracy)), element('td', number(score.pp)));
      if (player && score.userId === player.id) row.className = 'selected-player';
      rows.append(row);
    }
    get('map-scores-table').hidden = !rows.childElementCount;
  }

  async function loadScores(force = false) {
    if (tab !== 'scores' || !mapId || !viewIsActive()) return;
    const key = mapId + '/' + (player?.id || '');
    if (loadedScoreKey === key && !force) return;
    loadedScoreKey = key;
    const request = ++scoreRequest;
    get('map-scores-view').setAttribute('aria-busy', 'true');
    get('map-scores-retry').hidden = true;
    renderRows([]);
    renderPersonal(null, 'loading');
    message(scoreStatus, 'loading', '正在读取常规榜…');
    try {
      const result = await bridge.mapScores(mapId, player?.id ?? null);
      if (request !== scoreRequest) return;
      renderRows(result.entries);
      renderPersonal(result.personal, 'ready');
      const count = rows.childElementCount;
      const total = Number.isFinite(result.total) ? '，共 ' + number(result.total) + ' 条' : '';
      message(scoreStatus, count ? 'ready' : 'empty', count ? '显示前 ' + count + ' 条' + total : '站方尚未收录这张谱面的常规成绩。');
    } catch (error) {
      if (request !== scoreRequest) return;
      renderPersonal(null, 'error');
      message(scoreStatus, 'error', errorMessage(error, '无法读取常规榜，请重试。'));
      get('map-scores-retry').hidden = false;
    } finally {
      if (request === scoreRequest) get('map-scores-view').setAttribute('aria-busy', 'false');
    }
  }

  function selectTab(next) {
    tab = next;
    for (const name of ['info', 'scores']) {
      const active = name === tab;
      get('map-' + name + '-view').hidden = !active;
      const button = get('map-' + name + '-tab');
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    get('map-source').hidden = tab === 'scores';
    onTabChange();
    loadScores();
  }

  for (const name of ['info', 'scores']) {
    const button = get('map-' + name + '-tab');
    button.addEventListener('click', () => selectTab(name));
    button.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'info' : event.key === 'End' ? 'scores' : name === 'info' ? 'scores' : 'info';
      selectTab(next);
      get('map-' + next + '-tab').focus();
    });
  }
  get('map-all-scores').addEventListener('click', () => { if (mapId) bridge.openBeatmap(mapId); });
  get('map-score-choose-player').addEventListener('click', choosePlayer);
  get('map-scores-retry').addEventListener('click', () => loadScores(true));

  function drawCriteria(result) {
    const parts = [];
    if (result.keyCount) parts.push(result.keyCount + 'K');
    if (result.pattern) parts.push(patternNames[result.pattern] || result.pattern);
    if (Number.isFinite(result.starMin) && Number.isFinite(result.starMax)) {
      parts.push('原速 ' + number(result.starMin) + '–' + number(result.starMax) + '★');
    }
    return parts.join(' · ');
  }

  async function draw() {
    if (!mapId || drawButton.disabled) return;
    const request = ++drawRequest;
    drawButton.disabled = true;
    recommendations.replaceChildren();
    recommendations.hidden = true;
    drawButton.setAttribute('aria-busy', 'true');
    message(drawStatus, 'loading', '正在查询站方收藏池…');
    try {
      const result = await bridge.recommendMaps(mapId);
      if (request !== drawRequest) return;
      const criteria = drawCriteria(result);
      for (const item of result.items.slice(0, 3)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.mapId = String(item.id);
        const name = document.createElement('span');
        name.append(element('strong', item.title), element('small', [item.artist, item.version].filter(Boolean).join(' · ')));
        const stars = element('b', Number.isFinite(item.stars) ? '★ ' + item.stars.toFixed(2) : '—');
        button.append(stars, name, element('span', '›'));
        const li = document.createElement('li');
        li.append(button);
        recommendations.append(li);
      }
      const count = recommendations.childElementCount;
      recommendations.hidden = !count;
      if (result.pending && !count) {
        message(drawStatus, 'pending', [criteria, 'Mania Tracker 正在准备收藏池，请稍后再抽。'].filter(Boolean).join(' '));
        return;
      }
      const sample = count === 3 ? '本次抽到 3 张。' : count ? '这次抽到 ' + count + ' 张符合条件的谱面。' : '本次抽取没有符合条件的谱面，可以再抽一次。';
      const freshness = result.isStale || result.refreshQueued ? ' 当前使用上次的收藏快照。' : '';
      const partial = result.partialError ? '部分候选暂时无法核实。' : '';
      message(drawStatus, count ? 'ready' : 'empty', [criteria, '按站方追踪玩家的收藏加权抽取。', sample + freshness, partial].filter(Boolean).join(' '));
    } catch (error) {
      if (request !== drawRequest) return;
      message(drawStatus, 'error', errorMessage(error, '无法读取站方收藏池，请再次抽取。'));
    } finally {
      if (request === drawRequest) {
        drawButton.disabled = false;
        drawButton.setAttribute('aria-busy', 'false');
      }
    }
  }
  drawButton.addEventListener('click', draw);
  recommendations.addEventListener('click', event => {
    const button = event.target.closest('button[data-map-id]');
    if (button) openRecommendation(Number(button.dataset.mapId));
  });

  function clear() {
    mapId = null;
    loadedScoreKey = '';
    scoreRequest++;
    drawRequest++;
    rows.replaceChildren();
    personal.replaceChildren();
    get('map-scores-table').hidden = true;
    get('map-scores-retry').hidden = true;
    get('map-scores-view').setAttribute('aria-busy', 'false');
    message(scoreStatus, 'idle', '');
    recommendations.replaceChildren();
    recommendations.hidden = true;
    drawButton.disabled = false;
    drawButton.setAttribute('aria-busy', 'false');
    message(drawStatus, 'idle', '');
  }

  function setPlayer(next) {
    if (player?.id === next?.id && player?.username === next?.username) return;
    player = next;
    loadedScoreKey = '';
    scoreRequest++;
    loadScores();
  }
  return {
    clear, setPlayer, loadScores,
    setMap(id) { mapId = id; loadScores(); },
    get infoVisible() { return tab === 'info'; }
  };
}
