'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const source = path.join(__dirname, '..', 'stable', 'reader.cs');
const output = path.join(__dirname, '..', 'stable', 'reader.exe');

function compileStableReader(input, destination, arch = 'x64') {
  const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(compiler, ['/nologo', '/codepage:65001', '/optimize+', '/target:exe', '/platform:' + arch, '/out:' + destination, input], { stdio: 'inherit' });
}

function buildStableReader() {
  if (process.env.STABLE_READER_BINARY) return path.resolve(process.env.STABLE_READER_BINARY);
  if (process.platform !== 'win32') throw new Error('交叉打包 Windows 版时，请通过 STABLE_READER_BINARY 提供同版的 Windows x64 选谱读取程序。');
  const existing = fs.statSync(output, { throwIfNoEntry: false });
  if (!existing || existing.mtimeMs < fs.statSync(source).mtimeMs) {
    const pending = output + '.' + process.pid + '.exe';
    try {
      compileStableReader(source, pending);
      fs.renameSync(pending, output);
    } finally {
      fs.rmSync(pending, { force: true });
    }
  }
  return output;
}

if (require.main === module && process.platform === 'win32') buildStableReader();

module.exports = { buildStableReader, compileStableReader };
