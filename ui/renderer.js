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
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const guideKey = 'maniaTracker.guideCompleted.v1';
const isMac = trackerBridge.platform === 'darwin';
if (isMac) {
  for (const key of document.querySelectorAll('[data-control]')) key.textContent = 'Control';
  for (const key of document.querySelectorAll('[data-option]')) key.textContent = 'Option';
}
const gameName = isMac ? 'macOS 版 osu!lazer' : (trackerBridge.platform === 'win32' ? 'Windows 版 osu!stable 或 lazer' : 'osu!');
const steps = [
  ['在选歌时呼出面板', '在 ' + gameName + ' 中，先选无边框或窗口化显示。用下面的快捷键呼出或收起面板，按 Esc 也能收起。拖动标题栏可调整位置。'],
  ['查自己的玩家资料', '在上方输入 osu! 用户名或数字 ID，按 Enter 查询。例如 linknm 的 ID 是 35411168。下次启动会打开上次查到的玩家。'],
  ['看懂各键数的表现', '总览显示 PP、准确率和排名。往下看 4K、7K 各自的排名。在「键型能力」点选已收录的键数，可以对照技能评级和 RC / LN 段位。'],
  ['查看数据更新', '面板读取 Mania Tracker 的公开统计。底部标有数据更新时间，同一查询在一分钟内使用缓存。稍后再查即可读取站点的新数据，也可以点「网站资料」打开玩家原页。']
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
let guideReturnFocus = input;

function enterMotion(node) {
  if (!reducedMotion.matches) {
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

async function search(query) {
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
    data = await trackerBridge.lookup(query);
    if (current !== requestNumber) return;
    notice.classList.remove('loading');
    showProfile(data);
    document.querySelector('main').scrollTop = 0;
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
    search(query);
  }
  else input.focus();
});
byId('open-profile').addEventListener('click', () => {
  if (playerId) trackerBridge.openProfile(playerId);
});
byId('hide').addEventListener('click', () => trackerBridge.hide());
byId('quit').addEventListener('click', () => trackerBridge.quit());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault();
    trackerBridge.hide();
  }
});
function focusSearch() {
  input.focus();
  input.select();
}
trackerBridge.onShow(() => {
  if (guide.hidden) focusSearch();
  else if (document.activeElement === document.body) guideTitle.focus();
});
let guideCompleted = false;
try { guideCompleted = localStorage.getItem(guideKey) === '1'; } catch { /* Show the guide if preferences cannot be read. */ }
if (guideCompleted) focusSearch();
else openGuide(input);
trackerBridge.getLast().then((last) => {
  if (last && !requestNumber && !input.value) {
    input.value = last;
    if (guide.hidden) {
      search(last);
      input.select();
    }
  }
}).catch(() => {});
