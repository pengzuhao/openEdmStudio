# OpenEdmStudio Technical Specification

## 1. Design Principles

1. **Declarative Song-as-Code**: Every musical and sonic parameter—tempo, key, swing, mixer faders, synth knobs, 16/32-step patterns, pad voicings, arrangement clips, filter automation, risers, and drop impacts—lives in a single UTF-8 JSON file under `songs/*.json`.
2. **Bit-Consistent Live & Offline Audio**: Real-time browser audition (`AudioContext`) and high-speed offline mastering (`OfflineAudioContext`) run the exact same `createAudioGraph()` and `scheduleStepEvents()` routines in `public/engine.js`.
3. **Zero Runtime Dependencies**: Pure Node.js built-ins (`node:http`, `node:fs/promises`, `node:child_process`, `node:test`) and standard browser ES modules + Web Audio API. No bundler, no third-party npm packages.
4. **Fail-Closed Local Persistence**: Both UI and HTTP API validate every config through the shared `lib/schema.mjs` validator before touching disk, writing via `.tmp` + atomic `fs.rename()`.

---

## 2. DSP Voice-Pool Architecture (`public/engine.js`)

Naive Web Audio sequencers allocate fresh `OscillatorNode`, `BiquadFilterNode`, and `WaveShaperNode` graphs per note. Across a 72-bar, 1,152-step arrangement, that produces >30,000 live nodes simultaneously inside `OfflineAudioContext` (where garbage collection does not reclaim finished subgraphs mid-render), causing severe multi-minute stalls.

OpenEdmStudio solves this with a **persistent voice-pool synthesizer architecture** (~110 total `AudioNode`s allocated once per graph):

| Bus / Voice | Allocation | DSP Topology |
| :--- | :--- | :--- |
| **Kick** | 1 mono body + 1 click voice | Sine pitch drop (`pitchStart → pitchEnd` tuned to song root, e.g. `43.65 Hz` F1) → Unity-Gain Soft Clipper → 5.5 kHz LPF + triangle transient click; triggers ducking on melodic sidechain buses |
| **Drums** | 4 persistent lanes | Looping deterministic noise buffer (`clap` 4-tap flam BP+HP, `ch` HPF with `oh` choke, `oh` HPF + 612 Hz metallic square ring) + `perc` pitch-dropped triangle BP |
| **Rolling Bass** | 1 mono 3-osc voice | Pure sine sub + twin detuned saws → cascaded dual `BiquadFilterNode` (24 dB/oct lowpass) with velocity-scaled filter envelope → Unity-Gain Soft Clipper |
| **Melodic Arp** | 4-voice round-robin pool | Detuned L/R saws + optional +1 octave triangle shimmer → resonant LPF envelope → stereo panner → 180 Hz HPF |
| **Dark Pad** | 8-voice round-robin pool | Per-note saw + triangle detuned pair → stereo spread → shared 155 Hz HPF + sweeping resonant LPF |
| **Cyber Lead** | 1 mono 3-osc + LFO voice | Detuned dual saws + sub-octave triangle + 5.2 Hz vibrato LFO → resonant LPF → 210 Hz HPF → soft saturation |
| **Transition FX** | 1 Impact + 1 Riser voice | Sub-drop boom + wide bandpass crash burst (`impact: true`); tempo-synced sweeping bandpass noise + rising tension saw (`riser: true`) |
| **Global Sends** | 2 stereo return buses | Procedural 2.0 s dark stereo Hall IR `ConvolverNode` (pre-delay 22 ms, 175 Hz–5.2 kHz damped); tempo-synced dotted-8th (`0.75 * beatSec`) cross-fed L/R Ping-Pong Delay |
| **Master Chain** | 1 stereo bus | `masterSum (0.52)` → 28 Hz sub-HPF → Unity-Gain Soft Clipper (`oversample: 2x`) → Glue Compressor (`-14 dB`, 2.4:1) → Safety Limiter (`-1.5 dB`, 14:1) → Master Gain → Analyser (live only) |
| **Per-Track EQ & Sidechain** | 6 channel strips | `highpass (lowCut 20–1200 Hz)` → `lowshelf (120 Hz)` → `peaking (1.25 kHz, Q=1.05)` → `highshelf (6.2 kHz)` (`±12 dB`) → shaped 1-beat sidechain (`tight` / `pump` / `offbeat` / `gentle`) |
| **Automation Engine** | Step-accurate evaluator | `evaluateAutomation(song, trackId, param, exactBar)` piecewise-linearly interpolates `song.automation[]` breakpoints (`cutoff`, `resonance`, `reverb`, `delay`, `gain`) identically during live play and offline render |

### Unity-Gain Saturation & Headroom

`makeSaturationCurve(amount)` uses `Math.tanh(x * k) * gainComp` (`k = 1 + amount * 3.2`, `gainComp = 1 / (1 + amount * 1.35)`), preserving near-unity gain for small signals while warmly rounding peaks. Combined with `masterSum = 0.52`, full-arrangement exports land around **Peak `-2.5 dBFS` / RMS `-12.7 dBFS`** (~10 dB crest factor, zero digital clipping).

---

## 3. Song JSON Schema (`lib/schema.mjs`)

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
      "filterStart": 1.12,    // Automated cutoff multiplier at start of section
      "filterEnd": 1.28,      // Automated cutoff multiplier at end of section
      "riser": false,
      "impact": true
    }
  ]
}
```

Validation enforces:
- All 6 required tracks (`kick`, `drums`, `bass`, `arp`, `pad`, `lead`) with `gain` in `[0, 1.5]`.
- Exact 16-step arrays for Kick and Drum lanes; 16- or 32-step arrays for Bass/Arp/Lead; valid scientific pitch notation (`[A-G][#b]?[-]?[0-9]`, MIDI `0–127`).
- Every pattern name referenced in `arrangement[*].tracks` must exist in the corresponding track's `patterns`.

---

## 4. Loopback HTTP API (`server.mjs`)

Bound strictly to `127.0.0.1` (default port `4321`, configurable via `PORT`) with loopback `Host` header enforcement (`403` on non-loopback `Host`) and `safeResolve()` path confinement:

| Method & Path | Purpose | Error Semantics |
| :--- | :--- | :--- |
| `GET /api/songs` | List all `songs/*.json` with parsed metadata & validation status | `200` with per-file `valid` + `errors` |
| `GET /api/songs/:slug` | Load a single song config + validation report | `404` if missing; `400` on malformed JSON |
| `PUT /api/songs/:slug` | Validate via `validateSong()` and atomically write `songs/:slug.json` | `400` with `errors[]`; disk untouched on failure |
| `POST /api/export/wav?slug=&mp3=1` | Write raw PCM WAV to `exports/:slug.wav` + optional 320 kbps MP3 via `ffmpeg` | `400` if payload lacks `RIFF` header; `413` > 120 MB |
| `POST /api/export/midi?slug=` | Validate song JSON and write SMF Type 1 MIDI to `exports/:slug.mid` | `400` on invalid song config |
| `GET /api/exports` | List generated `.wav`, `.mp3`, `.mid` files in `exports/` | `200` JSON manifest |
| `GET /exports/:file` | Stream or download exported media | `404` on missing or traversal path |

---

## 5. Binary Codecs (`lib/wav.mjs` & `lib/midi.mjs`)

- **WAV (`lib/wav.mjs`)**: Writes standard 44-byte canonical `RIFF`/`WAVE` header (`AudioFormat = 1` PCM, 2 channels, 48,000 Hz, 16-bit little-endian signed interleaved samples, hard-clamped to `[-1, 1]`). `analyzeAudioStats()` computes linear peak, Peak dBFS, and integrated stereo RMS dBFS.
- **MIDI (`lib/midi.mjs`)**: Writes Standard MIDI File Format 1 (`MThd`, 6 tracks, `480 PPQ`):
  - Track 0: Track title, tempo (`60_000_000 / bpm` µs/quarter), 4/4 time signature.
  - Track 1: General MIDI Channel 10 percussion (`Kick=36`, `Clap=39`, `CH=42`, `OH=46`, `Perc=75`).
  - Tracks 2–5: Bass (`Ch 1`, Program 38), Arp (`Ch 2`, Program 81), Pad (`Ch 3`, Program 89), Lead (`Ch 4`, Program 80).

---

## 6. Headless CLI Compiler (`cli.mjs`)

`node cli.mjs compile songs/<slug>.json` guarantees identical output to the browser UI by:
1. Validating the JSON upfront via `lib/schema.mjs`.
2. Starting an ephemeral `createStudioServer()` on `127.0.0.1:0`.
3. Launching local Chrome/Edge with `--headless=new` and an isolated temporary `--user-data-dir` pointing at `/render.html?slug=<slug>&mp3=1`.
4. Receiving the rendered WAV via `POST /api/export/wav`, transcoding optional 320 kbps MP3 via `ffmpeg`, writing the matching `.mid`, cleaning up the temp profile, and printing exact output paths and Peak/RMS dBFS.
