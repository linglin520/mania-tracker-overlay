'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkForUpdates, latestReleasePage } = require('../updates.cjs');

const release = (tag_name, extra) => Response.json({ tag_name, draft: false, prerelease: false, ...extra });

test('checks the fixed GitHub API without credentials or redirects, trusting only the version tag', async () => {
  const result = await checkForUpdates('0.2.9', async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/linglin520/mania-tracker-overlay/releases/latest');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    return release('v0.2.10', { html_url: 'https://example.invalid/' });
  });
  assert.deepEqual(result, { status: 'available', version: '0.2.10' });
  assert.equal(latestReleasePage, 'https://github.com/linglin520/mania-tracker-overlay/releases/latest');
});

test('compares semantic versions and prefers a stable version to the same prerelease', async () => {
  const cases = [
    ['0.99.99', 'v1.0.0', 'available'],
    ['1.9.0', 'v1.10.0', 'available'],
    ['v1.2.3+local', 'v1.2.3+release', 'current'],
    ['1.2.3-rc.2', '1.2.3', 'available'],
    ['1.2.4-beta', '1.2.3', 'current'],
    ['1.2.4', '1.2.3', 'current'],
    ['0.0.9007199254740992', 'v0.0.9007199254740993', 'available'],
  ];
  for (const [installed, tag, expected] of cases) {
    assert.equal((await checkForUpdates(installed, async () => release(tag))).status, expected, `${installed} → ${tag}`);
  }
});

test('rejects malformed, draft and prerelease results and reports an unpublished release', async () => {
  for (const response of [
    release('latest'), release('1.02.3'), release('1.2.3\n'), release('1.2.3-beta'),
    release('1.2.3', { draft: true }), release('1.2.3', { prerelease: true }),
    Response.json({ tag_name: '1.2.3' }), new Response('<html>'),
    new Response(null, { status: 403 }), new Response(null, { status: 503 }),
  ]) {
    assert.deepEqual(await checkForUpdates('1.0.0', async () => response), { status: 'error' });
  }
  const unavailable = await checkForUpdates('1.0.0', async () => new Response(null, { status: 404 }));
  assert.deepEqual(unavailable, { status: 'unpublished' });
});

test('reports transport errors and request or response timeouts', async t => {
  const offline = await checkForUpdates('1.0.0', async () => { throw new TypeError('Network failed'); });
  assert.deepEqual(offline, { status: 'offline' });

  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  const delayed = await checkForUpdates('1.0.0', async (_url, { signal }) => signal.throwIfAborted());
  assert.deepEqual(delayed, { status: 'timeout' });
  const slowBody = await checkForUpdates('1.0.0', async (_url, { signal }) => ({
    ok: true,
    json: async () => signal.throwIfAborted(),
  }));
  assert.deepEqual(slowBody, { status: 'timeout' });
});
