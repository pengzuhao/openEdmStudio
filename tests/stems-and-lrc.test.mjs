import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLrc, formatLrc, getActiveLyricIndex, joinLyricTokens } from '../lib/lrc.mjs';
import { encodeWavFromChannels, encodeWav24FromChannels } from '../lib/wav.mjs';
import { validateSong, isValidSongSlug, songHasEffectiveNotes, evaluateAutomation } from '../lib/schema.mjs';
import { createStudioServer } from '../server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('parseLrc supports standard LRC, Enhanced word-level LRC, and SRT', () => {
  const enhanced = `[ti:Touch The Horizon]
[00:14.20]<00:14.20>Midnight <00:14.85>glass <00:15.40>sky
[00:19.50]Silver sparks collide`;
  const parsed = parseLrc(enhanced);
  assert.equal(parsed.meta.ti, 'Touch The Horizon');
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].words.length, 3);
  assert.equal(parsed.lines[0].text, 'Midnight glass sky');
  assert.equal(getActiveLyricIndex(parsed.lines, 13.0), -1);
  assert.equal(getActiveLyricIndex(parsed.lines, 15.0), 0);
  assert.equal(getActiveLyricIndex(parsed.lines, 20.0), 1);

  const srt = `1
00:00:14,200 --> 00:00:18,500
Midnight glass on the edge

2
00:00:19,000 --> 00:00:23,000
Silver sparks collide`;
  const srtParsed = parseLrc(srt);
  assert.equal(srtParsed.lines.length, 2);
  assert.equal(srtParsed.lines[0].time, 14.2);
  assert.match(formatLrc(srtParsed.lines), /\[00:14\.20\]Midnight glass/);
});

test('encodeWav24FromChannels emits valid 24-bit stereo PCM WAV header and bytes', () => {
  const n = 480;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.8;
    right[i] = -left[i];
  }
  const bytes = encodeWav24FromChannels(left, right, 48000);
  assert.equal(bytes.length, 44 + n * 6);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint16(32, true), 6);
  assert.equal(view.getUint16(34, true), 24);
});

test('validateSong accepts valid audioTracks & lyrics and rejects malformed audioTracks', async () => {
  const base = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
  const good = structuredClone(base);
  good.audioTracks = [
    { id: 'vocals', label: 'Lead Vocal', src: '/stems/demo/vocals.flac', gain: 0.95, sidechainCurve: 'pump', eq: { lowCut: 120, high: 2 } }
  ];
  good.lyrics = { src: '/stems/demo/lyrics.lrc', offsetSec: 0 };
  good.automation.push({ id: 'voc-rev', track: 'vocals', param: 'reverb', min: 0, max: 1, points: [{ bar: 0, value: 0.5 }, { bar: 72, value: 0.8 }] });
  assert.equal(validateSong(good).valid, true);

  const bad = structuredClone(base);
  bad.audioTracks = [{ id: '', src: '', gain: 9.9, sidechainCurve: 'invalid' }];
  const res = validateSong(bad);
  assert.equal(res.valid, false);
  assert.ok(res.errors.length >= 3);
});

test('HTTP API supports lyrics save, stems traversal block, and 192kHz/24-bit master export', async () => {
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slug = '__test_master192__';

  try {
    // 1. Save lyrics
    const lyrRes = await fetch(`${base}/api/lyrics/${slug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain' },
      body: '[00:01.00]Hello ethereal world\n'
    });
    assert.equal(lyrRes.status, 200);
    const lyrData = await lyrRes.json();
    assert.equal(lyrData.src, `/stems/${slug}/lyrics.lrc`);

    // 2. Read back lyrics via /stems/*
    const getLyr = await fetch(`${base}${lyrData.src}`);
    assert.equal(getLyr.status, 200);
    assert.match(await getLyr.text(), /Hello ethereal world/);

    // 3. Block path traversal on /stems/*
    const trav = await fetch(`${base}/stems/..%2Fpackage.json`);
    assert.equal(trav.status, 404);

    // 4. Test real 192kHz / 24-bit audiophile master FLAC export (0.2s stereo sine wave)
    const frames = 9600; // 0.2s @ 48kHz
    const ch = new Float32Array(frames).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5);
    const wav24 = encodeWav24FromChannels(ch, ch, 48000);
    const expRes = await fetch(`${base}/api/export/wav?slug=${slug}&mp3=0&quality=master192&peakDb=-6.0&rmsDb=-9.0&durationSec=0.2`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: wav24
    });
    assert.equal(expRes.status, 200);
    const expData = await expRes.json();
    assert.equal(expData.quality, 'master192');
    assert.equal(expData.primaryFormat, 'flac');
    assert.ok(expData.flacFile && expData.flacFile.includes('192k-24bit-master.flac'), `Expected 192k/24-bit FLAC file, got ${expData.flacFile}`);
    assert.ok(expData.flacBytes > 1000, `Expected valid 24-bit FLAC bytes, got ${expData.flacBytes}`);
    assert.equal(expData.wavFile, null, 'Primary master192 export should emit FLAC without redundant WAV by default');
    const flacHead = await fs.readFile(expData.flacPath);
    assert.equal(flacHead.subarray(0, 4).toString('ascii'), 'fLaC');
  } finally {
    server.close();
    await fs.rm(path.join(ROOT, 'stems', slug), { recursive: true, force: true }).catch(() => {});
    for (const f of [`${slug}.wav`, `${slug}-192k-24bit-master.wav`, `${slug}-192k-24bit-master.flac`]) {
      await fs.rm(path.join(ROOT, 'exports', f), { force: true }).catch(() => {});
    }
  }
});

test('parseLrc and joinLyricTokens avoid extra spaces between CJK tokens while preserving Latin spacing', () => {
  assert.equal(joinLyricTokens(['烟', '雨', '落', '在', '石', '桥', '青', '苔', '边']), '烟雨落在石桥青苔边');
  assert.equal(joinLyricTokens(['Midnight', 'glass', 'sky']), 'Midnight glass sky');
  assert.equal(joinLyricTokens(['夜', '空', 'EDM', '光', '影']), '夜空EDM光影');

  const cjkEnhanced = '[00:02.00]<00:02.00>烟<00:02.40>雨<00:02.80>落<00:03.20>在<00:03.60>石<00:04.00>桥<00:04.40>青<00:04.80>苔<00:05.20>边\n'
    + '[00:08.00]<00:08.00>Midnight <00:08.50>glass <00:09.00>sky';
  const parsed = parseLrc(cjkEnhanced);
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].text, '烟雨落在石桥青苔边');
  assert.equal(parsed.lines[1].text, 'Midnight glass sky');

  // Roundtrip via formatLrc keeps clean CJK text and English spacing
  const formatted = formatLrc(parsed.lines);
  assert.ok(formatted.includes('<00:02.00>烟<00:02.40>雨<00:02.80>落'), `Unexpected CJK format: ${formatted}`);
  assert.ok(formatted.includes('<00:08.00>Midnight <00:08.50>glass <00:09.00>sky'), `Unexpected Latin format: ${formatted}`);
  const reparsed = parseLrc(formatted);
  assert.equal(reparsed.lines[0].text, '烟雨落在石桥青苔边');
  assert.equal(reparsed.lines[1].text, 'Midnight glass sky');
});

test('PUT /api/lyrics/:slug overwrites configured /stems/<custom_dir>/lyrics.lrc in place without creating orphan dir', async () => {
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slug = `__test_inplace_lyr_${Date.now()}__`;
  const customDir = `__test_Custom_Dir_${Date.now()}__`;
  const songPath = path.join(ROOT, 'songs', `${slug}.json`);
  const customLrcPath = path.join(ROOT, 'stems', customDir, 'lyrics.lrc');
  const orphanDir = path.join(ROOT, 'stems', slug);

  try {
    const baseSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
    baseSong.lyrics = { src: `/stems/${customDir}/lyrics.lrc`, offsetSec: 0 };
    await fs.writeFile(songPath, JSON.stringify(baseSong, null, 2), 'utf8');

    const res = await fetch(`${base}/api/lyrics/${slug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: '[00:01.00]烟雨落在石桥青苔边\n'
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.src, `/stems/${customDir}/lyrics.lrc`);
    assert.equal(await fs.readFile(customLrcPath, 'utf8'), '[00:01.00]烟雨落在石桥青苔边\n');
    await assert.rejects(() => fs.access(orphanDir));
  } finally {
    server.close();
    await fs.rm(songPath, { force: true }).catch(() => {});
    await fs.rm(path.join(ROOT, 'stems', customDir), { recursive: true, force: true }).catch(() => {});
    await fs.rm(orphanDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('server returns HTTP 400 on malformed URL encoding and POST /api/export/midi reports hasNotes accurately', async () => {
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slugFull = `__test_midi_full_${Date.now()}__`;
  const slugEmpty = `__test_midi_empty_${Date.now()}__`;

  try {
    // 1. Malformed URL encoding returns 400 instead of 500
    const badEncRes = await fetch(`${base}/%E0%A4%A`);
    assert.equal(badEncRes.status, 400);
    const badEncJson = await badEncRes.json();
    assert.equal(badEncJson.error, 'Invalid URL encoding');

    // 2. MIDI export for neon-protocol (has arrangement tracks) => hasNotes: true
    const neonSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
    const fullRes = await fetch(`${base}/api/export/midi?slug=${slugFull}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(neonSong)
    });
    assert.equal(fullRes.status, 200);
    const fullData = await fullRes.json();
    assert.equal(fullData.hasNotes, true);
    assert.ok(fullData.midiBytes > 1000);

    // 3. MIDI export for stem-only song (empty tracks in arrangement) => hasNotes: false
    const stemSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/08-qing-shan-bu-yu.json'), 'utf8'));
    const emptyRes = await fetch(`${base}/api/export/midi?slug=${slugEmpty}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stemSong)
    });
    assert.equal(emptyRes.status, 200);
    const emptyData = await emptyRes.json();
    assert.equal(emptyData.hasNotes, false);
    assert.equal(typeof emptyData.midiBytes, 'number');
  } finally {
    server.close();
    await fs.rm(path.join(ROOT, 'exports', `${slugFull}.mid`), { force: true }).catch(() => {});
    await fs.rm(path.join(ROOT, 'exports', `${slugEmpty}.mid`), { force: true }).catch(() => {});
  }
});

test('isValidSongSlug strictly validates slugs and PUT /api/songs/:slug rejects invalid slugs without writing files', async () => {
  for (const bad of ['', '.', '..', '!!!', 'BAD SLUG', '../x', 'a\\b', '中文', 'bad/slug', '-leading-dash', 'a'.repeat(65)]) {
    assert.equal(isValidSongSlug(bad), false, `Expected invalid slug: ${JSON.stringify(bad)}`);
  }
  for (const good of ['a', 'neon-protocol', '08_track-1', 'MySong2026', '__test_master192__', '_leading_under']) {
    assert.equal(isValidSongSlug(good), true, `Expected valid slug: ${JSON.stringify(good)}`);
  }

  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const songsDir = path.join(ROOT, 'songs');
  const beforeFiles = (await fs.readdir(songsDir)).sort();
  const sampleSong = JSON.parse(await fs.readFile(path.join(songsDir, 'neon-protocol.json'), 'utf8'));

  try {
    for (const badEncoded of ['bad%2Fslug', '!!!', 'BAD%20SLUG', '..%2Fx']) {
      const res = await fetch(`${base}/api/songs/${badEncoded}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sampleSong)
      });
      assert.equal(res.status, 400, `Expected 400 for ${badEncoded}`);
      const data = await res.json();
      assert.match(data.error, /非法文件名/);
    }
    const afterFiles = (await fs.readdir(songsDir)).sort();
    assert.deepEqual(afterFiles, beforeFiles, 'songs/ must not gain any files on rejected PUT slugs');
  } finally {
    server.close();
  }
});

test('automation scope isolates same-name drums/bass audio vs synth lanes in validateSong and evaluateAutomation', async () => {
  const base = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
  const scoped = structuredClone(base);
  scoped.audioTracks = [
    { id: 'drums', label: 'Drums Stem', src: '/stems/demo/drums.flac', gain: 0.9 },
    { id: 'bass', label: 'Bass Stem', src: '/stems/demo/bass.flac', gain: 0.9 }
  ];
  scoped.automation = [
    { id: 'ad', track: 'drums', scope: 'audio', param: 'gain', min: 0, max: 1.5, points: [{ bar: 0, value: 0.2 }, { bar: 10, value: 0.4 }] },
    { id: 'sd', track: 'drums', scope: 'synth', param: 'gain', min: 0, max: 1.5, points: [{ bar: 0, value: 0.8 }, { bar: 10, value: 1.0 }] },
    { id: 'ab', track: 'bass', scope: 'audio', param: 'cutoff', min: 200, max: 20000, points: [{ bar: 0, value: 8000 }, { bar: 10, value: 12000 }] },
    { id: 'sb', track: 'bass', scope: 'synth', param: 'cutoff', min: 60, max: 7500, points: [{ bar: 0, value: 300 }, { bar: 10, value: 900 }] },
    { id: 'mg', track: 'master', scope: 'master', param: 'gain', min: 0, max: 1.4, points: [{ bar: 0, value: 0.9 }, { bar: 10, value: 1.0 }] }
  ];
  assert.equal(validateSong(scoped).valid, true);

  // Strict scope isolation in evaluateAutomation
  assert.ok(Math.abs(evaluateAutomation(scoped, 'drums', 'gain', 5, 'audio') - 0.3) < 1e-9);
  assert.ok(Math.abs(evaluateAutomation(scoped, 'drums', 'gain', 5, 'synth') - 0.9) < 1e-9);
  assert.equal(evaluateAutomation(scoped, 'bass', 'cutoff', 5, 'audio'), 10000);
  assert.equal(evaluateAutomation(scoped, 'bass', 'cutoff', 5, 'synth'), 600);
  assert.ok(Math.abs(evaluateAutomation(scoped, 'master', 'gain', 5, 'master') - 0.95) < 1e-9);
  assert.equal(evaluateAutomation(scoped, 'bass', 'cutoff', 5, 'master'), null);

  // Backward compatibility when scope is omitted on either side
  const legacy = structuredClone(base);
  legacy.automation = [
    { id: 'lb', track: 'bass', param: 'cutoff', min: 60, max: 7500, points: [{ bar: 0, value: 400 }, { bar: 10, value: 800 }] }
  ];
  assert.equal(validateSong(legacy).valid, true);
  assert.equal(evaluateAutomation(legacy, 'bass', 'cutoff', 5, 'synth'), 600);
  assert.equal(evaluateAutomation(legacy, 'bass', 'cutoff', 5), 600);

  // Validation rejects invalid scope and mismatched track/scope combinations
  const badScope = structuredClone(scoped);
  badScope.automation.push({ id: 'x1', track: 'drums', scope: 'unknown', param: 'gain', min: 0, max: 1, points: [{ bar: 0, value: 0.5 }, { bar: 4, value: 0.5 }] });
  assert.equal(validateSong(badScope).valid, false);

  const badAudio = structuredClone(scoped);
  badAudio.automation.push({ id: 'x2', track: 'pad', scope: 'audio', param: 'gain', min: 0, max: 1, points: [{ bar: 0, value: 0.5 }, { bar: 4, value: 0.5 }] });
  assert.equal(validateSong(badAudio).valid, false);

  const badSynth = structuredClone(scoped);
  badSynth.audioTracks.push({ id: 'vocals', label: 'Vocals', src: '/stems/demo/vocals.flac' });
  badSynth.automation.push({ id: 'x3', track: 'vocals', scope: 'synth', param: 'gain', min: 0, max: 1, points: [{ bar: 0, value: 0.5 }, { bar: 4, value: 0.5 }] });
  assert.equal(validateSong(badSynth).valid, false);

  const badMaster = structuredClone(scoped);
  badMaster.automation.push({ id: 'x4', track: 'bass', scope: 'master', param: 'gain', min: 0, max: 1, points: [{ bar: 0, value: 0.5 }, { bar: 4, value: 0.5 }] });
  assert.equal(validateSong(badMaster).valid, false);
});

test('PUT /api/lyrics/:slug rejects invalid slugs with HTTP 400 without creating stems dirs', async () => {
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const stemsDir = path.join(ROOT, 'stems');
  const beforeEntries = (await fs.readdir(stemsDir)).sort();

  try {
    for (const badEncoded of ['bad%2Fslug', '!!!']) {
      const res = await fetch(`${base}/api/lyrics/${badEncoded}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: '[00:01.00]should reject\n'
      });
      assert.equal(res.status, 400, `Expected 400 for ${badEncoded}`);
      const data = await res.json();
      assert.equal(data.error, '非法歌曲标识：仅允许字母、数字、下划线与短横线');
    }
    const afterEntries = (await fs.readdir(stemsDir)).sort();
    assert.deepEqual(afterEntries, beforeEntries, 'stems/ must not gain any directory on rejected PUT lyrics slugs');
  } finally {
    server.close();
  }
});

test('songHasEffectiveNotes and POST /api/export/midi return false for songs referencing all-null patterns', async () => {
  const baseSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
  assert.equal(songHasEffectiveNotes(baseSong), true);

  const nullSong = structuredClone(baseSong);
  nullSong.tracks.kick.patterns = { A: Array(16).fill(0) };
  nullSong.tracks.drums.patterns = { A: { clap: Array(16).fill(0), ch: Array(16).fill(0), oh: Array(16).fill(0), perc: Array(16).fill(0) } };
  nullSong.tracks.bass.patterns = { A: Array(16).fill(null) };
  nullSong.tracks.arp.patterns = { A: Array(16).fill(null) };
  nullSong.tracks.lead.patterns = { A: Array(16).fill(null) };
  nullSong.tracks.pad.patterns = { A: [] };
  nullSong.arrangement = [
    { name: 'Empty', bars: 4, tracks: { kick: 'A', drums: 'A', bass: 'A', arp: 'A', pad: 'A', lead: 'A' } }
  ];
  assert.equal(validateSong(nullSong).valid, true);
  assert.equal(songHasEffectiveNotes(nullSong), false);

  // One effective hit/note flips it back to true
  const oneKick = structuredClone(nullSong);
  oneKick.tracks.kick.patterns.A[0] = 1;
  assert.equal(songHasEffectiveNotes(oneKick), true);

  const oneNote = structuredClone(nullSong);
  oneNote.tracks.lead.patterns.A[4] = { note: 'F4', vel: 0.8, len: 1 };
  assert.equal(songHasEffectiveNotes(oneNote), true);

  const oneChord = structuredClone(nullSong);
  oneChord.tracks.pad.patterns.A = [{ bar: 0, lenBars: 4, notes: ['F3', 'Ab3', 'C4'] }];
  assert.equal(songHasEffectiveNotes(oneChord), true);

  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const slugNull = `__test_midi_all_null_${Date.now()}__`;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/export/midi?slug=${slugNull}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nullSong)
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.hasNotes, false);
    assert.equal(typeof data.midiBytes, 'number');
  } finally {
    server.close();
    await fs.rm(path.join(ROOT, 'exports', `${slugNull}.mid`), { force: true }).catch(() => {});
  }
});

test('safeResolveReal blocks symlink escape on /stems/* and PUT /api/lyrics/:slug', async () => {
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slug = '__test_sym__';
  const symDir = path.join(ROOT, 'stems', slug);
  const outsideFile = path.join(os.tmpdir(), `openedm-sym-target-${Date.now()}.txt`);
  const songPath = path.join(ROOT, 'songs', `${slug}.json`);
  const linkPath = path.join(symDir, 'escape.txt');
  const lrcLinkPath = path.join(symDir, 'escape.lrc');

  try {
    await fs.writeFile(outsideFile, 'outside-secret', 'utf8');
    await fs.mkdir(symDir, { recursive: true });
    await fs.symlink(outsideFile, linkPath);
    await fs.symlink(outsideFile, lrcLinkPath);

    // 1. Static /stems/* blocks symlink pointing outside STEMS_DIR with 404
    const res = await fetch(`${base}/stems/${slug}/escape.txt`);
    assert.equal(res.status, 404);

    // 2. PUT /api/lyrics/:slug blocks overwriting symlink escaping STEMS_DIR
    const baseSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
    baseSong.lyrics = { src: `/stems/${slug}/escape.lrc`, offsetSec: 0 };
    await fs.writeFile(songPath, JSON.stringify(baseSong, null, 2), 'utf8');

    const lyrRes = await fetch(`${base}/api/lyrics/${slug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: '[00:01.00]should-not-overwrite\n'
    });
    assert.equal(lyrRes.status, 403);
    assert.equal(await fs.readFile(outsideFile, 'utf8'), 'outside-secret');
  } finally {
    server.close();
    await fs.rm(symDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(songPath, { force: true }).catch(() => {});
    await fs.rm(outsideFile, { force: true }).catch(() => {});
  }
});

test('POST /api/export/wav degrades gracefully to WAV when OPENEDM_DISABLE_FFMPEG=1', async () => {
  const prevDisable = process.env.OPENEDM_DISABLE_FFMPEG;
  process.env.OPENEDM_DISABLE_FFMPEG = '1';
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slug = '__test_deg__';
  const songPath = path.join(ROOT, 'songs', `${slug}.json`);
  const exportsDir = path.join(ROOT, 'exports');

  try {
    const baseSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
    baseSong.title = 'Degrade Test Track';
    const putRes = await fetch(`${base}/api/songs/${slug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(baseSong)
    });
    assert.equal(putRes.status, 200);

    const frames = 4800; // 0.1s @ 48kHz
    const ch = new Float32Array(frames).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5);
    const wav24 = encodeWav24FromChannels(ch, ch, 48000);
    const expRes = await fetch(`${base}/api/export/wav?slug=${slug}&mp3=1&quality=master192`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: wav24
    });
    assert.equal(expRes.status, 200);
    const expData = await expRes.json();
    assert.equal(expData.primaryFormat, 'wav');
    assert.equal(expData.masterSpec, '48 kHz / 24-bit PCM WAV');
    assert.ok(typeof expData.masterNote === 'string' && expData.masterNote.length > 0, 'Expected non-empty masterNote');
    assert.ok(typeof expData.mp3Note === 'string' && expData.mp3Note.length > 0, 'Expected non-empty mp3Note');
    const wavHead = await fs.readFile(expData.wavPath);
    assert.equal(wavHead.subarray(0, 4).toString('ascii'), 'RIFF');

    // 16-bit upload must accurately report 16-bit masterSpec (never hardcode or misreport)
    const wav16 = encodeWavFromChannels(ch, ch, 48000);
    const exp16Res = await fetch(`${base}/api/export/wav?slug=${slug}&mp3=1&quality=standard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: wav16.buffer
    });
    assert.equal(exp16Res.status, 200);
    const exp16Data = await exp16Res.json();
    assert.equal(exp16Data.masterSpec, '48 kHz / 16-bit PCM WAV');

    // Invalid WAV header must return HTTP 400
    const badRes = await fetch(`${base}/api/export/wav?slug=${slug}&quality=standard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('RIFF' + '0'.repeat(40))
    });
    assert.equal(badRes.status, 400);
  } finally {
    server.close();
    if (prevDisable === undefined) {
      delete process.env.OPENEDM_DISABLE_FFMPEG;
    } else {
      process.env.OPENEDM_DISABLE_FFMPEG = prevDisable;
    }
    await fs.rm(songPath, { force: true }).catch(() => {});
    const entries = await fs.readdir(exportsDir).catch(() => []);
    for (const f of entries) {
      if (f.startsWith(slug)) {
        await fs.rm(path.join(exportsDir, f), { force: true }).catch(() => {});
      }
    }
  }
});

test('POST /api/export/wav rejects truncated or invalid WAV without writing exports and supports IEEE Float WAV', async () => {
  const prevDisable = process.env.OPENEDM_DISABLE_FFMPEG;
  process.env.OPENEDM_DISABLE_FFMPEG = '1';
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slug = `__test_wav_hdr_${Date.now()}__`;
  const exportsDir = path.join(ROOT, 'exports');

  function makeWav({ audioFormat = 1, numChannels = 2, sampleRate = 48000, bitsPerSample = 16, dataSizeHeader = 0, dataPayload = Buffer.alloc(0), dataTag = 'data' } = {}) {
    const buf = Buffer.alloc(44 + dataPayload.length);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataPayload.length, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(audioFormat, 20);
    buf.writeUInt16LE(numChannels, 22);
    buf.writeUInt32LE(sampleRate, 24);
    const blockAlign = numChannels * Math.max(1, bitsPerSample / 8);
    buf.writeUInt32LE(Math.round(sampleRate * blockAlign), 28);
    buf.writeUInt16LE(Math.round(blockAlign), 32);
    buf.writeUInt16LE(bitsPerSample, 34);
    buf.write(dataTag, 36, 'ascii');
    buf.writeUInt32LE(dataSizeHeader, 40);
    if (dataPayload.length) dataPayload.copy(buf, 44);
    return buf;
  }

  try {
    const beforeExports = (await fs.readdir(exportsDir)).sort();

    // 1. 44-byte truncated WAV without data chunk (and zero-length / truncated data chunk) => HTTP 400
    const badWavs = [
      { label: 'no-data-chunk-44b', buf: makeWav({ dataTag: 'JUNK', dataSizeHeader: 0 }) },
      { label: 'zero-data-chunk-44b', buf: makeWav({ dataTag: 'data', dataSizeHeader: 0 }) },
      { label: 'truncated-data-44b', buf: makeWav({ dataTag: 'data', dataSizeHeader: 128 }) },
      { label: 'truncated-1b-for-10000b', buf: makeWav({ dataTag: 'data', dataSizeHeader: 10000, dataPayload: Buffer.alloc(1) }) },
      { label: 'unaligned-data-5b-stereo16', buf: makeWav({ numChannels: 2, bitsPerSample: 16, dataSizeHeader: 5, dataPayload: Buffer.alloc(5) }) },
      { label: 'bad-format-2', buf: makeWav({ audioFormat: 2, dataSizeHeader: 8, dataPayload: Buffer.alloc(8) }) },
      { label: 'float-16bit-invalid', buf: makeWav({ audioFormat: 3, bitsPerSample: 16, dataSizeHeader: 8, dataPayload: Buffer.alloc(8) }) },
      { label: 'pcm-64bit-invalid', buf: makeWav({ audioFormat: 1, bitsPerSample: 64, dataSizeHeader: 16, dataPayload: Buffer.alloc(16) }) },
      { label: 'bad-channels-0', buf: makeWav({ numChannels: 0, dataSizeHeader: 8, dataPayload: Buffer.alloc(8) }) },
      { label: 'bad-channels-9', buf: makeWav({ numChannels: 9, dataSizeHeader: 8, dataPayload: Buffer.alloc(8) }) },
      { label: 'bad-bits-20', buf: makeWav({ bitsPerSample: 20, dataSizeHeader: 8, dataPayload: Buffer.alloc(8) }) }
    ];
    for (const item of badWavs) {
      const res = await fetch(`${base}/api/export/wav?slug=${slug}&mp3=0&quality=standard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: item.buf
      });
      assert.equal(res.status, 400, `Expected HTTP 400 for ${item.label}`);
    }
    const afterBadExports = (await fs.readdir(exportsDir)).sort();
    assert.deepEqual(afterBadExports, beforeExports, 'exports/ must remain unchanged on rejected WAV uploads');

    // 2. Valid 32-bit IEEE Float WAV (audioFormat=3) => HTTP 200 with IEEE Float masterSpec
    const floatPayload = Buffer.alloc(16 * 2 * 4);
    for (let i = 0; i < 16; i++) {
      const sample = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
      floatPayload.writeFloatLE(sample, i * 8);
      floatPayload.writeFloatLE(sample, i * 8 + 4);
    }
    const floatWav = makeWav({
      audioFormat: 3,
      numChannels: 2,
      sampleRate: 48000,
      bitsPerSample: 32,
      dataSizeHeader: floatPayload.length,
      dataPayload: floatPayload
    });
    const okRes = await fetch(`${base}/api/export/wav?slug=${slug}&mp3=0&quality=standard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: floatWav
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.masterSpec, '48 kHz / 32-bit IEEE Float WAV');
  } finally {
    server.close();
    if (prevDisable === undefined) {
      delete process.env.OPENEDM_DISABLE_FFMPEG;
    } else {
      process.env.OPENEDM_DISABLE_FFMPEG = prevDisable;
    }
    const entries = await fs.readdir(exportsDir).catch(() => []);
    for (const f of entries) {
      if (f.startsWith(slug)) {
        await fs.rm(path.join(exportsDir, f), { force: true }).catch(() => {});
      }
    }
  }
});

test('PUT /api/lyrics/:slug rejects syntactic traversal /stems/../../evil.lrc with HTTP 403 and zero writes', async () => {
  const server = createStudioServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const slug = `__test_lyr_trav_${Date.now()}__`;
  const songPath = path.join(ROOT, 'songs', `${slug}.json`);
  const stemsDir = path.join(ROOT, 'stems');
  const orphanDir = path.join(stemsDir, slug);
  const evilPath = path.resolve(stemsDir, '../../evil.lrc');

  try {
    const beforeStems = (await fs.readdir(stemsDir)).sort();
    const evilExistedBefore = await fs.access(evilPath).then(() => true, () => false);

    const baseSong = JSON.parse(await fs.readFile(path.join(ROOT, 'songs/neon-protocol.json'), 'utf8'));
    baseSong.lyrics = { src: '/stems/../../evil.lrc', offsetSec: 0 };
    await fs.writeFile(songPath, JSON.stringify(baseSong, null, 2), 'utf8');

    const res = await fetch(`${base}/api/lyrics/${slug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: '[00:01.00]should-not-write\n'
    });
    assert.equal(res.status, 403);
    const data = await res.json();
    assert.equal(data.error, '歌词路径越界或指向非法软链接');

    const afterStems = (await fs.readdir(stemsDir)).sort();
    assert.deepEqual(afterStems, beforeStems, 'stems/ must not gain any files or directories');
    await assert.rejects(() => fs.access(orphanDir));
    if (!evilExistedBefore) {
      await assert.rejects(() => fs.access(evilPath));
    }
  } finally {
    server.close();
    await fs.rm(songPath, { force: true }).catch(() => {});
    await fs.rm(orphanDir, { recursive: true, force: true }).catch(() => {});
  }
});
