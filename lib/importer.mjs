// Local audio import, capability detection & optional async Demucs 4-stem separation manager.
// Uses only Node.js built-in modules with zero npm dependencies and zero hard-coded user paths.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  validateSong,
  isValidSongSlug,
  normalizeFolderPath,
  makeImportSlug,
  buildImportedSong
} from './schema.mjs';

const execFileAsync = promisify(execFile);

export const MAX_FILE_BYTES = 200 * 1024 * 1024; // 209715200
export const MAX_DURATION_SEC = 900;
export const MAX_STEMS = 6;
export const UPLOAD_TTL_MS = 30 * 60 * 1000;
export const ALLOWED_AUDIO_EXTS = new Set(['.wav', '.flac', '.mp3', '.m4a', '.ogg']);
export const ALLOWED_STEM_ROLES = new Set(['vocal', 'drums', 'bass', 'backing', 'other', 'full']);
export const DEMUCS_INSTALL_HINT = 'pipx install demucs';

const CAP_CACHE_TTL_MS = 10 * 60 * 1000;
const demucsProbeCache = new Map();
let capCache = null;
let capCacheKey = '';
let capCacheAt = 0;

function makeHttpError(statusCode, message, extra = {}) {
  return Object.assign(new Error(message), { statusCode, ...extra });
}

async function isExecutable(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    const st = await fsp.stat(filePath);
    if (!st.isFile()) return false;
    await fsp.access(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findInPath(cmdName) {
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, cmdName);
    if (await isExecutable(full)) {
      return full;
    }
  }
  return null;
}

async function resolveExecutable(candidates) {
  for (const c of candidates) {
    if (!c) continue;
    if (c.includes(path.sep)) {
      if (await isExecutable(c)) return c;
    } else {
      const found = await findInPath(c);
      if (found) return found;
    }
  }
  return null;
}

export async function findFfmpeg() {
  if (process.env.OPENEDM_DISABLE_FFMPEG === '1') return null;
  return resolveExecutable([
    process.env.OPENEDM_FFMPEG_BIN || '',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    'ffmpeg'
  ]);
}

export async function findFfprobe() {
  if (process.env.OPENEDM_DISABLE_FFMPEG === '1') return null;
  return resolveExecutable([
    process.env.OPENEDM_FFPROBE_BIN || '',
    '/opt/homebrew/bin/ffprobe',
    '/usr/local/bin/ffprobe',
    'ffprobe'
  ]);
}

export async function findDemucs() {
  if (process.env.OPENEDM_DISABLE_DEMUCS === '1') return null;
  const localBin = path.join(os.homedir(), '.local', 'bin', 'demucs');
  return resolveExecutable([
    process.env.OPENEDM_DEMUCS_BIN || '',
    'demucs',
    localBin
  ]);
}

export async function detectCapabilities({ forceRefresh = false } = {}) {
  const key = [
    process.env.OPENEDM_DISABLE_DEMUCS || '',
    process.env.OPENEDM_DISABLE_FFMPEG || '',
    process.env.OPENEDM_DEMUCS_BIN || '',
    process.env.OPENEDM_FFMPEG_BIN || '',
    process.env.OPENEDM_FFPROBE_BIN || '',
    process.env.PATH || ''
  ].join('|');

  if (!forceRefresh && capCache && capCacheKey === key && (Date.now() - capCacheAt) < CAP_CACHE_TTL_MS) {
    return capCache;
  }

  const [ffmpegBin, ffprobeBin, demucsBin] = await Promise.all([
    findFfmpeg(),
    findFfprobe(),
    findDemucs()
  ]);

  let demucsAvailable = false;
  let demucsReason = null;
  let deviceHint = null;

  const demucsDisabled = process.env.OPENEDM_DISABLE_DEMUCS === '1';
  if (demucsDisabled) {
    demucsReason = 'AI 自动拆轨当前已禁用，仍可使用单曲直导或已有分轨多选。';
  } else if (!demucsBin) {
    demucsReason = '本机尚未安装 Demucs，仍可使用单曲直导或已有分轨多选。';
  } else {
    try {
      const st = await fsp.stat(demucsBin);
      const probeKey = `${demucsBin}:${st.mtimeMs}:${st.size}`;
      const cached = demucsProbeCache.get(probeKey);
      if (cached && !forceRefresh) {
        demucsAvailable = cached.ok;
        demucsReason = cached.reason;
      } else {
        await execFileAsync(demucsBin, ['--help'], { timeout: 15000 });
        demucsAvailable = true;
        demucsProbeCache.set(probeKey, { ok: true, reason: null });
      }
      if (demucsAvailable) {
        deviceHint = (process.platform === 'darwin' && process.arch === 'arm64') ? 'mps' : 'cpu';
      }
    } catch (err) {
      demucsAvailable = false;
      const msg = (err?.stderr || err?.message || '').toString().trim().split(/\r?\n/)[0].slice(0, 140);
      demucsReason = msg ? `demucs 探测失败: ${msg}` : 'demucs 探测失败';
    }
  }

  const result = {
    ok: true,
    ffmpeg: { available: Boolean(ffmpegBin) },
    ffprobe: { available: Boolean(ffprobeBin) },
    demucs: {
      available: demucsAvailable,
      disabled: demucsDisabled,
      bin: demucsAvailable ? demucsBin : null,
      deviceHint,
      reason: demucsAvailable ? null : demucsReason,
      installHint: DEMUCS_INSTALL_HINT
    },
    limits: {
      maxFileBytes: MAX_FILE_BYTES,
      maxDurationSec: MAX_DURATION_SEC,
      maxStems: MAX_STEMS
    }
  };

  capCache = result;
  capCacheKey = key;
  capCacheAt = Date.now();
  return result;
}

export function validateAudioMagic(headerBuf, ext) {
  const normalizedExt = String(ext || '').toLowerCase();
  if (!ALLOWED_AUDIO_EXTS.has(normalizedExt)) {
    return { ok: false, reason: `不支持的音频扩展名: ${normalizedExt || '(无)'}` };
  }
  if (!Buffer.isBuffer(headerBuf) || headerBuf.length < 4) {
    return { ok: false, reason: '音频文件过小或为空' };
  }

  if (normalizedExt === '.wav') {
    if (
      headerBuf.length >= 12 &&
      headerBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      headerBuf.subarray(8, 12).toString('ascii') === 'WAVE'
    ) {
      return { ok: true };
    }
    return { ok: false, reason: '文件魔数不符合 WAV 格式（缺少 RIFF/WAVE 头）' };
  }

  if (normalizedExt === '.flac') {
    if (headerBuf.subarray(0, 4).toString('ascii') === 'fLaC') {
      return { ok: true };
    }
    return { ok: false, reason: '文件魔数不符合 FLAC 格式（缺少 fLaC 头）' };
  }

  if (normalizedExt === '.mp3') {
    const isId3 = headerBuf.subarray(0, 3).toString('ascii') === 'ID3';
    const isMpegSync = headerBuf[0] === 0xff && (headerBuf[1] & 0xe0) === 0xe0;
    if (isId3 || isMpegSync) {
      return { ok: true };
    }
    return { ok: false, reason: '文件魔数不符合 MP3 格式（缺少 ID3 或 MPEG 帧同步头）' };
  }

  if (normalizedExt === '.ogg') {
    if (headerBuf.subarray(0, 4).toString('ascii') === 'OggS') {
      return { ok: true };
    }
    return { ok: false, reason: '文件魔数不符合 OGG 格式（缺少 OggS 头）' };
  }

  if (normalizedExt === '.m4a') {
    if (headerBuf.length >= 8 && headerBuf.subarray(4, 8).toString('ascii') === 'ftyp') {
      return { ok: true };
    }
    return { ok: false, reason: '文件魔数不符合 M4A 格式（缺少 ftyp 头）' };
  }

  return { ok: false, reason: `不支持的音频扩展名: ${normalizedExt}` };
}

export async function parseWavDurationFromFile(filePath) {
  let fh = null;
  try {
    fh = await fsp.open(filePath, 'r');
    const st = await fh.stat();
    if (st.size < 44) return { durationSec: null, sampleRate: null };

    const riffBuf = Buffer.alloc(12);
    const { bytesRead: riffRead } = await fh.read(riffBuf, 0, 12, 0);
    if (riffRead < 12) return { durationSec: null, sampleRate: null };
    if (riffBuf.subarray(0, 4).toString('ascii') !== 'RIFF' || riffBuf.subarray(8, 12).toString('ascii') !== 'WAVE') {
      return { durationSec: null, sampleRate: null };
    }

    let offset = 12;
    let sampleRate = null;
    let byteRate = null;
    let blockAlign = null;
    let dataSize = null;
    const chunkHdr = Buffer.alloc(8);

    while (offset + 8 <= st.size) {
      const { bytesRead } = await fh.read(chunkHdr, 0, 8, offset);
      if (bytesRead < 8) break;
      const id = chunkHdr.subarray(0, 4).toString('ascii');
      const size = chunkHdr.readUInt32LE(4);
      if (id === 'fmt ' && size >= 16) {
        const fmtBuf = Buffer.alloc(16);
        const { bytesRead: fmtRead } = await fh.read(fmtBuf, 0, 16, offset + 8);
        if (fmtRead >= 16) {
          const channels = fmtBuf.readUInt16LE(2);
          sampleRate = fmtBuf.readUInt32LE(4) || null;
          byteRate = fmtBuf.readUInt32LE(8) || null;
          blockAlign = fmtBuf.readUInt16LE(12) || null;
          const bits = fmtBuf.readUInt16LE(14) || 0;
          if (!byteRate && sampleRate && channels && bits) {
            byteRate = sampleRate * channels * (bits / 8);
          }
          if (!byteRate && sampleRate && blockAlign) {
            byteRate = sampleRate * blockAlign;
          }
        }
      } else if (id === 'data') {
        dataSize = size;
      }
      if (sampleRate && byteRate && dataSize !== null) {
        const durationSec = Math.round((dataSize / byteRate) * 100) / 100;
        return { durationSec: Number.isFinite(durationSec) ? durationSec : null, sampleRate };
      }
      const nextOffset = offset + 8 + size + (size & 1);
      if (nextOffset <= offset) break;
      offset = nextOffset;
    }

    return { durationSec: null, sampleRate };
  } catch {
    return { durationSec: null, sampleRate: null };
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

export async function probeAudioFile(filePath, ext) {
  let durationSec = null;
  let sampleRate = null;
  const ffprobeBin = await findFfprobe();
  if (ffprobeBin) {
    try {
      const { stdout } = await execFileAsync(
        ffprobeBin,
        [
          '-v', 'error',
          '-select_streams', 'a:0',
          '-show_entries', 'format=duration:stream=sample_rate,duration',
          '-of', 'json',
          filePath
        ],
        { timeout: 15000 }
      );
      const parsed = JSON.parse(stdout || '{}');
      const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
      const rawDur = stream?.duration ?? parsed.format?.duration;
      const rawSr = stream?.sample_rate;
      if (rawDur !== undefined && rawDur !== null && rawDur !== '' && Number.isFinite(Number(rawDur))) {
        durationSec = Math.round(Number(rawDur) * 100) / 100;
      }
      if (rawSr !== undefined && rawSr !== null && rawSr !== '' && Number.isFinite(Number(rawSr))) {
        sampleRate = Math.round(Number(rawSr));
      }
      if (durationSec !== null && sampleRate !== null) {
        return { durationSec, sampleRate };
      }
    } catch {
      // Fallback below for WAV when ffprobe fails
    }
  }
  if (String(ext || '').toLowerCase() === '.wav' && (durationSec === null || sampleRate === null)) {
    const wav = await parseWavDurationFromFile(filePath);
    if (durationSec === null && wav.durationSec !== null) durationSec = wav.durationSec;
    if (sampleRate === null && wav.sampleRate !== null) sampleRate = wav.sampleRate;
  }
  return { durationSec, sampleRate };
}

export function guessStemRoleFromFilename(filename) {
  const lower = String(filename || '').toLowerCase();
  if (/(vocal|vox|lead.?voc|acapp?ella|人声|主唱|歌声|干声)/.test(lower)) return 'vocal';
  if (/(drum|kick|snare|hat|perc|鼓|打击)/.test(lower)) return 'drums';
  if (/(bass|sub|808|贝斯|低音)/.test(lower)) return 'bass';
  if (/(other|synth|inst|piano|guitar|pad|弦乐|合成|伴奏)/.test(lower)) return 'other';
  return 'backing';
}

function defaultLabelForRole(role, filename) {
  const map = {
    vocal: 'Lead Vocal',
    drums: 'Drums & Perc',
    bass: 'Sub & Bass',
    other: 'Other / Synth',
    backing: 'Backing',
    full: 'Full Mix'
  };
  return map[role] || stripAudioExt(filename) || 'Audio Track';
}

function stripAudioExt(filename) {
  return String(filename || '').replace(/\.(wav|flac|mp3|m4a|ogg)$/i, '').trim();
}

function decodeHeaderFilename(rawHeader) {
  if (!rawHeader) return 'import.wav';
  const raw = Array.isArray(rawHeader) ? rawHeader[0] : String(rawHeader);
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {}
  // Remove control characters and path segments safely
  const clean = path.basename(decoded.replace(/[\0\r\n]/g, '')).trim();
  return clean || 'import.wav';
}

function sanitizeLogLine(line) {
  return String(line || '')
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 160);
}

async function resolveNearestReal(targetPath) {
  let current = targetPath;
  const missing = [];
  while (true) {
    try {
      const real = await fsp.realpath(current);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        return null;
      }
      try {
        const lst = await fsp.lstat(current);
        if (lst.isSymbolicLink()) return null;
      } catch (lerr) {
        if (lerr.code !== 'ENOENT' && lerr.code !== 'ENOTDIR') return null;
      }
      const parent = path.dirname(current);
      if (parent === current) return null;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

async function resolveSafeSongsDir(songsDir, folder) {
  let realBase;
  try {
    await fsp.mkdir(songsDir, { recursive: true });
    realBase = await fsp.realpath(songsDir);
  } catch {
    return null;
  }
  const rel = folder ? path.join(...folder.split('/')) : '';
  const candidate = rel ? path.resolve(songsDir, rel) : path.resolve(songsDir);
  if (candidate !== path.resolve(songsDir) && !candidate.startsWith(path.resolve(songsDir) + path.sep)) {
    return null;
  }
  const realTarget = await resolveNearestReal(candidate);
  if (!realTarget) return null;
  if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
    return null;
  }
  return realTarget;
}

async function listExistingSlugs(songsDir) {
  const set = new Set();
  let realRoot;
  try {
    realRoot = await fsp.realpath(songsDir);
  } catch {
    return set;
  }
  const visited = new Set([realRoot]);
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fsp.readdir(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const full = path.join(dir, name);
      let realTarget;
      try {
        realTarget = await fsp.realpath(full);
      } catch {
        continue;
      }
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        continue;
      }
      let st;
      try {
        st = await fsp.stat(realTarget);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (visited.has(realTarget)) continue;
        visited.add(realTarget);
        await walk(full);
      } else if (st.isFile() && name.endsWith('.json') && !name.includes('.tmp')) {
        set.add(name.slice(0, -5));
      }
    }
  };
  await walk(songsDir);
  return set;
}

async function findFileRecursive(rootDir, predicate) {
  let entries;
  try {
    entries = await fsp.readdir(rootDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const ent of entries) {
    const full = path.join(rootDir, ent.name);
    if (ent.isFile() && predicate(ent.name, full)) return full;
    if (ent.isDirectory()) {
      const nested = await findFileRecursive(full, predicate);
      if (nested) return nested;
    }
  }
  return null;
}

async function copyFileSafe(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.copyFile(src, dest);
}

function isMpsFailureText(text) {
  return /(mps|metal|apple silicon|backend|not.?implemented|cuda|gpu|device)/i.test(String(text || ''));
}

export class ImportManager {
  constructor({ songsDir, stemsDir, tempRoot = null } = {}) {
    this.songsDir = songsDir;
    this.stemsDir = stemsDir;
    this.tempRoot = tempRoot || path.join(os.tmpdir(), `openedm-import-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    this.uploads = new Map();
    this.jobs = new Map();
    this.shuttingDown = false;

    this._sweepTimer = setInterval(() => {
      this.cleanupExpiredUploads().catch(() => {});
    }, 5 * 60 * 1000);
    if (typeof this._sweepTimer.unref === 'function') {
      this._sweepTimer.unref();
    }
  }

  async _ensureTempRoot() {
    await fsp.mkdir(this.tempRoot, { recursive: true });
  }

  async cleanupExpiredUploads() {
    const now = Date.now();
    const expired = [];
    for (const [id, rec] of this.uploads.entries()) {
      if (now - rec.createdAt > UPLOAD_TTL_MS && !rec.inUseByJob) {
        expired.push([id, rec]);
      }
    }
    for (const [id, rec] of expired) {
      this.uploads.delete(id);
      await fsp.rm(rec.tempPath, { force: true }).catch(() => {});
    }
  }

  async _removeUploadRecord(uploadId) {
    const rec = this.uploads.get(uploadId);
    if (!rec) return;
    this.uploads.delete(uploadId);
    await fsp.rm(rec.tempPath, { force: true }).catch(() => {});
  }

  async streamUploadToTemp(req, { rawFilename, contentLength } = {}) {
    if (this.shuttingDown) {
      throw makeHttpError(503, '服务正在关闭，无法接收新上传');
    }
    await this.cleanupExpiredUploads();

    const filename = decodeHeaderFilename(rawFilename);
    const ext = path.extname(filename).toLowerCase();
    if (!ALLOWED_AUDIO_EXTS.has(ext)) {
      throw makeHttpError(400, `不支持的音频格式 "${ext || '未知'}"，仅支持 WAV / FLAC / MP3 / M4A / OGG`);
    }

    const declaredLen = contentLength !== undefined && contentLength !== '' ? Number(contentLength) : NaN;
    if (Number.isFinite(declaredLen) && declaredLen > MAX_FILE_BYTES) {
      throw makeHttpError(413, `文件超过上限 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB`);
    }

    await this._ensureTempRoot();
    const uploadId = crypto.randomBytes(12).toString('hex');
    const tempPath = path.join(this.tempRoot, `upload-${uploadId}${ext}`);

    const ws = fs.createWriteStream(tempPath, { flags: 'wx' });
    const writeErrorPromise = new Promise((_, reject) => {
      ws.once('error', reject);
    });
    let totalBytes = 0;
    let headerBuf = Buffer.alloc(0);

    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_FILE_BYTES) {
          ws.destroy();
          await fsp.rm(tempPath, { force: true }).catch(() => {});
          throw makeHttpError(413, `文件超过上限 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB`);
        }
        if (headerBuf.length < 64) {
          const need = 64 - headerBuf.length;
          headerBuf = Buffer.concat([headerBuf, buf.subarray(0, need)]);
        }
        if (!ws.write(buf)) {
          await Promise.race([
            new Promise((resolve) => ws.once('drain', resolve)),
            writeErrorPromise
          ]);
        }
      }
      await Promise.race([
        new Promise((resolve, reject) => {
          ws.end((err) => (err ? reject(err) : resolve()));
        }),
        writeErrorPromise
      ]);
    } catch (err) {
      ws.destroy();
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      if (err?.statusCode) throw err;
      throw makeHttpError(400, `上传流写入失败: ${err?.message || '未知错误'}`);
    }

    const magicCheck = validateAudioMagic(headerBuf, ext);
    if (!magicCheck.ok) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      throw makeHttpError(400, magicCheck.reason);
    }

    const probe = await probeAudioFile(tempPath, ext);
    if (probe.durationSec !== null && probe.durationSec > MAX_DURATION_SEC) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      throw makeHttpError(400, `音频时长 ${Math.round(probe.durationSec)}s 超过上限 ${MAX_DURATION_SEC}s`);
    }

    const record = {
      uploadId,
      filename,
      ext,
      tempPath,
      bytes: totalBytes,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate,
      createdAt: Date.now(),
      inUseByJob: false
    };
    this.uploads.set(uploadId, record);

    return {
      ok: true,
      uploadId,
      filename,
      ext,
      bytes: totalBytes,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate
    };
  }

  async createJob(payload = {}) {
    if (this.shuttingDown) {
      throw makeHttpError(503, '服务正在关闭，无法创建新任务');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw makeHttpError(400, '请求体必须是 JSON 对象');
    }

    const mode = String(payload.mode || '');
    if (!['single', 'stems', 'demucs4'].includes(mode)) {
      throw makeHttpError(400, 'mode 必须是 single / stems / demucs4 之一');
    }

    const uploadIds = Array.isArray(payload.uploadIds) ? payload.uploadIds.filter((id) => typeof id === 'string' && id.trim()) : [];
    if (uploadIds.length === 0) {
      throw makeHttpError(400, 'uploadIds 不能为空');
    }
    if ((mode === 'single' || mode === 'demucs4') && uploadIds.length !== 1) {
      throw makeHttpError(400, `${mode} 模式仅接受 1 个上传文件`);
    }
    if (mode === 'stems' && uploadIds.length > MAX_STEMS) {
      throw makeHttpError(400, `分轨数量不能超过 ${MAX_STEMS} 轨`);
    }

    const uploadRecords = [];
    const seenIds = new Set();
    for (const id of uploadIds) {
      if (seenIds.has(id)) {
        throw makeHttpError(400, `存在重复的 uploadId: ${id}`);
      }
      seenIds.add(id);
      const rec = this.uploads.get(id);
      if (!rec) {
        throw makeHttpError(400, `找不到上传文件（可能已过期）: ${id}`);
      }
      uploadRecords.push(rec);
    }

    const format = payload.format === undefined ? 'flac' : String(payload.format).toLowerCase();
    if (format !== 'flac' && format !== 'wav') {
      throw makeHttpError(400, 'format 必须是 flac 或 wav');
    }

    let bpm = 120;
    if (payload.bpm !== undefined && payload.bpm !== null && payload.bpm !== '') {
      const parsedBpm = Number(payload.bpm);
      if (!Number.isFinite(parsedBpm) || parsedBpm < 60 || parsedBpm > 200) {
        throw makeHttpError(400, 'bpm 必须是 60–200 之间的数字');
      }
      bpm = Math.round(parsedBpm * 10) / 10;
    }

    if (mode === 'demucs4') {
      const caps = await detectCapabilities();
      if (!caps.demucs.available) {
        throw makeHttpError(
          400,
          caps.demucs.reason || '本机未安装 Demucs，无法执行 AI 自动拆轨',
          { installHint: caps.demucs.installHint }
        );
      }
    }

    let folder = '';
    if (payload.folder !== undefined) {
      const normalizedFolder = normalizeFolderPath(payload.folder);
      if (normalizedFolder === null) {
        throw makeHttpError(400, '非法目录路径：最多 8 层、总长 ≤ 240 字符，且不能包含 ..、隐藏段、\\ 或特殊字符');
      }
      folder = normalizedFolder;
    }
    const safeTargetDir = await resolveSafeSongsDir(this.songsDir, folder);
    if (!safeTargetDir) {
      throw makeHttpError(403, '目录路径越界或指向非法软链接');
    }

    const rawTitle = typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : (stripAudioExt(uploadRecords[0].filename) || 'Imported Track');

    const existingSlugs = await listExistingSlugs(this.songsDir);
    let slug;
    if (payload.slug !== undefined && payload.slug !== null && String(payload.slug).trim() !== '') {
      const requested = String(payload.slug).trim();
      if (!isValidSongSlug(requested)) {
        throw makeHttpError(400, '非法 slug：仅允许字母、数字、短横线与下划线');
      }
      if (existingSlugs.has(requested) && payload.overwrite !== true) {
        throw makeHttpError(409, `工程 "${requested}" 已存在，请修改名称或确认覆盖`, {
          code: 'SLUG_EXISTS',
          slug: requested
        });
      }
      slug = requested;
    } else {
      slug = makeImportSlug(rawTitle, existingSlugs);
    }

    const roleByUploadId = new Map();
    if (Array.isArray(payload.stemRoles)) {
      for (const entry of payload.stemRoles) {
        if (!entry || typeof entry.uploadId !== 'string') continue;
        const role = String(entry.role || '').toLowerCase();
        if (!ALLOWED_STEM_ROLES.has(role)) {
          throw makeHttpError(400, `未知分轨角色: ${entry.role}`);
        }
        roleByUploadId.set(entry.uploadId, {
          role,
          label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : null
        });
      }
    }

    for (const rec of uploadRecords) {
      rec.inUseByJob = true;
    }

    const id = folder ? `${folder}/${slug}` : slug;
    const jobId = crypto.randomBytes(10).toString('hex');
    const job = {
      jobId,
      mode,
      slug,
      folder,
      id,
      title: rawTitle,
      overwrite: payload.overwrite === true,
      bpm,
      format,
      uploadIds: [...uploadIds],
      roleByUploadId,
      status: 'queued',
      stage: '任务已入队，等待开始…',
      progress: 0.02,
      startedAt: Date.now(),
      finishedAt: null,
      logTail: '',
      warnings: [],
      error: null,
      result: null,
      cancelled: false,
      activeProc: null,
      stagingDir: null,
      backupDir: null,
      workDir: null,
      songTmpPath: null
    };

    this.jobs.set(jobId, job);
    setImmediate(() => {
      this._runJob(job).catch(() => {});
    });

    return {
      ok: true,
      jobId,
      slug,
      folder,
      id,
      mode,
      status: 'queued'
    };
  }

  getJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const elapsedMs = (job.finishedAt || Date.now()) - job.startedAt;
    return {
      ok: true,
      jobId: job.jobId,
      mode: job.mode,
      slug: job.slug,
      folder: job.folder,
      id: job.id,
      title: job.title,
      status: job.status,
      stage: job.stage,
      progress: Math.max(0, Math.min(1, Number(job.progress.toFixed(3)))),
      elapsedMs,
      logTail: job.logTail,
      warnings: [...job.warnings],
      error: job.error,
      result: job.result ? { ...job.result, warnings: [...job.result.warnings] } : null
    };
  }

  async _killProc(proc) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    const send = (sig) => {
      try {
        if (process.platform !== 'win32' && proc.pid) {
          process.kill(-proc.pid, sig);
        } else {
          proc.kill(sig);
        }
      } catch {
        try { proc.kill(sig); } catch {}
      }
    };

    send('SIGTERM');
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(hardTimer);
        resolve();
      };
      proc.once('exit', done);
      proc.once('close', done);
      const killTimer = setTimeout(() => {
        send('SIGKILL');
      }, 1200);
      const hardTimer = setTimeout(done, 2500);
      if (typeof killTimer.unref === 'function') killTimer.unref();
      if (typeof hardTimer.unref === 'function') hardTimer.unref();
    });
  }

  async cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') {
      return { ok: true, jobId: job.jobId, status: job.status };
    }

    job.cancelled = true;
    job.status = 'cancelled';
    job.stage = '任务已取消';
    job.finishedAt = Date.now();

    if (job.activeProc) {
      await this._killProc(job.activeProc);
    }

    await this._cleanupJobDirs(job);
    for (const id of job.uploadIds) {
      await this._removeUploadRecord(id);
    }

    return { ok: true, jobId: job.jobId, status: 'cancelled' };
  }

  async shutdown() {
    this.shuttingDown = true;
    if (this._sweepTimer) {
      clearInterval(this._sweepTimer);
      this._sweepTimer = null;
    }

    const cancelPromises = [];
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        cancelPromises.push(this.cancelJob(job.jobId).catch(() => {}));
      }
    }
    await Promise.all(cancelPromises);

    const uploadIds = [...this.uploads.keys()];
    for (const id of uploadIds) {
      await this._removeUploadRecord(id);
    }
    await fsp.rm(this.tempRoot, { recursive: true, force: true }).catch(() => {});
  }

  async _cleanupJobDirs(job) {
    const targets = [job.workDir, job.stagingDir, job.songTmpPath].filter(Boolean);
    for (const t of targets) {
      await fsp.rm(t, { recursive: true, force: true }).catch(() => {});
    }
    job.workDir = null;
    job.stagingDir = null;
    job.songTmpPath = null;
  }

  _addWarning(job, msg) {
    if (!msg) return;
    if (!job.warnings.includes(msg)) {
      job.warnings.push(msg);
    }
  }

  _spawnTracked(job, bin, args, { onLine, cwd, env } = {}) {
    if (job.cancelled) {
      return Promise.reject(Object.assign(new Error('CANCELLED'), { isCancel: true }));
    }

    return new Promise((resolve, reject) => {
      const proc = spawn(bin, args, {
        cwd,
        env: env || process.env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      job.activeProc = proc;

      let stderrTail = '';
      let outCarry = '';
      let errCarry = '';

      const flushChunk = (carry, chunk, isErr) => {
        const text = carry + chunk.toString('utf8');
        const parts = text.split(/[\r\n]+/);
        const nextCarry = parts.pop() || '';
        for (const rawLine of parts) {
          const line = sanitizeLogLine(rawLine);
          if (!line) continue;
          if (isErr) stderrTail = line;
          if (onLine) onLine(line, isErr);
        }
        return nextCarry;
      };

      proc.stdout?.on('data', (d) => { outCarry = flushChunk(outCarry, d, false); });
      proc.stderr?.on('data', (d) => { errCarry = flushChunk(errCarry, d, true); });

      proc.once('error', (err) => {
        if (job.activeProc === proc) job.activeProc = null;
        if (job.cancelled) {
          return reject(Object.assign(new Error('CANCELLED'), { isCancel: true }));
        }
        reject(err);
      });

      proc.once('close', (code, signal) => {
        if (outCarry.trim() && onLine) onLine(sanitizeLogLine(outCarry), false);
        if (errCarry.trim()) {
          const line = sanitizeLogLine(errCarry);
          stderrTail = line;
          if (onLine) onLine(line, true);
        }
        if (job.activeProc === proc) job.activeProc = null;
        if (job.cancelled) {
          return reject(Object.assign(new Error('CANCELLED'), { isCancel: true }));
        }
        resolve({ code, signal, stderrTail });
      });
    });
  }

  async _encodeTrackToStaging(job, srcPath, srcExt, stagingDir, baseName, wantedFormat, ffmpegBin) {
    const cleanExt = String(srcExt || path.extname(srcPath) || '.wav').toLowerCase();

    if (wantedFormat === 'flac') {
      if (cleanExt === '.flac') {
        const fileName = `${baseName}.flac`;
        await copyFileSafe(srcPath, path.join(stagingDir, fileName));
        return { fileName, format: 'flac' };
      }
      if (ffmpegBin) {
        const fileName = `${baseName}.flac`;
        const dest = path.join(stagingDir, fileName);
        const res = await this._spawnTracked(job, ffmpegBin, [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-i', srcPath,
          '-c:a', 'flac',
          '-compression_level', '5',
          dest
        ]);
        if (res.code === 0) {
          const st = await fsp.stat(dest).catch(() => null);
          if (st && st.size > 0) {
            return { fileName, format: 'flac' };
          }
        }
        await fsp.rm(dest, { force: true }).catch(() => {});
        this._addWarning(job, `FLAC 转码失败，已保留原格式 (${cleanExt.slice(1).toUpperCase()})`);
      } else {
        this._addWarning(job, '本机未检测到 ffmpeg，无法转码 FLAC，已保留原格式');
      }
    } else if (wantedFormat === 'wav' && cleanExt !== '.wav') {
      if (ffmpegBin) {
        const fileName = `${baseName}.wav`;
        const dest = path.join(stagingDir, fileName);
        const res = await this._spawnTracked(job, ffmpegBin, [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-i', srcPath,
          '-c:a', 'pcm_s16le',
          dest
        ]);
        if (res.code === 0) {
          const st = await fsp.stat(dest).catch(() => null);
          if (st && st.size > 0) {
            return { fileName, format: 'wav' };
          }
        }
        await fsp.rm(dest, { force: true }).catch(() => {});
        this._addWarning(job, `WAV 转码失败，已保留原格式 (${cleanExt.slice(1).toUpperCase()})`);
      } else {
        this._addWarning(job, '本机未检测到 ffmpeg，已原样保留源文件格式');
      }
    }

    const fileName = `${baseName}${cleanExt}`;
    await copyFileSafe(srcPath, path.join(stagingDir, fileName));
    return { fileName, format: cleanExt.slice(1) };
  }

  _parseDemucsOutput(job, line) {
    if (!line) return;
    job.logTail = line;
    if (/downloading|download/i.test(line)) {
      job.stage = '正在下载 htdemucs 模型权重…';
      return;
    }
    const pctMatch = /(\d{1,3})%/.exec(line);
    if (pctMatch) {
      const pct = Math.max(0, Math.min(100, Number(pctMatch[1])));
      const mapped = 0.15 + (pct / 100) * 0.65;
      if (mapped > job.progress) job.progress = mapped;
      job.stage = `AI 拆轨分离中… ${pct}%`;
      return;
    }
    if (/separating/i.test(line)) {
      job.stage = 'AI 拆轨分离中…';
    }
  }

  async _runDemucsPipeline(job, uploadRec, workDir, demucsBin, ffmpegBin) {
    let demucsInput = uploadRec.tempPath;
    if (ffmpegBin) {
      job.stage = '正在预处理为 48kHz 立体声 WAV…';
      job.progress = 0.08;
      const wavInput = path.join(workDir, 'input-48k.wav');
      const prep = await this._spawnTracked(job, ffmpegBin, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', uploadRec.tempPath,
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s24le',
        wavInput
      ]);
      if (prep.code === 0) {
        demucsInput = wavInput;
      } else {
        this._addWarning(job, 'ffmpeg 预处理失败，已直接向 Demucs 传入原始文件');
      }
    } else if (uploadRec.ext !== '.wav') {
      this._addWarning(job, '未检测到 ffmpeg，已直接向 Demucs 传入原始文件');
    }

    const preferredDevice = (process.platform === 'darwin' && process.arch === 'arm64') ? 'mps' : 'cpu';
    const outRoot = path.join(workDir, 'demucs-out');

    const runWithDevice = async (device) => {
      await fsp.rm(outRoot, { recursive: true, force: true }).catch(() => {});
      await fsp.mkdir(outRoot, { recursive: true });
      job.stage = `正在使用 Demucs (${device.toUpperCase()}) 拆分 4 轨…`;
      job.progress = Math.max(job.progress, 0.14);
      const collectedErrors = [];
      const res = await this._spawnTracked(
        job,
        demucsBin,
        ['-n', 'htdemucs', '-d', device, '--out', outRoot, demucsInput],
        {
          onLine: (line, isErr) => {
            this._parseDemucsOutput(job, line);
            if (isErr && collectedErrors.length < 20) collectedErrors.push(line);
          }
        }
      );
      return { ...res, collectedErrors };
    };

    let demucsRes = await runWithDevice(preferredDevice);
    if (demucsRes.code !== 0 && preferredDevice === 'mps') {
      const combinedErr = `${demucsRes.stderrTail || ''} ${demucsRes.collectedErrors.join(' ')}`;
      if (isMpsFailureText(combinedErr)) {
        this._addWarning(job, 'MPS/Metal 加速不可用或报错，已自动回退至 CPU 分离');
        job.logTail = 'MPS 失败，正在回退至 CPU…';
        demucsRes = await runWithDevice('cpu');
      }
    }

    if (demucsRes.code !== 0) {
      throw new Error(`Demucs 执行失败（退出码 ${demucsRes.code}）：${demucsRes.stderrTail || '请查看环境依赖'}`);
    }

    const stemNames = ['vocals', 'drums', 'bass', 'other'];
    const found = [];
    for (const stem of stemNames) {
      const match = await findFileRecursive(outRoot, (name) => {
        const lower = name.toLowerCase();
        return lower.startsWith(`${stem}.`) && /\.(wav|flac|mp3|ogg|m4a)$/i.test(lower);
      });
      if (!match) {
        throw new Error(`Demucs 输出缺少分轨文件: ${stem}`);
      }
      const st = await fsp.stat(match);
      if (!st.size) {
        throw new Error(`Demucs 输出分轨为空: ${stem}`);
      }
      found.push({ stem, filePath: match, ext: path.extname(match).toLowerCase() });
    }
    return found;
  }

  async _runJob(job) {
    if (job.cancelled) return;
    job.status = 'running';
    job.stage = '正在准备导入环境…';
    job.progress = 0.05;

    let backupDir = null;
    let finalStemsDir = null;
    let stemsCommitted = false;

    try {
      await fsp.mkdir(this.songsDir, { recursive: true });
      await fsp.mkdir(this.stemsDir, { recursive: true });
      await this._ensureTempRoot();

      job.workDir = path.join(this.tempRoot, `job-${job.jobId}`);
      job.stagingDir = path.join(this.stemsDir, `${job.slug}.tmp-${job.jobId}`);
      await fsp.mkdir(job.workDir, { recursive: true });
      await fsp.mkdir(job.stagingDir, { recursive: true });

      const [ffmpegBin, demucsBin] = await Promise.all([findFfmpeg(), findDemucs()]);
      const uploadRecords = job.uploadIds.map((id) => this.uploads.get(id)).filter(Boolean);
      if (uploadRecords.length !== job.uploadIds.length) {
        throw new Error('部分上传文件已丢失或过期');
      }

      const encodedTracks = [];
      let maxDurationSec = 0;
      const usedFormats = new Set();

      if (job.mode === 'single') {
        const rec = uploadRecords[0];
        job.stage = '正在整理并写入音频文件…';
        job.progress = 0.35;
        const enc = await this._encodeTrackToStaging(job, rec.tempPath, rec.ext, job.stagingDir, 'full', job.format, ffmpegBin);
        usedFormats.add(enc.format);
        encodedTracks.push({
          id: 'full',
          role: 'full',
          label: job.title || 'Full Mix',
          src: `/stems/${job.slug}/${enc.fileName}`
        });
        if (rec.durationSec) maxDurationSec = Math.max(maxDurationSec, rec.durationSec);
        job.progress = 0.85;
      } else if (job.mode === 'stems') {
        const total = uploadRecords.length;
        const usedBases = new Set();
        for (let i = 0; i < total; i++) {
          const rec = uploadRecords[i];
          const override = job.roleByUploadId.get(rec.uploadId);
          const role = override?.role || guessStemRoleFromFilename(rec.filename);
          const label = override?.label || defaultLabelForRole(role, rec.filename);

          const rawBase = role === 'vocal' ? 'vocals' : role;
          let baseName = rawBase;
          let n = 2;
          while (usedBases.has(baseName)) {
            baseName = `${rawBase}-${n}`;
            n += 1;
          }
          usedBases.add(baseName);

          job.stage = `正在处理第 ${i + 1}/${total} 轨（${label}）…`;
          job.progress = 0.1 + (i / total) * 0.7;

          const enc = await this._encodeTrackToStaging(job, rec.tempPath, rec.ext, job.stagingDir, baseName, job.format, ffmpegBin);
          usedFormats.add(enc.format);
          encodedTracks.push({
            id: baseName,
            role,
            label,
            src: `/stems/${job.slug}/${enc.fileName}`
          });
          if (rec.durationSec) maxDurationSec = Math.max(maxDurationSec, rec.durationSec);
        }
        job.progress = 0.85;
      } else if (job.mode === 'demucs4') {
        if (!demucsBin) {
          throw new Error('未检测到可用的 demucs 可执行文件');
        }
        const rec = uploadRecords[0];
        if (rec.durationSec) maxDurationSec = Math.max(maxDurationSec, rec.durationSec);

        const separated = await this._runDemucsPipeline(job, rec, job.workDir, demucsBin, ffmpegBin);
        const roleMeta = {
          vocals: { role: 'vocal', label: 'Lead Vocal' },
          drums: { role: 'drums', label: 'Drums & Perc' },
          bass: { role: 'bass', label: 'Sub & Bass' },
          other: { role: 'other', label: 'Other / Synth' }
        };

        for (let i = 0; i < separated.length; i++) {
          const item = separated[i];
          const meta = roleMeta[item.stem];
          job.stage = `正在封装分轨 (${i + 1}/4)：${meta.label}…`;
          job.progress = 0.82 + (i / 4) * 0.1;

          const enc = await this._encodeTrackToStaging(job, item.filePath, item.ext, job.stagingDir, item.stem, job.format, ffmpegBin);
          usedFormats.add(enc.format);
          encodedTracks.push({
            id: item.stem,
            role: meta.role,
            label: meta.label,
            src: `/stems/${job.slug}/${enc.fileName}`
          });

          if (!maxDurationSec) {
            const p = await probeAudioFile(item.filePath, item.ext);
            if (p.durationSec) maxDurationSec = Math.max(maxDurationSec, p.durationSec);
          }
        }
      }

      if (job.cancelled) {
        throw Object.assign(new Error('CANCELLED'), { isCancel: true });
      }

      job.stage = '正在校验并原子提交工程…';
      job.progress = 0.94;

      const finalDurationSec = maxDurationSec > 0 ? maxDurationSec : 60;
      const song = buildImportedSong({
        title: job.title,
        bpm: job.bpm,
        durationSec: finalDurationSec,
        tracks: encodedTracks
      });
      const validation = validateSong(song);
      if (!validation.valid) {
        throw new Error(`生成的工程配置未通过校验: ${validation.errors.join('；')}`);
      }

      finalStemsDir = path.join(this.stemsDir, job.slug);
      const targetSongsDir = await resolveSafeSongsDir(this.songsDir, job.folder);
      if (!targetSongsDir) {
        throw makeHttpError(403, '目录路径越界或指向非法软链接');
      }
      const finalSongPath = path.join(targetSongsDir, `${job.slug}.json`);
      job.songTmpPath = `${finalSongPath}.tmp-${job.jobId}`;

      const assertCommitAllowed = async () => {
        if (job.cancelled) {
          throw Object.assign(new Error('CANCELLED'), { isCancel: true });
        }
        if (!job.overwrite) {
          const songAlreadyExists = await fsp.stat(finalSongPath).then(() => true).catch(() => false);
          if (songAlreadyExists) {
            throw makeHttpError(409, `工程 "${job.slug}" 已存在，请修改名称或确认覆盖`, {
              code: 'SLUG_EXISTS',
              slug: job.slug
            });
          }
        }
      };

      await assertCommitAllowed();

      const existsTarget = await fsp.stat(finalStemsDir).then(() => true).catch(() => false);
      if (existsTarget) {
        if (!job.overwrite) {
          throw makeHttpError(409, `目标分轨目录 "${job.slug}" 已存在，未覆盖`, {
            code: 'SLUG_EXISTS',
            slug: job.slug
          });
        }
        if (job.cancelled) {
          throw Object.assign(new Error('CANCELLED'), { isCancel: true });
        }
        backupDir = path.join(this.stemsDir, `${job.slug}.bak-${job.jobId}`);
        job.backupDir = backupDir;
        await fsp.rename(finalStemsDir, backupDir);
      }

      await assertCommitAllowed();

      try {
        await fsp.rename(job.stagingDir, finalStemsDir);
        job.stagingDir = null;
        stemsCommitted = true;
      } catch (err) {
        if (backupDir) {
          await fsp.rename(backupDir, finalStemsDir).catch(() => {});
          backupDir = null;
          job.backupDir = null;
        }
        throw err;
      }

      await assertCommitAllowed();
      await fsp.mkdir(targetSongsDir, { recursive: true });
      const verifiedTargetDir = await resolveSafeSongsDir(this.songsDir, job.folder);
      if (!verifiedTargetDir) {
        throw makeHttpError(403, '目录路径越界或指向非法软链接');
      }
      await fsp.writeFile(job.songTmpPath, JSON.stringify(song, null, 2) + '\n', 'utf8');
      await assertCommitAllowed();
      await fsp.rename(job.songTmpPath, finalSongPath);
      job.songTmpPath = null;

      if (backupDir) {
        await fsp.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        backupDir = null;
        job.backupDir = null;
      }

      const actualFormat = usedFormats.size === 1 ? [...usedFormats][0] : [...usedFormats].join('+');
      job.result = {
        slug: job.slug,
        folder: job.folder,
        id: job.id,
        title: job.title,
        stemCount: encodedTracks.length,
        format: actualFormat,
        durationSec: finalDurationSec,
        warnings: [...job.warnings]
      };
      job.status = 'done';
      job.stage = '导入完成';
      job.progress = 1;
      job.finishedAt = Date.now();
      job.logTail = `已完成 ${encodedTracks.length} 轨导入 (${actualFormat.toUpperCase()})`;

      for (const id of job.uploadIds) {
        await this._removeUploadRecord(id);
      }
    } catch (err) {
      if (stemsCommitted && finalStemsDir) {
        await fsp.rm(finalStemsDir, { recursive: true, force: true }).catch(() => {});
        stemsCommitted = false;
      }
      if (backupDir && finalStemsDir) {
        await fsp.rename(backupDir, finalStemsDir).catch(() => {});
        backupDir = null;
        job.backupDir = null;
      }
      if (job.cancelled || err?.isCancel) {
        job.status = 'cancelled';
        job.stage = '任务已取消';
        job.finishedAt = job.finishedAt || Date.now();
        for (const id of job.uploadIds) {
          await this._removeUploadRecord(id);
        }
      } else {
        job.status = 'failed';
        job.error = err?.message || '导入失败';
        job.stage = '导入失败';
        job.finishedAt = Date.now();
        job.logTail = sanitizeLogLine(job.error);
        for (const id of job.uploadIds) {
          const rec = this.uploads.get(id);
          if (rec) rec.inUseByJob = false;
        }
      }
    } finally {
      if (backupDir) {
        await fsp.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        job.backupDir = null;
      }
      await this._cleanupJobDirs(job);
    }
  }
}
