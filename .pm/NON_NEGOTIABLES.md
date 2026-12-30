# OpenEdmStudio Non-Negotiables (不可回归约定)

以下 8 条为项目契约账本，任何迭代、重构或修复均不得违背。

| ID | 约定内容 | 验收口径 |
|---|---|---|
| `NN-01` | **零云端依赖、零 npm 第三方运行依赖** | `package.json` 不引入 `dependencies` / `devDependencies` 运行库；所有核心能力仅依赖 Node.js 内置模块与浏览器原生 API（允许可选本机 `ffmpeg` / Chrome 做离线编解码）。 |
| `NN-02` | **`public/engine.js` 实时播放与离线 48kHz DSP 渲染同源一致** | 实时试听与 `OfflineAudioContext` 离线渲染共用 `public/engine.js` 同一套音频图与 DSP 参数调度逻辑，不拆分为两套独立合成实现。 |
| `NN-03` | **歌曲写入强走 `validateSong()` + `.tmp` 原子重命名，非法配置返回 HTTP 400 不写盘** | `PUT /api/songs/:slug` 必须先通过 `validateSong()`；校验失败返回 HTTP `400` 且不得在 `songs/` 落盘；合法写入先写 `.tmp` 再 `rename` 原子替换。 |
| `NN-04` | **11 首现网曲目（10 首 5 轨 FLAC 分轨 + `neon-protocol`）100% 向后兼容** | 不破坏现有 `songs/*.json` Schema、`stems/*` 路径引用与 `GET /api/songs` 返回契约；11 首曲目在 `validateSong()` 下全部保持 `valid: true`。 |
| `NN-05` | **路径穿越与非回环 `Host` 严格拦截（404 / 403）** | `/stems/*`、`/exports/*`、`/lib/*` 及静态路由全部通过 `safeResolve()` 防越界（越界返回 `404`）；非回环 `Host` 请求头统一返回 `403`。 |
| `NN-06` | **导出规格如实呈现，转码降级显式告警不假绿** | 导出 API 与前端界面如实标明实际产物格式、采样率、位深与降级原因（如 `masterNote` / `mp3Note`），不得在降级或失败时伪报成功。 |
| `NN-07` | **三视口（`1280×800` / `780×800` / `390×844`）零横向裁切、右侧抽屉互斥** | 桌面、平板、移动三种基准视口下主界面均无横向溢出裁切；右侧抽屉面板同时仅展开一个，切换互斥。 |
| `NN-08` | **macOS 桌面壳兼容既有 DOM ID 快捷键绑定，不劫持文本框撤销** | 保留桌面壳依赖的既有 DOM ID 与快捷键语义；当焦点位于输入框/文本域等可编辑元素内时，不劫持系统级撤销（Cmd+Z）等文本编辑快捷键。 |
