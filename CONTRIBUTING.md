# Contributing to OpenEdmStudio

Thank you for contributing to **OpenEdmStudio**!

## Prerequisites

- **Node.js 20+**
- Modern browser (Chrome / Safari / Edge / Firefox)
- Optional: local **Chrome/Edge** + **`ffmpeg`** for running the full `npm run verify` offline audio compilation check

## Local Development Workflow

```bash
cd openEdmStudio

# 1. Run fast unit & loopback HTTP API tests (< 1s)
npm test

# 2. Start the local Studio UI (http://127.0.0.1:4321)
npm start

# 3. Run full end-to-end verification (schema, MIDI, API, real 48kHz WAV + MP3 render)
npm run verify
```

## Engineering Rules

1. **Zero Runtime Dependencies**: Keep `package.json` free of third-party runtime dependencies. Prefer Node.js built-ins and standard browser APIs.
2. **Single DSP Source of Truth**: Never diverge live playback (`AudioContext`) from offline compilation (`OfflineAudioContext`). Both must flow through `createAudioGraph()` and `scheduleStepEvents()` in `public/engine.js`.
3. **Preserve Persistent Voice-Pool Efficiency**: Avoid allocating per-note `AudioNode` subgraphs in hot scheduling loops; reuse persistent voice pools so 2–4 minute offline renders complete cleanly without stalling the audio thread.
4. **Fail-Closed Validation & Safe Paths**: Any new song config field must be validated in `lib/schema.mjs` with clear user-facing error messages. Never write invalid configs to disk or relax `safeResolve()` / loopback `Host` checks in `server.mjs`.
5. **No Private Paths or Generated Binaries**: Never commit personal paths, machine-specific credentials, or generated `.wav` / `.mp3` / `.mid` files under `exports/`.
6. **Tests & Docs**: Add or update unit tests in `tests/studio.test.mjs` and keep `README.md`, `README.zh-CN.md`, and `docs/SPEC.md` aligned when changing the schema, API, or DSP behavior.
