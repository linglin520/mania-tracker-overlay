'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { launch, windowsGame, macGame, linuxGame, isRunning, startGame } = require('../lazer-launch.cjs');

test('Velopack current and root stub select the game, ordinary osu! and unrelated executables do not', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mania-lazer-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cur = path.join(root, 'current');
  const exe = path.join(cur, 'osu!.exe');
  const stub = path.join(root, 'osu!.exe');
  await fs.mkdir(cur);
  await fs.writeFile(stub, '');
  assert.equal(await windowsGame(stub), null);
  await fs.writeFile(exe, '');
  await fs.writeFile(path.join(cur, 'osu.Game.dll'), '');
  await fs.writeFile(path.join(cur, 'sq.version'), '<metadata><id>anothergame</id><mainExe>osu!.exe</mainExe></metadata>');
  assert.equal(await windowsGame(stub), null);
  await fs.writeFile(path.join(cur, 'sq.version'), '<metadata><id>osulazer</id><mainExe>osu!.exe</mainExe></metadata>');
  assert.equal(await windowsGame(exe), exe);
  assert.equal(await windowsGame(stub), exe);
  assert.equal(await windowsGame(path.join(root, 'install.exe')), null);
});

function client(overrides = {}) {
  return {
    platform: 'darwin', isRunning: async () => false, defaults: () => [],
    pick: async () => null, validate: async () => null,
    startGame: () => assert.fail('a game was unexpectedly launched'), ...overrides
  };
}

test('checks running game first and leaves it open; status-check failure does not launch anything', async () => {
  const parent = {};
  assert.equal((await launch(parent, client({ isRunning: () => true, pick: () => assert.fail() }))).status, 'running');
  await assert.rejects(launch(parent, client({ isRunning: () => { throw Error(); } })), /运行状态/);
});

test('manual game choice can be cancelled, rejected or superseded by a game that just started', async () => {
  assert.equal((await launch(null, client())).status, 'cancelled');
  const candidate = '/a/user-selected.app';
  await assert.rejects(launch(null, client({ pick: () => candidate })), /官方/);
  let checks = 0;
  assert.equal((await launch(null, client({
    isRunning: () => ++checks > 1, pick: () => candidate,
    validate: (_, v) => v === candidate ? v : null
  }))).status, 'running');
});

test('launches a validated game with the native backend and reports OS errors in Chinese', async () => {
  const candidate = '/Applications/osu!.app';
  const opts = { defaults: () => [candidate], validate: (_, v) => v === candidate ? v : null,
    pick: () => assert.fail('a standard installation must not open a file picker') };
  let received;
  const result = await launch(null, client({ ...opts, startGame: (platform, game) => { received = [platform, game]; } }));
  assert.equal(result.status, 'started');
  assert.deepEqual(received, ['darwin', candidate]);
  await assert.rejects(launch(null, client({ ...opts, startGame: () => { throw Error('internal OS failure'); } })), /启动 osu!lazer 失败/);
});

test('validates macOS bundle ID, executable name and executable permission via native plutil', { skip: process.platform !== 'darwin' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mania-bundle-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bundle = path.join(root, 'My osu!.app');
  const contents = path.join(bundle, 'Contents');
  await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
  await fs.writeFile(path.join(contents, 'MacOS/osu!'), 'fixture', { mode: 0o755 });
  const metadata = (id, exe) => fs.writeFile(path.join(contents, 'Info.plist'),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>${exe}</string></dict></plist>`);
  await metadata('sh.ppy.osu.lazer', 'osu!');
  assert.equal(await macGame(bundle), bundle);
  await metadata('sh.ppy.osu.lazer', '../invalid');
  assert.equal(await macGame(bundle), null);
  await metadata('sh.ppy.osu.stable', 'osu!');
  assert.equal(await macGame(bundle), null);
});

test('validates executable Linux x86-64 AppImages and unpacked game binaries', { skip: process.platform !== 'linux' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mania-linux-image-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const game = path.join(root, 'osu.AppImage');
  const header = Buffer.alloc(64);
  Buffer.from('7f454c4602010100414902', 'hex').copy(header);
  header.writeUInt16LE(3, 16);
  header.writeUInt16LE(62, 18);
  header.writeUInt16LE(64, 52);
  header.writeUInt16LE(10, 56);
  await fs.writeFile(game, header, { mode: 0o755 });
  assert.equal(await linuxGame(game), game);
  await fs.chmod(game, 0o644);
  assert.equal(await linuxGame(game), null);
  await fs.chmod(game, 0o755);
  header.writeUInt16LE(183, 18); // AArch64
  await fs.writeFile(game, header);
  assert.equal(await linuxGame(game), null);
  header.writeUInt16LE(62, 18);
  header.fill(0, 8, 11);
  await fs.writeFile(game, header);
  assert.equal(await linuxGame(game), null);
  const executable = path.join(root, 'osu!');
  await fs.rename(game, executable);
  assert.equal(await linuxGame(executable), null);
  await fs.writeFile(path.join(root, 'osu.Game.dll'), '');
  await fs.writeFile(path.join(root, 'osu!.runtimeconfig.json'), '{}');
  assert.equal(await linuxGame(executable), executable);
  const alias = path.join(root, 'my-osu');
  await fs.symlink(executable, alias);
  assert.equal(await linuxGame(alias), executable);
});

test('remembers an explicitly selected Linux game within the session', { skip: process.arch !== 'x64' }, async () => {
  const candidate = '/local/known/osu.AppImage';
  let opens = 0;
  const api = client({
    platform: 'linux', pick: () => { opens++; return candidate; },
    validate: (_, value) => value === candidate ? value : null, startGame: () => {}
  });
  assert.equal((await launch(null, api)).status, 'started');
  assert.equal((await launch(null, api)).status, 'started');
  assert.equal(opens, 1);
  await assert.rejects(launch(null, { ...api, validate: () => null }), /x86-64.*允许执行/);
});

test('queries the native game process inventory', { skip: !['darwin','win32','linux'].includes(process.platform) }, async () => {
  assert.equal(typeof await isRunning(process.platform), 'boolean');
});

test('the launched native process receives the websocket setting without changing its parent', { skip: !['darwin', 'win32', 'linux'].includes(process.platform) }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mania-launch-probe-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }));
  const before = process.env.OSU_WEBSOCKET_SERVER;
  const output = path.join(root, 'probe.txt');
  let game;
  if (process.platform === 'darwin') {
    // osacompile creates a real disposable application for Launch Services.
    game = path.join(root, 'Launch probe.app');
    const script = [
      'on run',
      'set v to system attribute "OSU_WEBSOCKET_SERVER"',
      'set f to open for access (POSIX file ' + JSON.stringify(output) + ') with write permission',
      'write v to f as «class utf8»',
      'close access f',
      'end run'
    ].join('\n');
    await exec('/usr/bin/osacompile', ['-o', game, '-e', script]);
  } else if (process.platform === 'linux') {
    game = path.join(root, 'launch probe');
    await fs.writeFile(game, '#!' + process.execPath + '\n' +
      'require("node:fs").writeFileSync(' + JSON.stringify(output) + ', process.env.OSU_WEBSOCKET_SERVER);\n', { mode: 0o755 });
    await assert.rejects(startGame('linux', '/bin/false'), /立即退出/);
  } else {
    game = path.join(root, 'probe.exe');
    const source = path.join(root, 'Probe.cs');
    await fs.writeFile(source, [
      'using System;', 'using System.IO;', 'class Probe { static void Main() {',
      'File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "probe.txt"),',
      'Environment.GetEnvironmentVariable("OSU_WEBSOCKET_SERVER") ?? "missing"); }}'
    ].join('\n'));
    const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    await exec(csc, ['/nologo', '/target:winexe', '/out:' + game, source]);
  }
  await startGame(process.platform, game);
  let value;
  for (let attempt = 0; attempt < 150 && value !== '1'; attempt++) {
    try { value = (await fs.readFile(output, 'utf8')).replace(/^\uFEFF/, ''); } catch { /* the child may still be starting */ }
    if (value !== '1') await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(value, '1');
  assert.equal(process.env.OSU_WEBSOCKET_SERVER, before);
});
