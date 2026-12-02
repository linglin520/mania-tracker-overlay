# Mania Tracker 选谱与玩家统计浮层

在 osu!mania 选歌界面切换难度，浮层会按当前谱面 ID 显示 Mania Tracker 的原速总评、估算段位和键型分项。切到「玩家统计」还能查玩家的 PP 和排名。Linux 和 macOS 上配合 osu!lazer 使用，Windows 上可配合 osu!stable 或 osu!lazer 使用。

<p>
  <img src="docs/beatmap.png" width="280" alt="当前谱面的封面、原速难度总评和分项评级">
  <img src="docs/player-panel.png" width="280" alt="玩家概况、键数排名和键型评级">
</p>

## 下载与安装

| 电脑 | 下载 | 呼出或收起 |
| --- | --- | --- |
| Apple 芯片 Mac（M 系列，arm64） | [macOS Apple Silicon 版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-macOS-arm64.zip) | **Control + Option + M** |
| Intel Mac（x86_64） | [macOS Intel 版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-macOS-x64.zip) | **Control + Option + M** |
| Windows x64 | [Windows 便携版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-Windows-x64.zip) | **Ctrl + Alt + M** |
| Linux x86_64 | [Linux 原生版](https://github.com/linglin520/mania-tracker-overlay/releases/latest/download/Mania-Tracker-Overlay-Linux-x64.tar.gz) | **Ctrl + Alt + M** |

**macOS 13 Ventura 或更新版本。** 在苹果菜单的「关于本机」查看芯片或处理器型号，选对应的 ZIP。解压后，将 `Mania Tracker Overlay.app` 拖入「应用程序」并打开。发行包采用本地签名，尚未经过 Apple 公证。如果系统首次打开时提示无法验证开发者，请先确认下载来源，再到「系统设置 → 隐私与安全性」为这个应用选择「仍要打开」。[Apple 的打开说明](https://support.apple.com/zh-cn/102445)

**Windows。** 解压整个文件夹，运行其中的 `ManiaTrackerOverlay.exe`。

**Linux。** 在下载目录执行下面两行，或通过文件管理器解压后打开 `ManiaTrackerOverlay`。如果想从应用菜单启动，将解压的文件夹放到常用位置，再运行里面的 `install-desktop.sh`。这会为当前用户和这份程序注册桌面入口。

```sh
tar -xzf Mania-Tracker-Overlay-Linux-x64.tar.gz
./Mania-Tracker-Overlay/ManiaTrackerOverlay
```

X11 支持置顶和全局快捷键。在 Wayland 下，置顶和窗口位置由桌面环境管理，全局快捷键取决于桌面对快捷键门户的支持和授权。安装桌面入口后若快捷键仍不可用，可从应用菜单重新呼出，或再次运行同一个程序。

## 在浮层内更新

从 v0.2.4 开始，打开「关于 → 检查更新」，发现新版后点「下载并安装」。浮层会下载当前系统和 CPU 对应的 GitHub 发行包，显示进度，核对大小和 SHA-256，准备好后自动重启浮层。想打完这局再更新，可以取消勾选「下载完成后自动重启浮窗」，点「仅下载」，在本次退出浮窗前择时点「重启并更新」。

升级会保留玩家记录和设置。请把 Windows 或 Linux 版放在解压得到的独立 `Mania-Tracker-Overlay` 文件夹内，macOS 版从可写位置运行 `.app`。如果安装目录只读、混有自己的文件或没有匹配的发行包，在「关于」打开 GitHub 下载页即可手动更新。

**v0.2.3 用户首次升级**需要用旧版的「前往下载」安装 v0.2.4。此后的版本可以直接在浮层里升级。[发行下载页](https://github.com/linglin520/mania-tracker-overlay/releases/latest)

## 跟随游戏选谱

**osu!lazer（Linux、Mac 和 Windows）**。如果游戏已经打开，先正常退出。打开浮层，在「当前谱面」点「启动 osu!lazer」。这个入口只为本次启动设置 `OSU_WEBSOCKET_SERVER=1`，用来启用游戏自带的本地选谱接口。Linux 上可选择官方 `osu.AppImage`，并在文件属性里赋予它执行权限。进入 mania 选歌界面，再切换到另一个难度，面板会跟着更新。请使用支持选谱消息的新版 lazer，本项目使用官方 2026.1117.0-lazer 验证。平时也可以用同样的环境变量自行启动游戏。[osu!lazer 桌面端实现](https://github.com/ppy/osu/tree/2026.1117.0-lazer/osu.Desktop/IPC)

**osu!stable（Windows）**。正常打开游戏和浮层，在 mania 选歌界面切换难度。浮层内置的只读选谱器会显示「跟随 osu!stable」和当前难度 ID，默认不使用 tosu。请让游戏和浮层都以普通用户身份运行。如果更新游戏后暂时无法识别，可以在「当前谱面」粘贴具体难度链接。已经使用 tosu 的玩家也可以退出浮层，再用 `ManiaTrackerOverlay.exe --tosu` 启动以允许回退到本机端口 24050。

**手动查谱。** 可以直接输入难度 ID，例如 `5280625`，也可以粘贴 [带具体难度的 osu! 链接](https://osu.ppy.sh/beatmapsets/2425833#mania/5280625)。同一首歌的各个难度有各自的 ID。手查时面板会停在这张谱，恢复跟随后会回到游戏当前的选择。

谱面卡的星数是 osu! 星级，大号数字是 Mania Tracker 在所选倍速下的难度总评。评级区另列出站点提供的段位和分项，如 LN、耐力和技巧。默认查询原速 1.00×。切换到 0.75× 或 1.50× 会向站点查询该倍速的评级。未上传的本地图没有可查询的线上难度 ID。已上传但尚未收录或分析的图，会显示对应的数据状态。[示例谱面的 Mania Tracker 原页](https://mania-tracker.com/maps?map=5280625)

## Rework 星级

打开顶部的「Rework」，在游戏里切换谱面或同一首歌的难度。这一页始终跟随游戏，即使「当前谱面」页正停在手动查询的图上。结果卡显示 Rework 星级、长条占比（LN%）、键数、Mods 和参考段位。下方的键型条以本图显示的最大分组为基准，子类型旁的百分比表示它在该组中的占比。

例如《magical, very magical world》的具体难度 `5280625`，原速 osu! 为 **8.59★**，Rework 为 **7.69★**。切到 0.75× 后，两项分别是 **7.06★** 和 **6.14★**。同一首歌的其他难度有各自的结果。[这张谱的站方数据](https://api.mania-tracker.com/api/snapshots/map-search-entry?beatmapId=5280625)

| 参数 | 用法 |
| --- | --- |
| 倍速 | 快选 HT（0.75×）、NM（1.00×）或 DT（1.50×）。也可以输入 0.25× 到 3.00× 的自定义值，最多三位小数。NC 与 DT 的分析倍速相同，DC 与 HT 相同。 |
| 判定难度（OD） | 选择谱面原值、HR、EZ，或输入 −15 到 15 的数值。 |
| 长条转换 | 保留原谱、用 IN 反转，或用 HO 移除长条。星级和 LN% 会随转换重新计算。 |

例如，上面的谱面选择 **1.25×、OD 8.5** 后，Rework 为 **9.32★**。只要游戏仍选中这张谱，切换页签会保留参数。换到另一张谱时，Rework 会回到原速、谱面原 OD 和无转换。osu! 对比星级只在有同条件数据时显示。有同条件的 Mania Tracker 估段时优先显示站点结果。需要本机估段时，使用 Rework 的参考表，并标明来源。键型分组沿用插件对原谱的分析，因此用 HO 看星级时仍能查阅原谱有哪些长条键型。

浮层综合使用 Mania Tracker 的已发布数据和从 osu! 下载的公开 `.osu` 文件。本机星级计算支持 1K 至 10K，内置参考段位表覆盖 4K、6K 和 7K。未上传的本地图缺少线上难度 ID，面板会提示重新选谱。交互和结果卡参考 NoneBot 的 `/rework` 命令。[NoneBot 参数与结果卡](https://github.com/LeoBlackMT/nonebot-plugin-osumania-toolkit/tree/68c35697046ccc7f69bc09d84473d022d1bc27a6) · [本地分析器来源](https://github.com/LeoBlackMT/osumania_map_analyser/tree/67ac6a8ee64a79e854274365e323be8cd9291874)

<img src="docs/rework.png" width="320" alt="Rework 页随游戏选谱，对比原速 osu! 8.59 星和 Rework 7.69 星">

Rework 徽章按重算星数分色，例如 0.00★ 使用浅蓝、6.89★ 使用紫色，缺少数据时显示灰色「—」。

## 游玩时的性能

进入打歌后，浮层暂停自动查图和本地 Rework 分析，返回选歌后显示最新难度。在「关于 → 游玩设置」勾选「开打时自动收起浮窗」，开打时面板会收起，用快捷键即可随时呼回。按 Esc 收起面板会断开选谱连接并取消进行中的本地计算。连续切图或改倍率时，只保留最新的请求。本地计算最多使用一个工作线程，谱面文本缓存按每个字符编码单元两字节计算，上限为 6 MiB。

## 看这张谱的成绩，或找下一首

- **查自己在这张谱排第几。** 先去「玩家统计」输入自己的用户名并查询，再回「当前谱面」打开「成绩」。面板按 Mania Tracker 的站方名次显示前十名，也会显示所选玩家的个人成绩。常规榜使用 lazer 准确率排序。即使排在前十名之外，也能查看站点返回的个人名次。无需登录，也可以查朋友。切换评级预览倍速不会筛选成绩榜。
- **找同类练习谱。** 在「谱面信息」抽取相似谱面。浮层从 Mania Tracker 的收藏池中抽选，再核对每个具体难度的键数、主键型和原速 osu! 星级。星级范围是当前谱面上下各 1★，最多显示三个不同谱面集。符合条件的图较少时会少于三张。点一张即可预览评级，点「恢复跟随」回到游戏当前选中的难度。

<img src="docs/scoreboard.png" width="320" alt="实例谱面的常规榜，展示站方名次、Mods、准确率和 PP">

## 查询玩家

1. 在 osu! 里选择窗口化或无边框窗口，打开浮层。macOS 也可以从程序坞重新呼出，Windows 可以使用任务栏。
2. 切到「玩家统计」，输入自己的 osu! 用户名或数字用户 ID 并按回车。要重看引导，点标题栏的「指南」。
3. 用上表的快捷键切换浮层，或按 **Esc** 收起。面板打开时会接收键盘输入，收起后再开始打歌。拖动标题栏可以调整位置。

## 怎么看结果

| 区域 | 显示内容 |
| --- | --- |
| 玩家概况 | 用户名、osu! ID、国家或地区、总 PP、准确率、世界排名和国家或地区排名 |
| 键数排名 | 分开查看 4K、7K 的 PP 和排名。“—”表示站点没有提供对应数值 |
| 键型能力 | 点击键数切换评级，查看该玩家已有的 Stream、Chordjack、Technical 等能力，以及站点估算的 RC/LN 段位 |

“网站资料”会在默认浏览器打开这名玩家的 Mania Tracker 页面。在选歌或结算时查完，按 Esc 即可收起面板。

## 常见情况

- **更新时断电，安装位置找不到程序。** 查看原安装位置旁以 `.mania-overlay-update-` 开头的隐藏目录。如果其中有 `backup` 且原安装位置确实为空，将 `backup` 移回原处并改回原程序目录名（Mac 上为原来的 `.app` 名称），即可重新打开旧版。

- **游戏里看不到面板。** 在 osu! 的图形设置里选窗口化或无边框模式。把鼠标移到游戏所在的显示器，再用快捷键呼出面板。
- **快捷键被占用。** 程序会在启动时提示。仍然可以通过程序坞或任务栏打开它。释放占用组合键的应用后，重启浮层即可启用快捷键。
- **搜不到玩家。** 从 osu! 个人主页网址复制 `/users/` 后面的数字 ID，重新查询。若站点还没有资料，面板会显示相应提示。
- **看得到排名，技能栏却为空。** 两部分数据独立加载。玩家已有的概况会保留，技能评级的可用时间取决于 Mania Tracker。

## 数据来源

开启跟随后，浮层从本机游戏读取选中的难度 ID，使用这个 ID 向 Mania Tracker 查询谱面资料，并从 osu! 图片服务载入封面。查询玩家会分别载入概况和技能。结果使用站点快照，刚打完的成绩可能要等站点更新才会出现。上次查询成功的玩家名，以及你手动选来查看成绩的玩家 ID 和名字，会保存在本机。

[Mania Tracker](https://mania-tracker.com/) · [玩家资料示例](https://mania-tracker.com/player/linknm) · [站点源码](https://github.com/aleju03/mania-hub)

这是独立的第三方工具。项目代码使用 [MIT 许可证](LICENSE)。界面内置的 Nunito 字体遵循 [SIL Open Font License](docs/Nunito-OFL.txt)，打包的 Electron 和 Chromium 随附各自的许可文件。


谱面评级、键型占比和估段的呈现沿用 Mania Tracker 的公开规则。谱面封面由 osu! 提供，权利归原作者。[Mania Tracker 显示规则源码](https://github.com/aleju03/mania-hub/blob/c3d58b07d6cadf73d96c3673e78456b09c3b0424/src/components/maps/SearchCard.tsx#L283) · [上游 MIT 许可](docs/Mania-Tracker-MIT.txt)

## 从源码运行

使用 Node.js 24 LTS。在包含 `package.json` 的目录运行以下命令。

```sh
npm ci
npm start
```

运行 `npm test` 检查数据解析、错误处理和缓存，运行 `npm run test:smoke` 检查 Electron 面板交互。macOS 使用与芯片架构匹配的 Node.js，运行 `npm run package:mac` 可以在 `dist/` 生成当前架构的 ZIP。Windows x64 使用 `npm run package:win`，Linux x86_64 使用 `npm run package:linux`。
