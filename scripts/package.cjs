const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const manifest = require('../package.json');
const { writeInstallInventory } = require('./write-install-inventory.cjs');
const { buildStableReader } = require('./build-stable.cjs');

const project = path.resolve(__dirname, '..');
const product = 'Mania-Tracker-Overlay';
const filename = product + '-Windows-x64.zip';

// A verified, extracted Windows runtime can also be supplied when cross-packaging.
const runtime = process.argv[2] ? path.resolve(process.argv[2]) : path.dirname(require('electron'));
const version = manifest.devDependencies.electron;
if (fs.readFileSync(path.join(runtime, 'version'), 'utf8').trim() !== version) {
  throw new Error('打包所用的 Electron 版本必须与 package.json 一致。');
}
const exe = fs.openSync(path.join(runtime, 'electron.exe'), 'r');
try {
  const header = Buffer.alloc(64);
  fs.readSync(exe, header, 0, 64, 0);
  const peOffset = header.readUInt32LE(0x3c);
  fs.readSync(exe, header, 0, 6, peOffset);
  if (header.readUInt32LE(0) !== 0x4550 || header.readUInt16LE(4) !== 0x8664) {
    throw new Error('请选择 Windows x64 版 Electron。');
  }
} finally {
  fs.closeSync(exe);
}

const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'mania-overlay-'));
const out = path.join(project, 'dist');
fs.mkdirSync(out, { recursive: true });
const outputTemp = fs.mkdtempSync(path.join(out, '.package-'));
try {
  const bundle = path.join(staging, product);
  fs.cpSync(runtime, bundle, { recursive: true });
  fs.renameSync(path.join(bundle, 'electron.exe'), path.join(bundle, 'ManiaTrackerOverlay.exe'));
  fs.renameSync(path.join(bundle, 'LICENSE'), path.join(bundle, 'LICENSE.electron'));
  fs.rmSync(path.join(bundle, 'resources', 'default_app.asar'), { force: true });
  const app = path.join(bundle, 'resources', 'app');
  fs.mkdirSync(app);
  for (const file of manifest.files) {
    fs.cpSync(path.join(project, file), path.join(app, file), { recursive: true });
  }
  fs.copyFileSync(buildStableReader(), path.join(app, 'stable-reader.exe'));
  fs.copyFileSync(path.join(project, 'LICENSE'), path.join(bundle, 'LICENSE'));
  fs.copyFileSync(path.join(project, 'README.md'), path.join(bundle, '使用说明.md'));
  fs.cpSync(path.join(project, 'docs'), path.join(bundle, 'docs'), { recursive: true });
  fs.copyFileSync(path.join(project, 'stable', 'ORIGIN.md'), path.join(bundle, 'docs', 'osu-stable-reader.md'));
  fs.copyFileSync(path.join(project, 'stable', 'LICENSE.rtosu.txt'), path.join(bundle, 'docs', 'LICENSE.rtosu.txt'));

  writeInstallInventory(bundle);
  const zip = path.join(outputTemp, filename);
  if (process.platform === 'win32') {
    const compress = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      '[IO.Compression.ZipFile]::CreateFromDirectory($env:MANIA_BUNDLE_DIR, $env:MANIA_BUNDLE_ZIP, [IO.Compression.CompressionLevel]::Optimal, $true)'
    ].join('\n');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', compress], {
      stdio: 'inherit',
      env: { ...process.env, MANIA_BUNDLE_DIR: bundle, MANIA_BUNDLE_ZIP: zip }
    });
  } else {
    execFileSync('zip', ['-q', '-r', zip, product], { cwd: staging, stdio: 'inherit' });
  }
  fs.renameSync(zip, path.join(out, filename));
  console.log(path.join(out, filename));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(outputTemp, { recursive: true, force: true });
}
