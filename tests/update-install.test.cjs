'use strict';

const assert = require('node:assert/strict');
const { execFileSync, fork } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { beginInstall, cleanupInstall, prepareInstall } = require('../update-install/index.cjs');
const { inventory } = require('../update-install/files.cjs');
const { listZip, product } = require('../update-install/archive.cjs');

function temp(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-install-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function portable(target, version) {
  const app = path.join(target, 'resources/app');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'main.cjs'), '// test application\n');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({
    name: 'mania-tracker-overlay', productName: 'Mania Tracker Overlay', version, main: 'main.cjs',
  }));
  const executable = path.join(target, 'ManiaTrackerOverlay');
  const header = Buffer.alloc(64);
  Buffer.from('7f454c460201', 'hex').copy(header);
  header.writeUInt16LE(62, 18);
  fs.writeFileSync(executable, header, { mode: 0o755 });
  return executable;
}

function makeTar(base) {
  const latest = path.join(base, 'new');
  portable(path.join(latest, product), '2.0.0');
  const archive = path.join(base, 'official.tar.gz');
  execFileSync('/bin/tar', ['-czf', archive, '-C', latest, product]);
  return archive;
}

const linux = { skip: process.platform !== 'linux' };

test('a validated portable install rejects profiles, extras, other locations and mismatched versions', linux, async t => {
  const base = temp(t);
  const archive = makeTar(base);
  const target = path.join(base, 'old', product);
  const execPath = portable(target, '1.0.0');
  const options = { archive, version: '2.0.0', execPath };
  await assert.rejects(prepareInstall({ ...options, userData: path.join(target, 'my profile') }), /用户数据位于安装目录/);
  await assert.rejects(prepareInstall({ ...options, relaunchArgs: ['--user-data-dir', path.join(target, 'my profile')] }), /用户数据位于安装目录/);
  fs.writeFileSync(path.join(target, 'resources/app/my favorites.txt'), 'private');
  await assert.rejects(prepareInstall(options), /额外文件/);
  assert.equal(fs.readFileSync(path.join(target, 'resources/app/my favorites.txt'), 'utf8'), 'private');
  fs.unlinkSync(path.join(target, 'resources/app/my favorites.txt'));
  await assert.rejects(prepareInstall({ ...options, version: '3.0.0' }), /版本/);
  await assert.rejects(prepareInstall({ ...options, execPath: portable(path.join(base, 'Desktop'), '1.0.0') }), /独立替换/);
  const staged = await prepareInstall(options);
  assert.equal(path.dirname(staged.stage), path.dirname(target));
  await assert.rejects(prepareInstall(options), /已有更新/);
  await cleanupInstall(staged);
  assert.ok(!fs.existsSync(staged.stage) && !fs.existsSync(staged.lock));
});

test('an owned inventory allows old project files to be removed without treating extras as project data', linux, async t => {
  const base = temp(t);
  const target = path.join(base, 'old', product);
  const execPath = portable(target, '1.0.0');
  const options = { archive: makeTar(base), version: '2.0.0', execPath };
  fs.writeFileSync(path.join(target, 'built-in-old-readme.md'), 'old project document');
  const owned = (await inventory(target)).map(([name]) => name);
  owned.push('resources/app/installed-files.json');
  fs.writeFileSync(path.join(target, 'resources/app/installed-files.json'), JSON.stringify({ schema: 1, paths: owned }));
  fs.writeFileSync(path.join(target, 'user-notes.md'), 'personal document');
  await assert.rejects(prepareInstall(options), /额外文件/);
  fs.unlinkSync(path.join(target, 'user-notes.md'));
  const staged = await prepareInstall(options);
  await assert.rejects(beginInstall(staged), error => error.requiresDownload === true);
  assert.equal(fs.readFileSync(path.join(target, 'built-in-old-readme.md'), 'utf8'), 'old project document');
  assert.ok(!fs.existsSync(staged.stage) && !fs.existsSync(staged.lock));
});

test('abandoned lock recovery leaves an old backup intact while allowing another preparation', linux, async t => {
  const base = temp(t);
  const target = path.join(base, product);
  const execPath = portable(target, '1.0.0');
  const hash = createHash('sha256').update(product.toLowerCase()).digest('hex').slice(0, 16);
  const lock = path.join(base, '.mania-overlay-update-lock-' + hash);
  const stage = fs.mkdtempSync(path.join(base, '.mania-overlay-update-'));
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ target, stage: path.basename(stage), pid: 2147483647 }));
  fs.mkdirSync(path.join(stage, 'backup'));
  fs.writeFileSync(path.join(stage, 'backup/keep.txt'), 'previous installation');
  const replacement = await prepareInstall({ archive: makeTar(base), version: '2.0.0', execPath });
  assert.equal(fs.readFileSync(path.join(stage, 'backup/keep.txt'), 'utf8'), 'previous installation');
  await cleanupInstall(replacement);
});

test('Linux releases with archive symlinks are rejected before extraction or replacement', linux, async t => {
  const base = temp(t);
  const archive = makeTar(base);
  fs.symlinkSync('../../outside', path.join(base, 'new', product, 'escape'));
  execFileSync('/bin/tar', ['-czf', archive, '-C', path.join(base, 'new'), product]);
  const target = path.join(base, 'old', product);
  const execPath = portable(target, '1.0.0');
  await assert.rejects(prepareInstall({ archive, version: '2.0.0', execPath }), /发行包结构/);
  assert.ok(fs.existsSync(execPath));
  assert.deepEqual(fs.readdirSync(path.dirname(target)), [product]);
});

function zip(file, files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, localName = name, type = 0x8000, data = '' } of files) {
    const canonical = Buffer.from(name);
    const actual = Buffer.from(localName);
    const body = Buffer.from(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(body.length, 22);
    header.writeUInt16LE(actual.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt32LE(body.length, 20);
    record.writeUInt32LE(body.length, 24);
    record.writeUInt16LE(canonical.length, 28);
    record.writeUInt32LE((type << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    local.push(header, actual, body);
    central.push(record, canonical);
    offset += header.length + actual.length + body.length;
  }
  const table = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...local, table, end]));
  return fs.statSync(file).size;
}

test('ZIP preflight verifies names, rejects aliases and prevents links from escaping a Mac framework', async t => {
  const file = path.join(temp(t), 'official.zip');
  const correct = { name: `${product}\\ManiaTrackerOverlay.exe` };
  await listZip(file, zip(file, [correct]), 'win32');
  for (const files of [
    [{ name: `${product}\\..\\extra` }],
    [{ name: `${product}\\NUL.txt` }],
    [{ name: `${product}\\main:extra` }],
    [{ ...correct, localName: `${product}/ManiaTrackerOverlay.exe` }],
    [correct, { name: `${product}/MANIATRACKEROVERLAY.EXE` }],
    [{ ...correct, type: 0xa000 }],
  ]) await assert.rejects(listZip(file, zip(file, files), 'win32'), /发行包结构/);
  const base = `${product}/Mania Tracker Overlay.app/Contents/Frameworks/Electron Framework.framework`;
  const link = { name: base + '/Versions/Current', type: 0xa000, data: 'A' };
  await listZip(file, zip(file, [link]), 'darwin');
  for (const files of [[{ ...link, data: '../../escape' }], [link, { name: link.name + '/payload' }]]) {
    await assert.rejects(listZip(file, zip(file, files), 'darwin'), /发行包结构/);
  }
});

async function supervise(t, disposition) {
  const base = temp(t);
  const target = path.join(base, product);
  const stage = fs.mkdtempSync(path.join(base, '.mania-overlay-update-'));
  const lock = path.join(base, 'lock');
  const candidate = path.join(stage, 'extracted');
  const executable = path.join(target, 'launch');
  const result = path.join(base, 'child result');
  for (const directory of [target, lock, candidate]) fs.mkdirSync(directory);
  fs.writeFileSync(path.join(lock, 'owner.json'), '{}');
  fs.writeFileSync(executable, '#!/bin/sh\nprintf "%s|%s" "$MANIA_OVERLAY_UPDATE_RESTORED" "$2" > "$1"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(candidate, 'launch'), disposition === 'crash' ? '#!/bin/sh\nexit 14\n' :
    '#!/bin/sh\nprintf "new|%s" "$2" > "$1"\nprintf "%s" "$MANIA_OVERLAY_UPDATE_TOKEN" > "$MANIA_OVERLAY_UPDATE_ACK"\nsleep 1\n', { mode: 0o755 });
  const { ino, dev } = fs.lstatSync(target);
  const config = path.join(stage, 'plan.json');
  const driver = path.join(base, 'old-main.cjs');
  const plan = { stage, target, candidate, lock, executable, installedPaths: await inventory(target),
    targetIno: ino, targetDev: dev, token: 'a'.repeat(64), args: [result, 'flag with spaces'] };
  fs.writeFileSync(driver, `
    const fs = require('node:fs');
    const path = require('node:path');
    const { spawn } = require('node:child_process');
    const plan = { ...${JSON.stringify(plan)}, oldPid: process.pid };
    fs.writeFileSync(${JSON.stringify(config)}, JSON.stringify(plan));
    spawn(process.execPath, [${JSON.stringify(path.resolve(__dirname, '../update-install/helper.cjs'))}], {
      detached: true, stdio: 'ignore', env: { ...process.env, MANIA_OVERLAY_UPDATE_PLAN: ${JSON.stringify(config)} },
    }).unref();
    const timer = setInterval(() => {
      if (!fs.existsSync(path.join(plan.stage, 'ready'))) return;
      clearInterval(timer);
      if (${JSON.stringify(disposition)} === 'late-file') fs.writeFileSync(path.join(plan.target, 'user notes'), 'keep me');
      fs.writeFileSync(path.join(plan.stage, 'go'), plan.token);
    }, 20);
  `);
  const process = fork(driver, { stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    process.once('error', reject);
    process.once('exit', code => code === 0 ? resolve() : reject(new Error('Update caller failed')));
  });
  for (let i = 0; i < 160 && (!fs.existsSync(result) || fs.existsSync(lock)); i++) await delay(30);
  return { target, stage, lock, result };
}

test('the independent helper waits for exit, preserves argv and clears backup only after health', { ...linux, timeout: 8000 }, async t => {
  const { result, stage, lock } = await supervise(t, 'success');
  assert.equal(fs.readFileSync(result, 'utf8'), 'new|flag with spaces');
  assert.ok(!fs.existsSync(stage) && !fs.existsSync(lock));
});

test('a crashed replacement rolls back and restarts the original with its arguments', { ...linux, timeout: 8000 }, async t => {
  const { result, stage, lock } = await supervise(t, 'crash');
  assert.equal(fs.readFileSync(result, 'utf8'), '1|flag with spaces');
  assert.match(fs.readFileSync(path.join(stage, 'failure.log'), 'utf8'), /14/);
  assert.ok(!fs.existsSync(path.join(stage, 'backup')) && !fs.existsSync(lock));
});

test('a file added during shutdown stops the swap and survives restarting the original', { ...linux, timeout: 8000 }, async t => {
  const { target, result, lock } = await supervise(t, 'late-file');
  assert.equal(fs.readFileSync(result, 'utf8'), '1|flag with spaces');
  assert.equal(fs.readFileSync(path.join(target, 'user notes'), 'utf8'), 'keep me');
  assert.ok(!fs.existsSync(lock));
});
