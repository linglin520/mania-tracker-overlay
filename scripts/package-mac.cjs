const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const manifest = require('../package.json');

const project = path.resolve(__dirname, '..');
const product = 'Mania-Tracker-Overlay';
const bundleId = 'io.github.linglin520.maniatrackeroverlay';
const arch = { arm64: 'arm64', x64: 'x86_64' }[process.arch];
if (process.platform !== 'darwin' || !arch) {
  throw new Error('请在 Apple Silicon 或 Intel Mac 上使用对应架构的 Node.js 打包。');
}

const sourceExe = require('electron');
const sourceBundle = path.resolve(sourceExe, '../../..');
const runtime = path.dirname(sourceBundle);
if (fs.readFileSync(path.join(runtime, 'version'), 'utf8').trim() !== manifest.devDependencies.electron) {
  throw new Error('Electron 版本与 package.json 不一致。');
}
for (const binary of [sourceExe, path.join(sourceBundle, 'Contents/Frameworks/Electron Framework.framework/Electron Framework')]) {
  const actual = execFileSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' }).trim();
  if (actual !== arch) throw new Error(`Electron 架构应为 ${arch}，读取到 ${actual}。`);
}

function run(tool, args) {
  execFileSync('/usr/bin/' + tool, args, { stdio: 'inherit' });
}

function makeIcon(staging, destination) {
  const iconset = path.join(staging, 'Overlay.iconset');
  const png = path.join(project, 'ui/icon.png');
  fs.mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const filename = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      const pixels = String(size * scale);
      run('sips', ['-z', pixels, pixels, png, '--out', path.join(iconset, filename)]);
    }
  }
  run('iconutil', ['-c', 'icns', '-o', destination, iconset]);
}

function sign(target) {
  // Ad-hoc signatures seal this build without enabling hardened-runtime policies
  // that require a Developer ID team or explicit V8 JIT entitlements.
  run('codesign', ['--force', '--sign', '-', '--timestamp=none', target]);
}

const machMagic = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'cafebabf', 'bebafeca', 'bfbafeca']);

function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  const magic = Buffer.alloc(4);
  try {
    return fs.readSync(fd, magic, 0, 4, 0) === 4 && machMagic.has(magic.toString('hex'));
  } finally {
    fs.closeSync(fd);
  }
}

function signNestedCode(frameworks) {
  const binaries = [];
  const bundles = [];
  const mainExecutables = new Set();
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const item = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(item);
        const ext = path.extname(entry.name);
        if (ext === '.app' || ext === '.framework') {
          // Electron's nested helpers use the default bundle-name executable.
          const name = path.basename(entry.name, ext);
          const main = ext === '.app' ? path.join(item, 'Contents/MacOS', name) : path.join(item, name);
          mainExecutables.add(fs.realpathSync(main));
          bundles.push(item); // children were visited first
        }
      } else if (entry.isFile() && isMachO(item)) {
        binaries.push(item);
      }
    }
  }
  scan(frameworks);
  // Signing a bundle's main executable also tries to seal its entire bundle.
  // Leave those to the second pass, once ShipIt, crashpad and dylibs are signed.
  for (const binary of binaries) {
    if (!mainExecutables.has(fs.realpathSync(binary))) sign(binary);
  }
  for (const bundle of bundles) sign(bundle);
}

const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'mania-overlay-'));
const out = path.join(project, 'dist');
fs.mkdirSync(out, { recursive: true });
const outputTemp = fs.mkdtempSync(path.join(out, '.package-'));
try {
  const release = path.join(staging, product);
  const bundle = path.join(release, manifest.productName + '.app');
  const contents = path.join(bundle, 'Contents');
  const resources = path.join(contents, 'Resources');
  const app = path.join(resources, 'app');
  const plist = path.join(contents, 'Info.plist');
  fs.mkdirSync(release);
  run('ditto', [sourceBundle, bundle]);
  fs.rmSync(path.join(resources, 'default_app.asar'));
  fs.mkdirSync(app);
  for (const name of manifest.files) {
    fs.cpSync(path.join(project, name), path.join(app, name), { recursive: true });
  }
  const licenses = path.join(resources, 'Licenses');
  fs.mkdirSync(licenses);
  for (const [source, name] of [
    [path.join(project, 'LICENSE'), 'LICENSE'],
    [path.join(project, 'docs/Nunito-OFL.txt'), 'Nunito-OFL.txt'],
    [path.join(project, 'docs/Mania-Tracker-MIT.txt'), 'Mania-Tracker-MIT.txt'],
    [path.join(runtime, 'LICENSE'), 'LICENSE.electron'],
    [path.join(runtime, 'LICENSES.chromium.html'), 'LICENSES.chromium.html']
  ]) {
    fs.copyFileSync(source, path.join(licenses, name));
  }
  fs.copyFileSync(path.join(project, 'README.md'), path.join(release, '使用说明.md'));
  fs.copyFileSync(path.join(project, 'LICENSE'), path.join(release, 'LICENSE'));
  fs.cpSync(path.join(project, 'docs'), path.join(release, 'docs'), { recursive: true });

  makeIcon(staging, path.join(resources, 'ManiaTracker.icns'));
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: bundleId,
    CFBundleName: manifest.productName,
    CFBundleDisplayName: manifest.productName,
    CFBundleIconFile: 'ManiaTracker.icns',
    CFBundleVersion: manifest.version,
    CFBundleShortVersionString: manifest.version,
    LSApplicationCategoryType: 'public.app-category.utilities'
  })) {
    run('plutil', ['-replace', key, '-string', value, plist]);
  }
  run('plutil', ['-remove', 'ElectronAsarIntegrity', plist]); // belongs to the removed default_app.asar
  const frameworks = path.join(contents, 'Frameworks');
  for (const name of fs.readdirSync(frameworks).filter(name => name.endsWith('.app'))) {
    const role = /\((\w+)\)/.exec(name)?.[1].toLowerCase();
    const identifier = bundleId + '.helper' + (role ? '.' + role : '');
    run('plutil', ['-replace', 'CFBundleIdentifier', '-string', identifier, path.join(frameworks, name, 'Contents/Info.plist')]);
  }
  signNestedCode(frameworks);
  sign(bundle);
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle]);

  const filename = `${product}-macOS-${process.arch}.zip`;
  const zip = path.join(outputTemp, filename);
  run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', release, zip]);
  fs.renameSync(zip, path.join(out, filename));
  console.log(path.join(out, filename));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(outputTemp, { recursive: true, force: true });
}
