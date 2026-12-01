# Mania Tracker 玩家统计浮层

在 Windows x64 上玩 osu!stable 或 osu!lazer 时，可以在游戏画面上查询 Mania Tracker 的玩家统计。浮层是单独运行的置顶窗口，两个客户端使用同一个程序。

<p>
  <img src="docs/guide.png" width="280" alt="首次启动的四键轨道新手指南">
  <img src="docs/player-panel.png" width="280" alt="玩家概况、键数排名和键型评级">
</p>

## 开始使用

1. 在 [GitHub Releases](https://github.com/linglin520/mania-tracker-overlay/releases/latest) 下载 `Mania-Tracker-Overlay-Windows-x64.zip`，解压整个文件夹，再运行其中的 `ManiaTrackerOverlay.exe`。直接下载这个便携版即可使用。
2. 在 osu! 里选择窗口化或无边框窗口。浮层依赖桌面窗口合成，独占全屏时请切换显示模式。
3. 首次打开会显示新手引导。可以用示例玩家试查，也可以直接输入自己的 osu! 用户名或数字用户 ID，按回车。要重看引导，点击标题栏的帮助按钮。
4. 按 **Ctrl + Alt + M** 呼出或收起面板，**Esc** 也能收起。面板打开时会接收键盘输入，收起后再开始打歌。可以拖动标题栏调整位置，也可以从任务栏重新打开它。

## 怎么看结果

| 区域 | 显示内容 |
| --- | --- |
| 玩家概况 | 用户名、osu! ID、国家或地区、总 PP、准确率、世界排名和国家或地区排名 |
| 键数排名 | 分开查看 4K、7K 的 PP 和排名。“—”表示站点没有提供对应数值 |
| 键型能力 | 点击键数切换评级，查看该玩家已有的 Stream、Chordjack、Technical 等能力，以及站点估算的 RC/LN 段位 |

“网站资料”会在默认浏览器打开这名玩家的 Mania Tracker 页面。在选歌或结算时查完，按 Esc 即可收起面板。

## 常见情况

- **游戏里看不到面板。** 在 osu! 的图形设置里选窗口化或无边框模式。通过任务栏打开面板，再把它拖到游戏所在的显示器上。下次用快捷键呼出时，面板会跟随鼠标所在的显示器。
- **快捷键被占用。** 程序会在启动时提示。仍然可以从任务栏呼出面板。释放占用组合键的应用后，重启浮层即可启用快捷键。
- **搜不到玩家。** 从 osu! 个人主页网址复制 `/users/` 后面的数字 ID，重新查询。若站点还没有资料，面板会显示相应提示。
- **看得到排名，技能栏却为空。** 两部分数据独立加载。玩家已有的概况会保留，技能评级的可用时间取决于 Mania Tracker。

## 数据来源

面板只在查询玩家时向 Mania Tracker 请求数据。简介和技能分别读取，技能暂未计算时仍可查看基本统计。结果使用站点快照，刚打完的成绩可能要等站点更新才会出现。上次成功查询的玩家名会保存在本机，方便下次打开。

[Mania Tracker](https://mania-tracker.com/) · [玩家资料示例](https://mania-tracker.com/player/linknm) · [站点源码](https://github.com/aleju03/mania-hub)

这是独立的第三方工具。项目代码使用 [MIT 许可证](LICENSE)。界面内置的 Nunito 字体遵循 [SIL Open Font License](docs/Nunito-OFL.txt)，打包的 Electron 和 Chromium 随附各自的许可文件。

## 从源码运行

使用 Node.js 24 LTS。在包含 `package.json` 的目录运行以下命令。

```sh
npm ci
npm start
```

运行 `npm test` 检查数据解析、错误处理及缓存，`npm run test:smoke` 检查 Electron 面板交互。在 Windows x64 上运行 `npm run package:win` 即可在 `dist/` 生成便携 ZIP。
