'use strict';

const { createHash } = require('node:crypto');
const { open, rm } = require('node:fs/promises');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const latestReleaseApi = 'https://api.github.com/repos/linglin520/mania-tracker-overlay/releases/latest';
const releases = 'https://github.com/linglin520/mania-tracker-overlay/releases';
const latestReleasePage = releases + '/latest';
const assetNames = new Map([
  ['win32/x64', 'Mania-Tracker-Overlay-Windows-x64.zip'],
  ['linux/x64', 'Mania-Tracker-Overlay-Linux-x64.tar.gz'],
  ['darwin/x64', 'Mania-Tracker-Overlay-macOS-x64.zip'],
  ['darwin/arm64', 'Mania-Tracker-Overlay-macOS-arm64.zip'],
]);
const maxAssetSize = 512 * 1024 * 1024;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i.exec(value);
  if (!match || match[0] !== value || match[4]?.split('.').some(part => /^0\d+$/.test(part))) return null;
  return { text: value.replace(/^v/i, ''), parts: match.slice(1, 4).map(BigInt), prerelease: Boolean(match[4]) };
}

function isNewer(latest, installed) {
  for (const [index, part] of latest.parts.entries()) {
    if (part !== installed.parts[index]) return part > installed.parts[index];
  }
  return installed.prerelease;
}

function trustedReleaseUrl(value, version, assetName) {
  if (typeof value !== 'string') return null;
  const url = URL.parse(value);
  const prefix = '/linglin520/mania-tracker-overlay/releases/download/';
  if (url?.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash ||
      !url.pathname.startsWith(prefix)) return null;
  const [encodedTag, name, ...rest] = url.pathname.slice(prefix.length).split('/');
  if (!encodedTag || name !== assetName || rest.length) return null;
  let tag;
  try { tag = decodeURIComponent(encodedTag); }
  catch { return null; }
  const parsed = parseVersion(tag);
  if (!parsed || parsed.prerelease || parsed.text !== version) return null;
  return releases + '/download/' + encodeURIComponent(tag) + '/' + assetName;
}

function validAssetMetadata(size, digest) {
  return Number.isSafeInteger(size) && size > 0 && size <= maxAssetSize &&
    typeof digest === 'string' && /^sha256:[\da-f]{64}$/i.test(digest) && digest.length === 71;
}

function matchingAsset(release, version, platform, arch) {
  const name = assetNames.get(`${platform}/${arch}`);
  if (!name || !Array.isArray(release.assets)) return undefined;
  const matches = release.assets.filter(asset => asset?.name === name);
  if (matches.length !== 1) return undefined;
  const { state, size, digest, browser_download_url: downloadUrl } = matches[0];
  if (state !== 'uploaded' || !validAssetMetadata(size, digest)) return undefined;
  const url = trustedReleaseUrl(downloadUrl, version, name);
  const expectedUrl = releases + '/download/' + encodeURIComponent(release.tag_name) + '/' + name;
  return url === expectedUrl ? { name, version, url, size, digest: digest.toLowerCase() } : undefined;
}

async function checkForUpdates(installedVersion, transport = globalThis.fetch, {
  platform = process.platform, arch = process.arch,
} = {}) {
  const installed = parseVersion(installedVersion);
  if (!installed) return { status: 'error' };

  const signal = AbortSignal.timeout(8_000);
  let response;
  try {
    response = await transport(latestReleaseApi, {
      signal,
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    });
  } catch {
    return { status: signal.aborted ? 'timeout' : 'offline' };
  }

  if (response.status === 404) return { status: 'unpublished' };
  if (!response.ok) return { status: 'error' };

  let release;
  try {
    release = await response.json();
  } catch {
    return { status: signal.aborted ? 'timeout' : 'error' };
  }

  const latest = parseVersion(release?.tag_name);
  if (!latest || latest.prerelease || release.draft !== false || release.prerelease !== false) return { status: 'error' };
  if (!isNewer(latest, installed)) return { status: 'current' };
  const asset = matchingAsset(release, latest.text, platform, arch);
  return { status: 'available', version: latest.text, ...(asset && { asset }) };
}

function trustedReleaseRedirect(location) {
  if (!location) return null;
  const url = URL.parse(location);
  if (!url || url.username || url.password || url.hash) return null;
  const trustedHost = url.origin === 'https://release-assets.githubusercontent.com' || url.origin === 'https://objects.githubusercontent.com';
  // GitHub's release CDN path includes the stable numeric repository ID.
  const trustedPath = /^\/github-production-release-asset(?:-2e65be)?\/1479604309\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  return trustedHost && trustedPath.test(url.pathname) ? url.href : null;
}

function electronDownloadRequest(url, { signal, ...options }) {
  const { net } = require('electron');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = net.request({ url, ...options });
    const abort = () => request.abort();
    signal.addEventListener('abort', abort, { once: true });
    request.once('abort', () => reject(signal.reason ?? new Error('下载连接已中断。')));
    request.once('error', reject);
    request.once('close', () => signal.removeEventListener('abort', abort));
    // net.fetch cancels a manual redirect without exposing the Location.
    request.once('redirect', (status, _method, location) => {
      resolve({ status, headers: new Headers({ location }) });
      request.abort();
    });
    request.once('response', body => {
      // The stream can fail before the caller finishes setting up its pipeline.
      body.on('error', () => {});
      resolve({ status: body.statusCode, headers: new Headers(body.headers), body });
    });
    request.end();
  });
}

async function discardBody(body) {
  if (body?.cancel) await body.cancel().catch(() => {});
  else body?.destroy();
}

async function downloadResponse(url, transport, signal) {
  const options = {
    signal, headers: { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' },
    credentials: 'omit', redirect: 'manual', cache: 'no-store',
  };
  const initial = await transport(url, options);
  if (!redirectStatuses.has(initial.status)) return initial;
  await discardBody(initial.body);
  const target = trustedReleaseRedirect(initial.headers.get('location'));
  if (!target) throw new Error('GitHub 返回了无效的发布包下载地址。');
  return transport(target, { ...options, redirect: 'error' });
}

async function downloadUpdate(asset, destination, transport = process.versions.electron ? electronDownloadRequest : globalThis.fetch, onProgress, signal) {
  const { name, version, size, digest } = asset ?? {};
  const url = trustedReleaseUrl(asset?.url, version, name);
  if (!url || !Array.from(assetNames.values()).includes(name) || !validAssetMetadata(size, digest)) {
    throw new Error('缺少可验证的发布包信息。');
  }

  const controller = new AbortController();
  const deadline = AbortSignal.timeout(20 * 60_000);
  const downloadSignal = AbortSignal.any([controller.signal, deadline, ...(signal ? [signal] : [])]);
  const idle = setTimeout(() => controller.abort(new Error('下载连接超时，请重试。')), 30_000);
  idle.unref();
  let file;
  let body;
  try {
    downloadSignal.throwIfAborted();
    file = await open(destination, 'wx', 0o600);
    downloadSignal.throwIfAborted();
    const response = await downloadResponse(url, transport, downloadSignal);
    body = response.body;
    if (response.status !== 200 || !body) throw new Error('GitHub 暂时无法提供完整的发布包。');
    const length = response.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) !== size)) throw new Error('发布包大小与 GitHub 记录不符。');

    const hash = createHash('sha256');
    let received = 0;
    let sentAt = performance.now();
    onProgress?.(0, size);
    const verify = new Transform({
      transform(chunk, _encoding, done) {
        try {
          idle.refresh();
          received += chunk.byteLength;
          if (received > size) throw new Error('发布包大小超出 GitHub 记录。');
          hash.update(chunk);
          const now = performance.now();
          if (received < size && now - sentAt >= 200) {
            sentAt = now;
            onProgress?.(received, size);
          }
          done(null, chunk);
        } catch (error) {
          done(error);
        }
      },
    });
    const input = typeof body.getReader === 'function' ? Readable.fromWeb(body) : body;
    await pipeline(input, verify, file.createWriteStream(), { signal: downloadSignal });

    downloadSignal.throwIfAborted();
    if (received !== size) throw new Error('发布包下载不完整。');
    if ('sha256:' + hash.digest('hex') !== digest.toLowerCase()) throw new Error('发布包 SHA-256 校验失败。');
    onProgress?.(received, size);
  } catch (error) {
    const failure = deadline.aborted ? new Error('下载用时过长，请重试。') : downloadSignal.aborted ? downloadSignal.reason : error;
    controller.abort();
    await discardBody(body);
    if (file) {
      await file.close();
      await rm(destination, { force: true });
    }
    throw failure;
  } finally {
    clearTimeout(idle);
    controller.abort();
  }
}

module.exports = { checkForUpdates, downloadUpdate, latestReleasePage };
