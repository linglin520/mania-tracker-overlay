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
          <button id="about-download-update" type="button" title="在默认浏览器中打开 GitHub 下载页" hidden>前往下载</button>
        </div>
        <p id="about-update-status" role="status"></p>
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

  const version = window.tracker?.version;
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
  const updateStatus = dialog.querySelector('#about-update-status');
  const updateMessages = {
    current: '当前版本无需更新。',
    unpublished: 'GitHub 暂无正式版本。',
    offline: '无法连接 GitHub，请检查网络后重试。',
    timeout: '连接 GitHub 超时，请重试。',
    error: '无法获取 GitHub 版本信息，请稍后重试。',
  };
  checkUpdate.addEventListener('click', async () => {
    if (checkUpdate.getAttribute('aria-disabled') === 'true') return;
    checkUpdate.setAttribute('aria-disabled', 'true');
    checkUpdate.textContent = '检查更新';
    downloadUpdate.hidden = true;
    updateStatus.textContent = '正在检查 GitHub…';
    let result;
    try { result = await window.tracker.checkForUpdates(); }
    catch { result = { status: 'error' }; }
    if (result.status === 'available') {
      updateStatus.textContent = '发现新版本 ' + result.version + '。';
      downloadUpdate.hidden = false;
    } else {
      updateStatus.textContent = updateMessages[result.status] ?? updateMessages.error;
      if (['offline', 'timeout', 'error'].includes(result.status)) checkUpdate.textContent = '重试检查';
    }
    checkUpdate.removeAttribute('aria-disabled');
  });
  downloadUpdate.addEventListener('click', async () => {
    if (downloadUpdate.hidden || checkUpdate.getAttribute('aria-disabled') === 'true') return;
    checkUpdate.setAttribute('aria-disabled', 'true');
    downloadUpdate.setAttribute('aria-disabled', 'true');
    try {
      await window.tracker.openLatestRelease();
      updateStatus.textContent = '已在默认浏览器中打开 GitHub 下载页。';
    } catch {
      updateStatus.textContent = '无法打开默认浏览器，请重试。';
    } finally {
      downloadUpdate.removeAttribute('aria-disabled');
      checkUpdate.removeAttribute('aria-disabled');
    }
  });

  const link = dialog.querySelector('#about-project');
  link.href = projectUrl;
  link.textContent = projectUrl;
  const linkStatus = dialog.querySelector('#about-link-status');
  link.addEventListener('click', async event => {
    event.preventDefault();
    const selection = window.getSelection();
    if (event.detail && selection && !selection.isCollapsed && selection.containsNode(link, true)) return;
    linkStatus.hidden = true;
    try { await window.tracker.openProject(); }
    catch { linkStatus.hidden = false; }
  });

  const close = dialog.querySelector('#about-close');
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
})();
