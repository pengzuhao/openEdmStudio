#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  validateSong,
  sanitizeSlug,
  songHasEffectiveNotes,
  computeTotalBars,
  computeSongDurationSec
} from './lib/schema.mjs';
import { exportSongToMidi } from './lib/midi.mjs';
import { createStudioServer } from './server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SONGS_DIR = path.join(__dirname, 'songs');
const EXPORTS_DIR = path.join(__dirname, 'exports');

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'google-chrome',
  'chromium'
];

const VALID_QUALITIES = new Set(['standard', 'hires', 'master192']);

function parseCliArgs(argv) {
  const positional = [];
  let quality = 'standard';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--quality=')) {
      quality = a.slice('--quality='.length).trim().toLowerCase();
    } else if (a === '--quality') {
      if (i + 1 >= argv.length) {
        throw new Error('--quality 缺少参数值（可选: standard | hires | master192）');
      }
      quality = String(argv[++i]).trim().toLowerCase();
    } else {
      positional.push(a);
    }
  }
  if (!VALID_QUALITIES.has(quality)) {
    throw new Error(`无效的 --quality 参数: "${quality}"（可选: standard | hires | master192）`);
  }
  return { positional, quality };
}

async function resolveSongPath(input) {
  if (!input) {
    throw new Error('请指定歌曲配置文件路径，例如: songs/demos/neon-protocol.json');
  }
  const tried = [];
  const direct = path.resolve(process.cwd(), input);
  tried.push(direct);
  try {
    await fs.access(direct);
    return direct;
  } catch {}

  const relNorm = input.replace(/^\.\//, '');
  const looksLikeSongsRel = relNorm.startsWith('songs/') || relNorm.startsWith(`songs${path.sep}`);
  if (!path.isAbsolute(input)) {
    const relName = looksLikeSongsRel ? relNorm.slice('songs/'.length) : input;
    const inSongs = path.join(SONGS_DIR, relName.endsWith('.json') ? relName : `${relName}.json`);
    if (inSongs !== direct) {
      tried.push(inSongs);
      try {
        await fs.access(inSongs);
        return inSongs;
      } catch {}
    }
  }

  throw new Error(`找不到歌曲配置文件: ${input}（已查找: ${tried.join(', ')}）`);
}

async function loadAndValidate(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  let song;
  try {
    song = JSON.parse(raw);
  } catch (err) {
    console.error(`JSON 语法错误 (${filePath}): ${err.message}`);
    process.exit(1);
  }
  const res = validateSong(song);
  if (!res.valid) {
    console.error(`配置校验失败 (${filePath}):`);
    for (const e of res.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  return song;
}

async function findChrome() {
  for (const bin of CHROME_CANDIDATES) {
    try {
      await fs.access(bin);
      return bin;
    } catch {}
  }
  return null;
}

async function cmdValidate(arg) {
  const filePath = await resolveSongPath(arg);
  const song = await loadAndValidate(filePath);
  const bars = computeTotalBars(song);
  const dur = computeSongDurationSec(song);
  console.log(`OK: ${song.title} | ${song.bpm} BPM | ${song.key || '-'} | ${bars} bars (~${Math.round(dur)}s)`);
}

async function cmdMidi(arg) {
  const filePath = await resolveSongPath(arg);
  const song = await loadAndValidate(filePath);
  const slug = sanitizeSlug(path.basename(filePath, '.json'));
  if (!songHasEffectiveNotes(song)) {
    console.warn('WARN: 当前歌曲仅含音频分轨或无有效合成器音符，导出的 MIDI 不包含音符事件');
  }
  await fs.mkdir(EXPORTS_DIR, { recursive: true });
  const bytes = exportSongToMidi(song);
  const outPath = path.join(EXPORTS_DIR, `${slug}.mid`);
  await fs.writeFile(outPath, bytes);
  console.log(`MIDI exported: ${outPath} (${bytes.length} bytes)`);
}

async function cmdCompile(arg, quality = 'standard') {
  const filePath = await resolveSongPath(arg);
  const song = await loadAndValidate(filePath);
  const slug = sanitizeSlug(path.basename(filePath, '.json'));

  // Ensure file is inside songs/ if user passed an external path
  const canonicalPath = path.join(SONGS_DIR, `${slug}.json`);
  if (path.resolve(filePath) !== path.resolve(canonicalPath)) {
    await fs.mkdir(SONGS_DIR, { recursive: true });
    await fs.copyFile(filePath, canonicalPath);
  }

  const chromeBin = await findChrome();
  if (!chromeBin) {
    console.error('未找到本地 Chrome/Edge，请运行 `npm start` 后在浏览器里点击「编译 WAV」。');
    process.exit(1);
  }

  const os = await import('node:os');
  const tmpProfile = await fs.mkdtemp(path.join(os.tmpdir(), 'edm-studio-chrome-'));

  let resolveDone;
  const donePromise = new Promise((r) => { resolveDone = r; });
  const server = createStudioServer({
    onRenderComplete: (result) => resolveDone(result)
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const renderUrl = `http://127.0.0.1:${port}/render.html?slug=${encodeURIComponent(slug)}&mp3=1&quality=${encodeURIComponent(quality)}`;

  console.log(`Compiling "${song.title}" (${song.bpm} BPM, ${computeTotalBars(song)} bars, quality=${quality}) via Web Audio OfflineAudioContext...`);

  const chrome = spawn(chromeBin, [
    '--headless=new',
    `--user-data-dir=${tmpProfile}`,
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    renderUrl
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let chromeStderr = '';
  chrome.stderr.on('data', (d) => { chromeStderr += d.toString(); });

  const timeout = setTimeout(() => {
    resolveDone({ ok: false, error: '离线渲染超时 (60s)' });
  }, 60000);

  const result = await donePromise;
  clearTimeout(timeout);
  chrome.kill('SIGTERM');
  server.close();
  await fs.rm(tmpProfile, { recursive: true, force: true }).catch(() => {});

  if (!result.ok) {
    console.error(`编译失败: ${result.error}`);
    if (chromeStderr.trim()) console.error(chromeStderr.trim().slice(0, 600));
    process.exit(1);
  }

  // Also emit MIDI alongside compiled audio
  if (!songHasEffectiveNotes(song)) {
    console.warn('WARN: 当前歌曲仅含音频分轨或无有效合成器音符，导出的 MIDI 不包含音符事件');
  }
  const midiBytes = exportSongToMidi(song);
  const midiPath = path.join(EXPORTS_DIR, `${slug}.mid`);
  await fs.writeFile(midiPath, midiBytes);

  if (result.masterNote) {
    console.warn(`WARN: 高解析度母带降级 (${result.masterNote})，实际输出规格: ${result.masterSpec || quality}`);
  }
  if (result.mp3Note) {
    console.warn(`WARN: MP3 转码降级 (${result.mp3Note})，实际输出规格: ${result.masterSpec || quality}`);
  }
  if (result.flacPath) {
    console.log(`FLAC compiled: ${result.flacPath} (${(result.flacBytes / 1024 / 1024).toFixed(2)} MB, ${result.masterSpec || quality})`);
  }
  if (result.wavPath) {
    console.log(`WAV compiled:  ${result.wavPath} (${(result.wavBytes / 1024 / 1024).toFixed(2)} MB, Peak ${result.peakDb} dBFS, RMS ${result.rmsDb} dBFS${result.masterSpec ? `, ${result.masterSpec}` : ''})`);
  }
  if (result.mp3Path) {
    console.log(`MP3 compiled:  ${result.mp3Path} (${(result.mp3Bytes / 1024 / 1024).toFixed(2)} MB)`);
  }
  if (result.lrcPath) {
    console.log(`LRC exported:  ${result.lrcPath}`);
  }
  console.log(`MIDI exported: ${midiPath} (${midiBytes.length} bytes)`);
}

try {
  const { positional, quality } = parseCliArgs(process.argv.slice(2));
  const [cmd, target] = positional;
  if (cmd === 'validate') await cmdValidate(target);
  else if (cmd === 'midi') await cmdMidi(target);
  else if (cmd === 'compile') await cmdCompile(target, quality);
  else {
    console.log('Usage:');
    console.log('  node cli.mjs validate <songs/name.json>');
    console.log('  node cli.mjs midi     <songs/name.json>');
    console.log('  node cli.mjs compile  <songs/name.json> [--quality=standard|hires|master192]');
    process.exit(cmd ? 1 : 0);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
