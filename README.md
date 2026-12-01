# Mania Tracker 玩家统计浮层

在选歌或结算时打开浮层，就能查询 Mania Tracker 的玩家统计。macOS 上配合 osu!lazer 使用，Windows 上可配合 osu!stable 或 osu!lazer 使用。

<p>
  <img src="docs/guide.png" width="280" alt="首次启动的四键轨道新手指南">
  <img src="docs/player-panel.png" width="280" alt="玩家概况、键数排名和键型评级">
</p>

## 下载与安装

| 电脑 | 下载 | 呼出或收起 |
| --- | --- | --- |
| Apple 芯片 Mac（M 系列，arm64） | [macOS Apple Silicon 版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-macOS-arm64.zip) | **Control + Option + M** |
| Intel Mac（x86_64） | [macOS Intel 版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-macOS-x64.zip) | **Control + Option + M** |
| Windows x64 | [Windows 便携版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-Windows-x64.zip) | **Ctrl + Alt + M** |

**macOS 13 Ventura 或更新版本。** 在苹果菜单的「关于本机」查看芯片或处理器型号，选对应的 ZIP。解压后，将 `Mania Tracker Overlay.app` 拖入「应用程序」并打开。发行包采用本地签名，尚未经过 Apple 公证。如果系统首次打开时提示无法验证开发者，请先确认下载来源，再到「系统设置 → 隐私与安全性」为这个应用选择「仍要打开」。[Apple 的打开说明](https://support.apple.com/zh-cn/102445)

**Windows。** 解压整个文件夹，运行其中的 `ManiaTrackerOverlay.exe`。

## 第一次查询

1. 在 osu! 里选择窗口化或无边框窗口，打开浮层。macOS 也可以从程序坞重新呼出，Windows 可以使用任务栏。
2. 在新手引导中点「试查 linknm」，或输入自己的 osu! 用户名或数字用户 ID 并按回车。要重看引导，点标题栏的「指南」。
3. 用上表的快捷键切换浮层，或按 **Esc** 收起。面板打开时会接收键盘输入，收起后再开始打歌。拖动标题栏可以调整位置。

## 怎么看结果

| 区域 | 显示内容 |
| --- | --- |
| 玩家概况 | 用户名、osu! ID、国家或地区、总 PP、准确率、世界排名和国家或地区排名 |
| 键数排名 | 分开查看 4K、7K 的 PP 和排名。“—”表示站点没有提供对应数值 |
| 键型能力 | 点击键数切换评级，查看该玩家已有的 Stream、Chordjack、Technical 等能力，以及站点估算的 RC/LN 段位 |

“网站资料”会在默认浏览器打开这名玩家的 Mania Tracker 页面。在选歌或结算时查完，按 Esc 即可收起面板。

## 常见情况

- **游戏里看不到面板。** 在 osu! 的图形设置里选窗口化或无边框模式。把鼠标移到游戏所在的显示器，再用快捷键呼出面板。
- **快捷键被占用。** 程序会在启动时提示。仍然可以通过程序坞或任务栏打开它。释放占用组合键的应用后，重启浮层即可启用快捷键。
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

运行 `npm test` 检查数据解析、错误处理和缓存，运行 `npm run test:smoke` 检查 Electron 面板交互。macOS 使用与芯片架构匹配的 Node.js，运行 `npm run package:mac` 可以在 `dist/` 生成当前架构的 ZIP。Windows x64 的打包命令是 `npm run package:win`。
