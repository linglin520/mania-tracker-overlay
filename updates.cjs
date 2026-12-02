'use strict';

const latestReleaseApi = 'https://api.github.com/repos/linglin520/mania-tracker-overlay/releases/latest';
const latestReleasePage = 'https://github.com/linglin520/mania-tracker-overlay/releases/latest';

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

async function checkForUpdates(installedVersion, transport = globalThis.fetch) {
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
  return isNewer(latest, installed) ? { status: 'available', version: latest.text } : { status: 'current' };
}

module.exports = { checkForUpdates, latestReleasePage };
