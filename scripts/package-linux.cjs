const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const manifest = require('../package.json');
const { writeInstallInventory } = require('./write-install-inventory.cjs');

const project = path.resolve(__dirname, '..');
const name = 'Mania-Tracker-Overlay';
const filename = name + '-Linux-x64.tar.gz';
if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('请在 x86_64 Linux 上打包。');
}
// By default npm supplies Electron. CI can pass an extracted, verified release.
const runtime = process.argv[2] ? path.resolve(process.argv[2]) : path.dirname(require('electron'));
if (fs.readFileSync(path.join(runtime, 'version'), 'utf8').trim() !== manifest.devDependencies.electron) {
  throw new Error('Electron 版本与 package.json 不一致。');
}
const binary = fs.openSync(path.join(runtime, 'electron'), 'r');
try {
  const header = Buffer.alloc(20);
  fs.readSync(binary, header, 0, header.length, 0);
  if (header.toString('hex', 0, 6) !== '7f454c460201' || header.readUInt16LE(18) !== 62) {
    throw new Error('请选择 Linux x86_64 版 Electron。');
  }
} finally {
  fs.closeSync(binary);
}

const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'mania-linux-'));
const out = path.join(project, 'dist');
fs.mkdirSync(out, { recursive: true });
const outputTemp = fs.mkdtempSync(path.join(out, '.package-'));
try {
  const bundle = path.join(staging, name);
  fs.cpSync(runtime, bundle, { recursive: true, verbatimSymlinks: true });
  fs.renameSync(path.join(bundle, 'electron'), path.join(bundle, 'ManiaTrackerOverlay'));
  fs.renameSync(path.join(bundle, 'LICENSE'), path.join(bundle, 'LICENSE.electron'));
  fs.rmSync(path.join(bundle, 'resources', 'default_app.asar'), { force: true });
  for (const exe of ['ManiaTrackerOverlay', 'chrome-sandbox', 'chrome_crashpad_handler']) {
    fs.chmodSync(path.join(bundle, exe), 0o755);
  }

  const app = path.join(bundle, 'resources', 'app');
  fs.mkdirSync(app);
  for (const item of manifest.files) {
    fs.cpSync(path.join(project, item), path.join(app, item), { recursive: true, verbatimSymlinks: true });
  }
  fs.copyFileSync(path.join(project, 'LICENSE'), path.join(bundle, 'LICENSE'));
  fs.copyFileSync(path.join(project, 'README.md'), path.join(bundle, '使用说明.md'));
  fs.cpSync(path.join(project, 'docs'), path.join(bundle, 'docs'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'linux-install-desktop.sh'), path.join(bundle, 'install-desktop.sh'));
  fs.chmodSync(path.join(bundle, 'install-desktop.sh'), 0o755);

  writeInstallInventory(bundle);
  const archive = path.join(outputTemp, filename);
  // Normalise local checkout permissions without adding setuid or any capabilities.
  execFileSync('tar', ['--owner=0', '--group=0', '--numeric-owner', '--mode=u=rwX,go=rX',
    '-czf', archive, '-C', staging, name], { stdio: 'inherit' });
  fs.renameSync(archive, path.join(out, filename));
  console.log(path.join(out, filename));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(outputTemp, { recursive: true, force: true });
}
