'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { readStableSelection, readStableOnce, startStableSelection } = require('../stable-selection.cjs');
const { compileStableReader } = require('../scripts/build-stable.cjs');

const waiting = { status: 'waiting', source: 'stable', beatmapId: null };
const chosen = beatmapId => ({ status: 'selected', source: 'stable', beatmapId });
const snapshot = (beatmapId, playing) => JSON.stringify({ status: 'selected', beatmapId, playing });

test('accepts only a complete game snapshot and exposes only selection fields', () => {
  assert.deepEqual(readStableSelection('{"status":"waiting"}'), waiting);
  assert.deepEqual(readStableSelection('{"status":"no-map","beatmapId":123}'), { ...waiting, status: 'no-map' });
  assert.deepEqual(readStableSelection('{"status":"unsupported","playing":true}'), { ...waiting, status: 'unsupported', playing: true });
  assert.deepEqual(readStableSelection('{"status":"unsupported"}'), { ...waiting, status: 'unsupported' });
  assert.deepEqual(readStableSelection(snapshot(123)), chosen(123));
  assert.deepEqual(readStableSelection(snapshot(456, true)), { ...chosen(456), playing: true });
  assert.deepEqual(readStableSelection('{"status":"selected","beatmapId":123,"file":"private","playing":"true"}'), chosen(123));
  for (const invalid of [null, 'null', '{', '{}', ' '.repeat(513), snapshot(0), snapshot(-1), snapshot(1.3), snapshot('1'), snapshot(2 ** 31)]) {
    assert.equal(readStableSelection(invalid), null);
  }
});

test('deduplicates selection, clears on helper failure, reconnects and ignores late data', async t => {
  const reported = [];
  const children = [];
  const stop = startStableSelection(value => reported.push(value), {
    platform: 'win32', retryMs: 1,
    launch() {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => { child.killed = true; };
      children.push(child);
      return child;
    },
  });
  t.after(stop);
  assert.deepEqual(reported, [waiting]);
  const first = children[0];
  const line = snapshot(123) + '\r\n';
  first.stdout.write(line.slice(0, 7));
  assert.deepEqual(reported, [waiting]);
  first.stdout.write(line.slice(7) + line);
  assert.deepEqual(reported, [waiting, chosen(123)]);
  first.emit('close');
  assert.deepEqual(reported, [waiting, chosen(123), waiting]);
  assert.equal(first.killed, true);
  for (let tries = 0; children.length < 2 && tries < 25; tries++) await delay(2);
  const second = children[1];
  assert.ok(second);
  first.stdout.write(snapshot(777) + '\n');
  second.stdout.write(snapshot(456) + '\n');
  assert.deepEqual(reported, [waiting, chosen(123), waiting, chosen(456)]);
  stop();
  assert.equal(second.killed, true);
  second.stdout.write(snapshot(888) + '\n');
  assert.deepEqual(reported, [waiting, chosen(123), waiting, chosen(456)]);
});

test('starts no helper outside Windows', () => {
  const reported = [];
  const stop = startStableSelection(value => reported.push(value), {
    platform: 'linux',
    launch() { assert.fail('Launched a Windows executable'); },
  });
  stop();
  assert.deepEqual(reported, [waiting]);
});

test('Windows helper follows a controlled 32-bit selection and confirms the original ruleset from disk', {
  skip: process.platform !== 'win32', timeout: 60000,
}, async t => {
  assert.deepEqual(await readStableOnce(), waiting, 'Without a game the reader exits normally');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mania-stable-fixture-'));
  let closeFixture;
  t.after(async () => {
    try { await closeFixture?.(); }
    finally { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); }
  });
  const executable = path.join(folder, 'osu!.exe');
  compileStableReader(path.join(__dirname, '..', 'stable', 'reader.test.cs'), executable, 'x86');
  const songs = path.join(folder, 'Custom songs 唱片');
  const map = path.join(songs, '测试歌曲');
  fs.mkdirSync(map, { recursive: true });
  fs.writeFileSync(path.join(folder, `osu!.${os.userInfo().username}.cfg`), `BeatmapDirectory = ${songs}\n`);
  for (const [name, mode] of [['难度.osu', 3], ['Second.osu', 3], ['Converted.osu', 0]]) {
    fs.writeFileSync(path.join(map, name), `\ufeffosu file format v14\r\n\r\n[General]\r\nMode: ${mode}\r\n\r\n[Metadata]\r\nMode: ${3 - mode}\r\n`);
  }

  const fixture = spawn(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(fixture, 'close');
  const lines = createInterface({ input: fixture.stdout, crlfDelay: Infinity });
  closeFixture = async () => { lines.close(); fixture.kill(); await exited; };
  const ready = async command => {
    const stage = command || 'startup';
    const ack = once(lines, 'line', { signal: AbortSignal.timeout(15000) });
    const interrupted = exited.then(([code, signal]) => {
      throw new Error(`osu! fixture exited during ${stage} (${signal || code})`);
    });
    if (command) fixture.stdin.write(command + '\n');
    const line = await Promise.race([ack, interrupted]).catch(error => {
      throw new Error(`Waiting for osu! fixture ${stage}`, { cause: error });
    });
    assert.deepEqual(line, ['ready'], stage);
  };
  await ready();
  assert.deepEqual(await readStableOnce(), chosen(123));
  for (const [command, expected] of [
    ['second', chosen(456)],
    ['play', { ...chosen(123), playing: true }],
    ['converted', { ...waiting, status: 'unsupported' }],
    ['converted-play', { ...waiting, status: 'unsupported', playing: true }],
    ['other-mode', { ...waiting, status: 'unsupported' }],
    ['local', { ...waiting, status: 'no-map' }],
    ['menu', { ...waiting, status: 'no-map' }],
  ]) {
    await ready(command);
    assert.deepEqual(await readStableOnce(), expected, command);
  }
  fixture.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readStableOnce(), waiting);
});
