import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  validateSong,
  sanitizeSlug,
  isValidSongSlug,
  normalizeFolderPath,
  songHasEffectiveNotes,
  computeTotalBars,
  computeSongDurationSec
} from './lib/schema.mjs';
import { exportSongToMidi } from './lib/midi.mjs';
import { ImportManager, detectCapabilities } from './lib/importer.mjs';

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

async function ensureDirs(songsDir = SONGS_DIR, exportsDir = EXPORTS_DIR, stemsDir = STEMS_DIR) {
  await fs.mkdir(songsDir, { recursive: true });
  await fs.mkdir(exportsDir, { recursive: true });
  await fs.mkdir(stemsDir, { recursive: true });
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

async function resolveNearestReal(targetPath) {
  let current = targetPath;
  const missing = [];
  while (true) {
    try {
      const real = await fs.realpath(current);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        return null;
      }
      // Reject dangling symlinks rather than falling back to parent dir
      try {
        const lst = await fs.lstat(current);
        if (lst.isSymbolicLink()) return null;
      } catch (lerr) {
        if (lerr.code !== 'ENOENT' && lerr.code !== 'ENOTDIR') return null;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return null;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

async function safeResolveReal(baseDir, relPath) {
  const full = safeResolve(baseDir, relPath);
  if (!full) return null;
  let realBase;
  try {
    realBase = await fs.realpath(baseDir);
  } catch {
    return null;
  }
  const realTarget = await resolveNearestReal(full);
  if (!realTarget) return null;
  if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
    return null;
  }
  return realTarget;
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

function formatSongId(folder, slug) {
  return folder ? `${folder}/${slug}` : slug;
}

function songRelPath(folder, slug) {
  return folder ? path.join(...folder.split('/'), `${slug}.json`) : `${slug}.json`;
}

function folderRelPath(folder) {
  return folder ? path.join(...folder.split('/')) : '';
}

function parseFolderParam(url) {
  const raw = url.searchParams.get('folder');
  if (raw === null) return { ok: true, folder: '' };
  const folder = normalizeFolderPath(raw);
  if (folder === null) {
    return {
      ok: false,
      error: '非法目录路径：最多 8 层、总长 ≤ 240 字符，且不能包含 ..、隐藏段、\\ 或特殊字符'
    };
  }
  return { ok: true, folder };
}

async function listSongsAndFolders(songsDir = SONGS_DIR, exportsDir = EXPORTS_DIR, stemsDir = STEMS_DIR) {
  await ensureDirs(songsDir, exportsDir, stemsDir);
  let realRoot;
  try {
    realRoot = await fs.realpath(songsDir);
  } catch {
    return { songs: [], folders: [] };
  }

  const folders = [];
  const songs = [];
  const visited = new Set([realRoot]);

  const walk = async (dir, relFolder) => {
    let entries;
    try {
      entries = await fs.readdir(dir);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      if (name.startsWith('.')) continue;
      const full = path.join(dir, name);
      let realTarget;
      try {
        realTarget = await fs.realpath(full);
      } catch {
        continue;
      }
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        continue;
      }
      let st;
      try {
        st = await fs.stat(realTarget);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (visited.has(realTarget)) continue;
        visited.add(realTarget);
        const childFolder = relFolder ? `${relFolder}/${name}` : name;
        folders.push(childFolder);
        await walk(full, childFolder);
      } else if (st.isFile() && name.endsWith('.json') && !name.includes('.tmp')) {
        const slug = name.slice(0, -5);
        const id = formatSongId(relFolder, slug);
        try {
          const raw = await fs.readFile(realTarget, 'utf8');
          const song = JSON.parse(raw);
          const check = validateSong(song);
          songs.push({
            slug,
            folder: relFolder,
            id,
            filename: name,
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
          songs.push({
            slug,
            folder: relFolder,
            id,
            filename: name,
            title: slug,
            bpm: 0,
            key: '',
            genre: '',
            bars: 0,
            durationSec: 0,
            hasStems: false,
            stemCount: 0,
            hasLyrics: false,
            valid: false,
            errors: [`JSON 解析失败: ${err.message}`]
          });
        }
      }
    }
  };

  await walk(songsDir, '');
  folders.sort();
  songs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { songs, folders };
}

async function findExistingSlugFolder(songsDir, slug) {
  let realRoot;
  try {
    realRoot = await fs.realpath(songsDir);
  } catch {
    return null;
  }

  const targetFile = `${slug}.json`;
  const visited = new Set([realRoot]);

  const walk = async (dir, relFolder) => {
    let entries;
    try {
      entries = await fs.readdir(dir);
    } catch {
      return null;
    }
    for (const name of entries.sort()) {
      if (name.startsWith('.')) continue;
      const full = path.join(dir, name);
      let realTarget;
      try {
        realTarget = await fs.realpath(full);
      } catch {
        continue;
      }
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        continue;
      }
      let st;
      try {
        st = await fs.stat(realTarget);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (visited.has(realTarget)) continue;
        visited.add(realTarget);
        const childFolder = relFolder ? `${relFolder}/${name}` : name;
        const found = await walk(full, childFolder);
        if (found !== null) return found;
      } else if (st.isFile() && name === targetFile) {
        return relFolder;
      }
    }
    return null;
  };

  return walk(songsDir, '');
}

const ALLOWED_PCM_BITS = new Set([8, 16, 24, 32]);
const ALLOWED_FLOAT_BITS = new Set([32, 64]);

function parseWavHeader(buf) {
  if (!buf || buf.length < 44) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null;
  let offset = 12;
  let fmt = null;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ') {
      if (offset + 8 + 16 > buf.length || chunkSize < 16) return null;
      const audioFormat = buf.readUInt16LE(offset + 8);
      const numChannels = buf.readUInt16LE(offset + 10);
      const sampleRate = buf.readUInt32LE(offset + 12);
      const blockAlign = buf.readUInt16LE(offset + 20);
      const bitsPerSample = buf.readUInt16LE(offset + 22);
      if (audioFormat !== 1 && audioFormat !== 3) return null;
      if (numChannels < 1 || numChannels > 8) return null;
      if (!sampleRate || sampleRate <= 0) return null;
      const allowedBits = audioFormat === 3 ? ALLOWED_FLOAT_BITS : ALLOWED_PCM_BITS;
      if (!allowedBits.has(bitsPerSample)) return null;
      const expectedAlign = numChannels * (bitsPerSample / 8);
      if (blockAlign !== expectedAlign) return null;
      fmt = { audioFormat, numChannels, sampleRate, blockAlign, bitsPerSample };
    } else if (chunkId === 'data') {
      if (chunkSize === 0 || offset + 8 + chunkSize > buf.length) return null;
      dataSize = chunkSize;
    }
    if (fmt && dataSize > 0) {
      if (dataSize % fmt.blockAlign !== 0) return null;
      return fmt;
    }
    const nextOffset = offset + 8 + chunkSize + (chunkSize & 1);
    if (nextOffset <= offset) return null;
    offset = nextOffset;
  }
  return null;
}

function formatWavMasterSpec(wavInfo) {
  const rateKhz = wavInfo.sampleRate % 1000 === 0
    ? String(wavInfo.sampleRate / 1000)
    : (wavInfo.sampleRate / 1000).toFixed(1).replace(/\.0$/, '');
  const fmtLabel = wavInfo.audioFormat === 3 ? 'IEEE Float' : 'PCM';
  return `${rateKhz} kHz / ${wavInfo.bitsPerSample}-bit ${fmtLabel} WAV`;
}

async function runFfmpeg(args, timeout = 180000) {
  if (process.env.OPENEDM_DISABLE_FFMPEG === '1') {
    return { ok: false, error: 'ffmpeg 不可用（测试环境已禁用）', stderr: '' };
  }
  const candidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'];
  let lastErr = null;
  for (const bin of candidates) {
    try {
      await execFileAsync(bin, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { timeout });
      return { ok: true, bin };
    } catch (err) {
      lastErr = err;
      if (err?.code !== 'ENOENT') break;
    }
  }
  const stderr = typeof lastErr?.stderr === 'string' ? lastErr.stderr.trim() : '';
  const cleanMsg = stderr ? stderr.split(/\r?\n/)[0].slice(0, 200) : (lastErr?.code === 'ENOENT' ? 'ffmpeg 不可用' : 'ffmpeg 执行失败');
  return { ok: false, error: cleanMsg, stderr };
}

async function transcodeMp3(wavPath, mp3Path) {
  const tmpMp3 = `${mp3Path}.tmp.mp3`;
  try {
    const r = await runFfmpeg(['-i', wavPath, '-codec:a', 'libmp3lame', '-b:a', '320k', tmpMp3], 90000);
    if (!r.ok) {
      await fs.rm(tmpMp3, { force: true }).catch(() => {});
      return r;
    }
    const st = await fs.stat(tmpMp3);
    if (!st.size) {
      await fs.rm(tmpMp3, { force: true }).catch(() => {});
      return { ok: false, error: 'MP3 输出文件为空' };
    }
    await fs.rename(tmpMp3, mp3Path);
    return { ok: true, size: st.size };
  } catch (err) {
    await fs.rm(tmpMp3, { force: true }).catch(() => {});
    return { ok: false, error: err?.message || 'MP3 转码失败' };
  }
}

async function renderHighResMasters(srcWavPath, outBaseNoExt, targetRate, { wantWav = false } = {}) {
  const wavOut = `${outBaseNoExt}.wav`;
  const flacOut = `${outBaseNoExt}.flac`;
  const tmpFlac = `${flacOut}.tmp.flac`;
  const tmpWav = `${wavOut}.tmp.wav`;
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

  let usedFallbackResampler = false;
  try {
    let fRes = await runFfmpeg([
      '-i', srcWavPath,
      '-af', masterFilter,
      '-c:a', 'flac',
      '-sample_fmt', 's32',
      '-bits_per_raw_sample', '24',
      '-compression_level', '8',
      tmpFlac
    ], 180000);
    if (!fRes.ok && /resampling engine is unavailable|soxr/i.test(fRes.stderr || '')) {
      await fs.rm(tmpFlac, { force: true }).catch(() => {});
      usedFallbackResampler = true;
      fRes = await runFfmpeg([
        '-i', srcWavPath,
        '-af', fallbackFilter,
        '-c:a', 'flac',
        '-sample_fmt', 's32',
        '-bits_per_raw_sample', '24',
        '-compression_level', '8',
        tmpFlac
      ], 180000);
    }
    if (!fRes.ok) {
      await fs.rm(tmpFlac, { force: true }).catch(() => {});
      return { ok: false, error: fRes.error };
    }

    const flacStat = await fs.stat(tmpFlac);
    if (!flacStat.size) {
      await fs.rm(tmpFlac, { force: true }).catch(() => {});
      return { ok: false, error: 'FLAC 输出文件为空' };
    }
    await fs.rename(tmpFlac, flacOut);

    let wavStat = null;
    let wavNote = null;
    if (wantWav) {
      const wRes = await runFfmpeg([
        '-i', flacOut,
        '-c:a', 'pcm_s24le',
        tmpWav
      ], 180000);
      if (wRes.ok) {
        const st = await fs.stat(tmpWav);
        if (st.size > 0) {
          await fs.rename(tmpWav, wavOut);
          wavStat = st;
        } else {
          await fs.rm(tmpWav, { force: true }).catch(() => {});
          wavNote = '伴生母带 WAV 输出文件为空';
        }
      } else {
        await fs.rm(tmpWav, { force: true }).catch(() => {});
        wavNote = `伴生母带 WAV 转码失败：${wRes.error || '未知错误'}`;
      }
    }

    return {
      ok: true,
      fallbackNote: usedFallbackResampler ? 'ffmpeg 缺少 libsoxr，已回退至标准重采样' : null,
      wavNote,
      flacPath: flacOut,
      flacBytes: flacStat.size,
      wavPath: wavStat ? wavOut : null,
      wavBytes: wavStat ? wavStat.size : null
    };
  } catch (err) {
    await fs.rm(tmpFlac, { force: true }).catch(() => {});
    await fs.rm(tmpWav, { force: true }).catch(() => {});
    return { ok: false, error: err?.message || '母带处理失败' };
  }
}

function isLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const host = String(hostHeader).trim().toLowerCase();
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
}

function isLoopbackOrigin(req) {
  const sfs = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (sfs === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin === undefined || origin === null || origin === '') return true;
  const o = String(origin).trim().toLowerCase();
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(o);
}

export function createStudioServer(options = {}) {
  const { onRenderComplete } = options;
  const songsDir = options.songsDir || SONGS_DIR;
  const exportsDir = options.exportsDir || EXPORTS_DIR;
  const stemsDir = options.stemsDir || STEMS_DIR;
  const importer = options.importer || new ImportManager({ songsDir, stemsDir });

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req.headers.host)) {
        return sendJson(res, 403, { error: 'Forbidden: loopback Host required' });
      }
      const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL encoding' });
      }

      // API: import capabilities
      if (req.method === 'GET' && pathname === '/api/import/capabilities') {
        const forceRefresh = url.searchParams.get('refresh') === '1';
        const caps = await detectCapabilities({ forceRefresh });
        return sendJson(res, 200, caps);
      }

      // API: stream audio file upload for import
      if (req.method === 'POST' && pathname === '/api/import/upload') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        try {
          const uploaded = await importer.streamUploadToTemp(req, {
            rawFilename: req.headers['x-file-name'],
            contentLength: req.headers['content-length']
          });
          return sendJson(res, 200, uploaded);
        } catch (err) {
          const status = err.statusCode || 400;
          return sendJson(res, status, { error: err.message || '上传失败' });
        }
      }

      // API: create async import / separation job
      if (req.method === 'POST' && pathname === '/api/import/jobs') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const buf = await readBodyBuffer(req, 256 * 1024);
        let payload;
        try {
          payload = JSON.parse(buf.toString('utf8'));
        } catch (err) {
          return sendJson(res, 400, { error: `JSON 语法错误: ${err.message}` });
        }
        try {
          const created = await importer.createJob(payload);
          return sendJson(res, 202, created);
        } catch (err) {
          if (err.code === 'SLUG_EXISTS') {
            return sendJson(res, 409, {
              error: err.message,
              code: 'SLUG_EXISTS',
              slug: err.slug
            });
          }
          const status = err.statusCode || 400;
          const body = { error: err.message || '无法创建导入任务' };
          if (err.installHint) body.installHint = err.installHint;
          return sendJson(res, status, body);
        }
      }

      // API: cancel import job
      if (req.method === 'POST' && pathname.startsWith('/api/import/jobs/') && pathname.endsWith('/cancel')) {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const jobId = pathname.slice('/api/import/jobs/'.length, -'/cancel'.length).trim();
        if (!jobId || jobId.includes('/')) {
          return sendJson(res, 400, { error: '无效的任务 ID' });
        }
        const cancelled = await importer.cancelJob(jobId);
        if (!cancelled) {
          return sendJson(res, 404, { error: '找不到导入任务' });
        }
        return sendJson(res, 200, cancelled);
      }

      // API: poll import job status
      if (req.method === 'GET' && pathname.startsWith('/api/import/jobs/')) {
        const jobId = pathname.slice('/api/import/jobs/'.length).trim();
        if (!jobId || jobId.includes('/')) {
          return sendJson(res, 400, { error: '无效的任务 ID' });
        }
        const job = importer.getJob(jobId);
        if (!job) {
          return sendJson(res, 404, { error: '找不到导入任务' });
        }
        return sendJson(res, 200, job);
      }

      // API: create folder recursively under songs/
      if (req.method === 'POST' && pathname === '/api/folders') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const buf = await readBodyBuffer(req, 64 * 1024);
        let payload;
        try {
          payload = JSON.parse(buf.toString('utf8'));
        } catch (err) {
          return sendJson(res, 400, { error: `JSON 语法错误: ${err.message}` });
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return sendJson(res, 400, { error: '请求体必须是 JSON 对象' });
        }
        const folder = normalizeFolderPath(payload.path);
        if (folder === null || folder === '') {
          return sendJson(res, 400, {
            error: '非法目录路径：不能为空，最多 8 层、总长 ≤ 240 字符，且不能包含 ..、隐藏段、\\ 或特殊字符'
          });
        }
        await ensureDirs(songsDir, exportsDir, stemsDir);
        const targetPath = await safeResolveReal(songsDir, folderRelPath(folder));
        if (!targetPath) {
          return sendJson(res, 403, { error: '目录路径越界或指向非法软链接' });
        }
        try {
          await fs.mkdir(targetPath, { recursive: true });
        } catch (err) {
          if (err.code === 'EEXIST' || err.code === 'ENOTDIR') {
            return sendJson(res, 409, { error: `路径与已有文件冲突: ${folder}` });
          }
          throw err;
        }
        const { folders } = await listSongsAndFolders(songsDir, exportsDir, stemsDir);
        return sendJson(res, 200, { ok: true, path: folder, folders });
      }

      // API: rename folder under songs/
      if (req.method === 'POST' && pathname === '/api/folders/rename') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const buf = await readBodyBuffer(req, 64 * 1024);
        let payload;
        try {
          payload = JSON.parse(buf.toString('utf8'));
        } catch (err) {
          return sendJson(res, 400, { error: `JSON 语法错误: ${err.message}` });
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return sendJson(res, 400, { error: '请求体必须是 JSON 对象' });
        }
        const from = normalizeFolderPath(payload.from);
        const to = normalizeFolderPath(payload.to);
        if (from === null || from === '' || to === null || to === '') {
          return sendJson(res, 400, { error: '非法源或目标目录路径' });
        }
        if (from === to || to.startsWith(`${from}/`)) {
          return sendJson(res, 400, { error: '不能将目录重命名或移动到自身或其子目录内' });
        }
        await ensureDirs(songsDir, exportsDir, stemsDir);
        const fromPath = await safeResolveReal(songsDir, folderRelPath(from));
        const toPath = await safeResolveReal(songsDir, folderRelPath(to));
        if (!fromPath || !toPath) {
          return sendJson(res, 403, { error: '目录路径越界或指向非法软链接' });
        }
        let fromStat;
        try {
          fromStat = await fs.stat(fromPath);
        } catch (err) {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
            return sendJson(res, 404, { error: `找不到源目录: ${from}` });
          }
          if (err.code === 'EINVAL' || err.code === 'ELOOP') {
            return sendJson(res, 400, { error: `源目录路径无效或存在循环软链接: ${from}` });
          }
          throw err;
        }
        if (!fromStat.isDirectory()) {
          return sendJson(res, 400, { error: `源路径不是目录: ${from}` });
        }
        let realFrom;
        try {
          realFrom = await fs.realpath(fromPath);
        } catch (err) {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
            return sendJson(res, 404, { error: `找不到源目录: ${from}` });
          }
          if (err.code === 'EINVAL' || err.code === 'ELOOP') {
            return sendJson(res, 400, { error: `源目录路径无效或存在循环软链接: ${from}` });
          }
          throw err;
        }
        const toParentReal = await resolveNearestReal(path.dirname(toPath));
        if (!toParentReal) {
          return sendJson(res, 403, { error: '目标目录路径越界或指向非法软链接' });
        }
        const realTo = path.join(toParentReal, path.basename(toPath));
        if (realTo === realFrom || realTo.startsWith(realFrom + path.sep)) {
          return sendJson(res, 400, { error: '不能将目录移动到其自身或子目录内' });
        }
        let destExists = false;
        try {
          await fs.lstat(toPath);
          destExists = true;
        } catch (err) {
          if (err.code === 'ENOENT') {
            destExists = false;
          } else if (err.code === 'ENOTDIR') {
            return sendJson(res, 400, { error: `目标父路径是普通文件，不是目录: ${to}` });
          } else if (err.code === 'EINVAL' || err.code === 'ELOOP') {
            return sendJson(res, 400, { error: `目标目录路径无效或存在循环软链接: ${to}` });
          } else {
            throw err;
          }
        }
        if (destExists) {
          return sendJson(res, 409, { error: `目标目录已存在: ${to}` });
        }
        try {
          await fs.mkdir(path.dirname(toPath), { recursive: true });
          await fs.rename(fromPath, toPath);
        } catch (err) {
          if (err.code === 'EEXIST' || err.code === 'ENOTEMPTY') {
            return sendJson(res, 409, { error: `目标目录已存在或路径冲突: ${to}` });
          }
          if (err.code === 'ENOTDIR') {
            return sendJson(res, 400, { error: `目标父路径是普通文件，不是目录: ${to}` });
          }
          if (err.code === 'EINVAL' || err.code === 'ELOOP') {
            return sendJson(res, 400, { error: `目录移动路径无效或存在循环/自嵌套: ${to}` });
          }
          throw err;
        }
        const { folders, songs } = await listSongsAndFolders(songsDir, exportsDir, stemsDir);
        return sendJson(res, 200, { ok: true, from, to, folders, songs });
      }

      // API: atomically move a song JSON between folders (stems/<slug>/ stays flat)
      if (req.method === 'POST' && pathname === '/api/folders/move-song') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const buf = await readBodyBuffer(req, 64 * 1024);
        let payload;
        try {
          payload = JSON.parse(buf.toString('utf8'));
        } catch (err) {
          return sendJson(res, 400, { error: `JSON 语法错误: ${err.message}` });
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return sendJson(res, 400, { error: '请求体必须是 JSON 对象' });
        }
        const slug = payload.slug;
        if (!isValidSongSlug(slug)) {
          return sendJson(res, 400, {
            error: '非法歌曲标识：仅允许字母、数字、短横线与下划线'
          });
        }
        const fromFolder = payload.fromFolder === undefined ? '' : normalizeFolderPath(payload.fromFolder);
        const toFolder = payload.toFolder === undefined ? '' : normalizeFolderPath(payload.toFolder);
        if (fromFolder === null || toFolder === null) {
          return sendJson(res, 400, { error: '非法源或目标目录路径' });
        }
        await ensureDirs(songsDir, exportsDir, stemsDir);
        const srcPath = await safeResolveReal(songsDir, songRelPath(fromFolder, slug));
        const destPath = await safeResolveReal(songsDir, songRelPath(toFolder, slug));
        if (!srcPath || !destPath) {
          return sendJson(res, 403, { error: '路径越界或指向非法软链接' });
        }
        let srcStat;
        try {
          srcStat = await fs.stat(srcPath);
        } catch (err) {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
            return sendJson(res, 404, { error: `找不到歌曲: ${formatSongId(fromFolder, slug)}` });
          }
          throw err;
        }
        if (!srcStat.isFile()) {
          return sendJson(res, 404, { error: `找不到歌曲: ${formatSongId(fromFolder, slug)}` });
        }
        if (fromFolder !== toFolder) {
          const destExists = await fs.lstat(destPath).then(() => true).catch((e) => {
            if (e.code === 'ENOENT') return false;
            throw e;
          });
          if (destExists) {
            return sendJson(res, 409, {
              error: `目标目录已存在同名歌曲 "${slug}"`,
              code: 'SLUG_EXISTS',
              slug
            });
          }
          await fs.mkdir(path.dirname(destPath), { recursive: true });
          try {
            await fs.link(srcPath, destPath);
            await fs.unlink(srcPath);
          } catch (err) {
            if (err.code === 'EEXIST') {
              return sendJson(res, 409, {
                error: `目标目录已存在同名歌曲 "${slug}"`,
                code: 'SLUG_EXISTS',
                slug
              });
            }
            if (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'ENOTSUP') {
              await fs.rename(srcPath, destPath);
            } else {
              throw err;
            }
          }
        }
        const { folders, songs } = await listSongsAndFolders(songsDir, exportsDir, stemsDir);
        return sendJson(res, 200, {
          ok: true,
          slug,
          fromFolder,
          toFolder,
          id: formatSongId(toFolder, slug),
          folders,
          songs
        });
      }

      // API: list songs & folders recursively
      if (req.method === 'GET' && pathname === '/api/songs') {
        const { songs, folders } = await listSongsAndFolders(songsDir, exportsDir, stemsDir);
        return sendJson(res, 200, { songs, folders, songsDir, exportsDir });
      }

      // API: get single song
      if (req.method === 'GET' && pathname.startsWith('/api/songs/')) {
        const fCheck = parseFolderParam(url);
        if (!fCheck.ok) {
          return sendJson(res, 400, { error: fCheck.error });
        }
        const folder = fCheck.folder;
        const slug = sanitizeSlug(pathname.slice('/api/songs/'.length));
        const filePath = await safeResolveReal(songsDir, songRelPath(folder, slug));
        if (!filePath) {
          return sendJson(res, 403, { error: '歌曲路径越界或指向非法软链接' });
        }
        try {
          const raw = await fs.readFile(filePath, 'utf8');
          const song = JSON.parse(raw);
          const validation = validateSong(song);
          return sendJson(res, 200, {
            slug,
            folder,
            id: formatSongId(folder, slug),
            path: filePath,
            song,
            validation
          });
        } catch (err) {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
            return sendJson(res, 404, { error: `找不到歌曲配置: ${formatSongId(folder, slug)}.json` });
          }
          return sendJson(res, 400, { error: `配置文件解析失败: ${err.message}` });
        }
      }

      // API: save song config
      if (req.method === 'PUT' && pathname.startsWith('/api/songs/')) {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const rawSlug = pathname.slice('/api/songs/'.length);
        if (!isValidSongSlug(rawSlug)) {
          return sendJson(res, 400, {
            error: '非法文件名：仅允许字母、数字、短横线与下划线（不能包含空格、符号或路径分隔符）'
          });
        }
        const fCheck = parseFolderParam(url);
        if (!fCheck.ok) {
          return sendJson(res, 400, { error: fCheck.error });
        }
        const folder = fCheck.folder;
        const slug = rawSlug;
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
        await ensureDirs(songsDir, exportsDir, stemsDir);
        const filePath = await safeResolveReal(songsDir, songRelPath(folder, slug));
        if (!filePath) {
          return sendJson(res, 403, { error: '歌曲路径越界或指向非法软链接' });
        }
        const existingFolder = await findExistingSlugFolder(songsDir, slug);
        if (existingFolder !== null && existingFolder !== folder) {
          return sendJson(res, 409, {
            error: `歌曲 ID "${slug}" 已存在于目录 "${existingFolder || '根目录'}"，请先移动原曲或更换 ID`,
            code: 'SLUG_EXISTS',
            slug,
            existingFolder
          });
        }
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
        try {
          await fs.writeFile(tmpPath, JSON.stringify(song, null, 2) + '\n', 'utf8');
          await fs.rename(tmpPath, filePath);
        } catch (err) {
          await fs.rm(tmpPath, { force: true }).catch(() => {});
          throw err;
        }
        return sendJson(res, 200, {
          ok: true,
          slug,
          folder,
          id: formatSongId(folder, slug),
          path: filePath
        });
      }

      // API: export compiled audio (Standard 48k WAV / Hi-Res 96k-24bit FLAC / 超清母带 192k-24bit FLAC)
      if (req.method === 'POST' && pathname === '/api/export/wav') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const fCheck = parseFolderParam(url);
        if (!fCheck.ok) {
          return sendJson(res, 400, { error: fCheck.error });
        }
        const folder = fCheck.folder;
        const slug = sanitizeSlug(url.searchParams.get('slug') || 'track');
        const wantMp3 = url.searchParams.get('mp3') !== '0';
        const wantWav = url.searchParams.get('wav') === '1';
        const quality = (url.searchParams.get('quality') || 'master192').toLowerCase();
        const peakDb = url.searchParams.get('peakDb') || '';
        const rmsDb = url.searchParams.get('rmsDb') || '';
        const durationSec = url.searchParams.get('durationSec') || '';

        const wavBuf = await readBodyBuffer(req, 250 * 1024 * 1024);
        const wavInfo = parseWavHeader(wavBuf);
        if (!wavInfo) {
          return sendJson(res, 400, { error: '无效的 WAV 音频数据' });
        }

        await ensureDirs(songsDir, exportsDir, stemsDir);
        const baseWavFile = `${slug}.wav`;
        const baseWavPath = path.join(exportsDir, baseWavFile);
        const tmpBaseWav = `${baseWavPath}.tmp`;
        await fs.writeFile(tmpBaseWav, wavBuf);
        await fs.rename(tmpBaseWav, baseWavPath);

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
        let masterSpec = formatWavMasterSpec(wavInfo);
        let masterNote = null;
        let wavNote = null;

        if (quality === 'hires' || quality === 'master192') {
          const targetRate = quality === 'master192' ? 192000 : 96000;
          const tag = quality === 'master192' ? '192k-24bit-master' : '96k-24bit-hires';
          const outBase = path.join(exportsDir, `${slug}-${tag}`);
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
            const notes = [];
            if (hr.fallbackNote) notes.push(hr.fallbackNote);
            if (hr.wavNote) {
              wavNote = hr.wavNote;
              notes.push(hr.wavNote);
            }
            if (notes.length > 0) masterNote = notes.join('；');
            if (hr.wavPath) {
              finalWavFile = `${slug}-${tag}.wav`;
              finalWavPath = hr.wavPath;
              finalWavBytes = hr.wavBytes;
            } else if (wantWav) {
              finalWavFile = null;
              finalWavPath = null;
              finalWavBytes = null;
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
          const songPath = await safeResolveReal(songsDir, songRelPath(folder, slug));
          if (songPath) {
            const songRaw = await fs.readFile(songPath, 'utf8');
            const songObj = JSON.parse(songRaw);
            let lrcContent = songObj?.lyrics?.content || '';
            if (!lrcContent && songObj?.lyrics?.src?.startsWith('/stems/')) {
              const rel = songObj.lyrics.src.slice('/stems/'.length);
              const srcPath = await safeResolveReal(stemsDir, rel);
              if (srcPath) lrcContent = await fs.readFile(srcPath, 'utf8').catch(() => '');
            }
            if (lrcContent.trim()) {
              lrcFile = `${slug}.lrc`;
              lrcPath = path.join(exportsDir, lrcFile);
              await fs.writeFile(lrcPath, lrcContent, 'utf8');
              lrcUrl = `/exports/${encodeURIComponent(lrcFile)}`;
            }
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
          wavNote,
          wavFile: finalWavFile,
          wavPath: finalWavPath,
          wavUrl: finalWavFile ? `/exports/${encodeURIComponent(finalWavFile)}` : null,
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
          const mp3Path = path.join(exportsDir, mp3File);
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

        // Clean up temporary 48k base WAV when FLAC is the primary master and no mastered WAV is returned
        if (primaryFormat === 'flac' && (!wantWav || !finalWavPath)) {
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

      // API: save .lrc lyrics file (in-place when song already configures /stems/*.lrc)
      if (req.method === 'PUT' && pathname.startsWith('/api/lyrics/')) {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const rawSlug = pathname.slice('/api/lyrics/'.length);
        if (!isValidSongSlug(rawSlug)) {
          return sendJson(res, 400, {
            error: '非法歌曲标识：仅允许字母、数字、下划线与短横线'
          });
        }
        const fCheck = parseFolderParam(url);
        if (!fCheck.ok) {
          return sendJson(res, 400, { error: fCheck.error });
        }
        const folder = fCheck.folder;
        const slug = rawSlug;
        const buf = await readBodyBuffer(req, 1024 * 1024);
        const text = buf.toString('utf8');

        let filePath = null;
        let outSrc = null;
        const songPath = await safeResolveReal(songsDir, songRelPath(folder, slug));
        if (!songPath) {
          return sendJson(res, 403, { error: '歌曲路径越界或指向非法软链接' });
        }
        try {
          const songRaw = await fs.readFile(songPath, 'utf8');
          const songObj = JSON.parse(songRaw);
          const existingSrc = typeof songObj?.lyrics?.src === 'string' ? songObj.lyrics.src.trim() : '';
          if (existingSrc.startsWith('/stems/')) {
            const rawRel = existingSrc.slice('/stems/'.length).split(/[?#]/)[0];
            let decodedRel = null;
            try {
              decodedRel = decodeURIComponent(rawRel);
            } catch {}
            const syntaxResolved = decodedRel && !decodedRel.includes('\0')
              ? safeResolve(stemsDir, decodedRel)
              : null;
            if (!decodedRel || decodedRel.includes('\0') || !syntaxResolved || syntaxResolved === stemsDir) {
              return sendJson(res, 403, { error: '歌词路径越界或指向非法软链接' });
            }
            if (path.extname(syntaxResolved).toLowerCase() === '.lrc') {
              const resolved = await safeResolveReal(stemsDir, decodedRel);
              if (!resolved) {
                return sendJson(res, 403, { error: '歌词路径越界或指向非法软链接' });
              }
              const realStems = await fs.realpath(stemsDir).catch(() => stemsDir);
              if (resolved !== realStems && path.extname(resolved).toLowerCase() === '.lrc') {
                filePath = resolved;
                outSrc = existingSrc;
              }
            }
          }
        } catch {}

        if (!filePath) {
          filePath = path.join(stemsDir, slug, 'lyrics.lrc');
          outSrc = `/stems/${slug}/lyrics.lrc`;
        }

        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, text, 'utf8');
        return sendJson(res, 200, { ok: true, slug, src: outSrc, path: filePath });
      }

      // API: headless render error callback (for CLI compile)
      if (req.method === 'POST' && pathname === '/api/render-error') {
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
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
        if (!isLoopbackOrigin(req)) {
          return sendJson(res, 403, { error: 'Forbidden: loopback Origin required' });
        }
        const fCheck = parseFolderParam(url);
        if (!fCheck.ok) {
          return sendJson(res, 400, { error: fCheck.error });
        }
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
        await ensureDirs(songsDir, exportsDir, stemsDir);
        const hasNotes = songHasEffectiveNotes(song);
        const midiBytes = exportSongToMidi(song);
        const midiFile = `${slug}.mid`;
        const midiPath = path.join(exportsDir, midiFile);
        await fs.writeFile(midiPath, midiBytes);
        return sendJson(res, 200, {
          ok: true,
          slug,
          midiFile,
          midiPath,
          midiUrl: `/exports/${encodeURIComponent(midiFile)}`,
          midiBytes: midiBytes.length,
          hasNotes
        });
      }

      // API: list exported files
      if (req.method === 'GET' && pathname === '/api/exports') {
        await ensureDirs(songsDir, exportsDir, stemsDir);
        const files = await fs.readdir(exportsDir);
        const list = [];
        for (const f of files.sort()) {
          if (!/\.(wav|mp3|mid|flac|lrc)$/i.test(f)) continue;
          const st = await fs.stat(path.join(exportsDir, f));
          list.push({
            file: f,
            url: `/exports/${encodeURIComponent(f)}`,
            bytes: st.size,
            mtimeMs: st.mtimeMs
          });
        }
        return sendJson(res, 200, { exports: list, exportsDir });
      }

      // Static: /stems/*
      if (req.method === 'GET' && pathname.startsWith('/stems/')) {
        const target = await safeResolveReal(stemsDir, pathname.slice('/stems/'.length));
        if (target && await serveStaticFile(res, target)) return;
        return sendJson(res, 404, { error: '分轨文件不存在' });
      }

      // Static: /exports/*
      if (req.method === 'GET' && pathname.startsWith('/exports/')) {
        const target = await safeResolveReal(exportsDir, pathname.slice('/exports/'.length));
        if (target && await serveStaticFile(res, target)) return;
        return sendJson(res, 404, { error: '导出文件不存在' });
      }

      // Static: /lib/*
      if (req.method === 'GET' && pathname.startsWith('/lib/')) {
        const target = await safeResolveReal(LIB_DIR, pathname.slice('/lib/'.length));
        if (target && await serveStaticFile(res, target)) return;
        return sendJson(res, 404, { error: '模块文件不存在' });
      }

      // Static: public/*
      if (req.method === 'GET') {
        const rel = pathname === '/' ? 'index.html' : pathname;
        const target = await safeResolveReal(PUBLIC_DIR, rel);
        if (target && await serveStaticFile(res, target)) return;
      }

      sendJson(res, 404, { error: `Not Found: ${pathname}` });
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });

  server.importer = importer;
  server.on('close', () => {
    importer.shutdown().catch(() => {});
  });
  return server;
}

// Start directly when executed as main entry
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 4321;
  const host = process.env.HOST || '127.0.0.1';
  const server = createStudioServer();
  const handleSignal = () => {
    server.importer.shutdown()
      .catch(() => {})
      .finally(() => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 2000).unref();
      });
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
  server.listen(port, host, () => {
    console.log(`OpenEdmStudio running at http://${host}:${port}`);
    console.log(`Songs dir:   ${SONGS_DIR}`);
    console.log(`Exports dir: ${EXPORTS_DIR}`);
  });
}
