# 键型分析来源

`upstream` 中的 JavaScript 键型分析来自 Leo_Black 的 ManiaMapAnalyser，固定于提交 `67ac6a8ee64a79e854274365e323be8cd9291874`。谱面列映射复用 `rework-calc` 中的同版本模块。[上游源码](https://github.com/LeoBlackMT/osumania_map_analyser/tree/67ac6a8ee64a79e854274365e323be8cd9291874/ManiaMapAnalyser%20by%20Leo_Black/js/patterns) · [MIT 许可证](upstream/LICENSE)

`index.mjs` 按 NoneBot 的 `/mapview` 合并同名键型，按各聚类的原始时长加权计算子类占比，并保留重要性排序中最先出现的五种键型。分析使用原谱时轴，因此切换倍速时，这些不带 BPM 的分组数据保持一致。默认识别配置和 BPM 的半数取整规则也与该参考版本一致。[NoneBot 源码](https://github.com/LeoBlackMT/nonebot-plugin-osumania-toolkit/blob/68c35697046ccc7f69bc09d84473d022d1bc27a6/src/nonebot_plugin_osumania_toolkit/algorithm/mapview.py) · [MIT 许可证](https://github.com/LeoBlackMT/nonebot-plugin-osumania-toolkit/blob/68c35697046ccc7f69bc09d84473d022d1bc27a6/License)
