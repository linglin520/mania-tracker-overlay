'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { inflateRawSync } = require('node:zlib');

const product = 'Mania-Tracker-Overlay';
const maxArchiveBytes = 768 * 1024 * 1024;
const maxContentsBytes = 1024 * 1024 * 1024;
const maxEntries = 4096;
const run = promisify(execFile);
const utf8 = new TextDecoder('utf-8', { fatal: true });

function invalidArchive() {
  return new Error('发行包结构不符或包含不安全的路径，请手动下载更新。');
}

function safePath(name, platform) {
  if (platform === 'win32') name = name.replaceAll('\\', '/');
  name = name.replace(/\/$/, '');
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f\u007f]/.test(part) ||
      (platform === 'win32' && (/[<>"|?*]|[. ]$/.test(part) || /^(?:AUX|CON|NUL|PRN|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))))) {
    throw invalidArchive();
  }
  if (parts[0] !== product && !(platform === 'darwin' && parts[0] === '__MACOSX' &&
       (parts.length === 1 || parts[1] === product))) throw invalidArchive();
  return name;
}

function validateEntries(entries, platform) {
  if (!entries.length || entries.length > maxEntries ||
      entries.reduce((sum, entry) => sum + entry.size, 0) > maxContentsBytes) throw invalidArchive();
  const key = name => platform === 'linux' ? name : name.normalize('NFC').toLowerCase();
  const files = new Map();
  const aliasPrefixes = new Map();
  for (const { name, type } of entries) {
    if (files.has(key(name))) throw invalidArchive();
    files.set(key(name), type);
    for (let prefix = name; prefix !== '.'; prefix = path.posix.dirname(prefix)) {
      const normalized = key(prefix);
      if (aliasPrefixes.has(normalized) && aliasPrefixes.get(normalized) !== prefix) throw invalidArchive();
      aliasPrefixes.set(normalized, prefix);
    }
  }
  for (const { name } of entries) {
    for (let parent = path.posix.dirname(name); parent !== '.'; parent = path.posix.dirname(parent)) {
      const type = files.get(key(parent));
      if (type && type !== 'directory') throw invalidArchive();
    }
  }
}

async function listTar(archive) {
  const { stdout } = await run('/bin/tar', ['--list', '--verbose', '--gzip', '--numeric-owner',
    '--quoting-style=escape', '--file', archive], {
    env: { ...process.env, LC_ALL: 'C.UTF-8', TAR_OPTIONS: '' }, maxBuffer: 4 * 1024 * 1024, timeout: 60_000,
  });
  const entries = stdout.replace(/\n$/, '').split('\n').map(line => {
    const parsed = /^([d-])[rwx-]{9} +\d+\/\d+ +(\d+) +\d{4}-\d\d-\d\d \d\d:\d\d (.+)$/.exec(line);
    if (!parsed) throw invalidArchive();
    const [, type, size, filename] = parsed;
    return { name: safePath(filename, 'linux'), type: type === 'd' ? 'directory' : 'file', size: Number(size) };
  });
  validateEntries(entries, 'linux');
}

async function readAt(file, size, offset) {
  const buffer = Buffer.alloc(size);
  if ((await file.read(buffer, 0, size, offset)).bytesRead !== size) throw invalidArchive();
  return buffer;
}

function validateZipExtra(extra) {
  for (let offset = 0; offset < extra.length;) {
    if (offset + 4 > extra.length) throw invalidArchive();
    const kind = extra.readUInt16LE(offset);
    const size = extra.readUInt16LE(offset + 2);
    offset += 4 + size;
    // The published packages have neither ZIP64 metadata nor alternate Unicode paths.
    if (offset > extra.length || kind === 0x0001 || kind === 0x7075) throw invalidArchive();
  }
}

async function verifyMacLink(file, name, offset, method, compressed, size, centralStart) {
  if (size > 1024 || compressed > 2048 || offset + 30 > centralStart) throw invalidArchive();
  const local = await readAt(file, 30, offset);
  if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(8) !== method) throw invalidArchive();
  const dataStart = offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  if (dataStart + compressed > centralStart) throw invalidArchive();
  const data = await readAt(file, compressed, dataStart);
  const dest = utf8.decode(method === 8 ? inflateRawSync(data, { maxOutputLength: 1024 }) : data);
  const framework = /^Mania-Tracker-Overlay\/Mania Tracker Overlay\.app\/Contents\/Frameworks\/[^/]+\.framework\/(.+)$/.exec(name);
  if (!framework || /[\\\u0000-\u001f\u007f]/.test(dest)) throw invalidArchive();
  const relative = framework[1];
  if (relative === 'Versions/Current') {
    if (!/^[A-Za-z0-9_-]+$/.test(dest)) throw invalidArchive();
  } else if (relative.includes('/') || dest !== 'Versions/Current/' + relative) throw invalidArchive();
}

async function listZip(archive, length, platform) {
  const file = await fs.open(archive, 'r');
  try {
    const tail = await readAt(file, Math.min(length, 65_557), Math.max(0, length - 65_557));
    let end = tail.length - 22;
    for (; end >= 0; end--) {
      if (tail.readUInt32LE(end) === 0x06054b50 && tail.readUInt16LE(end + 20) === tail.length - end - 22) break;
    }
    if (end < 0 || tail.readUInt32LE(end + 4) !== 0) throw invalidArchive();
    const count = tail.readUInt16LE(end + 10);
    const size = tail.readUInt32LE(end + 12);
    const start = tail.readUInt32LE(end + 16);
    if (count !== tail.readUInt16LE(end + 8) || count > maxEntries || size > 4 * 1024 * 1024 ||
        start + size !== length - tail.length + end) throw invalidArchive();
    const central = await readAt(file, size, start);
    const entries = [];
    let cursor = 0;
    while (cursor < central.length && entries.length < count) {
      if (cursor + 46 > size || central.readUInt32LE(cursor) !== 0x02014b50) throw invalidArchive();
      const header = central.subarray(cursor, cursor + 46);
      const flags = header.readUInt16LE(8);
      const method = header.readUInt16LE(10);
      const compressed = header.readUInt32LE(20);
      const uncompressed = header.readUInt32LE(24);
      const filenameBytes = header.readUInt16LE(28);
      const extraBytes = header.readUInt16LE(30);
      const commentBytes = header.readUInt16LE(32);
      const attributes = header.readUInt32LE(38);
      const unixType = (attributes >>> 16) & 0xf000;
      const localStart = header.readUInt32LE(42);
      const next = cursor + 46 + filenameBytes + extraBytes + commentBytes;
      if (next > size || flags & 0x2041 || ![0, 8].includes(method) || header.readUInt16LE(34) !== 0 ||
          ![0, 0x4000, 0x8000, 0xa000].includes(unixType) || localStart + 30 + compressed > start) throw invalidArchive();
      const nameBytes = central.subarray(cursor + 46, cursor + 46 + filenameBytes);
      const centralExtra = cursor + 46 + filenameBytes;
      validateZipExtra(central.subarray(centralExtra, centralExtra + extraBytes));
      const filename = utf8.decode(nameBytes);
      const name = safePath(filename, platform);
      const local = await readAt(file, 30, localStart);
      const localNameStart = localStart + 30;
      const localExtraSize = local.readUInt16LE(28);
      if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== flags || local.readUInt16LE(8) !== method ||
          local.readUInt16LE(26) !== filenameBytes || localNameStart + filenameBytes + localExtraSize + compressed > start ||
          !(await readAt(file, filenameBytes, localNameStart)).equals(nameBytes)) throw invalidArchive();
      validateZipExtra(await readAt(file, localExtraSize, localNameStart + filenameBytes));
      let type = /[\\/]$/.test(filename) || unixType === 0x4000 || attributes & 0x10 ? 'directory' : 'file';
      if (unixType === 0xa000) {
        if (platform !== 'darwin') throw invalidArchive();
        await verifyMacLink(file, name, localStart, method, compressed, uncompressed, start);
        type = 'symlink';
      }
      if (type === 'directory' && uncompressed !== 0) throw invalidArchive();
      entries.push({ name, type, size: uncompressed });
      cursor = next;
    }
    if (cursor !== size || entries.length !== count) throw invalidArchive();
    validateEntries(entries, platform);
  } finally { await file.close(); }
}

function powershellPath() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

async function extractArchive(archive, destination, platform) {
  const { size } = await fs.stat(archive);
  if (size < 22 || size > maxArchiveBytes) throw invalidArchive();
  const options = { timeout: 120_000, maxBuffer: 1024 * 1024, windowsHide: true };
  if (platform === 'linux') {
    await listTar(archive);
    await run('/bin/tar', ['--extract', '--gzip', '--no-same-permissions', '--no-same-owner',
      '--no-acls', '--no-xattrs', '--no-selinux', '--file', archive, '--directory', destination], {
      ...options, env: { ...process.env, TAR_OPTIONS: '' },
    });
  } else {
    await listZip(archive, size, platform);
    if (platform === 'darwin') await run('/usr/bin/ditto', ['-x', '-k', archive, destination], options);
    else {
      await run(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
        '[IO.Compression.ZipFile]::ExtractToDirectory($env:MANIA_UPDATE_ARCHIVE, $env:MANIA_UPDATE_DESTINATION)'], {
        ...options, env: { ...process.env, MANIA_UPDATE_ARCHIVE: archive, MANIA_UPDATE_DESTINATION: destination },
      });
    }
  }
}

module.exports = { extractArchive, listZip, powershellPath, product };
