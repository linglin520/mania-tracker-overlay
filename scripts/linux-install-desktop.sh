#!/bin/sh
# Optional desktop entry for this copy of the Linux release, run by its owner.
set -eu
case "$0" in */*) dir=${0%/*}; CDPATH= cd -P -- "${dir:-/}";; esac
if [ ! -x ./ManiaTrackerOverlay ]; then
  echo '请在解压后的 Mania-Tracker-Overlay 目录中运行此脚本。' >&2
  exit 1
fi
# The bundle supplies its own Node runtime even on desktops without node/npm.
exec env ELECTRON_RUN_AS_NODE=1 ./ManiaTrackerOverlay - <<'NODE'
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bundle = process.cwd();
const xdg = process.env.XDG_DATA_HOME;
const dataHome = xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.local', 'share');
const apps = path.join(dataHome, 'applications');
const desktop = path.join(apps, 'io.github.linglin520.ManiaTrackerOverlay.desktop');
fs.mkdirSync(apps, { recursive: true });
const staging = fs.mkdtempSync(path.join(apps, '.mania-entry-'));

// Path and Icon are plain Desktop Entry string values. Keeping the executable
// argument fixed also works when the extraction path contains percent field codes.
function value(text) {
  return text.replaceAll('\\', '\\\\').replaceAll(' ', '\\s').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t');
}
const entry = [
  '[Desktop Entry]', 'Type=Application', 'Name=Mania Tracker Overlay',
  'Path=' + value(bundle), 'Exec=/usr/bin/env ./ManiaTrackerOverlay', 'Icon=' + value(path.join(bundle, 'resources/app/ui/icon.png')),
  'Terminal=false', 'Categories=Game;', ''
].join('\n');
try {
  const temp = path.join(staging, 'overlay.desktop');
  fs.writeFileSync(temp, entry, { mode: 0o644 });
  fs.renameSync(temp, desktop);
  console.log('已安装桌面入口：' + desktop);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
NODE
