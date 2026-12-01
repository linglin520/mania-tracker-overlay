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
