'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { inventory, processExists, releaseLock } = require('./files.cjs');

const oldExitMillis = 60_000;
const healthMillis = 40_000;

async function waitUntil(check, timeout, signal) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await delay(120, undefined, { signal });
  }
  return false;
}

async function hasToken(file, token) {
  try { return await fs.readFile(file, 'utf8') === token; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function verifyTarget(directory, plan) {
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.dev !== plan.targetDev || info.ino !== plan.targetIno ||
      (plan.installedPaths && JSON.stringify(await inventory(directory)) !== JSON.stringify(plan.installedPaths))) {
    throw new Error('安装目录在准备更新后发生变化，已保留原文件。');
  }
}

function launch(plan, health) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MANIA_OVERLAY_UPDATE_PLAN;
  delete env.MANIA_OVERLAY_UPDATE_ACK;
  delete env.MANIA_OVERLAY_UPDATE_TOKEN;
  delete env.MANIA_OVERLAY_UPDATE_RESTORED;
  if (health) {
    env.MANIA_OVERLAY_UPDATE_ACK = health;
    env.MANIA_OVERLAY_UPDATE_TOKEN = plan.token;
  } else env.MANIA_OVERLAY_UPDATE_RESTORED = '1';
  const child = spawn(plan.executable, plan.args, { cwd: plan.target, env, detached: true, stdio: 'ignore' });
  const done = new Promise(resolve => {
    child.once('error', resolve);
    child.once('exit', (code, signal) => resolve(new Error(`程序在确认启动前结束（${code ?? signal}）。`)));
  });
  return { child, done };
}

async function stopUnconfirmed({ child, done }) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  // Track the direct child rather than looking up apps by filename or bundle ID.
  child.kill('SIGTERM');
  if (await Promise.race([done.then(() => true), delay(2500, false, { ref: false })])) return;
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  if (!await Promise.race([done.then(() => true), delay(3000, false, { ref: false })])) {
    throw new Error('新版仍在运行，旧版保留在更新备份中。');
  }
}

async function supervise(plan) {
  const marker = name => path.join(plan.stage, name);
  const log = text => fs.appendFile(marker('failure.log'), text + '\n', { mode: 0o600 }).catch(() => {});
  let previousMoved = false;
  let replacementMoved = false;
  let authorized = false;
  let instance;
  let failed = false;
  try {
    if (plan.oldPid !== process.ppid || !processExists(plan.oldPid)) throw new Error('原程序过早退出。');
    await verifyTarget(plan.target, plan);
    await fs.writeFile(marker('helper.pid'), String(process.pid), { flag: 'wx', mode: 0o600 });
    await fs.writeFile(marker('ready'), plan.token, { flag: 'wx', mode: 0o600 });
    if (!await waitUntil(() => hasToken(marker('go'), plan.token), 15_000)) throw new Error('更新没有收到安装授权。');
    authorized = true;
    if (!await waitUntil(() => !processExists(plan.oldPid), oldExitMillis)) throw new Error('原程序未退出，已取消安装。');
    await verifyTarget(plan.target, plan);
    await fs.rename(plan.target, marker('backup'));
    previousMoved = true;
    // Recheck the old tree after moving it so a late addition is preserved.
    await verifyTarget(marker('backup'), plan);
    await fs.rename(plan.candidate, plan.target);
    replacementMoved = true;
    instance = launch(plan, marker('health'));
    const waiting = new AbortController();
    try {
      const unhealthy = await Promise.race([
        instance.done,
        waitUntil(() => hasToken(marker('health'), plan.token), healthMillis, waiting.signal)
          .then(confirmed => confirmed ? null : new Error('新版未在时限内确认启动。')),
      ]);
      if (unhealthy && !await hasToken(marker('health'), plan.token)) throw unhealthy;
    } finally { waiting.abort(); }
    instance.child.unref();
  } catch (error) {
    failed = true;
    await log(error.message);
    try {
      if (instance) await stopUnconfirmed(instance);
      if (replacementMoved) await fs.rename(plan.target, marker('rejected'));
      if (previousMoved) {
        await fs.rename(marker('backup'), plan.target);
        previousMoved = false;
      }
      // Relaunch only after the previous process has actually exited.
      if (authorized && !processExists(plan.oldPid)) {
        const previous = launch(plan);
        previous.child.unref();
      }
    } catch (rollbackError) {
      await log(rollbackError.message);
    }
  } finally {
    if (authorized && !failed) await fs.rm(plan.stage, { recursive: true, force: true }).catch(() => {});
    else if (authorized && !previousMoved) {
      await fs.rm(marker('extracted'), { recursive: true, force: true }).catch(() => {});
      await fs.rm(marker('rejected'), { recursive: true, force: true }).catch(() => {});
    }
    // Keep the lock with an unrecovered backup to prevent another swap.
    if (authorized && (!failed || !previousMoved)) await releaseLock(plan.lock);
  }
}

fs.readFile(process.env.MANIA_OVERLAY_UPDATE_PLAN, 'utf8')
  .then(text => supervise(JSON.parse(text))).catch(() => { process.exitCode = 1; });
