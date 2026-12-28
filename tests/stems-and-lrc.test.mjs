import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLrc, formatLrc, getActiveLyricIndex } from '../lib/lrc.mjs';
import { encodeWav24FromChannels } from '../lib/wav.mjs';
import { validateSong } from '../lib/schema.mjs';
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
