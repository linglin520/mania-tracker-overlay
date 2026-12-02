'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { checkForUpdates, downloadUpdate, latestReleasePage } = require('../updates.cjs');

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

const repo = 'https://github.com/linglin520/mania-tracker-overlay';
const assetVersion = '2.0.0';
const bytes = Buffer.from('fixture archive');
const assetDigest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const expectedNames = {
  'win32/x64': 'Mania-Tracker-Overlay-Windows-x64.zip',
  'linux/x64': 'Mania-Tracker-Overlay-Linux-x64.tar.gz',
  'darwin/x64': 'Mania-Tracker-Overlay-macOS-x64.zip',
  'darwin/arm64': 'Mania-Tracker-Overlay-macOS-arm64.zip',
};
const downloadUrl = name => `${repo}/releases/download/v${assetVersion}/${name}`;
const publishedAsset = name => ({
  name, state: 'uploaded', size: bytes.length, digest: assetDigest, browser_download_url: downloadUrl(name),
});
const candidate = {
  name: expectedNames['linux/x64'], version: assetVersion, url: downloadUrl(expectedNames['linux/x64']),
  size: bytes.length, digest: assetDigest,
};
const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/1479604309/9c3357d2-f6d1-483e-8133-9a4d510b98d5?signature=fixture';

test('discovers the exact verified asset for each supported platform and architecture', async () => {
  const assets = Object.values(expectedNames).map(publishedAsset);
  for (const [target, name] of Object.entries(expectedNames)) {
    const [platform, arch] = target.split('/');
    const result = await checkForUpdates('1.9.9', async () => release('v' + assetVersion, { assets }), { platform, arch });
    assert.deepEqual(result, { status: 'available', version: assetVersion, asset: { ...candidate, name, url: downloadUrl(name) } });
  }
  const check = options => checkForUpdates('1.9.9', async () => release('v' + assetVersion, { assets }), options);
  assert.deepEqual(await check({ platform: 'linux', arch: 'arm64' }), { status: 'available', version: assetVersion });
  assert.deepEqual(await check({ platform: 'win32', arch: 'arm64' }), { status: 'available', version: assetVersion });
});

test('keeps the browser fallback when the release has ambiguous, mismatched or unverifiable assets', async () => {
  const name = candidate.name;
  const uploaded = publishedAsset(name);
  const cases = [
    [], [uploaded, uploaded],
    [{ ...uploaded, name: name.toLowerCase() }],
    [{ ...uploaded, state: 'new' }],
    [{ ...uploaded, digest: null }],
    [{ ...uploaded, digest: candidate.digest + '\n' }],
    [{ ...uploaded, size: 0 }],
    [{ ...uploaded, size: 2 ** 30 }],
    [{ ...uploaded, browser_download_url: downloadUrl(name).replace('github.com', 'github.com.evil.invalid') }],
    [{ ...uploaded, browser_download_url: downloadUrl(name).replace('/v2.0.0/', '/2.0.0/') }],
    [{ ...uploaded, browser_download_url: downloadUrl(name) + '?next=other' }],
    [{ ...uploaded, browser_download_url: downloadUrl(name + '.zip') }],
  ];
  for (const assets of cases) {
    const result = await checkForUpdates('1.9.9', async () => release('v' + assetVersion, { assets }), { platform: 'linux', arch: 'x64' });
    assert.deepEqual(result, { status: 'available', version: assetVersion });
  }
});

async function tempArchive(t) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mania-update-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return { folder, destination: path.join(folder, candidate.name) };
}

test('validates the repository CDN before following a redirect and streams the verified archive', async t => {
  const { destination } = await tempArchive(t);
  const requests = [];
  const progress = [];
  const transport = async (url, options) => {
    requests.push([url, options.redirect]);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['Accept-Encoding'], 'identity');
    if (url === candidate.url) return Response.redirect(cdn, 302);
    assert.equal(url, cdn);
    const chunks = [bytes.subarray(0, 4), bytes.subarray(4)];
    return new Response(new ReadableStream({
      pull(controller) {
        if (chunks.length) controller.enqueue(chunks.shift());
        else controller.close();
      },
    }), { headers: { 'Content-Length': String(bytes.length) } });
  };
  await downloadUpdate(candidate, destination, transport, (...args) => progress.push(args));
  assert.deepEqual(requests, [[candidate.url, 'manual'], [cdn, 'error']]);
  assert.deepEqual(await readFile(destination), bytes);
  assert.deepEqual(progress, [[0, bytes.length], [bytes.length, bytes.length]]);
});

test('rejects an arbitrary initial URL, foreign CDN paths and a second redirect', async t => {
  const { folder, destination } = await tempArchive(t);
  await assert.rejects(downloadUpdate({ ...candidate, url: 'https://example.invalid/fake.zip' }, destination, async () => assert.fail()), /可验证/);
  for (const location of [
    'http://127.0.0.1/',
    cdn.replace('https:', 'http:'),
    cdn.replace('githubusercontent.com', 'githubusercontent.com.example.invalid'),
    cdn.replace('1479604309', '1479604310'),
    cdn.replace('https://', 'https://username:secret@'),
    cdn.replace('github-production-release-asset', 'unrelated'),
  ]) {
    let count = 0;
    await assert.rejects(downloadUpdate(candidate, destination, async () => {
      count++;
      return Response.redirect(location, 302);
    }), /无效的发布包下载地址/);
    assert.equal(count, 1, location);
  }
  let count = 0;
  await assert.rejects(downloadUpdate(candidate, destination, async () => {
    count++;
    return Response.redirect(cdn, 302);
  }), /完整的发布包/);
  assert.equal(count, 2);
  assert.deepEqual(await readdir(folder), []);
});

test('cleans failed and canceled downloads and preserves an existing file', async t => {
  const { folder, destination } = await tempArchive(t);
  for (const [response, error] of [
    [new Response(Buffer.from([0])), /下载不完整/],
    [new Response(Buffer.alloc(bytes.length + 1)), /大小超出/],
    [new Response(Buffer.alloc(bytes.length)), /SHA-256 校验失败/],
    [new Response(bytes, { headers: { 'Content-Length': '1' } }), /大小与 GitHub 记录不符/],
    [new Response(bytes, { status: 206 }), /完整的发布包/],
  ]) {
    const progress = [];
    await assert.rejects(downloadUpdate(candidate, destination, async () => response, value => progress.push(value)), error);
    assert.ok(!progress.includes(bytes.length), 'failed contents never reach verified progress');
    assert.deepEqual(await readdir(folder), []);
  }

  const controller = new AbortController();
  const earlyAbort = AbortSignal.abort();
  await assert.rejects(downloadUpdate(candidate, destination, async () => assert.fail(), undefined, earlyAbort), { name: 'AbortError' });
  const live = new ReadableStream({ start(stream) { stream.enqueue(bytes.subarray(0, 1)); } });
  await assert.rejects(downloadUpdate(candidate, destination, async () => new Response(live), () => {
    setImmediate(() => controller.abort());
  }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(await readdir(folder), []);

  await writeFile(destination, 'existing archive');
  await assert.rejects(downloadUpdate(candidate, destination, async () => new Response(bytes)), { code: 'EEXIST' });
  assert.equal(await readFile(destination, 'utf8'), 'existing archive');
});
