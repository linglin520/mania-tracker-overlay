# osu!stable 选谱读取

状态和当前谱面对象使用 rtosu-dataprovider 的 stable 字段布局，固定参考提交 `d4fb8cb6a0618e26ecfb3595d1bc6495ebb0b1b7`。本项目的辅助程序以普通权限读取同一 Windows 会话中的 32 位 `osu!.exe`，每次只返回界面状态和在线难度 ID。当前 `.osu` 文件的 `[General]` 用于识别原生 mania 难度。[稳定版签名](https://github.com/Raregendary/rtosu-dataprovider/blob/d4fb8cb6a0618e26ecfb3595d1bc6495ebb0b1b7/profiles/stable.json) · [谱面字段](https://github.com/Raregendary/rtosu-dataprovider/blob/d4fb8cb6a0618e26ecfb3595d1bc6495ebb0b1b7/src/beatmap.rs) · [osu! 配置说明](https://osu.ppy.sh/wiki/en/Client/Program_files/User_configuration_file)

参考项目以 MIT 许可发布。[许可证](LICENSE.rtosu.txt)
