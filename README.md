# OpenEdmStudio

**Local-first, config-driven music & EDM workstation with dual-mode playback (10 multi-track 24-bit FLAC stem songs + procedural 6-track synth EDM), real-time Web Audio DSP, three-tier studio workspaces, offline WAV/FLAC/MP3 mastering, and multi-track MIDI export.**

Author or iterate on a song as clean declarative JSON (`songs/*.json`), adjust synth knobs, mixer faders, Macros, mix presets, arrangement clips, chord progressions, and synced `.lrc` lyrics live in a hardware-inspired browser Studio (or native macOS desktop shell), save straight back to disk (`⌘S`), and compile deterministic audio with zero runtime npm dependencies.

English | [简体中文](./README.zh-CN.md)

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0EA5E9.svg?style=flat-square)](package.json)
[![Web Audio API](https://img.shields.io/badge/Audio-Web%20Audio%2048kHz-F59E0B.svg?style=flat-square)](public/engine.js)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](LICENSE)

[Technical Spec](./docs/SPEC.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

---

## Key Capabilities

1. **Dual-Mode Bundled Library (11 Tracks, All Validated)**:
   - **10 Multi-Track Stem Songs**: 5-track 24-bit FLAC stems per song with synced word-level `.lrc` lyrics (clickable line seeking, CJK-aware token spacing without extra gaps, ±0.1s timing offset, inline `.lrc`/`.srt` import & editing).
   - **1 Procedural Synth Track (`neon-protocol`)**: 6-track Melodic Techno in F minor at 126 BPM (72 bars), driven purely by declarative synth parameters, patterns, and arrangement sections.
2. **Three-Tier Workspace (`新手 Jam` / `标准 Studio` / `专家 Pro`)**:
   - **Beginner (`新手 Jam`)**: trims advanced chrome (`JSON`, reload, save-as, MIDI, matrix/automation toggles) to highlight 4 rotary Macro knobs, 5 one-click mix presets, chord assistant shortcut, and clean track volume bars.
   - **Standard (`标准 Studio`)**: full mixer channel strips, multi-track waveform viewer, arrangement matrix, SVG automation lanes, aligned 16-step sequencer, and single-track Piano Roll.
   - **Pro (`专家 Pro`)**: adds a switchable **Mastering & Acoustic Console** (`母带与声学仪表台`) alongside the Studio stage.
3. **4 Macro Rotary Knobs & 5 One-Click Mix Presets**:
   - **Macros**: `Energy` (能量), `Space` (空间), `Warmth` (温暖), and `Pump` (抽吸) — smooth SVG arc knobs mapped non-destructively from a baseline snapshot (`macroBaseSong`) so repeated drags never drift.
   - **Mix Presets**: `平衡原味` (original baseline), `人声清亮` (vocal clarity), `纯伴奏 / 去人声` (karaoke), `俱乐部重低音` (club sub), and `深夜大厅` (late hall).
4. **Composition Helpers: Chord Assistant, Ghost Notes & Flashback Capture**:
   - **Chord Assistant**: 4 classic progressions (`melodic-dark` `i–VI–III–VII`, `emotional-pop` `I–V–vi–IV`, `city-pop` `IVmaj7–iii7–vi7–ii7`, `phrygian-rave` `i–bII–bVII–i`) transposed to any song key, with live audition cards and one-click write into Pad/Bass/Arp patterns.
   - **Piano Roll with Scale Lock & Ghost Notes**: folds pitches to the active scale, highlights chord tones from the current section's Pad progression as ghost notes (`鬼影音符`), and provides transpose (`±1`/`±12`) and aligned velocity bars.
   - **Computer Keyboard Synth & Flashback Capture (`🎹 键琴`)**: maps `A S D F G H J K` to 8 in-scale notes for instant live playing and records into a rolling 16-beat buffer that can be quantized directly into the active pattern.
5. **Multi-Track Waveforms, Region Looping & Zoom**:
   - Click any stem waveform lane to seek; drag horizontally to create an amber **Region Loop** selection (`清除循环` to clear).
   - Horizontal waveform zoom (`1x / 2x / 4x`) with horizontal scrolling for fine loop-boundary inspection.
6. **Pro Mastering & Acoustic Console**:
   - Rolling estimated loudness chart (with `-14 LUFS` streaming and `-8 LUFS` club reference lines), live FFT spectrum, time-domain scope, real L/R **Lissajous vector scope**, and real-time **phase correlation bar** (`-1.0 … 0 … +1.0`).
   - **Master Bypass A/B** toggle (compares live reverb/delay/saturation against dry signal) and **on-demand Web MIDI** keyboard input (only calls `navigator.requestMIDIAccess()` after an explicit click).
7. **Deterministic Live & Offline Mastering**:
   - Both real-time audition (`AudioContext`) and offline compilation (`OfflineAudioContext`) execute the same persistent ~110-node Web Audio voice-pool DSP graph (`public/engine.js`).
   - Export defaults to **native 48 kHz / 16-bit PCM WAV**, with optional **96 kHz / 24-bit FLAC** (`hires`) and **192 kHz / 24-bit FLAC** (`master192`) featuring mastering EQ/stereo polish and SoXR resampling, plus optional 320 kbps MP3 (via local `ffmpeg`) and multi-track SMF Type 1 `.mid`.
   - Any fallback or missing encoder (`masterNote` / `mp3Note`) is surfaced explicitly as a warning in the export modal.
8. **Mutually Exclusive Right Drawers & Safe History**:
   - Right-side drawers (`歌词栏` | `和弦助手` | `JSON`) are strictly mutually exclusive so the center stage stays wide; `新手 Jam` hides `JSON`.
   - Independent undo/redo stacks per `A`/`B` mix snapshot, accurate dirty tracking against `lastSavedJson`, and hardware-styled modals for `另存为` and `+ 新增自动化轨` (zero `window.prompt()` calls).

---

## System Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/openedmstudio-architecture.dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/openedmstudio-architecture.light.png">
  <img alt="OpenEdmStudio System Architecture" src="docs/architecture/openedmstudio-architecture.light.png" width="100%">
</picture>

> Explore the interactive diagram in [`docs/architecture/openedmstudio-architecture.html`](docs/architecture/openedmstudio-architecture.html) (vector exports: [Light SVG](docs/architecture/openedmstudio-architecture.light.svg) · [Dark SVG](docs/architecture/openedmstudio-architecture.dark.svg)). Full technical specification in [`docs/SPEC.md`](docs/SPEC.md).

**At a Glance:**
- **Shared Core Libraries (`lib/`)**: Pure ES modules imported by both Node.js and the browser — `schema.mjs` (music theory + strict config validator), `lrc.mjs` (LRC/Enhanced-LRC/SRT parser with CJK-aware `joinLyricTokens`), `wav.mjs` (16/24-bit PCM WAV encoder + Peak/RMS analyzer), and `midi.mjs` (SMF Type 1 multi-track exporter).
- **Persistent Voice-Pool DSP (`public/engine.js`)**: Pre-allocates ~110 persistent audio nodes to avoid offline GC stalls and keep live and rendered output consistent, plus live-only stereo splitter/analysers and master bypass control.
- **Modular Browser UI (`public/`)**: `state/store.js` (central state, per-slot A/B history, dirty tracking), `ui/macros.js` (4 arc knobs + mix preset bar), `ui/composer.js` (chord progressions, mix presets, keyboard map, flashback quantizer), and `app.js` / `styles.css` / `index.html`.
- **Loopback Control Plane (`server.mjs` & `cli.mjs`)**: Serves the Studio on `127.0.0.1:4321` with loopback `Host` enforcement (`403`), malformed URL rejection (`400`), `safeResolve()` path confinement (`404`), atomic `.tmp` song writes, and headless Chrome compilation via `public/render.html`.
- **Optional macOS Desktop Shell (`macos/OpenEdmStudioApp.swift`)**: Native AppKit + WKWebView wrapper that manages the local `server.mjs` lifecycle cleanly on launch and quit.

---

## Core Workflow

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/openedmstudio-workflow.dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/openedmstudio-workflow.light.png">
  <img alt="OpenEdmStudio Authoring & Compilation Workflow" src="docs/architecture/openedmstudio-workflow.light.png" width="100%">
</picture>

> Interactive workflow diagram: [`docs/architecture/openedmstudio-workflow.html`](docs/architecture/openedmstudio-workflow.html) ([Light SVG](docs/architecture/openedmstudio-workflow.light.svg) · [Dark SVG](docs/architecture/openedmstudio-workflow.dark.svg)).

1. **Select or Author**: Pick one of the 10 multi-track stem songs or `neon-protocol` (grouped in the song selector), or create a new validated JSON file under `songs/`.
2. **Shape Live**: Press `Space` to play, tweak the 4 Macros or 5 mix presets, loop a stem region or section, sketch ideas with the Chord Assistant or `🎹 键琴` Flashback Capture, and inspect meters in `专家 Pro`.
3. **Validate & Save**: Press `⌘S` (or click **保存配置**) to run `validateSong()` and atomically write `songs/<slug>.json`. Invalid edits return HTTP `400` without modifying disk.
4. **Export Masters**: Click **编译导出** in the UI (default: `原生 48kHz / 16-bit WAV`; optional `96k/24b` or `192k/24b FLAC` with mastering polish + upsampling), or run `npm run compile -- songs/demos/neon-protocol.json --quality=standard|hires|master192`.

---

## Quickstart

### Requirements

- **Node.js 20+** (zero npm packages required)
- Any modern Chromium/Safari/Firefox browser for the interactive Studio UI
- Optional: **Google Chrome / Edge** (for headless CLI `npm run compile`) and **`ffmpeg`** (for 96k/192k 24-bit FLAC mastering/upsampling and 320 kbps MP3 transcoding)

### Run & Test

```bash
git clone https://github.com/pengzuhao/openEdmStudio.git
cd openEdmStudio

# Run unit & HTTP API test suite
npm test

# Start the local Studio UI at http://127.0.0.1:4321
npm start
```

### Compile from the Terminal

```bash
# Validate a song config
npm run validate -- songs/demos/neon-protocol.json

# Export multi-track MIDI only (exports/neon-protocol.mid)
npm run midi -- songs/demos/neon-protocol.json

# Headless compile (default: standard 48kHz / 16-bit WAV + 320k MP3 + MIDI)
npm run compile -- songs/demos/neon-protocol.json

# Compile with explicit quality tier (mastering polish + upsampling for hires/master192)
npm run compile -- songs/demos/neon-protocol.json --quality=standard
npm run compile -- songs/demos/neon-protocol.json --quality=hires
npm run compile -- songs/demos/neon-protocol.json --quality=master192

# Full end-to-end verification (positive + negative checks + real audio render)
npm run verify
```

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `npm start` | Start the loopback Studio server on `http://127.0.0.1:4321` (`PORT` env configurable) |
| `npm test` | Run built-in `node:test` unit & HTTP API tests (`tests/*.test.mjs`) |
| `npm run validate -- <song.json>` | Validate song JSON schema, note names, BPM bounds, and arrangement references |
| `npm run midi -- <song.json>` | Export multi-track Standard MIDI File (SMF Type 1, 480 PPQ) into `exports/` |
| `npm run compile -- <song.json> [--quality=standard\|hires\|master192]` | Headlessly render `standard` (`48kHz / 16-bit WAV`), `hires` (`96kHz / 24-bit FLAC`), or `master192` (`192kHz / 24-bit FLAC`), plus 320 kbps MP3 (if `ffmpeg` available) and MIDI. Also accepts `--quality <value>`. |
| `npm run verify` | Execute full automated verification (`scripts/verify.sh`) |

---

## Project Layout

```text
openEdmStudio/
├── server.mjs                    # Zero-dep loopback HTTP server & REST API
├── cli.mjs                       # CLI validator, MIDI exporter & headless WAV/FLAC/MP3 compiler
├── lib/
│   ├── schema.mjs                # Shared song schema validator & music-theory helpers
│   ├── lrc.mjs                   # LRC / Enhanced-LRC / SRT parser with CJK token spacing
│   ├── wav.mjs                   # 48 kHz 16/24-bit stereo PCM WAV encoder & Peak/RMS analyzer
│   └── midi.mjs                  # Standard MIDI File (SMF Type 1) multi-track encoder
├── public/
│   ├── index.html                # Studio UI layout (three-tier workbench & modals)
│   ├── styles.css                # Hardware-synth dark theme & responsive breakpoints
│   ├── app.js                    # Studio controller, meters, keyboard synth & drawer orchestration
│   ├── engine.js                 # Unified Web Audio persistent voice-pool DSP & offline renderer
│   ├── render.html               # Minimal headless offline render harness used by cli.mjs
│   ├── state/store.js            # Central UI state, dirty tracking & per-slot A/B undo stacks
│   └── ui/
│       ├── macros.js             # 4 rotary arc Macro knobs & 5 one-click mix preset pills
│       └── composer.js           # Chord progressions, mix presets, scale keymap & flashback quantizer
├── macos/
│   ├── OpenEdmStudioApp.swift    # Native AppKit + WKWebView macOS shell
│   └── build-app.sh              # Local .app bundle build script
├── songs/                        # 10 multi-track stem song configs + neon-protocol.json
├── stems/                        # 24-bit FLAC stems & synced .lrc lyric files
├── exports/                      # Compiled .wav / .flac / .mp3 / .mid / .lrc artifacts (gitignored)
├── tests/                        # node:test unit & loopback API integration tests
├── scripts/verify.sh             # Full end-to-end verification script
└── docs/
    ├── SPEC.md                   # Complete technical, API & desktop shell specification
    └── architecture/             # Interactive Archify HTML + Light/Dark PNG & SVG diagrams
```

## License

[MIT](./LICENSE)
