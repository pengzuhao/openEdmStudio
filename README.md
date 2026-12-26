# OpenEdmStudio

**Local-first, config-driven electronic music workstation with real-time Web Audio synthesis, multi-track arrangement & step editing, 48 kHz offline WAV/MP3 compilation, and multi-track MIDI export.**

Author or iterate on a song as clean declarative JSON (`songs/*.json`)—either by hand or alongside an AI assistant—tweak synth knobs, mixer levels, arrangement clips, and 16-step patterns live in a hardware-inspired browser Studio, save changes straight back to disk (`⌘S`), and compile deterministic master audio with zero runtime npm dependencies.

English | [简体中文](./README.zh-CN.md)

[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933.svg?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0EA5E9.svg?style=flat-square)](package.json)
[![Web Audio API](https://img.shields.io/badge/Audio-Web%20Audio%2048kHz-F59E0B.svg?style=flat-square)](public/engine.js)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](LICENSE)

[Technical Spec](./docs/SPEC.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

---

## Why OpenEdmStudio?

Traditional DAW project files (`.band`, `.als`, `.flp`) are opaque binaries or deeply nested plugin blobs—hard to diff in Git and fragile for AI-assisted composition. On the other hand, pure live-coding languages lack tactile mixer faders, synth knobs, and visual arrangement timelines.

OpenEdmStudio bridges both worlds in a single zero-dependency local tool:

1. **Human- & AI-Readable Song Configs (`songs/*.json`)**: BPM, key, swing, 6-track synth parameters, per-track 3-band EQ & Low Cut, sidechain shaper presets, 16/32-step patterns, pad chord progressions, section arrangement, and breakpoint automation curves all live in one validated JSON file.
2. **Multi-Track Visual Tweaking in Real Time**:
   - **Multi-Track Arrangement Matrix & SVG Automation Lanes**: see every track's entry/exit at a glance, click clips to cycle `OFF / A / B / C`, double-click sections to loop, and draw/drag breakpoint automation curves (`cutoff`, `resonance`, `reverb`, `delay`, `gain`) directly under the timeline.
   - **All-Tracks Aligned Sequencer + Piano Roll with Scale Lock**: edit all 6 tracks simultaneously on one aligned 16-step playhead, or switch to Single-Track **Piano Roll** with **Scale Lock** (root + mode + fold-to-scale), one-click audition, transpose (`±1` / `±12`), and aligned **Velocity Lane**.
   - **Per-Track 3-Band EQ, Sidechain Shaper, Undo/Redo & A/B Snapshots**: inspect live 20 Hz–20 kHz EQ curves, choose 1-beat sidechain ducking shapes (`Tight`, `Pump`, `Offbeat`, `Gentle`), undo/redo (`⌘Z` / `⇧⌘Z`), and swap `A`/`B` mix snapshots live mid-playback.
   - **Bidirectional JSON Drawer**: tweak knobs visually or edit raw JSON with instant schema validation and `⌘S` atomic disk saves.
3. **Bit-Consistent Live Playback & Offline Mastering**: Both live audition (`AudioContext`) and high-speed offline compilation (`OfflineAudioContext`) execute the exact same persistent ~110-node Web Audio voice-pool DSP graph (`public/engine.js`)—complete with root-tuned 909 Kick, 24 dB/oct cascading rolling bass filter, stereo supersaw arp, dark hall convolution reverb, tempo-synced ping-pong delay, kick-triggered sidechain ducking, and unity-gain master soft-clipping + limiter.
4. **One-Click Master Export (GUI + Headless CLI)**: Export 48 kHz 16-bit stereo WAV, optional 320 kbps MP3 (via local `ffmpeg`), and multi-track SMF Type 1 `.mid` ready to drag into GarageBand, Ableton Live, or Logic Pro.
5. **100% Local & Zero Dependencies**: No cloud APIs, no subscriptions, no bundler, no `node_modules`. Starts in under 100 ms on `127.0.0.1:4321`.

---

## System Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/openedmstudio-architecture.dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/openedmstudio-architecture.light.png">
  <img alt="OpenEdmStudio System Architecture" src="docs/architecture/openedmstudio-architecture.light.png" width="100%">
</picture>

> Explore the interactive diagram in [`docs/architecture/openedmstudio-architecture.html`](docs/architecture/openedmstudio-architecture.html) (vector exports: [Light SVG](docs/architecture/openedmstudio-architecture.light.svg) · [Dark SVG](docs/architecture/openedmstudio-architecture.dark.svg)). Full technical specification in [`docs/SPEC.md`](docs/SPEC.md).

**At a Glance:**
- **Shared Core Libraries (`lib/`)**: Pure ES modules imported directly by both Node.js and the browser—`schema.mjs` (music theory + strict config validator), `wav.mjs` (PCM WAV encoder + Peak/RMS analyzer), and `midi.mjs` (SMF Type 1 multi-track exporter).
- **Persistent Voice-Pool DSP (`public/engine.js`)**: Pre-allocates ~110 persistent audio nodes (Kick, 4-lane Drum Kit, Mono Sub/Saw Bass, 4-voice Arp pool, 8-voice Pad pool, Vibrato Lead, Riser/Impact FX, Stereo Hall Reverb, Dotted-8th Ping-Pong Delay, Master Glue Bus) to avoid offline GC stalls and keep live and compiled audio identical.
- **Loopback Control Plane (`server.mjs` & `cli.mjs`)**: Serves the Studio UI on `127.0.0.1:4321` with `Host` validation, safe path confinement, fail-closed `PUT /api/songs/:slug` validation, atomic disk writes, and headless Chrome compilation via `public/render.html`.

---

## Core Workflow

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/openedmstudio-workflow.dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/architecture/openedmstudio-workflow.light.png">
  <img alt="OpenEdmStudio Authoring & Compilation Workflow" src="docs/architecture/openedmstudio-workflow.light.png" width="100%">
</picture>

> Interactive workflow diagram: [`docs/architecture/openedmstudio-workflow.html`](docs/architecture/openedmstudio-workflow.html) ([Light SVG](docs/architecture/openedmstudio-workflow.light.svg) · [Dark SVG](docs/architecture/openedmstudio-workflow.dark.svg)).

1. **Author / Load**: Create or edit a declarative song file under `songs/` (bundled flagship: `songs/neon-protocol.json`, Melodic Techno in F minor at 126 BPM).
2. **Tweak Live**: Open `http://127.0.0.1:4321`, press `Space` to play, double-click any section to loop, drag synth/mixer controls in real time, and click steps across all tracks.
3. **Validate & Save**: Press `⌘S` (or click **Save**) to run `validateSong()` and atomically write back to `songs/<slug>.json`. Invalid edits fail closed with explicit error messages without touching disk.
4. **Compile Masters**: Click **Compile WAV** in the UI—or run `npm run compile -- songs/neon-protocol.json` in the terminal—to render 48 kHz WAV, 320 kbps MP3, and multi-track MIDI into `exports/`.

---

## Quickstart

### Requirements

- **Node.js 20+** (zero npm packages required)
- Any modern Chromium/Safari/Firefox browser for the interactive Studio UI
- Optional: **Google Chrome / Edge** (for headless CLI `npm run compile`) and **`ffmpeg`** (for automatic 320 kbps MP3 transcoding alongside lossless WAV)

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
npm run validate -- songs/neon-protocol.json

# Export multi-track MIDI only (exports/neon-protocol.mid)
npm run midi -- songs/neon-protocol.json

# Headless compile 48 kHz WAV + 320 kbps MP3 + MIDI into exports/
npm run compile -- songs/neon-protocol.json

# Full end-to-end verification (positive + negative checks + real audio render)
npm run verify
```

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `npm start` | Start the loopback Studio server on `http://127.0.0.1:4321` (`PORT` env configurable) |
| `npm test` | Run built-in `node:test` unit & HTTP API tests (`tests/studio.test.mjs`) |
| `npm run validate -- <song.json>` | Validate song JSON schema, note names, BPM bounds, and arrangement references |
| `npm run midi -- <song.json>` | Export multi-track Standard MIDI File (SMF Type 1, 480 PPQ) into `exports/` |
| `npm run compile -- <song.json>` | Headlessly render 48 kHz stereo WAV, 320 kbps MP3 (if `ffmpeg` available), and MIDI |
| `npm run verify` | Execute full automated verification (`scripts/verify.sh`) |

---

## Project Layout

```text
openEdmStudio/
├── server.mjs                    # Zero-dep loopback HTTP server & REST API
├── cli.mjs                       # CLI validator, MIDI exporter & headless WAV/MP3 compiler
├── lib/
│   ├── schema.mjs                # Shared song schema validator & music-theory helpers
│   ├── wav.mjs                   # 48 kHz 16-bit stereo PCM WAV encoder & Peak/RMS analyzer
│   └── midi.mjs                  # Standard MIDI File (SMF Type 1) multi-track encoder
├── public/
│   ├── index.html                # Studio UI layout
│   ├── styles.css                # Hardware-synth dark graphite theme
│   ├── app.js                    # Multi-track matrix, mixer, sequencer & JSON editor controller
│   ├── engine.js                 # Unified Web Audio persistent voice-pool DSP & offline renderer
│   └── render.html               # Minimal headless offline render harness used by cli.mjs
├── songs/
│   └── neon-protocol.json        # Bundled Melodic Techno track (F minor · 126 BPM · 72 bars)
├── exports/                      # Compiled .wav / .mp3 / .mid artifacts (gitignored)
├── tests/
│   └── studio.test.mjs           # Unit & loopback API integration tests
├── scripts/
│   └── verify.sh                 # Full end-to-end verification script
└── docs/
    ├── SPEC.md                   # Complete technical & schema specification
    └── architecture/             # Interactive Archify HTML + Light/Dark PNG & SVG diagrams
```

## License

[MIT](./LICENSE)
