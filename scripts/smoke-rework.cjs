'use strict';

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const sampleStars = {
  stars: 8.5893, starsHt: 7.06, starsDt: 10.09,
  sunnyStars: 7.69, sunnyHt: 6.14, sunnyDt: 10.09
};
const slow = { id: 8200001, set: 7200001, title: 'Late fixture', artist: 'Fixture', version: 'Late' };
const partial = { id: 8200002, set: 7200002, title: 'Partial fixture', artist: 'Fixture', version: 'Partial' };
const empty = { id: 8200003, set: 7200003, title: 'Missing stars', artist: 'Fixture', version: 'Unrated' };
const fileOnly = { id: 8200004, set: 7200004, title: 'File-only fixture', artist: 'Fixture', version: '4K' };
const zero = { id: 8200005, set: 7200005, title: 'Two notes', artist: 'Fixture', version: 'Beginner' };
let releaseCatalog;

function reworkFileFixture(url, maps) {
  const map = [zero, fileOnly, ...maps].find(item => url.pathname === '/osu/' + item.id);
  if (!map) return new Response('', { status: 404 });
  const keys = map.keyCount || 4;
  const notes = [];
  const add = (column, time, hold = 0) => {
    const x = Math.floor(512 * ((column % keys) + 0.5) / keys);
    notes.push([x, 192, time, hold ? 128 : 1, 0, hold ? `${time + hold}:0:0:0:0:` : '0:0:0:0:'].join(','));
  };
  for (let i = 0; i < 80; i++) add(i, 1000 + 120 * i);
  for (let i = 0; i < 80; i++) {
    add(i, 12_000 + 150 * i);
    add(i + 2, 12_000 + 150 * i);
  }
  for (let i = 0; i < 80; i++) add(i, 25_000 + 120 * i, i % 2 ? 0 : 300);
  if (map === zero) notes.splice(2);
  const chart = [
    'osu file format v14', '[General]', 'Mode: 3',
    '[Metadata]', 'Title:' + map.title, 'Artist:' + map.artist, 'Version:' + map.version,
    'Creator:Fixture Mapper', 'BeatmapID:' + map.id, 'BeatmapSetID:' + map.set,
    '[Difficulty]', 'CircleSize:' + keys, 'OverallDifficulty:7',
    '[TimingPoints]', '0,500,4,1,0,70,1,0', '[HitObjects]', ...notes
  ];
  return new Response(chart.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

function reworkFixture(url) {
  if (url.pathname !== '/api/snapshots/map-search-entry') return null;
  const id = Number(url.searchParams.get('beatmapId'));
  const map = [slow, partial, empty].find(item => item.id === id);
  if (!map) return null;
  const entry = {
    beatmapId: map.id, beatmapsetId: map.set, title: map.title, artist: map.artist, version: map.version,
    keyCount: 4, ...(map === slow ? sampleStars : map === partial ? { stars: 6.11 } : {})
  };
  if (map === slow) {
    return new Promise(resolve => { releaseCatalog = () => resolve(Response.json({ entry })); });
  }
  return Response.json({ entry });
}

async function exerciseRework({ feed, js, until, visible, click, capture, win, live, example, second }) {
  const status = value => `document.querySelector('#rework-status').dataset.state === '${value}'`;
  const content = id => `document.getElementById('${id}').textContent.trim()`;
  const set = (id, value, event = 'change') => js(`{
    const control = document.getElementById(${JSON.stringify(id)});
    control.value = ${JSON.stringify(String(value))};
    control.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
  }`);
  const preset = rate => `#rework-rates button[data-rate="${rate}"]`;
  const read = id => js(content(id));
  const numeric = id => `parseFloat(${content(id)})`;
  const closeTo = (id, number) => `Math.abs(${numeric(id)} - ${number}) <= 0.011`;
  const compare = (official, rework) => until(
    status('ready') + ` && ${content('rework-official')} === '${official} ★' && ${content('rework-stars')} === '${rework}'`,
    'published stars ' + official + ' and ' + rework
  );
  const current = (map, state = 'ready') => until(
    status(state) + ` && ${content('rework-title')}.includes(${JSON.stringify(map.title)}) && ${content('rework-id')} === '#${map.id}'`,
    'Rework ' + state + ' for map ' + map.id
  );
  const patternRows = "Array.from(document.querySelectorAll('#rework-clusters > li'), row => row.innerText.trim())";
  async function checkPattern() {
    await until(`${patternRows}.length > 0`, 'pattern groups from the chart');
    const rows = await js(patternRows);
    assert.ok(rows.length <= 5, 'Show the five strongest pattern groups');
    assert.ok(rows.some(row => /[A-Za-z]/.test(row)), 'Show a detected pattern name');
    assert.ok(rows.some(row => /\(\d+(?:\.\d+)?%\)/.test(row)), 'Show a detected subtype share');
    assert.doesNotMatch(rows.join(' '), /sunny/i);
    assert.equal(await js("document.querySelectorAll('#rework-clusters [aria-label=\"相对强度 100.0%\"]').length > 0"), true);
    return rows;
  }
  async function checkLocal(od, message, extra = 'true') {
    await until(status('partial') + ` && ${numeric('rework-stars')} > 0 && ${closeTo('rework-effective-od', od)} && (${extra})`, message);
    assert.equal(await read('rework-official'), '—');
    assert.equal(await read('rework-delta'), '—');
    assert.match(await read('rework-source'), /按谱面文件计算/);
    return Number(await read('rework-stars'));
  }

  // The game currently points at the second map. Pin a different map in the
  // ordinary lookup tab and confirm Rework retains its own live selection.
  await click('map-manual');
  await js("document.querySelector('#map-query').value='5280625'; document.querySelector('#map-lookup').requestSubmit()");
  await until(visible('map-card') + " && document.querySelector('#map-id').textContent === '#5280625'", 'pinned lookup');
  await click('tab-rework');
  await current(second);
  feed.select(example);
  await current(example);

  let expected = sampleStars;
  if (live) {
    const url = 'https://api.mania-tracker.com/api/snapshots/map-search-entry?beatmapId=' + example.id;
    const response = await require('electron').net.fetch(url, { signal: AbortSignal.timeout(12_000) });
    assert.equal(response.status, 200);
    expected = (await response.json()).entry;
  }
  for (const [rate, officialKey, reworkKey] of [[0.75, 'starsHt', 'sunnyHt'], [1.5, 'starsDt', 'sunnyDt'], [1, 'stars', 'sunnyStars']]) {
    const selector = preset(rate);
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const official = expected[officialKey].toFixed(2), rework = expected[reworkKey].toFixed(2);
    await compare(official, rework);
    assert.equal(await js(visible('rework-card')), true);
    const delta = Number((expected[reworkKey] - expected[officialKey]).toFixed(2));
    assert.equal(await read('rework-delta'), (delta > 0 ? '+' : '') + delta.toFixed(2) + ' ★');
    assert.equal(await js(`document.querySelector(${JSON.stringify(selector)}).getAttribute('aria-pressed')`), 'true');
  }
  assert.equal(await read('tab-rework'), 'Rework');
  if (!live) assert.equal(await js("getComputedStyle(document.querySelector('#rework-stars')).color"), 'rgb(216, 170, 255)');
  assert.match(await js("document.querySelector('#rework-panel').innerText"), /Rework 星级/);
  assert.doesNotMatch(await js("document.querySelector('#rework-panel').innerText"), /sunny/i);
  assert.equal(await read('rework-keys'), '4K');
  assert.equal(await read('rework-artist'), example.artist);
  const creator = live ? 'AelSan' : 'Fixture Mapper';
  assert.equal(await read('rework-version'), `${example.version} // ${creator}`);
  assert.match(await read('rework-mode'), /Mix|RC|LN|混合/);
  assert.match(await read('rework-dan'), /13\+\+/);
  assert.match(await read('rework-dan'), /gamma/i);
  assert.equal(await js("document.querySelector('#rework-dan').children.length"), 2);
  const defaultPatterns = await checkPattern();
  const defaultLn = parseFloat(await read('rework-ln'));
  const baseOd = Number(await read('rework-effective-od'));
  assert.ok(defaultLn > 0 && defaultLn < 100);
  assert.ok(Number.isFinite(baseOd));
  if (!live) assert.equal(baseOd, 7);
  const [width, height] = win.getContentSize();
  win.setContentSize(330, height);
  await until('innerWidth === 330', 'compact Rework');
  assert.equal(await js("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1"), true);
  win.setContentSize(width, height);
  await until(`innerWidth === ${width}`, 'restore Rework width');
  if (capture) {
    await until("document.querySelector('#rework-cover').naturalWidth > 1 && !document.querySelector('#rework-cover').hidden", 'Rework cover image');
    await js('document.activeElement.blur()');
    const overflow = await js("document.querySelector('main').scrollHeight - document.querySelector('main').clientHeight");
    if (overflow > 0) {
      win.setContentSize(width, height + overflow);
      await until(`innerHeight === ${height + overflow}`, 'fit the complete Rework card for capture');
    }
    await capture('rework');
    if (overflow > 0) {
      win.setContentSize(width, height);
      await until(`innerHeight === ${height}`, 'restore overlay height');
    }
  }

  await set('rework-rate', 1.25, 'input');
  const customRate = await checkLocal(baseOd, 'calculate at 1.25×', `${content('rework-mods')}.includes('1.25')`);
  assert.equal(await js("document.querySelectorAll('#rework-rates [aria-pressed=true]').length"), 0);
  await set('rework-od-mode', 'HR');
  const hrStars = await checkLocal(6.462 + 0.715 * baseOd, 'HR changes the effective OD', `${content('rework-mods')}.includes('HR')`);
  await set('rework-od-mode', 'EZ');
  const ezStars = await checkLocal(-20.761 + 2.566 * baseOd, 'EZ changes the effective OD', `${content('rework-mods')}.includes('EZ')`);
  await set('rework-od-mode', 'custom');
  await set('rework-od', 8.5, 'input');
  const manualStars = await checkLocal(8.5, 'numeric OD replaces HR and EZ');
  assert.ok(hrStars > manualStars && manualStars > customRate && customRate > ezStars, 'Tighter OD raises the local estimate');
  assert.doesNotMatch(await read('rework-mods'), /HR|EZ/);

  await set('rework-conversion', 'HO');
  const hoStars = await checkLocal(8.5, 'HO removes holds', `${numeric('rework-ln')} === 0 && ${content('rework-mods')}.includes('HO')`);
  const hoPatterns = await checkPattern();
  assert.equal(await read('rework-pattern-title'), '原谱键型');
  await set('rework-conversion', 'IN');
  const inStars = await checkLocal(8.5, 'IN inverts notes into holds', `${numeric('rework-ln')} > 90 && ${content('rework-mods')}.includes('IN')`);
  assert.deepEqual(await checkPattern(), hoPatterns, 'Pattern groups describe the original chart at the selected rate');
  if (!live) assert.deepEqual([customRate, hrStars, ezStars, manualStars, hoStars, inStars], [4.20, 4.61, 3.90, 4.32, 3.82, 5.46]);
  await click('rework-reset');
  await compare(expected.stars.toFixed(2), expected.sunnyStars.toFixed(2));
  assert.equal(parseFloat(await read('rework-ln')), defaultLn);
  assert.deepEqual(await checkPattern(), defaultPatterns);
  assert.match(await read('rework-source'), /Mania Tracker/);

  await set('rework-rate', 1.25, 'input');
  await click('tab-map');
  assert.equal(await read('map-id'), '#5280625', 'Ordinary tab kept its manual map');
  await click('tab-rework');
  await checkLocal(baseOd, 'custom settings survive a tab switch', `${content('rework-mods')}.includes('1.25')`);
  await js(`document.querySelector(${JSON.stringify(preset(1))}).click()`);
  await compare(expected.stars.toFixed(2), expected.sunnyStars.toFixed(2));

  feed.select(second);
  await current(second);
  assert.equal(await js(`document.querySelector(${JSON.stringify(preset(1))}).getAttribute('aria-pressed')`), 'true');
  assert.equal(await read('rework-keys'), '6K');
  await checkPattern();
  feed.play(true);
  await until(visible('playback-note'), 'Rework pauses on entry to gameplay');
  assert.equal(await js(visible('rework-card')), true, 'keep completed Rework visible');
  feed.select(example);
  await delay(350);
  assert.equal(await js(visible('rework-card')), false, 'wait to analyze the next difficulty until song select');
  feed.play(false);
  await current(example);
  feed.select(null);
  await until(status('no-map') + ' && !' + visible('rework-card'), 'no online selection clears previous ratings');

  if (!live) {
    feed.select(slow);
    for (let i = 0; !releaseCatalog && i < 100; i++) await delay(50);
    assert.equal(typeof releaseCatalog, 'function', 'The slow lookup started');
    feed.select(partial);
    await current(partial, 'partial');
    releaseCatalog();
    // Include the network/IPC turn in which the stale response reaches the renderer.
    await delay(200);
    assert.equal(await js(status('partial')), true);
    assert.equal(await read('rework-id'), '#' + partial.id);
    assert.equal(await read('rework-title'), partial.title);
    assert.equal(await read('rework-official'), '6.11 ★');
    assert.equal(await read('rework-stars'), '—');
    assert.equal(await js("document.querySelector('#rework-stars').dataset.tier"), 'unknown');
    assert.equal(await read('rework-delta'), '—');
    feed.select(empty);
    await until(status('empty'), 'a map without either star value');
    feed.select(zero);
    await current(zero, 'partial');
    assert.equal(await read('rework-stars'), '0.00');
    assert.equal(await js("getComputedStyle(document.querySelector('#rework-stars')).color"), 'rgb(145, 215, 255)');
    feed.select(fileOnly);
    await current(fileOnly, 'partial');
    await checkLocal(7, 'real worker calculates a chart absent from the API');
    await checkPattern();
  }
  feed.select(second);
  await current(second);
  await click('tab-map');
  assert.equal(await js("document.querySelector('#map-id').textContent"), '#5280625', 'Ordinary tab kept its manual map');
  await click('map-follow');
  await until(visible('map-card') + ` && document.querySelector('#map-id').textContent === '#${second.id}'`, 'normal follow restored');
}

async function exerciseAbout({ js, until, click, win, updates, waitFor }) {
  await click('about-open');
  await until("document.querySelector('#about-dialog').open", 'About dialog opens');
  const copy = await js("document.querySelector('#about-dialog').innerText");
  assert.match(copy, /MIT/);
  assert.match(copy, /Rework/);
  assert.match(copy, /NoneBot/);
  assert.doesNotMatch(copy, /sunny/i);
  assert.match(copy, /独立/);
  assert.match(copy, /第三方|无隶属关系/);
  assert.match(await js("document.querySelector('#about-project').textContent + (document.querySelector('#about-project').href || '')"), /https:\/\/github\.com\/linglin520\/mania-tracker-overlay/);
  const { version } = require('../package.json');
  assert.ok((await js("document.querySelector('#about-version').textContent")).includes(version));
  if (updates) {
    const about = name => `document.querySelector('#about-${name}')`;
    const status = "document.querySelector('#about-update-status').textContent";
    const checkButton = about('check-update');
    const downloadButton = about('download-update');
    const cancelButton = about('cancel-update');
    const installButton = about('install-update');
    const manualButton = about('open-release');
    const autoInstall = about('auto-install');
    const progress = about('update-progress');
    const transfer = about('update-transfer');
    const disabled = button => `${button}.getAttribute('aria-disabled') === 'true'`;
    const release = (tag, assets = []) => Response.json({ tag_name: tag, draft: false, prerelease: false, assets });
    const check = async response => {
      const index = updates.requests.length;
      await click('about-check-update');
      await until(`${disabled(checkButton)} && ${status}.includes('正在检查') && ${downloadButton}.hidden`, 'update check pending');
      await click('about-check-update');
      const resolve = await waitFor(() => updates.requests[index], 'request to GitHub');
      resolve(response);
      await until(`!(${disabled(checkButton)})`, 'update check completes');
      assert.equal(updates.requests.length, index + 1, 'Only one update check runs at a time');
    };
    assert.equal(updates.requests.length, 0, 'Updates are only checked on demand');
    assert.equal(await js(`${downloadButton}.hidden`), true);
    await check(Response.error());
    assert.match(await js(status), /检查网络后重试/);
    assert.equal(await js(`${checkButton}.textContent`), '重试检查');
    assert.equal(await js(`${downloadButton}.hidden`), true);
    await check(release('v' + version));
    assert.match(await js(status), /无需更新/);
    assert.equal(await js(`${downloadButton}.hidden`), true);
    const nextVersion = `${BigInt(version.split('.')[0]) + 1n}.0.0`;
    await check(release('v' + nextVersion));
    assert.equal(await js(status), `发现新版本 ${nextVersion}。请在 GitHub 手动下载。`);
    assert.equal(await js(`${downloadButton}.hidden && !${manualButton}.hidden`), true);
    assert.deepEqual(updates.opened, []);
    await click('about-open-release');
    await until(`${status}.includes('无法打开默认浏览器')`, 'browser launch failure');
    await click('about-open-release');
    await until(`${status}.includes('已在默认浏览器中打开')`, 'opens download in default browser');
    const releases = 'https://github.com/linglin520/mania-tracker-overlay/releases';
    const downloadPage = releases + '/latest';
    assert.deepEqual(updates.opened, [downloadPage, downloadPage]);

    const assets = {
      'win32/x64': 'Mania-Tracker-Overlay-Windows-x64.zip',
      'linux/x64': 'Mania-Tracker-Overlay-Linux-x64.tar.gz',
      'darwin/x64': 'Mania-Tracker-Overlay-macOS-x64.zip',
      'darwin/arm64': 'Mania-Tracker-Overlay-macOS-arm64.zip',
    };
    const name = assets[process.platform + '/' + process.arch];
    if (name) {
      const size = 1000;
      const asset = {
        name, state: 'uploaded', size, digest: 'sha256:' + 'a'.repeat(64),
        browser_download_url: releases + '/download/v' + nextVersion + '/' + name,
      };
      await check(release('v' + nextVersion, [asset]));
      assert.equal(await js(status), `发现新版本 ${nextVersion}。`);
      assert.equal(await js(`!${downloadButton}.hidden && ${manualButton}.hidden`), true);
      assert.equal(await js(`${autoInstall}.checked && ${downloadButton}.textContent === '下载并安装'`), true);
      assert.match(await js(`${about('auto-install-option')}.innerText`), /下载完成后自动重启浮窗/);
      await click('about-auto-install');
      assert.equal(await js(`!${autoInstall}.checked && ${downloadButton}.textContent === '仅下载'`), true);

      const startDownload = async () => {
        const index = updates.downloads.length;
        await click('about-download-update');
        const download = await waitFor(() => updates.downloads[index], 'download release asset');
        assert.equal(download.asset.url, asset.browser_download_url);
        await until(`!${transfer}.hidden && !${cancelButton}.hidden`, 'download controls shown');
        return download;
      };
      const canceled = await startDownload();
      canceled.progress(300, size);
      await until(`${progress}.value === 30 && ${about('update-amount')}.textContent === '30%'`, 'shows streamed download progress');
      await click('about-close');
      await click('about-open');
      assert.equal(await js(`!${transfer}.hidden && ${progress}.value === 30`), true);
      await click('about-cancel-update');
      await until(`${transfer}.hidden && !${downloadButton}.hidden && !(${disabled(downloadButton)})`, 'returns to the update after cancellation');
      assert.equal(canceled.signal.aborted, true);
      assert.equal(updates.preparations.length, 0);

      const failed = await startDownload();
      failed.reject(new Error('模拟下载失败。'));
      await until(`${downloadButton}.textContent === '重试下载' && !(${disabled(downloadButton)}) && !${manualButton}.hidden`, 'download failure can be retried');

      const downloaded = await startDownload();
      downloaded.progress(size, size);
      downloaded.resolve();
      const preparation = await waitFor(() => updates.preparations[0], 'prepare downloaded release');
      assert.equal(preparation.options.version, nextVersion);
      await until(`${status}.includes('正在准备') && ${cancelButton}.hidden`, 'shows the update being prepared');
      const prepared = { fixture: 'prepared release' };
      preparation.resolve(prepared);
      await until(`${status}.includes('已准备好') && !${installButton}.hidden && ${installButton}.textContent === '重启并更新'`, 'shows ready update with restart action');

      for (let index = 0; index < 2; index++) {
        await click('about-install-update');
        const installation = await waitFor(() => updates.installs[index], 'install the prepared update');
        assert.equal(installation.prepared, prepared);
        await until(`${disabled(installButton)} && ${status}.includes('正在重启')`, 'shows update installation in progress');
        installation.reject(new Error('模拟安装失败。'));
        await until(`${installButton}.textContent === '重试安装' && !(${disabled(installButton)}) && !${manualButton}.hidden`, 'installation starts again from the prepared update');
      }
      assert.equal(updates.downloads.length, 3);
      assert.equal(updates.preparations.length, 1);

      await check(release('v' + nextVersion, [asset]));
      assert.deepEqual(updates.cleaned, [prepared], 'Checking again discards the previous prepared update');
      await click('about-auto-install');
      assert.equal(await js(`${autoInstall}.checked && ${downloadButton}.textContent === '下载并安装'`), true);
      const automatic = await startDownload();
      await click('about-close');
      automatic.resolve();
      const autoPreparation = await waitFor(() => updates.preparations[1], 'prepare the automatic update');
      const autoPrepared = { fixture: 'automatic update' };
      autoPreparation.resolve(autoPrepared);
      const autoInstallation = await waitFor(() => updates.installs[2], 'automatic update starts while About is closed');
      assert.equal(autoInstallation.prepared, autoPrepared);
      await click('about-open');
      await until(`${status}.includes('正在重启浮窗')`, 'reopening About shows automatic installation');
      autoInstallation.reject(new Error('模拟自动安装失败。'));
      await until(`${installButton}.textContent === '重试安装' && !(${disabled(installButton)})`, 'failed automatic installation can also be retried');
      assert.deepEqual(updates.opened, [downloadPage, downloadPage], 'Automatic updates stay in the application');
    }
  }
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await until("!document.querySelector('#about-dialog').open && document.activeElement.id === 'about-open'", 'Esc closes About and restores focus');
  assert.ok(win.isVisible() && !win.isMinimized(), 'Esc in About leaves the overlay open');
}

module.exports = { sampleStars, reworkFixture, reworkFileFixture, exerciseRework, exerciseAbout };
