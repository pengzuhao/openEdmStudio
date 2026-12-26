# Security Policy

## Local-First Privacy & Threat Model

**OpenEdmStudio** runs entirely on your local machine with zero cloud APIs, zero telemetry, and zero third-party runtime dependencies. Its security boundary protects local files and prevents cross-origin or DNS-rebinding abuse against the local HTTP server:

- **Loopback-Only Binding & DNS Rebinding Guard**:
  - `server.mjs` binds to `127.0.0.1` by default and validates the incoming HTTP `Host` header (`127.0.0.1`, `localhost`, or `[::1]`), rejecting unexpected hosts with HTTP `403`.
- **Strict Path Confinement**:
  - All static file serving (`public/`, `lib/`, `exports/`) resolves through `safeResolve()`, verifying that the canonical path stays strictly inside its base directory and returning `404` on traversal attempts (`..`, encoded separators).
  - Song slugs pass through `sanitizeSlug()` (`[a-z0-9-_]`), preventing arbitrary file writes outside `songs/` or `exports/`.
- **Fail-Closed Schema Validation & Atomic Writes**:
  - `PUT /api/songs/:slug` validates JSON syntax and runs `validateSong()` before writing; invalid payloads return HTTP `400` and never touch disk.
  - Valid writes commit through a `.tmp` sibling file followed by atomic `fs.rename()`.
  - Request body sizes are explicitly bounded (`5 MB` for JSON configs, `120 MB` for compiled WAV uploads).
- **Shell-Free Subprocess Invocation**:
  - Optional `ffmpeg` MP3 transcoding (`server.mjs`) and headless Chrome compilation (`cli.mjs`) invoke binaries via `execFile` / `spawn` argument arrays with no shell interpolation.

## Reporting a Vulnerability

If you discover a security issue—such as:
- A path traversal or arbitrary file read/write bypass in `server.mjs`,
- A DNS-rebinding or `Host` validation bypass,
- A command-injection issue in `cli.mjs` or `ffmpeg` invocation,

please report it privately via GitHub Security Advisories (or directly to the maintainers) rather than opening a public issue. Include:

1. Affected commit/version, OS, and Node.js version.
2. Minimal reproduction steps.
3. Expected vs. observed behavior.

We aim to acknowledge reports within 72 hours and ship a verified fix promptly.
