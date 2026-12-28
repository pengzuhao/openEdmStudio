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
const STEMS_DIR = path.join(__dirname, 'stems');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.lrc': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.mid': 'audio/midi',
  '.svg': 'image/svg+xml'
};

async function ensureDirs() {
  await fs.mkdir(SONGS_DIR, { recursive: true });
  await fs.mkdir(EXPORTS_DIR, { recursive: true });
  await fs.mkdir(STEMS_DIR, { recursive: true });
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
        hasStems: Array.isArray(song.audioTracks) && song.audioTracks.length > 0,
        stemCount: Array.isArray(song.audioTracks) ? song.audioTracks.length : 0,
        hasLyrics: Boolean(song.lyrics?.src || song.lyrics?.content),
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

async function runFfmpeg(args, timeout = 180000) {
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'];
  let lastErr = null;
  for (const bin of candidates) {
    try {
      await execFileAsync(bin, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout });
      return { ok: true, bin };
    } catch (err) {
      lastErr = err;
    }
  }
  return { ok: false, error: lastErr?.message || 'ffmpeg 不可用' };
}

async function transcodeMp3(wavPath, mp3Path) {
  const r = await runFfmpeg(['-i', wavPath, '-codec:a', 'libmp3lame', '-b:a', '320k', mp3Path], 90000);
  if (!r.ok) return r;
  const st = await fs.stat(mp3Path);
  return { ok: true, size: st.size };
}

async function renderHighResMasters(srcWavPath, outBaseNoExt, targetRate, { wantWav = false } = {}) {
  const wavOut = `${outBaseNoExt}.wav`;
  const flacOut = `${outBaseNoExt}.flac`;
  // Studio audiophile mastering chain:
  // 1) Subsonic cleanup (22 Hz) -> opens headroom & tightens low end
  // 2) Subtle M/S stereo stage width (slev=1.14) -> wider 3D instrument separation without phase collapse
  // 3) Sculpted tonal polish: warm sub (+0.65 dB @ 55 Hz), low-mid clarity (-0.6 dB @ 240 Hz),
  //    anti-harshness cushion (-1.1 dB @ 3350 Hz), silky hi-res air sheen (+1.1 dB @ 12.5 kHz)
  // 4) Transparent mastering bus glue (1.35:1) + true-peak ceiling (-1.0 dBTP)
  // 5) 28-bit linear-phase SoXR high-resolution resampling with triangular dither
  const masterFilter = [
    'highpass=f=22:poles=2',
    'stereotools=mlev=1:slev=1.14',
    'equalizer=f=55:t=q:w=0.9:g=0.65',
    'equalizer=f=240:t=q:w=1.1:g=-0.6',
    'equalizer=f=3350:t=q:w=1.4:g=-1.1',
    'treble=g=1.1:f=12500:t=q:w=0.7',
    'acompressor=threshold=-12dB:ratio=1.35:attack=18:release=140:makeup=1.08',
    'alimiter=limit=0.891:attack=5:release=60:level=false',
    `aresample=${targetRate}:resampler=soxr:precision=28:dither_method=triangular`
  ].join(',');

  // Fallback filter if ffmpeg lacks libsoxr
  const fallbackFilter = masterFilter.replace(':resampler=soxr:precision=28', '');

  let fRes = await runFfmpeg([
    '-i', srcWavPath,
    '-af', masterFilter,
    '-c:a', 'flac',
    '-sample_fmt', 's32',
    '-bits_per_raw_sample', '24',
    '-compression_level', '8',
    flacOut
  ], 180000);
  if (!fRes.ok) {
    fRes = await runFfmpeg([
      '-i', srcWavPath,
      '-af', fallbackFilter,
      '-c:a', 'flac',
      '-sample_fmt', 's32',
      '-bits_per_raw_sample', '24',
      '-compression_level', '8',
      flacOut
    ], 180000);
  }
  if (!fRes.ok) return { ok: false, error: fRes.error };

  const flacStat = await fs.stat(flacOut);
  let wavStat = null;
  if (wantWav) {
    const wRes = await runFfmpeg([
      '-i', flacOut,
      '-c:a', 'pcm_s24le',
      wavOut
    ], 180000);
    if (wRes.ok) wavStat = await fs.stat(wavOut);
  }

  return {
    ok: true,
    flacPath: flacOut,
    flacBytes: flacStat.size,
    wavPath: wavStat ? wavOut : null,
    wavBytes: wavStat ? wavStat.size : null
  };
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

      // API: export compiled audio (Standard 48k WAV / Hi-Res 96k-24bit FLAC / 超清母带 192k-24bit FLAC)
      if (req.method === 'POST' && pathname === '/api/export/wav') {
        const slug = sanitizeSlug(url.searchParams.get('slug') || 'track');
        const wantMp3 = url.searchParams.get('mp3') !== '0';
        const wantWav = url.searchParams.get('wav') === '1';
        const quality = (url.searchParams.get('quality') || 'master192').toLowerCase();
        const peakDb = url.searchParams.get('peakDb') || '';
        const rmsDb = url.searchParams.get('rmsDb') || '';
        const durationSec = url.searchParams.get('durationSec') || '';

        const wavBuf = await readBodyBuffer(req, 250 * 1024 * 1024);
        if (wavBuf.length < 44 || wavBuf.subarray(0, 4).toString('ascii') !== 'RIFF') {
          return sendJson(res, 400, { error: '无效的 WAV 音频数据' });
        }

        await ensureDirs();
        const baseWavFile = `${slug}.wav`;
        const baseWavPath = path.join(EXPORTS_DIR, baseWavFile);
        await fs.writeFile(baseWavPath, wavBuf);

        let finalWavFile = baseWavFile;
        let finalWavPath = baseWavPath;
        let finalWavBytes = wavBuf.length;
        let flacFile = null;
        let flacPath = null;
        let flacUrl = null;
        let flacBytes = null;
        let primaryFormat = 'wav';
        let primaryFile = baseWavFile;
        let primaryPath = baseWavPath;
        let primaryUrl = `/exports/${encodeURIComponent(baseWavFile)}`;
        let primaryBytes = wavBuf.length;
        let masterSpec = '48 kHz / 16-bit PCM WAV';
        let masterNote = null;

        if (quality === 'hires' || quality === 'master192') {
          const targetRate = quality === 'master192' ? 192000 : 96000;
          const tag = quality === 'master192' ? '192k-24bit-master' : '96k-24bit-hires';
          const outBase = path.join(EXPORTS_DIR, `${slug}-${tag}`);
          const hr = await renderHighResMasters(baseWavPath, outBase, targetRate, { wantWav });
          if (hr.ok) {
            flacFile = `${slug}-${tag}.flac`;
            flacPath = hr.flacPath;
            flacUrl = `/exports/${encodeURIComponent(flacFile)}`;
            flacBytes = hr.flacBytes;
            primaryFormat = 'flac';
            primaryFile = flacFile;
            primaryPath = flacPath;
            primaryUrl = flacUrl;
            primaryBytes = flacBytes;
            masterSpec = quality === 'master192'
              ? '192 kHz / 24-bit 超清母带 FLAC（空间声场精修）'
              : '96 kHz / 24-bit Hi-Res FLAC（空间声场精修）';
            if (hr.wavPath) {
              finalWavFile = `${slug}-${tag}.wav`;
              finalWavPath = hr.wavPath;
              finalWavBytes = hr.wavBytes;
            }
          } else {
            masterNote = hr.error;
          }
        }

        // Copy matching LRC alongside export if song has lyrics
        let lrcFile = null;
        let lrcPath = null;
        let lrcUrl = null;
        try {
          const songRaw = await fs.readFile(path.join(SONGS_DIR, `${slug}.json`), 'utf8');
          const songObj = JSON.parse(songRaw);
          let lrcContent = songObj?.lyrics?.content || '';
          if (!lrcContent && songObj?.lyrics?.src?.startsWith('/stems/')) {
            const rel = songObj.lyrics.src.slice('/stems/'.length);
            const srcPath = safeResolve(STEMS_DIR, rel);
            if (srcPath) lrcContent = await fs.readFile(srcPath, 'utf8').catch(() => '');
          }
          if (lrcContent.trim()) {
            lrcFile = `${slug}.lrc`;
            lrcPath = path.join(EXPORTS_DIR, lrcFile);
            await fs.writeFile(lrcPath, lrcContent, 'utf8');
            lrcUrl = `/exports/${encodeURIComponent(lrcFile)}`;
          }
        } catch {}

        const result = {
          ok: true,
          slug,
          quality,
          primaryFormat,
          primaryFile,
          primaryPath,
          primaryUrl,
          primaryBytes,
          masterSpec,
          masterNote,
          wavFile: finalWavFile,
          wavPath: finalWavPath,
          wavUrl: `/exports/${encodeURIComponent(finalWavFile)}`,
          wavBytes: finalWavBytes,
          flacFile,
          flacPath,
          flacUrl,
          flacBytes,
          lrcFile,
          lrcPath,
          lrcUrl,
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
          const tr = await transcodeMp3(flacPath || baseWavPath, mp3Path);
          if (tr.ok) {
            result.mp3File = mp3File;
            result.mp3Path = mp3Path;
            result.mp3Url = `/exports/${encodeURIComponent(mp3File)}`;
            result.mp3Bytes = tr.size;
          } else {
            result.mp3Note = tr.error;
          }
        }

        // Clean up temporary 48k base WAV when FLAC is the primary master and WAV wasn't requested
        if (primaryFormat === 'flac' && !wantWav) {
          await fs.rm(baseWavPath, { force: true }).catch(() => {});
          result.wavFile = null;
          result.wavPath = null;
          result.wavUrl = null;
          result.wavBytes = null;
        }

        if (typeof onRenderComplete === 'function') {
          onRenderComplete(result);
        }
        return sendJson(res, 200, result);
      }

      // API: save .lrc lyrics file into stems/<slug>/lyrics.lrc
      if (req.method === 'PUT' && pathname.startsWith('/api/lyrics/')) {
        const slug = sanitizeSlug(pathname.slice('/api/lyrics/'.length));
        const buf = await readBodyBuffer(req, 1024 * 1024);
        const text = buf.toString('utf8');
        const dir = path.join(STEMS_DIR, slug);
        await fs.mkdir(dir, { recursive: true });
        const filePath = path.join(dir, 'lyrics.lrc');
        await fs.writeFile(filePath, text, 'utf8');
        return sendJson(res, 200, { ok: true, slug, src: `/stems/${slug}/lyrics.lrc`, path: filePath });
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
          if (!/\.(wav|mp3|mid|flac|lrc)$/i.test(f)) continue;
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

      // Static: /stems/*
      if (req.method === 'GET' && pathname.startsWith('/stems/')) {
        const target = safeResolve(STEMS_DIR, pathname.slice('/stems/'.length));
        if (target && await serveStaticFile(res, target)) return;
        return sendJson(res, 404, { error: '分轨文件不存在' });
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
