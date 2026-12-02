'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createUpdateManager } = require('../update-manager.cjs');

const candidate = { status: 'available', version: '1.0.0', asset: { name: 'fixture.zip', size: 3 } };

async function setup(t, custom = {}) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'update-manager-test-'));
  t.after(() => fs.rm(temp, { force: true, recursive: true }));
  const calls = [], seen = [];
  const manager = createUpdateManager({
    temp, packaged: true,
    check: async () => candidate,
    async download(asset, dest, progress) {
      calls.push('download');
      await fs.writeFile(dest, 'new', { flag: 'wx' });
      progress(3, asset.size);
    },
    async prepare({ archive, version }) {
      assert.equal(await fs.readFile(archive, 'utf8'), 'new');
      calls.push('prepare');
      return { version };
    },
    async install(prepared) { assert.equal(prepared.version, candidate.version); calls.push('install'); },
    async cleanup() { calls.push('cleanup'); },
    restart() { calls.push('quit'); },
    notify(state) { seen.push(state); },
    ...custom,
  });
  t.after(() => manager.dispose());
  return { manager, seen, calls, temp };
}

test('one click verifies and stages one update, then transfers ownership before restarting', async t => {
  const { manager, seen, calls, temp } = await setup(t);
  assert.deepEqual(await manager.check(), { status: 'available', version: candidate.version, canInstall: true });
  const first = manager.download(true);
  assert.equal((await manager.download(true)).status, 'downloading');
  await first;
  await nextTurn();
  assert.deepEqual(calls, ['download', 'prepare', 'install', 'quit']);
  assert.deepEqual(await fs.readdir(temp), []);
  assert.equal(manager.hasLocalWork(), false);
  assert.ok(seen.some(s => s.status === 'downloading' && s.received === 3 && s.total === 3));
  assert.ok(!seen.some(s => Object.hasOwn(s, 'asset')));
});

test('download-only waits for restart, allows retry, and can discard a failed handoff', async t => {
  let attempts = 0;
  const { manager, calls } = await setup(t, {
    async install() { attempts++; throw Error('暂时无法启动安装程序。'); },
  });
  await manager.check();
  assert.equal((await manager.download(false)).status, 'ready');
  assert.equal(attempts, 0);
  assert.equal((await manager.install()).retry, 'install');
  assert.equal((await manager.install()).retry, 'install');
  assert.equal(attempts, 2);
  assert.deepEqual(calls, ['download', 'prepare']);
  assert.equal((await manager.check()).status, 'available');
  assert.deepEqual(calls, ['download', 'prepare', 'cleanup']);
  assert.equal(manager.hasLocalWork(), false);
});

test('cancel and quit during preparation keep the active version running', async t => {
  const entered = Promise.withResolvers(), downloaded = Promise.withResolvers();
  const { manager, temp, calls } = await setup(t, {
    async download(_asset, dest, _progress, signal) {
      await fs.writeFile(dest, 'partial');
      entered.resolve();
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  await manager.check();
  const canceled = manager.download(true);
  await entered.promise;
  assert.equal((await manager.cancel()).status, 'available');
  await canceled;
  assert.deepEqual(calls, []);
  assert.deepEqual(await fs.readdir(temp), []);

  const finish = Promise.withResolvers();
  const second = await setup(t, { async prepare() { downloaded.resolve(); await finish.promise; return {}; } });
  await second.manager.check();
  const operation = second.manager.download(true);
  await downloaded.promise;
  const done = second.manager.dispose();
  finish.resolve();
  await Promise.all([operation, done]);
  assert.deepEqual(second.calls, ['download', 'cleanup']);
});

test('a source checkout and a release without a verified asset offer only manual installation', async t => {
  for (const settings of [{ packaged: false }, { check: async () => ({ status: 'available', version: '2.0.0' }) }]) {
    const { manager, calls } = await setup(t, settings);
    assert.equal((await manager.check()).canInstall, false);
    assert.equal((await manager.download(true)).status, 'available');
    assert.equal((await manager.install()).status, 'available');
    assert.deepEqual(calls, []);
  }
});

test('a failed helper handoff that cleared staging must download again', async t => {
  const { manager, calls } = await setup(t, {
    async install() { throw Object.assign(Error('更新程序未能启动。'), { requiresDownload: true }); },
  });
  await manager.check();
  const failed = await manager.download(true);
  assert.equal(failed.retry, 'download');
  assert.equal(manager.hasLocalWork(), false);
  assert.equal((await manager.install()).retry, 'download');
  assert.equal((await manager.download(false)).status, 'ready');
  assert.deepEqual(calls, ['download', 'prepare', 'download', 'prepare']);
});
