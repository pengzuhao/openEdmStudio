# OpenEdmStudio Technical Specification

## 1. Design Principles

1. **Declarative Song-as-Code**: Every musical and sonic parameter—tempo, key, swing, mixer faders, synth knobs, 16/32-step patterns, pad voicings, arrangement clips, automation curves, optional audio stem tracks, and synced lyrics references—lives in a single UTF-8 JSON file under `songs/*.json`.
2. **Consistent Live & Offline Audio**: Real-time browser audition (`AudioContext`) and high-speed offline compilation (`OfflineAudioContext`) share the same `createAudioGraph()` and `scheduleStepEvents()` routines in `public/engine.js`.
3. **Zero Runtime Dependencies**: Pure Node.js built-ins (`node:http`, `node:fs/promises`, `node:child_process`, `node:test`) and standard browser ES modules + Web Audio API. No bundler, no third-party npm packages, no external CDN assets.
4. **Fail-Closed Local Persistence**: Both UI and HTTP API validate every song config through `lib/schema.mjs` before touching disk, writing via `.tmp` + atomic `fs.rename()`.
5. **Honest Export Specs & Degradations**: Default UI/CLI export is native `48 kHz / 16-bit PCM WAV`; `96 kHz` / `192 kHz 24-bit FLAC` explicitly represent post-render mastering polish + SoXR upsampling. Any missing encoder or fallback is reported explicitly via `masterNote` / `mp3Note`.

---

## 2. Dual-Mode Library & DSP Architecture (`public/engine.js`)

The bundled library (`songs/`) contains **11 validated tracks**:
- **10 multi-track stem songs**: 5-track 24-bit FLAC audio stems per song under `stems/` paired with synced word-level `.lrc` lyrics (`audioTracks[]` + `lyrics.src`).
- **1 procedural synth track (`neon-protocol.json`)**: 6-track Melodic Techno in F minor at 126 BPM (72 bars).

Naive Web Audio sequencers allocate fresh `OscillatorNode`, `BiquadFilterNode`, and `WaveShaperNode` graphs per note. Across a 72-bar arrangement that creates tens of thousands of nodes inside `OfflineAudioContext`. OpenEdmStudio uses a **persistent voice-pool architecture** (~110 total `AudioNode`s allocated once per graph):

| Bus / Voice | Allocation | DSP Topology |
| :--- | :--- | :--- |
| **Kick** | 1 mono body + 1 click voice | Sine pitch drop (`pitchStart → pitchEnd` tuned to song root) → Unity-Gain Soft Clipper → 5.5 kHz LPF + triangle transient click; triggers ducking on melodic sidechain buses |
| **Drums** | 4 persistent lanes | Looping deterministic noise buffer (`clap` 4-tap flam BP+HP, `ch` HPF with `oh` choke, `oh` HPF + 612 Hz metallic square ring) + `perc` pitch-dropped triangle BP |
| **Rolling Bass** | 1 mono 3-osc voice | Pure sine sub + twin detuned saws → cascaded dual `BiquadFilterNode` (24 dB/oct lowpass) with velocity-scaled filter envelope → Unity-Gain Soft Clipper |
| **Melodic Arp** | 4-voice round-robin pool | Detuned L/R saws + optional +1 octave triangle shimmer → resonant LPF envelope → stereo panner → 180 Hz HPF |
| **Dark Pad** | 8-voice round-robin pool | Per-note saw + triangle detuned pair → stereo spread → shared 155 Hz HPF + sweeping resonant LPF |
| **Cyber Lead** | 1 mono 3-osc + LFO voice | Detuned dual saws + sub-octave triangle + 5.2 Hz vibrato LFO → resonant LPF → 210 Hz HPF → soft saturation |
| **Transition FX** | 1 Impact + 1 Riser voice | Sub-drop boom + wide bandpass crash burst (`impact: true`); tempo-synced sweeping bandpass noise + rising tension saw (`riser: true`) |
| **Audio Stems** | Per-track buffer sources | Decoded 48 kHz stem buffers routed through per-track low-cut / 3-band EQ / filter / reverb & delay sends / sidechain |
| **Global Sends** | 2 stereo return buses | Procedural 2.0 s dark stereo Hall IR `ConvolverNode` (pre-delay 22 ms, 175 Hz–5.2 kHz damped); tempo-synced dotted-8th (`0.75 * beatSec`) cross-fed L/R Ping-Pong Delay |
| **Master Chain** | 1 stereo bus | `masterSum (0.52)` → 28 Hz sub-HPF → Unity-Gain Soft Clipper (`oversample: 2x`) → Glue Compressor (`-14 dB`, 2.4:1) → Safety Limiter (`-1.5 dB`, 14:1) → Master Gain |
| **Live Analysis (Live Only)** | Splitter + analysers | When `enableAnalyser: true`, attaches main analyser plus `ChannelSplitterNode(2)` + dual `AnalyserNode` (`fftSize = 512`) exposed via `getStereoAnalysers()` for Lissajous XY and phase correlation; `setMasterBypass(boolean)` toggles reverb/delay returns and saturation linearly for live A/B comparison without affecting offline renders |
| **Per-Track EQ & Sidechain** | Per channel strip | `highpass (lowCut)` → `lowshelf (120 Hz)` → `peaking (1.25 kHz, Q=1.05)` → `highshelf (6.2 kHz)` (`±12 dB`) → shaped 1-beat sidechain (`tight` / `pump` / `offbeat` / `gentle`) |
| **Automation Engine** | Step-accurate evaluator | `evaluateAutomation(song, trackId, param, exactBar)` piecewise-linearly interpolates `song.automation[]` breakpoints (`cutoff`, `resonance`, `reverb`, `delay`, `gain`) identically during live play and offline render |

### Unity-Gain Saturation & Live Drive Sync

`makeSaturationCurve(amount)` uses `Math.tanh(x * k) * gainComp` (`k = 1 + amount * 3.2`, `gainComp = 1 / (1 + amount * 1.35)`), preserving near-unity gain for small signals while rounding peaks. During live playback, `graph.syncFromSong()` updates `satShaper.curve` when `master.drive` changes (unless `masterBypass` is active), so the `Warmth` macro takes effect immediately.

---

## 3. Modular Frontend Architecture (`public/`)

| Module | Responsibility |
| :--- | :--- |
| `public/state/store.js` | Central UI state (`tier`, strictly mutually exclusive `drawerTab: null \| 'lyrics' \| 'chords' \| 'json'`, `proTab`, `macros`, `regionLoop`, `waveformZoom`, `keySynthEnabled`, `captureEvents`, `masterBypass`, `midiConnected`, `synthOverlayExpanded`, `ghostNotes`), accurate `dirty` tracking against `lastSavedJson`, independent `abHistory` undo/redo stacks per `A`/`B` slot, and safe `prepareSaveAsClone()`. |
| `public/ui/macros.js` | 4 SVG rotary arc Macro knobs (`energy`, `space`, `warmth`, `pump`) mapped non-destructively from `macroBaseSong`, plus the 5 one-click mix preset pill bar. |
| `public/ui/composer.js` | Pure ESM module (browser + Node test compatible via `../../lib/schema.mjs`) exporting `CHORD_PROGRESSIONS` (4 progressions), `MIX_PRESETS` (5 presets), `buildProgressionChords()`, `applyChordProgressionToSong()`, `applyMixPreset()`, `getScaleKeyboardMap()` (`A–K`), and `quantizeCaptureToPattern()`. |
| `public/app.js` | Three-tier layout controller (`新手 Jam` / `标准 Studio` / `专家 Pro`), Region Loop interaction on waveforms, `1x/2x/4x` zoom, Piano Roll with Scale Lock and Ghost Notes, Flashback Capture ring buffer (16 beats), CJK-safe karaoke lyrics rendering, Pro Mastering Console (rolling estimated LUFS with `-14`/`-8` reference lines, FFT spectrum, time-domain scope, stereo Lissajous XY, phase correlation meter, master bypass A/B, on-demand Web MIDI), and modal dialogs replacing `window.prompt()`. |

### Three-Tier Workspace Summary

- **`新手 Jam` (Beginner)**: simplifies the top bar (hides reload, save-as, MIDI export, JSON drawer, matrix/automation toggles), surfaces the 4 Macro knobs, 5 mix presets, and chord assistant shortcut. Stem tracks fold muted synth overlay tracks into a single expandable header by default.
- **`标准 Studio` (Standard)**: full mixer strips, multi-track waveforms with Region Loop & `1x/2x/4x` zoom, arrangement matrix, SVG automation lanes (collapsed when empty), aligned sequencer, and Piano Roll with Ghost Notes.
- **`专家 Pro` (Pro)**: adds the `母带与声学仪表台` stage tab with rolling estimated LUFS, FFT spectrum, scope, stereo Lissajous XY vector scope, phase correlation readout, master bypass A/B toggle, on-demand Web MIDI connection, and bidirectional master bus faders.

### Right Drawer Mutual Exclusion

`歌词栏` (Lyrics), `和弦助手` (Chord Assistant), and `JSON` drawers are strictly mutually exclusive—opening one closes the others so the main stage stays unobstructed. `新手 Jam` hides `JSON` while keeping `歌词栏` and `和弦助手` available.

---

## 4. Song JSON Schema (`lib/schema.mjs`) & Lyrics (`lib/lrc.mjs`)

```jsonc
{
  "title": "Neon Protocol",
  "artist": "OpenEdmStudio",
  "genre": "Melodic Techno",
  "key": "F minor",
  "bpm": 126,                 // Required: finite number in [60, 200]
  "swing": 0.04,              // Optional: number in [0, 0.35] (odd 16th offset ratio)
  "master": {
    "gain": 0.92,
    "drive": 0.16,
    "reverbDecay": 3.1,
    "reverbReturn": 0.62,
    "delayFeedback": 0.42,
    "delayReturn": 0.5
  },
  "audioTracks": [            // Optional: 24-bit FLAC multi-track stems
    { "id": "vocals", "name": "Vocals", "src": "/stems/<dir>/vocals.flac", "gain": 1.0, "cutoff": 20000, "eq": { "lowCut": 110, "low": 0, "mid": 0, "high": 0 } }
  ],
  "lyrics": {                 // Optional: external /stems/*.lrc or inline content
    "src": "/stems/<dir>/lyrics.lrc",
    "offsetSec": 0
  },
  "tracks": {
    "kick":  { "gain": 0.98, "muted": false, "solo": false, "synth": { ... }, "patterns": { "A": [1,0,...] } },
    "drums": { "gain": 0.78, "synth": { ... }, "patterns": { "A": { "clap": [...], "ch": [...], "oh": [...], "perc": [...] } } },
    "bass":  { "gain": 0.88, "sidechain": 0.82, "synth": { ... }, "patterns": { "A": [null, { "note": "F1", "vel": 0.8, "len": 0.85 }, ...] } },
    "arp":   { "gain": 0.68, "reverb": 0.56, "delay": 0.68, "sidechain": 0.52, "synth": { ... }, "patterns": { ... } },
    "pad":   { "gain": 0.56, "reverb": 0.85, "sidechain": 0.65, "synth": { ... }, "patterns": { "A": [{ "bar": 0, "lenBars": 1, "notes": ["F2","C3","G3","Ab3"], "vel": 0.76 }] } },
    "lead":  { "gain": 0.62, "reverb": 0.68, "delay": 0.72, "sidechain": 0.42, "synth": { ... }, "patterns": { ... } }
  },
  "arrangement": [
    {
      "name": "Drop 1",
      "bars": 16,             // Integer in [1, 64]; total arrangement <= 256 bars
      "color": "#f59e0b",
      "tracks": { "kick": "A", "drums": "B", "bass": "B", "arp": "B", "pad": "A" },
      "filterStart": 1.12,
      "filterEnd": 1.28,
      "riser": false,
      "impact": true
    }
  ]
}
```

Validation enforces:
- All 6 required synth track keys (`kick`, `drums`, `bass`, `arp`, `pad`, `lead`) with valid `gain` bounds.
- Exact 16-step arrays for Kick and Drum lanes; 16- or 32-step arrays for Bass/Arp/Lead; valid scientific pitch notation (`[A-G][#b]?[-]?[0-9]`, MIDI `0–127`).
- Every pattern name referenced in `arrangement[*].tracks` must exist in the corresponding track's `patterns`.
- Optional `audioTracks[]`, `eq`, `sidechainCurve`, and `automation[]` entries are strictly validated.

**CJK-Aware Lyrics (`lib/lrc.mjs`)**:
- Supports standard LRC, Enhanced word-level LRC (`<mm:ss.xx>`), and SRT import.
- Exports `joinLyricTokens(tokens)`: omits spaces when either side of an adjacent token boundary matches `/[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/` (CJK, kana, Hangul, full-width punctuation), while preserving single spaces between Latin words and numbers. Both `parseLrc()` and `formatLrc()` apply this rule consistently.

---

## 5. Loopback HTTP API (`server.mjs`)

Bound strictly to `127.0.0.1` (default port `4321`, configurable via `PORT`) with loopback `Host` validation (`403` on non-loopback `Host`), URL decoding guard (`try/catch` around `decodeURIComponent(url.pathname)` returning HTTP `400 { error: 'Invalid URL encoding' }` on malformed percent-encoding), and `safeResolve()` path confinement:

| Method & Path | Purpose | Error / Response Semantics |
| :--- | :--- | :--- |
| `GET /api/songs` | List all `songs/*.json` with parsed metadata (`hasStems`, `stemCount`, `hasLyrics`, `valid`, `errors`) | `200` JSON manifest |
| `GET /api/songs/:slug` | Load a single song config + validation report | `404` if missing; `400` on malformed JSON |
| `PUT /api/songs/:slug` | Validate via `validateSong()` and atomically write `songs/:slug.json` via `.tmp` rename | `400` with `errors[]`; disk untouched on failure |
| `PUT /api/lyrics/:slug` | Save UTF-8 `.lrc` lyrics (1 MB max). If `songs/:slug.json` already specifies a safe `/stems/*.lrc` `lyrics.src` (checked with URL decoding, null-byte rejection, `safeResolve(STEMS_DIR, rel)`, and `.lrc` extension), overwrites that file in place and returns its original `src`; otherwise falls back to `stems/:slug/lyrics.lrc` | `200 { ok, slug, src, path }`; `413` if > 1 MB |
| `POST /api/export/wav?slug=&mp3=1&wav=0&quality=` | Store uploaded PCM WAV (250 MB max). `quality=standard` outputs native `48 kHz / 16-bit WAV`; `hires` / `master192` run mastering polish + SoXR resampling to `96 kHz` / `192 kHz 24-bit FLAC` (optionally retaining 24-bit WAV if `wav=1`). Copies matching `.lrc` and optionally transcodes 320 kbps MP3 via `ffmpeg`. *(Note: the UI and CLI explicitly pass `standard` by default; calling this endpoint with `quality` omitted falls back to `master192`.)* | `200` with `primaryFormat`, `masterSpec`, `masterNote`, `mp3Note`, URLs & byte sizes; `400` if missing `RIFF` header; `413` > 250 MB |
| `POST /api/export/midi?slug=` | Validate song JSON and write SMF Type 1 MIDI to `exports/:slug.mid`. Includes boolean `hasNotes` (`true` when any section in `arrangement` assigns at least one non-empty pattern in `tracks`, `false` for stem-only tracks without synth patterns) | `200 { ok, slug, midiFile, midiPath, midiUrl, midiBytes, hasNotes }`; `400` on invalid config |
| `POST /api/render-error` | Internal callback used by `public/render.html` to report offline render errors to `cli.mjs` | `200 { ok: true }` |
| `GET /api/exports` | List generated `.wav`, `.mp3`, `.mid`, `.flac`, and `.lrc` files in `exports/` | `200` JSON manifest |
| `GET /stems/*` | Serve audio stems and `.lrc` lyrics confined to `stems/` | `404` on missing or traversal path |
| `GET /exports/*` | Stream or download exported media confined to `exports/` | `404` on missing or traversal path |
| `GET /lib/*` | Serve shared ES modules (`schema.mjs`, `lrc.mjs`, `wav.mjs`, `midi.mjs`) confined to `lib/` | `404` on missing or traversal path |
| `GET /*` | Serve static UI assets from `public/` (`/` → `index.html`) | `400` on malformed URL encoding; `404` on missing or traversal path |

---

## 6. Binary Codecs (`lib/wav.mjs` & `lib/midi.mjs`)

- **WAV (`lib/wav.mjs`)**: Writes canonical 44-byte `RIFF`/`WAVE` PCM headers for both 16-bit (`encodeWavFromChannels`) and 24-bit (`encodeWav24FromChannels`) stereo interleaved audio at 48,000 Hz, hard-clamped to `[-1, 1]`. `analyzeAudioStats()` computes linear peak, Peak dBFS, and integrated stereo RMS dBFS.
- **High-Res FLAC Mastering (`server.mjs`)**: When `quality` is `hires` (96 kHz) or `master192` (192 kHz), `ffmpeg` applies subsonic high-pass (`22 Hz`), subtle M/S width (`slev=1.14`), gentle tonal EQ polish (`+0.65 dB @ 55 Hz`, `-0.6 dB @ 240 Hz`, `-1.1 dB @ 3350 Hz`, `+1.1 dB @ 12.5 kHz`), bus glue (`1.35:1`), limiter (`-1.0 dBTP`), and 28-bit SoXR resampling with triangular dither (falling back without `libsoxr` if unavailable) into 24-bit FLAC.
- **MIDI (`lib/midi.mjs`)**: Writes Standard MIDI File Format 1 (`MThd`, 6 tracks, `480 PPQ`):
  - Track 0: Track title, tempo (`60_000_000 / bpm` µs/quarter), 4/4 time signature.
  - Track 1: General MIDI Channel 10 percussion (`Kick=36`, `Clap=39`, `CH=42`, `OH=46`, `Perc=75`).
  - Tracks 2–5: Bass (`Ch 1`, Program 38), Arp (`Ch 2`, Program 81), Pad (`Ch 3`, Program 89), Lead (`Ch 4`, Program 80).

---

## 7. Headless CLI Compiler (`cli.mjs`)

`node cli.mjs compile songs/<slug>.json [--quality=standard|hires|master192]` guarantees output matching the browser Studio:
1. Parses `--quality=<value>` or `--quality <value>` (default `standard`; rejects missing or unknown values with exit code `1`).
2. Resolves song path cleanly without duplicating `songs/songs/...` and validates upfront via `lib/schema.mjs`.
3. Starts an ephemeral `createStudioServer()` on `127.0.0.1:0`.
4. Launches local Chrome/Edge with `--headless=new` and an isolated temp `--user-data-dir` pointing at `/render.html?slug=<slug>&mp3=1&quality=<quality>`.
5. Receives the rendered WAV (`bitDepth = 16` for `standard`, `24` for `hires`/`master192`) via `POST /api/export/wav`, optionally runs 96k/192k FLAC mastering + 320 kbps MP3 transcoding, emits `.mid`, removes the temp profile, and prints exact artifact paths and specs.

---

## 8. macOS Native Desktop Shell (`macos/OpenEdmStudioApp.swift`)

The optional AppKit + `WKWebView` wrapper packages the local server into a standalone macOS `.app`:
- **Node.js Discovery (`resolveNodeBinary`)**: checks `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/usr/bin/node`, Volta (`~/.volta/bin/node`), latest semver under nvm (`~/.nvm/versions/node/*/bin/node`), and latest semver under fnm (`~/.local/share/fnm/node-versions/*/installation/bin/node` and `~/Library/Application Support/fnm/node-versions/*/installation/bin/node`), prepending the resolved binary directory to the child `PATH`.
- **Project Directory Fallback (`resolveProjectDir`)**: checks `Info.plist` (`OpenEdmStudioProjectDir`), then the bundle's grandparent directory, then `UserDefaults` (`OpenEdmStudioProjectDir`), and finally opens a directory-only `NSOpenPanel` so users can pick a folder containing `server.mjs` (persisting the choice and cancelling cleanly without crashing).
- **Safe Menu Shortcuts**:
  - **File → 保存配置 (`⌘S`)**: triggers `#btn-save`.
  - **Edit → 撤销 / 重做 (`⌘Z` / `⇧⌘Z`)**: detects sheets/panels, native `NSText` responders, and WebView editable focus (`<textarea>`, `<select>`, `contenteditable`, or text `<input>`, penetrating Shadow DOM). Editable inputs keep native text undo/redo; non-editable focus forwards to `#btn-undo` / `#btn-redo`.
  - **Playback**: Play/Stop (`⌘P`), `切换「仅听人声干声」` (`⌘L`), Compile Export (`⌘E`).
- **About Dialog (`showAbout`)**: accurately states `48 kHz 无损分轨混音 · 48k WAV / 96k & 192k 24-bit FLAC 母带导出（含升采样与空间精修）`.
- **Managed Server Lifecycle**: binds a free loopback port (preferring `4321`), writes stdout/stderr to `~/Library/Logs/OpenEdmStudio.log`, polls `GET /api/songs` until HTTP `200`, and terminates the child `node` process (`SIGTERM`, escalating to `SIGKILL` after 1.2 s if still running) in `applicationWillTerminate` so no orphan processes remain.
