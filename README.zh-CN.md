# OpenEdmStudio

**本地优先、配置驱动的多轨音频与电音工作站：内置双模曲库（10 首 5 轨 24-bit FLAC 分轨歌曲 + 1 首 6 轨合成电音）、三档工作台、实时 Web Audio DSP、48kHz WAV / 96k & 192k 24-bit FLAC 离线编译及多轨 MIDI 导出。**

用一份可读的声明式 JSON（`songs/*.json`）管理整首歌曲，在硬件风格的本地浏览器界面（或原生 macOS 桌面壳）中实时拧旋钮、切换混音预设、编排和弦与音序、校对逐字 `.lrc` 歌词，按 `⌘S` 原子回写磁盘配置，再离线渲染出母带音频。全程零第三方 npm 运行时依赖，100% 本地运行。

[English](./README.md) | 简体中文

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0EA5E9.svg?style=flat-square)](package.json)
[![Web Audio API](https://img.shields.io/badge/Audio-Web%20Audio%2048kHz-F59E0B.svg?style=flat-square)](public/engine.js)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](LICENSE)

[技术规格](./docs/SPEC.md) · [贡献指南](./CONTRIBUTING.md) · [安全策略](./SECURITY.md)

---

## 当前全部能力

1. **双模曲库（共 11 首，全部通过 Schema 校验）**：
   - **10 首多轨分轨歌曲**：每首包含 5 轨 24-bit FLAC 无损分轨与同步逐字 `.lrc` 歌词（支持点句跳播、CJK 智能无多余空格拼词、`±0.1s` 时间轴偏移微调及 `.lrc`/`.srt` 导入编辑）。
   - **1 首合成器电音（`neon-protocol`）**：`F minor · 126 BPM · 72 小节` 6 轨 Melodic Techno，纯 JSON 驱动合成参数、音序样式与段落编排。
2. **三档工作台（`新手 Jam / 标准 Studio / 专家 Pro`）**：
   - **`新手 Jam`**：精简顶栏操作（隐藏 `JSON` / 重载 / 另存为 / MIDI / 编排与自动化开关），首屏突出 4 颗 Macro 大旋钮、5 套一键混音预设、和弦助手快捷入口与简洁音量条。
   - **`标准 Studio`**：完整混音台通道条、多轨波形选区、编排矩阵、SVG 自动化曲线、对齐 16 步音序器与单轨钢琴卷帘。
   - **`专家 Pro`**：在主舞台增加可切换的 **`母带与声学仪表台`**。
3. **4 颗 Macro 宏观旋钮与 5 套一键混音预设**：
   - **Macro 旋钮**：`能量 (Energy)`、`空间 (Space)`、`温暖 (Warmth)`、`抽吸 (Pump)`，基于当前歌曲基准快照（`macroBaseSong`）平滑缩放真实 DSP 参数，反复拖动不漂移。
   - **5 套一键混音预设**：`平衡原味`、`人声清亮`、`纯伴奏 / 去人声`、`俱乐部重低音`、`深夜大厅`。
4. **和弦助手、鬼影音符与键盘即弹即录**：
   - **和弦助手**：内置 4 套经典进行（`melodic-dark` `i–VI–III–VII`、`emotional-pop` `I–V–vi–IV`、`city-pop` `IVmaj7–iii7–vi7–ii7`、`phrygian-rave` `i–bII–bVII–i`），自动移调至当前歌曲调式，支持卡片试听与一键写入 Pad/Bass/Arp 音序。
   - **钢琴卷帘鬼影音符（Ghost Notes）**：支持调式锁（Scale Lock + 折叠调内音），在背景柔和标注当前段落 `Pad` 和弦组成音，附一键移调（`±1 / ±12`）与对齐力度条。
   - **电脑键盘即弹即录与灵感回溯（Flashback Capture，`🎹 键琴`）**：开启后将 `A S D F G H J K` 映射到当前调式 8 个音高，实时弹奏并记录进最近 16 拍环形缓冲，点击「回溯写入」量化落盘到当前 Pattern。
5. **多轨波形 Region 循环与 `1x/2x/4x` 缩放**：
   - 单击波形跳播，按住拖动创建琥珀色 **Region 循环选区**（附 `清除循环` 按钮）。
   - 支持 `1x / 2x / 4x` 水平缩放与横向滚动，方便精细调整选区起止边界。
6. **专家母带与声学仪表台（`专家 Pro`）**：
   - 滚动估算响度历史图（标注 `-14 LUFS 流媒体` / `-8 LUFS 俱乐部` 参考线）、实时 FFT 频谱、时域示波。
   - 真实 L/R 双通道 **立体声矢量示波器（Lissajous XY）** 与 **相位相关性条（`-1.0 … 0 … +1.0`）**。
   - **母带效果旁通 A/B** 开关（实时对比混响/延迟/饱和与干声）与 **按需 Web MIDI 键盘接入**（仅用户点击后调用 `navigator.requestMIDIAccess()`）。
7. **一致的实时监听与多档离线导出**：
   - 实时播放（`AudioContext`）与离线渲染（`OfflineAudioContext`）共用同一份 ~110 节点常驻音色池 DSP 引擎（`public/engine.js`）。
   - 导出规格如实标注：默认 **`原生 48kHz / 16-bit WAV`**；可选 **`96kHz / 24-bit FLAC`**（`hires`）或 **`192kHz / 24-bit FLAC`**（`master192`，含母带润色 + 升采样），同时支持 320 kbps MP3（需本机 `ffmpeg`）与多轨 SMF Type 1 `.mid`。若母带处理或 MP3 转码发生降级（`masterNote` / `mp3Note`），导出弹窗显式标黄告警。
8. **右侧严格互斥抽屉与安全编辑流**：
   - `歌词栏 | 和弦助手 | JSON` 严格互斥（打开其一自动收起其余两栏；新手档隐藏 `JSON`）。
   - `A`/`B` 混音快照各自维护独立撤销/重做栈；「另存为」与「新增自动化轨」均使用硬件风格暗色 Modal（无 `window.prompt()`）。

---

## 系统架构

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/openedmstudio-architecture.dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/openedmstudio-architecture.light.png">
  <img alt="OpenEdmStudio 系统架构图" src="docs/architecture/openedmstudio-architecture.light.png" width="100%">
</picture>

> 在浏览器中打开交互式架构图：[`docs/architecture/openedmstudio-architecture.html`](docs/architecture/openedmstudio-architecture.html)（矢量图：[Light SVG](docs/architecture/openedmstudio-architecture.light.svg) · [Dark SVG](docs/architecture/openedmstudio-architecture.dark.svg)）。完整设计见 [`docs/SPEC.md`](docs/SPEC.md)。

---

## 核心工作流

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/openedmstudio-workflow.dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/openedmstudio-workflow.light.png">
  <img alt="OpenEdmStudio 编曲与编译工作流" src="docs/architecture/openedmstudio-workflow.light.png" width="100%">
</picture>

> 交互式工作流图：[`docs/architecture/openedmstudio-workflow.html`](docs/architecture/openedmstudio-workflow.html)（[Light SVG](docs/architecture/openedmstudio-workflow.light.svg) · [Dark SVG](docs/architecture/openedmstudio-workflow.dark.svg)）。

1. **选择/编写配置**：在顶部下拉框分组选择 10 首多轨分轨歌或 `neon-protocol`，或在 `songs/` 下新建合法 JSON。
2. **实时调音与编曲**：按 `Space` 播放，使用 4 颗 Macro 旋钮 / 5 套混音预设、Region 选区循环、和弦助手或 `🎹 键琴` 灵感回溯进行调整，也可切到 `专家 Pro` 查看母带仪表。
3. **校验并原子落盘**：按 `⌘S`（或点「保存配置」）通过 `validateSong()` 强校验后以 `.tmp` 原子写回磁盘；非法配置返回 HTTP `400`，不覆盖原文件。
4. **一键编译导出**：点击「编译导出」（默认 `原生 48kHz / 16-bit WAV`，可选 `96k/24b` 或 `192k/24b FLAC` 母带润色+升采样），或在终端运行 `npm run compile`。

---

## 快速开始

### 环境要求

- **Node.js 20+**（无需 `npm install`）
- 现代浏览器（Chrome / Safari / Edge / Firefox）
- 可选：**Chrome / Edge**（用于终端无头编译 `npm run compile`）、**`ffmpeg`**（用于 96k/192k 24-bit FLAC 母带润色升采样与 320 kbps MP3 转码）

### 启动与测试

```bash
git clone https://github.com/pengzuhao/openEdmStudio.git
cd openEdmStudio

# 运行单元测试与本地 API 集成测试
npm test

# 启动本地可视化工作站 (http://127.0.0.1:4321)
npm start
```

### 命令行编译与自检

```bash
# 校验歌曲配置文件
npm run validate -- songs/neon-protocol.json

# 仅导出多轨 MIDI (exports/neon-protocol.mid)
npm run midi -- songs/neon-protocol.json

# 终端无头编译（默认 standard：原生 48kHz / 16-bit WAV + 320k MP3 + MIDI）
npm run compile -- songs/neon-protocol.json

# 指定导出规格（hires / master192 为母带润色 + 升采样 24-bit FLAC）
npm run compile -- songs/neon-protocol.json --quality=standard
npm run compile -- songs/neon-protocol.json --quality=hires
npm run compile -- songs/neon-protocol.json --quality=master192

# 全链路验收（正/负测试 + 真实音频编译与响度检测）
npm run verify
```

---

## 许可证

[MIT](./LICENSE)
