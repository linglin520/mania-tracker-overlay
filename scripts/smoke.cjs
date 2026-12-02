// Run the production main process, preload, and UI with an isolated user profile.
// Add --live to check the real API. The default run serves deterministic fixtures.
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mock } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { startFeed, mapResponse, exerciseMaps, example, second } = require('./smoke-beatmap.cjs');
const { exercisePersonal } = require('./smoke-map-extras.cjs');
const { reworkFileFixture, exerciseRework, exerciseAbout } = require('./smoke-rework.cjs');

if (!process.versions.electron) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mania-overlay-smoke-'));
  try {
    const flags = [];
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      flags.push('--ozone-platform=headless', '--disable-gpu', '--disable-dev-shm-usage');
    }
    if (process.env.SMOKE_NO_SANDBOX === '1') flags.push('--no-sandbox');
    flags.push('--force-prefers-reduced-motion', '--user-data-dir=' + data);
    const child = spawnSync(process.env.ELECTRON_BINARY || require('electron'), [
      ...flags, __filename, ...process.argv.slice(2)
    ], { stdio: 'inherit', timeout: process.argv.includes('--live') ? 150_000 : 90_000, env: { ...process.env, SMOKE_PROFILE: data } });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
} else {
  run();
}

function fixture(request) {
  const url = new URL(request.url);
  if (url.origin === 'https://osu.ppy.sh' && /^\/osu\/\d+$/.test(url.pathname)) {
    return reworkFileFixture(url, [example, { ...second, keyCount: 6 }]);
  }
  if (url.origin === 'https://assets.ppy.sh') {
    const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
    return new Response(pixel, { headers: { 'Content-Type': 'image/gif' } });
  }
  assert.equal(url.origin, 'https://api.mania-tracker.com');
  const map = mapResponse(url);
  if (map) return map;
  if (url.pathname === '/api/profiles/linknm/snapshot') {
    return Response.json({
      user: { id: 35411168, username: 'linknm', country_code: 'US', statistics: {
        pp: 4321.12, hit_accuracy: 98.75, global_rank: 876, country_rank: 16,
        variants: [{ mode: 'mania', variant: '4k', pp: 3100, global_rank: 42, country_rank: 5 }]
      } }
    });
  }
  if (url.pathname === '/api/profiles/35411168/skills') {
    return Response.json({ status: 'ready', modes: [
      { keyCount: 4, ratings: { Jumpstream: 13.5 }, dan: { rc: { label: 'Alpha' } } },
      { keyCount: 7, ratings: { Technical: 8.75 } }
    ] });
  }
  return Response.json({}, { status: 404 });
}

async function waitFor(check, message, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(60);
  } while (Date.now() < deadline);
  throw new Error('Timed out: ' + message);
}

async function run() {
  const { app, BrowserWindow, globalShortcut, session, shell } = require('electron');
  const live = process.argv.includes('--live');
  const updates = live ? null : { requests: [], opened: [], downloads: [], preparations: [], installs: [], cleaned: [] };
  let feed;
  try {
    feed = await startFeed();
    app.setPath('userData', process.env.SMOKE_PROFILE);
    mock.method(require('../lazer-selection.cjs'), 'startLazerSelection', feed.start);
    if (process.platform === 'win32') mock.method(require('../stable-selection.cjs'), 'startStableSelection', () => () => {});
    if (updates) {
      mock.getter(app, 'isPackaged', () => true);
      mock.method(require('../updates.cjs'), 'downloadUpdate', async (asset, _destination, _transport, progress, signal) => {
        const { promise, resolve, reject } = Promise.withResolvers();
        signal.throwIfAborted();
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        updates.downloads.push({ asset, progress, signal, resolve, reject });
        try { return await promise; }
        finally { signal.removeEventListener('abort', abort); }
      });
      const installer = require('../update-install/index.cjs');
      mock.method(installer, 'prepareInstall', options => {
        const { promise, resolve } = Promise.withResolvers();
        updates.preparations.push({ options, resolve });
        return promise;
      });
      mock.method(installer, 'beginInstall', prepared => {
        const { promise, reject } = Promise.withResolvers();
        updates.installs.push({ prepared, reject });
        return promise;
      });
      mock.method(installer, 'cleanupInstall', async prepared => { updates.cleaned.push(prepared); });
      mock.method(shell, 'openExternal', async url => {
        updates.opened.push(url);
        if (updates.opened.length === 1) throw new Error('Browser unavailable');
      });
      app.whenReady().then(() => session.defaultSession.protocol.handle('https', request => {
        if (request.url !== 'https://api.github.com/repos/linglin520/mania-tracker-overlay/releases/latest') return fixture(request);
        const { promise, resolve } = Promise.withResolvers();
        updates.requests.push(resolve);
        return promise;
      }));
    }
    require('../main.cjs');
    await app.whenReady();
    const win = await waitFor(() => BrowserWindow.getAllWindows()[0], 'create window');
    const js = code => win.webContents.executeJavaScript(code);
    const until = (code, message, timeout) => waitFor(() => js(code), message, timeout);
    const click = id => js(`document.getElementById(${JSON.stringify(id)}).click()`);
    const visible = id => `Boolean(document.getElementById(${JSON.stringify(id)})?.getClientRects().length)`;
    const capture = live && process.env.SMOKE_SCREENSHOT_DIR && (async name => {
      await delay(300);
      const image = await win.webContents.capturePage();
      assert.ok(image.getSize().width >= 330, 'Screenshots need a graphical display');
      fs.writeFileSync(path.join(process.env.SMOKE_SCREENSHOT_DIR, name + '.png'), image.toPNG());
    });
    const errors = [];
    win.webContents.on('console-message', event => {
      if (event.level === 'error') {
        errors.push(event.message);
        console.error(event.message);
      }
    });

    await until(visible('guide'), 'first-run guide');
    if (capture) await capture('guide');
    assert.equal(await js("typeof window.require"), 'undefined');
    assert.equal(await js("typeof window.tracker.lookup"), 'function');
    if (process.platform === 'darwin') {
      for (const selector of ['#guide-keys kbd', 'footer kbd']) {
        assert.deepEqual(
          await js(`Array.from(document.querySelectorAll('${selector}'), key => key.textContent)`),
          ['Control', 'Option', 'M']
        );
      }
    }
    assert.equal(await js("matchMedia('(prefers-reduced-motion: reduce)').matches"), true);
    const first = await js("document.querySelector('#guide-title').textContent");
    await js("document.querySelector('#guide-title').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
    assert.notEqual(await js("document.querySelector('#guide-title').textContent"), first);
    assert.equal(await js("document.querySelector('#guide-page').getAnimations().length"), 0, 'The guide skips transitions when reduced motion is enabled');
    await click('guide-back');
    assert.equal(await js("document.querySelector('#guide-title').textContent"), first);
    for (let i = 0; i < 4; i++) await click('guide-next');
    await until('!' + visible('guide'), 'guide completion');
    await click('help');
    await until(visible('guide'), 'reopen guide');
    await click('guide-skip');
    const loaded = once(win.webContents, 'did-finish-load');
    win.webContents.reload();
    await loaded;
    await until(visible('help') + ' && !' + visible('guide') + " && typeof window.tracker === 'object'", 'guide dismissed after reload');
    async function hideAndRestore(hide, whileHidden) {
      await hide();
      await waitFor(() => !feed.listening, 'the hidden panel disconnects from the game');
      if (process.platform === 'darwin') await waitFor(() => app.isHidden(), 'macOS hides the overlay');
      if (process.platform === 'win32') await waitFor(() => win.isMinimized(), 'Windows minimizes the overlay');
      whileHidden();
      app.emit('second-instance');
      await waitFor(() => feed.listening, 'the restored panel reconnects to the game');
    }
    await exerciseMaps({ feed, js, until, visible, click, capture, win, live, hideAndRestore });
    await exerciseRework({ feed, js, until, visible, click, capture, win, live, example, second });
    await exerciseAbout({ js, until, click, win, updates, waitFor });
    if (!live) {
      await click('about-open');
      assert.equal(await js("document.querySelector('#about-auto-hide').checked"), false);
      await click('about-auto-hide');
      await click('about-close');
      await hideAndRestore(() => feed.play(true), () => {});
      await until(visible('playback-note'), 'manual reopen while still playing');
      assert.ok(feed.listening, 'an explicit reopen stays open until the next song starts');
      feed.play(false);
      await until('!' + visible('playback-note'), 'return to song select');
      await hideAndRestore(() => feed.play(true), () => feed.play(false));
      await until('!' + visible('playback-note'), 'catch up after a hidden play');
      await click('about-open');
      await click('about-auto-hide');
      await click('about-close');
    }
    await click('help');
    await click('guide-example');

    await until(visible('profile') + " && document.querySelector('#username').textContent === 'linknm'", 'example profile');
    await until("document.querySelectorAll('#ratings dd').length > 0", 'skill ratings');
    assert.match(await js("document.querySelector('#pp').textContent"), /\d/);
    assert.match(await js("document.querySelector('#accuracy').textContent"), /%/);
    assert.equal(await js("document.querySelectorAll('#variants tr').length"), 2);
    assert.equal(await js("window.tracker.getLast()"), 'linknm');
    if (capture) await capture('player-panel');
    const modeCount = await js("document.querySelectorAll('#modes button').length");
    if (!live) {
      assert.equal(modeCount, 2);
      assert.equal(await js("document.querySelector('#accuracy').textContent"), '98.75%');
      assert.equal(await js("document.querySelector('#variants tr:last-child td').textContent"), '—');
    }
    if (modeCount > 1) {
      await js("document.querySelectorAll('#modes button')[1].click()");
      assert.equal(await js("document.querySelectorAll('#modes button')[1].getAttribute('aria-pressed')"), 'true');
      if (!live) assert.equal(await js("document.querySelector('#ratings dt').textContent"), 'Technical');
    }
    if (process.env.SMOKE_SCREENSHOT) {
      await delay(250);
      const capture = await win.webContents.capturePage();
      fs.writeFileSync(process.env.SMOKE_SCREENSHOT, capture.toPNG());
    }

    await exercisePersonal({ feed, js, until, visible, click, live }, example);
    if (!live) {
      await js("document.querySelector('#query').value='missing-user'; document.querySelector('#lookup').requestSubmit()");
      await until("document.querySelector('#notice').classList.contains('error') && document.querySelector('#notice').textContent.includes('未找到')", '404 message');
      assert.equal(await js(visible('profile')), false);
    }
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const isMac = process.platform === 'darwin';
      const shortcut = isMac ? 'Control+Option+M' : 'Control+Alt+M';
      assert.equal(win.isAlwaysOnTop(), true, 'The player panel is topmost');
      assert.equal(globalShortcut.isRegistered(shortcut), true, 'The OS registered the toggle shortcut');
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      if (isMac) {
        await waitFor(() => app.isHidden(), 'Esc hides the Mac application');
        app.emit('activate', {}, false);
        await waitFor(() => !app.isHidden() && win.isVisible(), 'Dock activation restores the panel');
      } else {
        await waitFor(() => win.isMinimized(), 'Esc minimizes the panel');
      }
    }
    assert.deepEqual(errors, []);
    await feed.disconnect();
    console.log('PASS: guide, profile, skills, map selection, scores, similar charts, Rework, About, manual lookup and reconnect (simulated native lazer messages; ' + (live ? 'live Mania Tracker' : 'fixture API + 404') + ')');
    app.quit();
  } catch (error) {
    console.error(error);
    await feed?.disconnect();
    for (const win of BrowserWindow.getAllWindows()) {
      console.error(win.webContents.getURL(), await win.webContents.executeJavaScript(
        `({title:document.title, guide:document.querySelector('#guide')?.hidden, bridge:typeof window.tracker, notice:document.querySelector('#notice')?.textContent, selection:document.querySelector('#selection-status')?.textContent, mapNotice:document.querySelector('#map-notice')?.textContent, mapTitle:document.querySelector('#map-title')?.textContent, mapRating:document.querySelector('#map-rating')?.textContent, ratings:document.querySelector('#map-ratings')?.textContent,
          rework: document.querySelector('#rework-status')?.dataset.state,
          reworkPanel: document.querySelector('#rework-panel')?.innerText})`
      ).catch(() => 'Window unavailable'));
    }
    app.exit(1);
  }
}
