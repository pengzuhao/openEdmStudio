import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  validateSong,
  sanitizeSlug,
  computeTotalBars,
  computeSongDurationSec
} from './lib/schema.mjs';
import { exportSongToMidi } from './lib/midi.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIB_DIR = path.join(__dirname, 'lib');
const SONGS_DIR = path.join(__dirname, 'songs');
const EXPORTS_DIR = path.join(__dirname, 'exports');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.mid': 'audio/midi',
  '.svg': 'image/svg+xml'
};

async function ensureDirs() {
  await fs.mkdir(SONGS_DIR, { recursive: true });
  await fs.mkdir(EXPORTS_DIR, { recursive: true });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readBodyBuffer(req, maxBytes = 120 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('请求体过大'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function safeResolve(baseDir, relPath) {
  const clean = relPath.replace(/^\/+/, '');
  const full = path.resolve(baseDir, clean);
  if (!full.startsWith(baseDir + path.sep) && full !== baseDir) {
    return null;
  }
  return full;
}

async function serveStaticFile(res, filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

async function listSongs() {
  await ensureDirs();
  const entries = await fs.readdir(SONGS_DIR);
  const items = [];
  for (const file of entries.sort()) {
    if (!file.endsWith('.json')) continue;
    const slug = file.slice(0, -5);
    const full = path.join(SONGS_DIR, file);
    try {
      const raw = await fs.readFile(full, 'utf8');
      const song = JSON.parse(raw);
      const check = validateSong(song);
      items.push({
        slug,
        filename: file,
        title: song.title || slug,
        bpm: song.bpm || 0,
        key: song.key || '',
        genre: song.genre || '',
        bars: computeTotalBars(song),
        durationSec: Math.round(computeSongDurationSec(song)),
        valid: check.valid,
        errors: check.errors
      });
    } catch (err) {
      items.push({
        slug,
        filename: file,
        title: slug,
        bpm: 0,
        key: '',
        genre: '',
        bars: 0,
        durationSec: 0,
        valid: false,
        errors: [`JSON 解析失败: ${err.message}`]
      });
    }
  }
  return items;
}

async function transcodeMp3(wavPath, mp3Path) {
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'];
  let lastErr = null;
  for (const bin of candidates) {
    try {
      await execFileAsync(bin, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', wavPath,
        '-codec:a', 'libmp3lame', '-b:a', '320k',
        mp3Path
      ], { timeout: 60000 });
      const st = await fs.stat(mp3Path);
      return { ok: true, size: st.size };
    } catch (err) {
      lastErr = err;
    }
  }
  return { ok: false, error: lastErr?.message || 'ffmpeg 不可用' };
}

function isLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const host = String(hostHeader).trim().toLowerCase();
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
}

export function createStudioServer(options = {}) {
  const { onRenderComplete } = options;

  return http.createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req.headers.host)) {
        return sendJson(res, 403, { error: 'Forbidden: loopback Host required' });
      }
      const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = decodeURIComponent(url.pathname);

      // API: list songs
      if (req.method === 'GET' && pathname === '/api/songs') {
        const songs = await listSongs();
        return sendJson(res, 200, { songs, songsDir: SONGS_DIR, exportsDir: EXPORTS_DIR });
      }

      // API: get single song
      if (req.method === 'GET' && pathname.startsWith('/api/songs/')) {
        const slug = sanitizeSlug(pathname.slice('/api/songs/'.length));
        const filePath = path.join(SONGS_DIR, `${slug}.json`);
        try {
          const raw = await fs.readFile(filePath, 'utf8');
          const song = JSON.parse(raw);
          const validation = validateSong(song);
          return sendJson(res, 200, { slug, path: filePath, song, validation });
        } catch (err) {
          if (err.code === 'ENOENT') {
            return sendJson(res, 404, { error: `找不到歌曲配置: ${slug}.json` });
          }
          return sendJson(res, 400, { error: `配置文件解析失败: ${err.message}` });
        }
      }

      // API: save song config
      if (req.method === 'PUT' && pathname.startsWith('/api/songs/')) {
        const slug = sanitizeSlug(pathname.slice('/api/songs/'.length));
        const buf = await readBodyBuffer(req, 5 * 1024 * 1024);
        let song;
        try {
          song = JSON.parse(buf.toString('utf8'));
        } catch (err) {
          return sendJson(res, 400, { error: `JSON 语法错误: ${err.message}`, errors: [err.message] });
        }
        const validation = validateSong(song);
        if (!validation.valid) {
          return sendJson(res, 400, {
            error: '歌曲配置校验失败，未写入磁盘',
            errors: validation.errors
          });
        }
        await ensureDirs();
        const filePath = path.join(SONGS_DIR, `${slug}.json`);
        const tmpPath = `${filePath}.tmp`;
        await fs.writeFile(tmpPath, JSON.stringify(song, null, 2) + '\n', 'utf8');
        await fs.rename(tmpPath, filePath);
        return sendJson(res, 200, { ok: true, slug, path: filePath });
      }

      // API: export compiled WAV (+ optional 320k MP3 via ffmpeg)
      if (req.method === 'POST' && pathname === '/api/export/wav') {
        const slug = sanitizeSlug(url.searchParams.get('slug') || 'track');
        const wantMp3 = url.searchParams.get('mp3') !== '0';
        const peakDb = url.searchParams.get('peakDb') || '';
        const rmsDb = url.searchParams.get('rmsDb') || '';
        const durationSec = url.searchParams.get('durationSec') || '';

        const wavBuf = await readBodyBuffer(req, 120 * 1024 * 1024);
        if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString('ascii') !== 'RIFF') {
          return sendJson(res, 400, { error: '无效的 WAV 音频数据' });
        }

        await ensureDirs();
        const wavFile = `${slug}.wav`;
        const wavPath = path.join(EXPORTS_DIR, wavFile);
        await fs.writeFile(wavPath, wavBuf);

        const result = {
          ok: true,
          slug,
          wavFile,
          wavPath,
          wavUrl: `/exports/${encodeURIComponent(wavFile)}`,
          wavBytes: wavBuf.length,
          peakDb: peakDb ? Number(peakDb) : null,
          rmsDb: rmsDb ? Number(rmsDb) : null,
          durationSec: durationSec ? Number(durationSec) : null,
          mp3File: null,
          mp3Path: null,
          mp3Url: null,
          mp3Bytes: null,
          mp3Note: null
        };

        if (wantMp3) {
          const mp3File = `${slug}.mp3`;
          const mp3Path = path.join(EXPORTS_DIR, mp3File);
          const tr = await transcodeMp3(wavPath, mp3Path);
          if (tr.ok) {
            result.mp3File = mp3File;
            result.mp3Path = mp3Path;
            result.mp3Url = `/exports/${encodeURIComponent(mp3File)}`;
            result.mp3Bytes = tr.size;
          } else {
            result.mp3Note = tr.error;
          }
        }

        if (typeof onRenderComplete === 'function') {
          onRenderComplete(result);
        }
        return sendJson(res, 200, result);
      }

      // API: headless render error callback (for CLI compile)
      if (req.method === 'POST' && pathname === '/api/render-error') {
        const buf = await readBodyBuffer(req, 64 * 1024);
        let payload = { error: 'Unknown render error' };
        try {
          payload = JSON.parse(buf.toString('utf8'));
        } catch {}
        if (typeof onRenderComplete === 'function') {
          onRenderComplete({ ok: false, error: payload.error || 'Unknown render error' });
        }
        return sendJson(res, 200, { ok: true });
      }

      // API: export multi-track MIDI
      if (req.method === 'POST' && pathname === '/api/export/midi') {
        const slug = sanitizeSlug(url.searchParams.get('slug') || 'track');
        const buf = await readBodyBuffer(req, 5 * 1024 * 1024);
        let song;
        try {
          song = JSON.parse(buf.toString('utf8'));
        } catch (err) {
          return sendJson(res, 400, { error: `JSON 语法错误: ${err.message}` });
        }
        const validation = validateSong(song);
        if (!validation.valid) {
          return sendJson(res, 400, { error: '配置校验失败，无法导出 MIDI', errors: validation.errors });
        }
        await ensureDirs();
        const midiBytes = exportSongToMidi(song);
        const midiFile = `${slug}.mid`;
        const midiPath = path.join(EXPORTS_DIR, midiFile);
        await fs.writeFile(midiPath, midiBytes);
        return sendJson(res, 200, {
          ok: true,
          slug,
          midiFile,
          midiPath,
          midiUrl: `/exports/${encodeURIComponent(midiFile)}`,
          midiBytes: midiBytes.length
        });
      }

      // API: list exported files
      if (req.method === 'GET' && pathname === '/api/exports') {
        await ensureDirs();
        const files = await fs.readdir(EXPORTS_DIR);
        const list = [];
        for (const f of files.sort()) {
          if (!/\.(wav|mp3|mid)$/i.test(f)) continue;
          const st = await fs.stat(path.join(EXPORTS_DIR, f));
          list.push({
            file: f,
            url: `/exports/${encodeURIComponent(f)}`,
            bytes: st.size,
            mtimeMs: st.mtimeMs
          });
        }
        return sendJson(res, 200, { exports: list, exportsDir: EXPORTS_DIR });
      }

      // Static: /exports/*
      if (req.method === 'GET' && pathname.startsWith('/exports/')) {
        const target = safeResolve(EXPORTS_DIR, pathname.slice('/exports/'.length));
        if (target && await serveStaticFile(res, target)) return;
        return sendJson(res, 404, { error: '导出文件不存在' });
      }

      // Static: /lib/*
      if (req.method === 'GET' && pathname.startsWith('/lib/')) {
        const target = safeResolve(LIB_DIR, pathname.slice('/lib/'.length));
        if (target && await serveStaticFile(res, target)) return;
        return sendJson(res, 404, { error: '模块文件不存在' });
      }

      // Static: public/*
      if (req.method === 'GET') {
        const rel = pathname === '/' ? 'index.html' : pathname;
        const target = safeResolve(PUBLIC_DIR, rel);
        if (target && await serveStaticFile(res, target)) return;
      }

      sendJson(res, 404, { error: `Not Found: ${pathname}` });
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });
}

// Start directly when executed as main entry
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 4321;
  const host = process.env.HOST || '127.0.0.1';
  const server = createStudioServer();
  server.listen(port, host, () => {
    console.log(`OpenEdmStudio running at http://${host}:${port}`);
    console.log(`Songs dir:   ${SONGS_DIR}`);
    console.log(`Exports dir: ${EXPORTS_DIR}`);
  });
}
