'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);

test('portable Linux desktop entry opens the chosen directory after relocation', { skip: process.platform !== 'linux' }, async t => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'mania-desktop-test-'));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const bundle = path.join(work, 'Before move');
  const moved = path.join(work, '用户 "100%" $ example ' + String.fromCharCode(96) + ' \\ =');
  await fs.mkdir(bundle);
  const install = 'install-desktop.sh';
  await fs.copyFile(path.join(__dirname, '../scripts/linux-install-desktop.sh'), path.join(bundle, install));
  // The release uses Electron's bundled Node for installation. This fixture
  // records where the desktop launcher started without requiring a display.
  const probe = [
    '#!/bin/sh',
    'if [ "${ELECTRON_RUN_AS_NODE:-}" = 1 ]; then exec "$TEST_NODE" "$@"; fi',
    'printf %s "$PWD" > "$TEST_LAUNCH_PATH"'
  ].join('\n');
  await fs.writeFile(path.join(bundle, 'ManiaTrackerOverlay'), probe, { mode: 0o755 });
  const marker = path.join(work, 'launched');
  const env = { ...process.env, TEST_NODE: process.execPath, TEST_LAUNCH_PATH: marker, XDG_DATA_HOME: path.join(work, 'user data') };
  const desktop = path.join(env.XDG_DATA_HOME, 'applications/io.github.linglin520.ManiaTrackerOverlay.desktop');
  await exec('sh', [path.join(bundle, install)], { env });
  await fs.rename(bundle, moved);
  await exec('sh', [path.join(moved, install)], { env });
  const entry = await fs.readFile(desktop, 'utf8');
  assert.match(entry, /^Exec=\/usr\/bin\/env \.\/ManiaTrackerOverlay$/m);
  assert.match(entry, /resources\/app\/ui\/icon\.png/);
  assert.doesNotMatch(entry, /Before/);
  try {
    await exec('gio', ['launch', desktop], { env });
  } catch (error) {
    if (error.code === 'ENOENT') return; // GIO is optional on minimal desktops.
    throw error;
  }
  let actual;
  for (let attempt = 0; attempt < 40 && !actual; attempt++) {
    actual = await fs.readFile(marker, 'utf8').catch(() => '');
    if (!actual) await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(actual, moved);
});
