'use strict';

const trackerBridge = window.tracker;
const byId = (id) => document.getElementById(id);
const input = byId('query');
const form = byId('lookup');
const notice = byId('notice');
const profile = byId('profile');
const skillsStatus = byId('skills-status');
const modes = byId('modes');
const skillContent = byId('skill-content');
const guide = byId('guide');
const guideTitle = byId('guide-title');
const mapInput = byId('map-query');
let currentView = 'map';
const views = ['map', 'rework', 'player'];
const reworkPanel = createReworkPanel(trackerBridge);
let selection = { status: 'waiting', beatmapId: null };
let trackingPaused = false;
let lastGamePlaying;
let reworkActive = false;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const guideKey = 'maniaTracker.guideCompleted.v1';
const isMac = trackerBridge.platform === 'darwin';
const isLinux = trackerBridge.platform === 'linux';
if (isMac) {
  for (const key of document.querySelectorAll('[data-control]')) key.textContent = 'Control';
  for (const key of document.querySelectorAll('[data-option]')) key.textContent = 'Option';
}
if (trackerBridge.nativeWayland) {
  const shortcutHint = document.querySelector('footer span');
  shortcutHint.textContent = '默认快捷键';
  shortcutHint.title = '实际组合键以桌面快捷键设置为准';
}
const gameName = isLinux ? 'Linux 版 osu!lazer' : isMac ? 'macOS 版 osu!lazer' : 'Windows 版 osu!stable 或 lazer';
const windowHint = trackerBridge.nativeWayland
  ? 'Wayland 的位置和置顶由桌面窗口规则管理。用已授权的快捷键呼出面板，按 Esc 收起。再次运行程序也能呼出。'
  : '用下面的快捷键呼出或收起面板，按 Esc 也能收起。拖动标题栏可调整位置。';
const connectionHint = (trackerBridge.platform === 'win32' ? 'osu!stable 直接打开游戏和浮层，在选歌界面切换 mania 难度即可。' : '') +
  'osu!lazer 请先退出已开的游戏，再用「启动 osu!lazer」开启选谱连接。';
byId('connection-hint').textContent = connectionHint;
const steps = [
  ['在选歌时呼出面板', '在 ' + gameName + ' 中，先选无边框或窗口化显示。' + windowHint],
  ['连接游戏选谱', connectionHint],
  ['查看当前难度', '在「谱面信息」看评级或抽相近谱面。手查后点「恢复跟随」回到游戏。想看另一种打谱条件？切到 Rework，调整倍速、OD 或长条转换，看看星级怎样变化。'],
  ['查询玩家统计', '在「玩家统计」输入自己的用户名或 ID，可看 PP、排名和键型能力。回到当前谱面，点「成绩」就能对照个人成绩与站方常规榜。玩家统计一分钟内使用缓存。']
];
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const twoDecimals = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2, maximumFractionDigits: 2
});
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
});

let requestNumber = 0;
let playerId;
let guideIndex = 0;
let guideReturnFocus = byId('tab-map');

function enterMotion(node) {
  if (!reducedMotion.matches && !selection.playing && !document.hidden) {
    node.animate([{ opacity: 0.45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
      { duration: 170, easing: 'ease-out' });
  }
}

function showGuideStep(index) {
  guideIndex = index;
  const first = index === 0;
  const last = index === steps.length - 1;
  byId('guide-step').textContent = (index + 1) + ' / ' + steps.length;
  byId('guide-progress').value = index + 1;
  guideTitle.textContent = steps[index][0];
  byId('guide-description').textContent = steps[index][1];
  byId('guide-keys').hidden = !first;
  byId('guide-example').hidden = !(first || last);
  byId('guide-launch').hidden = index !== 1 || selection.status !== 'waiting';
  byId('guide-launch-status').hidden = byId('guide-launch').hidden || !byId('guide-launch-status').textContent;
  byId('guide-back').disabled = first;
  byId('guide-next').textContent = last ? '完成' : '下一步';
  guideTitle.focus({ preventScroll: true });
  enterMotion(byId('guide-page'));
}

function openGuide(opener) {
  guideReturnFocus = opener;
  guide.hidden = false;
  if (!requestNumber) notice.hidden = true;
  byId('help').setAttribute('aria-expanded', 'true');
  document.querySelector('main').scrollTop = 0;
  showGuideStep(0);
}

function closeGuide() {
  if (guide.hidden) return;
  guide.hidden = true;
  byId('help').setAttribute('aria-expanded', 'false');
  if (!requestNumber) notice.hidden = false;
  try { localStorage.setItem(guideKey, '1'); } catch { /* May be unavailable in a read-only profile. */ }
  guideReturnFocus.focus({ preventScroll: true });
}

function advanceGuide() {
  if (guideIndex + 1 === steps.length) closeGuide();
  else showGuideStep(guideIndex + 1);
}

byId('help').addEventListener('click', () => {
  if (guide.hidden) openGuide(byId('help'));
  else closeGuide();
});
byId('guide-skip').addEventListener('click', closeGuide);
byId('guide-back').addEventListener('click', () => showGuideStep(guideIndex - 1));
byId('guide-next').addEventListener('click', advanceGuide);
byId('guide-example').addEventListener('click', () => {
  closeGuide();
  selectView('player');
  input.value = 'linknm';
  focusSearch();
  search(input.value);
});
guide.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  if (event.key === 'ArrowRight' && guideIndex < steps.length - 1) {
    event.preventDefault();
    showGuideStep(guideIndex + 1);
  } else if (event.key === 'ArrowLeft' && guideIndex > 0) {
    event.preventDefault();
    showGuideStep(guideIndex - 1);
  } else if (event.key === 'Enter' && event.target === guideTitle) {
    event.preventDefault();
    advanceGuide();
  }
});

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function number(value, formatter = format) {
  return Number.isFinite(value) ? formatter.format(value) : '—';
}

function rank(value) {
  return Number.isFinite(value) && value > 0 ? '#' + format.format(value) : '—';
}

function keyLabel(key) {
  const value = String(key).toUpperCase();
  return value.endsWith('K') ? value : value + 'K';
}

function showProfile(data) {
  playerId = data.id;
  byId('username').textContent = data.username;
  byId('meta').textContent = [data.country, 'osu! ID ' + data.id].filter(Boolean).join(' · ');
  byId('pp').textContent = number(data.pp);
  byId('accuracy').textContent = Number.isFinite(data.accuracy) ? number(data.accuracy, twoDecimals) + '%' : '—';
  byId('global-rank').textContent = rank(data.globalRank);
  byId('country-rank').textContent = rank(data.countryRank);

  const rows = byId('variants');
  rows.replaceChildren();
  for (const key of ['4K', '7K']) {
    const variant = data.variants.find((item) => keyLabel(item.key) === key);
    const row = document.createElement('tr');
    const heading = element('th', key);
    heading.scope = 'row';
    row.append(heading, element('td', number(variant?.pp)), element('td', rank(variant?.globalRank)),
      element('td', rank(variant?.countryRank)));
    rows.append(row);
  }
  const updated = data.fetchedAt ? new Date(data.fetchedAt) : null;
  const stamp = updated && Number.isFinite(updated.getTime()) ? '统计更新于 ' + timeFormat.format(updated) : '';
  byId('updated').textContent = [data.isStale ? '上次缓存的数据' : '', stamp].filter(Boolean).join(' · ');
  notice.hidden = true;
  profile.hidden = false;
  enterMotion(profile);
}

function resetSkills(message) {
  modes.replaceChildren();
  skillContent.hidden = true;
  skillsStatus.hidden = false;
  skillsStatus.classList.remove('loading');
  skillsStatus.textContent = message;
}

function showSkills(data) {
  if (!data.modes.length) {
    resetSkills(data.status === 'failed' ? '网站暂时无法提供技能评级。' : '网站暂无这位玩家的公开技能评级。');
    return;
  }
  const orderedModes = data.modes.slice().sort((a, b) => parseInt(a.key, 10) - parseInt(b.key, 10));

  function selectMode(index) {
    const selected = orderedModes[index];
    for (const [i, button] of Array.from(modes.children).entries()) {
      button.setAttribute('aria-pressed', String(i === index));
    }
    const dan = byId('dan');
    dan.textContent = [selected.rc && 'RC 段位 ' + selected.rc, selected.ln && 'LN 段位 ' + selected.ln].filter(Boolean).join(' · ');
    dan.hidden = !dan.textContent;
    const ratings = byId('ratings');
    ratings.replaceChildren();
    for (const rating of selected.ratings) {
      const row = document.createElement('div');
      row.append(element('dt', rating.name), element('dd', number(rating.value)));
      ratings.append(row);
    }
    skillContent.hidden = !ratings.childElementCount && dan.hidden;
    skillsStatus.hidden = !skillContent.hidden;
    skillsStatus.textContent = skillContent.hidden ? '此键数暂无能力数据。' : '';
    if (!skillContent.hidden) enterMotion(skillContent);
  }

  modes.replaceChildren();
  orderedModes.forEach((mode, index) => {
    const button = element('button', keyLabel(mode.key));
    button.type = 'button';
    button.addEventListener('click', () => selectMode(index));
    modes.append(button);
  });
  const fourKeys = orderedModes.findIndex(mode => keyLabel(mode.key) === '4K');
  selectMode(fourKeys < 0 ? 0 : fourKeys);
}

function errorMessage(error, fallback) {
  // Electron can attach the IPC route and nested error name to invoke failures.
  const message = String(error?.message || '').replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, '');
  return /[\u3400-\u9fff]/u.test(message) ? message : fallback;
}

async function search(query, rememberForScores = false) {
  const current = ++requestNumber;
  playerId = undefined;
  profile.hidden = true;
  notice.hidden = false;
  notice.classList.remove('error');
  notice.classList.add('loading');
  notice.textContent = '正在查询 ' + query + '…';
  resetSkills('正在读取键型能力…');
  skillsStatus.classList.add('loading');
  let data;
  try {
    data = await trackerBridge.lookup(query, rememberForScores);
    if (current !== requestNumber) return;
    if (rememberForScores) {
      selectedPlayerRevision++;
      mapResults.setPlayer({ id: data.id, username: data.username });
    }
    notice.classList.remove('loading');
    showProfile(data);
    if (currentView === 'player') document.querySelector('main').scrollTop = 0;
  } catch (error) {
    if (current !== requestNumber) return;
    notice.classList.remove('loading');
    notice.textContent = errorMessage(error, '查询失败，请检查玩家名、数字 ID 或网络连接后重试。');
    notice.classList.add('error');
    return;
  }
  try {
    const skills = await trackerBridge.skills(data.id);
    if (current === requestNumber) {
      skillsStatus.classList.remove('loading');
      showSkills(skills);
    }
  } catch (error) {
    if (current === requestNumber) resetSkills(errorMessage(error, '键型能力暂时无法加载，可再次查询重试。'));
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = input.value.trim();
  if (query) {
    if (!guide.hidden) {
      closeGuide();
      input.focus();
    }
    search(query, true);
  }
  else input.focus();
});
byId('open-profile').addEventListener('click', () => {
  if (playerId) trackerBridge.openProfile(playerId);
});
byId('hide').addEventListener('click', () => trackerBridge.hide());
byId('quit').addEventListener('click', () => trackerBridge.quit());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    trackerBridge.hide();
  }
});
function focusSearch() {
  input.focus();
  input.select();
}
function selectView(view) {
  const changed = currentView !== view;
  currentView = view;
  for (const name of views) {
    const active = name === view;
    const tab = byId('tab-' + name);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    byId(name + '-panel').hidden = !active;
  }
  if (!changed) return;
  if (!guide.hidden) closeGuide();
  document.querySelector('main').scrollTop = 0;
  syncActivity();
  if (view === 'player') queueMicrotask(restorePlayer);
}
for (const [index, name] of views.entries()) {
  const tab = byId('tab-' + name);
  tab.addEventListener('click', () => { selectView(name); tab.focus(); });
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const offset = event.key === 'ArrowLeft' ? -1 : 1;
    const target = event.key === 'Home' ? views[0] : event.key === 'End' ? views.at(-1) : views[(index + offset + views.length) % views.length];
    selectView(target);
    byId('tab-' + target).focus();
  });
}
trackerBridge.onShow(() => {
  if (document.querySelector('dialog[open]')) return;
  if (guide.hidden && currentView === 'player') focusSearch();
  else if (guide.hidden) byId('tab-' + currentView).focus({ preventScroll: true });
  else if (document.activeElement === document.body) guideTitle.focus();
});
let guideCompleted = false;
try { guideCompleted = localStorage.getItem(guideKey) === '1'; } catch { /* Show the guide if preferences cannot be read. */ }
if (guideCompleted) byId('tab-map').focus();
else openGuide(byId('tab-map'));
let savedPlayer = '';
function restorePlayer() {
  if (!savedPlayer || currentView !== 'player' || !guide.hidden || requestNumber || input.value !== savedPlayer) return;
  search(savedPlayer);
  input.select();
}
trackerBridge.getLast().then(last => {
  if (last && !requestNumber && !input.value) {
    savedPlayer = last;
    input.value = last;
    restorePlayer();
  }
}).catch(() => {});

const mapCard = byId('map-card');
const mapNotice = byId('map-notice');
const mapForm = byId('map-lookup');
const mapStatus = byId('selection-status');
const skillNames = {
  LN: 'LN', Stamina: '耐力', Technical: '技巧', Stream: '切', Jumpstream: '双押切',
  Chordjack: '大叠', Handstream: '三押切', JackSpeed: '速叠'
};
const statusNames = { ranked: '上架', approved: '认可', qualified: '过审', loved: '社区喜爱', pending: '待定', wip: '制作中', graveyard: '坟场' };
let followGame = true;
let manualExpanded = false;
let selectionRevision = 0;
let mapRevision = 0;
let requestedId = null;
let displayedId = null;
let retryInput = null;
let selectionTimer;
let autoMapPending = false;
let activeRate = 1;
let speedTarget = null;
let selectedPlayerRevision = 0;
const mapResults = createMapResults({
  bridge: trackerBridge,
  viewIsActive: () => currentView === 'map' && canFollow(),
  choosePlayer: () => { selectView('player'); focusSearch(); },
  openRecommendation: id => {
    mapInput.value = String(id);
    manualLookup(id);
    document.querySelector('main').scrollTop = 0;
    byId('tab-map').focus({ preventScroll: true });
  },
  onTabChange: updateSpeedButtons
});
trackerBridge.getSelectedPlayer().then(player => {
  if (!selectedPlayerRevision && player) mapResults.setPlayer(player);
}).catch(() => {});

function updateSpeedButtons() {
  byId('map-speeds').hidden = !speedTarget || !mapResults.infoVisible;
  for (const button of byId('map-speeds').querySelectorAll('[data-rate]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.rate) === activeRate));
  }
}

function displayMapField(id, text) {
  const node = byId(id);
  node.hidden = !text;
  node.textContent = text || '';
}

function mapTime(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

function addMetric(parent, label, value) {
  if (value === null || value === undefined || value === '') return;
  const row = document.createElement('div');
  row.append(element('dt', label), element('dd', value));
  parent.append(row);
}

function addTags(label, tags) {
  if (!tags.length) return;
  const group = document.createElement('div');
  group.append(element('h3', label));
  for (const tag of tags) group.append(element('span', tag));
  byId('map-tags').append(group);
}

function showMap(data) {
  displayedId = data.id;
  speedTarget = data.id;
  updateSpeedButtons();
  byId('map-evaluated-rate').textContent = activeRate.toFixed(2) + '×';
  byId('map-title').textContent = data.title || '曲名未知';
  displayMapField('map-artist', data.artist);
  displayMapField('map-creator', data.creator && '谱师 ' + data.creator);
  displayMapField('map-version', data.version);
  byId('map-stars').textContent = number(data.stars, twoDecimals);
  displayMapField('map-keys', data.keyCount ? keyLabel(data.keyCount) : '');
  const rawStatus = String(data.status || '').toLowerCase();
  displayMapField('map-status', statusNames[rawStatus] || data.status);
  byId('map-status').dataset.ranked = String(['ranked', 'approved'].includes(rawStatus));
  byId('map-hero-rating').textContent = Number.isFinite(data.rating) ? data.rating.toFixed(1) : '—';
  byId('map-rating').textContent = number(data.rating, twoDecimals);

  const image = byId('map-cover');
  image.hidden = true;
  if (data.coverUrl && /^https:\/\/assets\.ppy\.sh\//i.test(data.coverUrl)) image.src = data.coverUrl;
  else image.removeAttribute('src');
  byId('map-id').textContent = '#' + data.id;
  const mix = byId('map-mix');
  mix.replaceChildren();
  const patterns = { ln:'LN', stamina:'耐力', tech:'技巧', stream:'切', jumpstream:'双押切', chordjack:'大叠', handstream:'三押切', jack:'速叠' };
  for (const [index, slice] of (data.patternMix || []).entries()) {
    if (!(slice.share > 0)) continue;
    const pattern = patterns[slice.pattern] || slice.pattern;
    const percent = Math.round(slice.share * 100) + '%';
    const segment = element('span', index < 3 && slice.share >= .13 ? pattern + ' ' + percent : '');
    segment.dataset.pattern = slice.pattern;
    segment.title = pattern + ' ' + percent;
    segment.setAttribute('aria-label', segment.title);
    segment.style.flexGrow = String(slice.share);
    mix.append(segment);
  }
  mix.hidden = !mix.childElementCount;

  const metrics = byId('map-metrics');
  metrics.replaceChildren();
  addMetric(metrics, 'BPM', data.bpm);
  addMetric(metrics, '时长', mapTime(data.length));
  addMetric(metrics, '游玩次数', Number.isFinite(data.playCount) ? new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(data.playCount) : null);
  addMetric(metrics, '长条', Number.isFinite(data.lnCount) ? Math.round(data.lnCount).toLocaleString('zh-CN') : null);
  addMetric(metrics, 'OD', data.od);

  const dans = byId('map-dans');
  dans.replaceChildren();
  for (const dan of data.dans || []) {
    if (!dan.label) continue;
    const cell = document.createElement('div');
    cell.className = 'dan-cell';
    const family = String(dan.family || '').toUpperCase();
    const label = String(dan.label);
    cell.append(element('small', family === 'DAN' ? '段位' : family + ' 段位'),
      element('strong', ({gamma:'γ', alpha:'α', beta:'β', delta:'δ', epsilon:'ε', zeta:'ζ'})[label.toLowerCase()] || label));
    if (Number.isFinite(dan.value)) cell.append(element('span', number(dan.value, twoDecimals)));
    dans.append(cell);
  }
  dans.hidden = !dans.childElementCount;
  const ratings = byId('map-ratings');
  ratings.replaceChildren();
  for (const rating of data.ratings || []) addMetric(ratings, skillNames[rating.name] || rating.name, number(rating.value, twoDecimals));
  const rated = Number.isFinite(data.rating) || dans.childElementCount || ratings.childElementCount;
  const unavailable = data.analysisStatus === 'unavailable';
  byId('map-unrated').hidden = Boolean(rated) && !unavailable;
  byId('map-unrated').textContent = unavailable ? '详细分析暂时无法加载。' : 'Mania Tracker 暂无这个倍速的评级。';
  byId('map-analysis-retry').hidden = !unavailable;
  byId('map-board').hidden = !rated;

  const tags = byId('map-tags');
  tags.replaceChildren();
  addTags('键型 BPM', (data.clusters || []).map(cluster => {
    const min = Number.isFinite(cluster.bpmMin) ? Math.round(cluster.bpmMin) : null;
    const max = Number.isFinite(cluster.bpmMax) ? Math.round(cluster.bpmMax) : null;
    const range = min !== null && max !== null && min !== max ? min + '–' + max : (min ?? max ?? '');
    return [cluster.name, range].filter(Boolean).join(' ');
  }).filter(Boolean));
  const features = [data.modeTag, data.clusterCategory, ...(data.patternTags || [])].filter(Boolean);
  addTags('谱面特征', [...new Set(features)].map(item => ({lntechnical:'LN 技巧', Mix:'混合'})[item] || item));
  if (Number.isFinite(data.lnShare)) addTags('长条占比', [number(data.lnShare * 100) + '%']);
  tags.hidden = !tags.childElementCount;
  byId('map-message').hidden = true;
  mapCard.hidden = false;
  mapResults.setMap(data.id);
  enterMotion(mapCard);
}

byId('map-cover').addEventListener('load', () => { byId('map-cover').hidden = false; });
byId('map-cover').addEventListener('error', () => { byId('map-cover').hidden = true; });
byId('map-source').addEventListener('click', () => {
  if (displayedId) trackerBridge.openBeatmap(displayedId);
});

function clearMap(message, loading = false) {
  mapRevision++;
  mapResults.clear();
  clearTimeout(selectionTimer);
  selectionTimer = null;
  autoMapPending = false;
  displayedId = null;
  speedTarget = null;
  updateSpeedButtons();
  retryInput = null;
  mapCard.hidden = true;
  byId('map-message').hidden = false;
  byId('map-retry').hidden = true;
  byId('map-example').hidden = loading;
  mapNotice.classList.toggle('loading', loading);
  mapNotice.textContent = message;
}

async function loadBeatmap(inputValue, rate = 1, automatic = false) {
  clearMap('正在读取 Mania Tracker 谱面数据…', true);
  autoMapPending = automatic;
  activeRate = rate;
  if (Number.isSafeInteger(inputValue) && inputValue > 0) speedTarget = inputValue;
  updateSpeedButtons();
  const revision = mapRevision;
  try {
    const data = await trackerBridge.beatmap(inputValue, rate);
    if (revision === mapRevision) showMap(data);
  } catch (error) {
    if (revision !== mapRevision) return;
    mapNotice.classList.remove('loading');
    mapNotice.textContent = errorMessage(error, '暂时无法读取这张谱面的数据。请检查难度 ID 或网络连接。');
    retryInput = inputValue;
    byId('map-retry').hidden = false;
    byId('map-example').hidden = false;
  } finally {
    if (revision === mapRevision) autoMapPending = false;
  }
}

function selectionSource() {
  return selection.source === 'lazer' ? 'osu!lazer' : selection.source === 'stable' ? 'osu!stable' : selection.source === 'tosu' ? 'tosu' : '游戏';
}

function updateMapControls() {
  const selected = selection.status === 'selected' && Number.isSafeInteger(selection.beatmapId) && selection.beatmapId > 0;
  const source = selectionSource();
  mapStatus.textContent = !followGame ? '手动查谱' : selected ? '跟随 ' + source + ' · #' + selection.beatmapId :
    selection.status === 'waiting' ? '等待连接游戏' : '已连接 ' + source;
  mapStatus.dataset.state = !followGame ? 'manual' : selection.status;
  mapForm.hidden = followGame && selected && !manualExpanded;
  byId('map-manual').hidden = !followGame || !selected;
  byId('map-manual').textContent = mapForm.hidden ? '手动查谱' : '收起输入';
  byId('map-manual').setAttribute('aria-expanded', String(!mapForm.hidden));
  byId('map-follow').hidden = followGame;
  byId('connection-help').hidden = !followGame || selection.status !== 'waiting';
  byId('guide-launch').hidden = guideIndex !== 1 || selection.status !== 'waiting';
  if (byId('guide-launch').hidden) byId('guide-launch-status').hidden = true;
}

function applyGameSelection() {
  updateMapControls();
  if (!followGame || currentView !== 'map' || !canFollow()) {
    if (selectionTimer || autoMapPending) {
      clearTimeout(selectionTimer);
      selectionTimer = null;
      autoMapPending = false;
      mapRevision++;
      requestedId = null;
    }
    return;
  }
  if (selection.status !== 'selected' || !Number.isSafeInteger(selection.beatmapId) || selection.beatmapId <= 0) {
    requestedId = null;
    const descriptions = {
      waiting: '连接后，游戏里选中的谱面会自动显示在这里。',
      'no-map': '请在游戏中选择有线上难度 ID 的谱面。未上传的本地难度无法查询。',
      unsupported: '请在游戏中选择 osu!mania 谱面。'
    };
    clearMap(descriptions[selection.status] || descriptions['no-map']);
    return;
  }
  if (requestedId === selection.beatmapId) return;
  requestedId = selection.beatmapId;
  clearMap('正在读取这张谱面…', true);
  selectionTimer = setTimeout(() => {
    selectionTimer = null;
    loadBeatmap(requestedId, 1, true);
  }, 250);
}

function manualLookup(value) {
  if (!value) return;
  followGame = false;
  manualExpanded = true;
  requestedId = null;
  if (!guide.hidden) closeGuide();
  updateMapControls();
  loadBeatmap(value);
}

mapForm.addEventListener('submit', event => {
  event.preventDefault();
  manualLookup(mapInput.value.trim());
});
byId('map-example').addEventListener('click', () => {
  mapInput.value = '5280625';
  manualLookup(mapInput.value);
});
byId('map-follow').addEventListener('click', () => {
  followGame = true;
  manualExpanded = false;
  applyGameSelection();
});
byId('map-manual').addEventListener('click', () => {
  manualExpanded = !manualExpanded;
  updateMapControls();
  if (manualExpanded) mapInput.focus();
});
byId('map-retry').addEventListener('click', () => {
  if (retryInput !== null) loadBeatmap(retryInput, activeRate);
});
byId('map-analysis-retry').addEventListener('click', () => {
  if (displayedId) loadBeatmap(displayedId, activeRate);
});
byId('map-speeds').addEventListener('click', event => {
  const button = event.target.closest('button[data-rate]');
  if (!button || !speedTarget) return;
  const rate = Number(button.dataset.rate);
  if (rate !== activeRate) loadBeatmap(speedTarget, rate);
});

let launching = false;
async function launchGame() {
  if (launching) return;
  launching = true;
  for (const id of ['guide-launch','launch-lazer']) byId(id).disabled = true;
  const setLaunchStatus = text => {
    displayMapField('launch-status', text);
    displayMapField('guide-launch-status', text);
    if (byId('guide-launch').hidden) byId('guide-launch-status').hidden = true;
  };
  setLaunchStatus('正在打开 osu!lazer…');
  try {
    const result = await trackerBridge.launchLazer();
    setLaunchStatus(result.status === 'cancelled' ? '' : result.message);
  } catch (error) {
    setLaunchStatus(errorMessage(error, '无法启动 osu!lazer，请检查游戏是否已安装。'));
  } finally {
    launching = false;
    for (const id of ['guide-launch','launch-lazer']) byId(id).disabled = false;
  }
}
byId('launch-lazer').addEventListener('click', launchGame);
byId('guide-launch').addEventListener('click', launchGame);

function canFollow() {
  return !trackingPaused && !document.hidden && !selection.playing;
}

function syncActivity(selectionChanged = false) {
  const active = currentView === 'rework' && canFollow();
  if (reworkActive && !active) reworkPanel.setActive(false);
  if (selectionChanged && !trackingPaused) reworkPanel.setSelection(selection);
  if (!reworkActive && active) reworkPanel.setActive(true);
  reworkActive = active;
  document.documentElement.classList.toggle('game-playing', Boolean(selection.playing));
  const playNote = byId('playback-note');
  playNote.hidden = !selection.playing || currentView === 'player';
  if (!playNote.hidden) {
    playNote.textContent = currentView === 'map' && followGame && displayedId && displayedId !== selection.beatmapId
      ? '游玩中，卡片保留上一张谱面。返回选歌后更新。' : '游玩中，自动分析暂停。返回选歌后更新。';
  }
  applyGameSelection();
  if (currentView === 'map' && canFollow()) mapResults.loadScores();
}

function receiveSelection(next) {
  trackingPaused = next.status === 'paused';
  if (!trackingPaused) selection = next;
  syncActivity(!trackingPaused);
  // Keep the previous game state across a manual reopen or a source handshake.
  // The shortcut can then bring the panel back even during the same song.
  if (trackingPaused || (next.status === 'waiting' && !next.playing)) return;
  const started = lastGamePlaying === false && next.playing === true;
  lastGamePlaying = next.playing === true;
  if (started && byId('about-auto-hide')?.checked) trackerBridge.hide();
}
document.addEventListener('visibilitychange', () => syncActivity());
trackerBridge.onSelection(next => {
  selectionRevision++;
  receiveSelection(next);
});
syncActivity();
trackerBridge.getSelection().then(initial => {
  if (!selectionRevision) receiveSelection(initial);
}).catch(() => {});
