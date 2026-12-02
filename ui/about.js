(() => {
  const dialog = document.getElementById('about-dialog');
  const opener = document.getElementById('about-open');
  const projectUrl = 'https://github.com/linglin520/mania-tracker-overlay';

  // Static local markup. The installed version comes from the preload bridge.
  dialog.innerHTML = `
    <div class="about-top">
      <img src="icon.png" width="38" height="38" alt="">
      <div class="about-identity">
        <h2 id="about-title">关于 Mania Tracker Overlay</h2>
        <p id="about-version"></p>
      </div>
      <button id="about-close" type="button" aria-label="关闭关于" title="关闭">×</button>
    </div>
    <div class="about-body">
      <p class="about-intro">在 osu!mania 选歌时查看谱面难度、成绩榜和玩家统计。</p>
      <div class="about-updates">
        <div class="about-update-actions">
          <button id="about-check-update" type="button">检查更新</button>
          <button id="about-download-update" type="button" hidden>下载并安装</button>
          <button id="about-cancel-update" type="button" hidden>取消下载</button>
          <button id="about-install-update" type="button" hidden>重启并更新</button>
          <button id="about-open-release" type="button" title="在默认浏览器中打开 GitHub 下载页" hidden>手动下载</button>
        </div>
        <p id="about-update-status" role="status"></p>
        <label id="about-auto-install-option" class="about-toggle" hidden>
          <input id="about-auto-install" type="checkbox" checked>下载完成后自动重启浮窗
        </label>
        <div id="about-update-transfer" hidden>
          <progress id="about-update-progress" max="100" aria-label="更新下载进度"></progress>
          <span id="about-update-amount" aria-hidden="true"></span>
        </div>
      </div>
      <h3>游玩设置</h3>
      <label class="about-toggle"><input id="about-auto-hide" type="checkbox" aria-describedby="about-hide-hint">开打时自动收起浮窗</label>
      <p id="about-hide-hint">收起后停止跟图。用快捷键可以随时呼回。</p>
      <h3>声明</h3>
      <p>这是独立的社区工具，与 osu! 和 Mania Tracker 均无隶属关系。成绩和玩家统计来自 Mania Tracker 的公开数据。Rework 展示所选条件下的难度，段位估算仅供选谱参考。</p>
      <h3>开源与归属</h3>
      <p>本项目由鳕烩开发，以 MIT 许可开源。引用的 Mania Tracker 代码由 aleju03 以 MIT 许可发布。Rework 的参数和结果卡参考 NoneBot 的 /rework 命令，本地计算使用 Leo_Black 的 MIT 开源谱面分析器。</p>
      <h3>项目地址</h3>
      <a id="about-project" rel="external" draggable="false" title="在默认浏览器中打开项目"></a>
      <p id="about-link-status" hidden role="status">无法打开浏览器，可以复制上面的项目地址。</p>
    </div>`;

  const tracker = window.tracker;
  const version = tracker.version;
  const versionLabel = dialog.querySelector('#about-version');
  versionLabel.textContent = version ? '版本 ' + version : '';
  versionLabel.hidden = !version;

  const autoHide = dialog.querySelector('#about-auto-hide');
  const autoHideKey = 'maniaTracker.hideDuringPlay';
  try { autoHide.checked = localStorage.getItem(autoHideKey) === '1'; } catch { /* Use the default for this session. */ }
  autoHide.addEventListener('change', () => {
    try { localStorage.setItem(autoHideKey, autoHide.checked ? '1' : '0'); } catch { /* Keep the current session preference. */ }
  });

  const checkUpdate = dialog.querySelector('#about-check-update');
  const downloadUpdate = dialog.querySelector('#about-download-update');
  const cancelUpdate = dialog.querySelector('#about-cancel-update');
  const installUpdate = dialog.querySelector('#about-install-update');
  const openRelease = dialog.querySelector('#about-open-release');
  const autoInstallOption = dialog.querySelector('#about-auto-install-option');
  const autoInstall = dialog.querySelector('#about-auto-install');
  const updateButtons = [checkUpdate, downloadUpdate, cancelUpdate, installUpdate, openRelease];
  const updateStatus = dialog.querySelector('#about-update-status');
  const transfer = dialog.querySelector('#about-update-transfer');
  const progress = dialog.querySelector('#about-update-progress');
  const amount = dialog.querySelector('#about-update-amount');
  const close = dialog.querySelector('#about-close');
  const pendingActions = new Set();
  let update = { status: 'idle' };
  let eventRevision = 0;
  let feedback = '';
  const updateMessages = {
    idle: '',
    checking: '正在检查 GitHub…',
    current: '当前版本无需更新。',
    unpublished: 'GitHub 暂无正式版本。',
    offline: '无法连接 GitHub，请检查网络后重试。',
    timeout: '连接 GitHub 超时，请重试。',
    error: '无法获取 GitHub 版本信息，请稍后重试。',
    preparing: '正在准备更新…',
    installing: '正在重启浮窗并安装更新…',
  };

  function renderUpdate() {
    const { status, version: target, canInstall, retry, message, received, total } = update;
    const active = document.activeElement;
    checkUpdate.hidden = ['downloading', 'preparing', 'ready', 'installing'].includes(status);
    checkUpdate.textContent = ['offline', 'timeout', 'error'].includes(status) && !retry ? '重试检查' : '检查更新';
    downloadUpdate.hidden = !(canInstall && (status === 'available' || status === 'error' && retry === 'download'));
    if (retry === 'download') {
      downloadUpdate.textContent = autoInstall.checked ? '重试下载并安装' : '重试下载';
    } else {
      downloadUpdate.textContent = autoInstall.checked ? '下载并安装' : '仅下载';
    }
    autoInstallOption.hidden = downloadUpdate.hidden;
    cancelUpdate.hidden = status !== 'downloading';
    installUpdate.hidden = !(['ready', 'installing'].includes(status) || status === 'error' && retry === 'install');
    installUpdate.textContent = retry === 'install' ? '重试安装' : '重启并更新';
    openRelease.hidden = !(target && (status === 'available' && !canInstall || status === 'error'));
    for (const button of updateButtons) {
      const busy = pendingActions.has(button) ||
        button === checkUpdate && status === 'checking' ||
        button === installUpdate && status === 'installing';
      if (busy) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
    if (dialog.open && updateButtons.includes(active) && active.hidden) {
      const next = updateButtons.find(button => !button.hidden && !button.hasAttribute('aria-disabled'));
      (next ?? close).focus({ preventScroll: true });
    }

    let statusText = message ?? updateMessages[status];
    if (status === 'available') {
      statusText = '发现新版本 ' + target + '。' + (canInstall ? '' : '请在 GitHub 手动下载。');
    }
    if (status === 'downloading') statusText = '正在下载版本 ' + target + '…';
    if (status === 'ready') statusText = '版本 ' + target + ' 已准备好，可在本次退出前点「重启并更新」。';
    const text = [statusText, feedback].filter(Boolean).join(' ');
    if (text !== updateStatus.textContent) updateStatus.textContent = text;

    transfer.hidden = status !== 'downloading';
    if (!transfer.hidden) {
      if (total > 0) {
        const percent = Math.min(100, Math.floor(received * 100 / total));
        progress.value = percent;
        amount.textContent = percent + '%';
      } else {
        progress.removeAttribute('value');
        amount.textContent = (received / 1024 ** 2).toFixed(1) + ' MiB';
      }
    }
  }

  function acceptUpdate(state) {
    update = state;
    feedback = '';
    renderUpdate();
  }

  function bindUpdateAction(button, invoke, failure, success) {
    button.addEventListener('click', async () => {
      if (button.hidden || button.hasAttribute('aria-disabled')) return;
      const revision = eventRevision;
      pendingActions.add(button);
      feedback = '';
      renderUpdate();
      try {
        const state = await invoke();
        if (revision === eventRevision) {
          if (success) feedback = success;
          else update = state;
        }
      } catch {
        if (revision === eventRevision) feedback = failure;
      } finally {
        pendingActions.delete(button);
        renderUpdate();
      }
    });
  }

  bindUpdateAction(checkUpdate, tracker.checkForUpdates, '检查更新失败，请重试。');
  bindUpdateAction(downloadUpdate, () => tracker.downloadUpdate(autoInstall.checked), '无法开始下载，请重试。');
  bindUpdateAction(cancelUpdate, tracker.cancelUpdate, '无法取消下载，请重试。');
  bindUpdateAction(installUpdate, tracker.installUpdate, '无法开始安装，请重试。');
  bindUpdateAction(openRelease, tracker.openLatestRelease, '无法打开默认浏览器，请重试。', '已在默认浏览器中打开 GitHub 下载页。');
  autoInstall.addEventListener('change', renderUpdate);

  // A reply can arrive after a newer progress or cancellation event.
  tracker.onUpdateState(state => {
    eventRevision++;
    acceptUpdate(state);
  });
  tracker.getUpdateState().then(state => {
    if (eventRevision === 0) acceptUpdate(state);
  }).catch(() => {});

  const link = dialog.querySelector('#about-project');
  link.href = projectUrl;
  link.textContent = projectUrl;
  const linkStatus = dialog.querySelector('#about-link-status');
  link.addEventListener('click', async event => {
    event.preventDefault();
    const selection = window.getSelection();
    if (event.detail && selection && !selection.isCollapsed && selection.containsNode(link, true)) return;
    linkStatus.hidden = true;
    try { await tracker.openProject(); }
    catch { linkStatus.hidden = false; }
  });

  opener.addEventListener('click', () => {
    if (dialog.open) return;
    dialog.showModal();
    close.focus({ preventScroll: true });
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => opener.focus({ preventScroll: true }));
  // Escape belongs to this dialog while it is open. The next press goes to the overlay.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    dialog.close();
  });
  if (window.tracker.restoredAfterUpdate) opener.click();
})();
