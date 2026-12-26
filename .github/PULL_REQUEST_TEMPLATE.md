## Summary

<!-- Briefly explain what this PR changes and why. -->

## Type of Change

- [ ] Bug fix
- [ ] New feature / enhancement
- [ ] Documentation / diagrams
- [ ] Refactor / audio quality / test improvement

## Verification

- [ ] `npm test` passes with zero failures
- [ ] `npm run validate -- songs/neon-protocol.json` succeeds
- [ ] `npm run verify` passes (when touching DSP engine, compiler, or server routes)

## Checklist

- [ ] Live playback (`AudioContext`) and offline render (`OfflineAudioContext`) remain bit-consistent via shared `public/engine.js`
- [ ] Loopback-only (`127.0.0.1`) binding and safe path resolution invariants preserved
- [ ] Zero third-party runtime dependencies and zero private/hardcoded user paths introduced
- [ ] Unit tests added or updated in `tests/`
- [ ] Documentation (`README.md`, `README.zh-CN.md`, `docs/SPEC.md`) updated if schema or behavior changed
