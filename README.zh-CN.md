# OpenEdmStudio

**本地优先、配置文件驱动的电音工作站：支持实时 Web Audio 合成、多轨编排与步进调试、48 kHz 离线 WAV/MP3 编译及多轨 MIDI 导出。**

用一份可读性极高的声明式 JSON（`songs/*.json`）定义整首歌曲——既可以手写，也可以让 AI 协助编曲——随后在极简硬件合成器风格的本地界面里边播边拧旋钮、改多轨音序与段落编排，按 `⌘S` 直接回写磁盘配置，最后一键编译出无损母带音频。全程零第三方 npm 运行时依赖、100% 离线运行。

[English](./README.md) | 简体中文

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0EA5E9.svg?style=flat-square)](package.json)
[![Web Audio API](https://img.shields.io/badge/Audio-Web%20Audio%2048kHz-F59E0B.svg?style=flat-square)](public/engine.js)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](LICENSE)

[技术规格](./docs/SPEC.md) · [贡献指南](./CONTRIBUTING.md) · [安全策略](./SECURITY.md)

---

## 为什么做 OpenEdmStudio？

传统 DAW 工程文件（`.band`、`.als`、`.flp`）通常是封闭二进制或绑定宿主插件状态的巨型文件，既难以做 Git diff，也很难让 AI 直接精准修改编曲；而纯代码作曲工具又缺少直观的混音推子、滤波旋钮与段落时间轴。

OpenEdmStudio 把「**配置即歌曲**」与「**可视化实时调音**」融为一体：

1. **人类与 AI 都能直接读写的歌曲配置（`songs/*.json`）**：BPM、调式、Swing、6 轨合成器旋钮、每轨 3 段参数 EQ + 低切、侧链塑形曲线、16/32 步音序、Pad 和弦进行、段落编排与多点自动化曲线全部明文集中管理。
2. **全轨道可视化实时调试**：
   - **顶部多轨编排矩阵 + SVG 自动化曲线编辑器**：一眼看清 6 轨段落进出与样式（单击切 `关/A/B/C`，双击锁定循环），并可在时间轴正下方直接点选、拖拽控制点绘制 `cutoff / resonance / reverb / delay / gain` 情绪曲线。
   - **全部音轨对齐音序器 + 钢琴卷帘（带调式锁与力度条）**：默认将全部 6 条轨对齐在同一根 1–16 步进播放头上；切到「单轨精调」即进入 **钢琴卷帘（Piano Roll）**，支持 **调式锁（Scale Lock + 仅显示调内音折叠）**、点击即试听、一键移调（`±1 / ±8度`）与底部对齐力度条。
   - **每轨 3 段 EQ、侧链包络塑形、50 步撤销与 A/B 快照对比**：内置 20 Hz–20 kHz 频响曲线视图与 4 套 1-Beat 侧链抽吸包络（`Tight / Pump / Offbeat / Gentle`），支持 `⌘Z / ⇧⌘Z` 撤销重做以及播放中实时切换 `A/B` 混音快照。
   - **双向 JSON 源码面板**：可视化调参实时同步到 JSON，也可直接编辑 JSON 并走 Schema 校验，`⌘S` 原子写回磁盘。
3. **实时监听与离线编译 100% 音色一致**：实时播放（`AudioContext`）与高速离线编译（`OfflineAudioContext`）共用同一份 ~110 节点常驻音色池 DSP 引擎（`public/engine.js`），内置定调 909 底鼓、级联 24dB/oct 滚筒贝斯滤波、立体声 Supersaw 琶音、暗黑大厅卷积混响、节拍同步乒乓延迟、Kick 触发真侧链抽吸，以及单位增益柔和饱和与母带限幅。
4. **一键编译母带产物（界面 + 命令行）**：一键渲染 48 kHz 16-bit 立体声 WAV、自动调用本机 `ffmpeg` 生成 320 kbps MP3，并可导出标准多轨 SMF Type 1 `.mid` 拖进 GarageBand / Ableton Live / Logic Pro 精修。
5. **纯本地免费、零依赖**：不连云端、无订阅、无 API Key、无 `node_modules`，`node server.mjs` 100ms 内启动于 `127.0.0.1:4321`。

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

1. **编写/加载配置**：在 `songs/` 下编辑或生成 JSON（默认内置首支 Melodic Techno：`songs/neon-protocol.json`，`F minor · 126 BPM · 72 小节`）。
2. **浏览器实时调音**：打开 `http://127.0.0.1:4321`，按 `Space` 试听，双击某一段落循环，边听边调滤镜、侧链、混响与多轨音序。
3. **校验并原子落盘**：按 `⌘S`（或点「保存配置」）触发 `lib/schema.mjs` 强校验并原子写入磁盘；非法配置明确报错（HTTP 400），绝不覆盖原文件。
4. **一键编译出歌**：点界面右上角「编译 WAV」或在终端执行 `npm run compile -- songs/neon-protocol.json`，将 48 kHz WAV、320 kbps MP3 与多轨 MIDI 统一输出到 `exports/`。

---

## 快速开始

### 环境要求

- **Node.js 20+**（无需 `npm install`）
- 现代浏览器（Chrome / Safari / Edge / Firefox）
- 可选：**Chrome / Edge**（用于终端无头编译 `npm run compile`）、**`ffmpeg`**（用于同步转出 320 kbps MP3）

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

# 终端一键无头编译 48 kHz WAV + 320k MP3 + MIDI
npm run compile -- songs/neon-protocol.json

# 一键全链路验收（正/负测试 + 真实音频编译与响度检测）
npm run verify
```

---

## 许可证

[MIT](./LICENSE)
