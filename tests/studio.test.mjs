import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  noteToMidi,
  midiToNote,
  noteToFreq,
  parseKeyString,
  isMidiInScale,
  evaluateAutomation,
  validateSong,
  computeTotalBars,
  computeSongDurationSec,
  sanitizeSlug
} from '../lib/schema.mjs';
import { encodeWavFromChannels, analyzeAudioStats } from '../lib/wav.mjs';
import { exportSongToMidi } from '../lib/midi.mjs';
import { createStudioServer } from '../server.mjs';
import { findSongEntry, readSongJson } from './helpers/find-song.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function loadBundledSong() {
  return readSongJson(path.join(ROOT, 'songs'), 'neon-protocol');
}

test('music theory helpers convert notes and frequencies accurately', () => {
  assert.equal(noteToMidi('A4'), 69);
  assert.equal(noteToMidi('C4'), 60);
  assert.equal(noteToMidi('F1'), 29);
  assert.equal(noteToMidi('Db3'), 49);
  assert.equal(noteToMidi('C#3'), 49);
  assert.equal(noteToMidi('H4'), null);
  assert.equal(noteToMidi(''), null);

  assert.equal(midiToNote(69), 'A4');
  assert.equal(midiToNote(29), 'F1');

  assert.ok(Math.abs(noteToFreq('A4') - 440) < 1e-6);
  assert.ok(Math.abs(noteToFreq('F1') - 43.6535289) < 1e-3);
});

test('validateSong accepts bundled neon-protocol.json and calculates duration', async () => {
  const song = await loadBundledSong();
  const res = validateSong(song);
  assert.equal(res.valid, true, `Unexpected validation errors: ${res.errors.join('; ')}`);
  assert.equal(computeTotalBars(song), 72);
  assert.ok(Math.abs(computeSongDurationSec(song) - (72 * 4 * 60) / 126) < 0.01);
});

test('validateSong rejects invalid BPM, bad notes, and broken arrangement references', async () => {
  const song = await loadBundledSong();
  song.bpm = 999;
  song.tracks.bass.patterns.A[1] = { note: 'Z9', vel: 0.9, len: 0.8 };
  song.arrangement[0].tracks.kick = 'NONEXISTENT';

  const res = validateSong(song);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('bpm')));
  assert.ok(res.errors.some((e) => e.includes('Z9')));
  assert.ok(res.errors.some((e) => e.includes('NONEXISTENT')));
});

test('sanitizeSlug strips extensions and unsafe path characters', () => {
  assert.equal(sanitizeSlug('../../Evil Song.json'), 'evil-song');
  assert.equal(sanitizeSlug('neon-protocol'), 'neon-protocol');
  assert.equal(sanitizeSlug(''), 'untitled');
});

test('encodeWavFromChannels builds valid 48kHz stereo 16-bit PCM WAV with accurate stats', () => {
  const sr = 48000;
  const frames = 4800; // 100ms
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    right[i] = 0.25 * Math.sin((2 * Math.PI * 880 * i) / sr);
  }

  const wav = encodeWavFromChannels(left, right, sr);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

  assert.equal(Buffer.from(wav.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wav.subarray(8, 12)).toString('ascii'), 'WAVE');
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // Stereo
  assert.equal(view.getUint32(24, true), sr);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), frames * 4);
  assert.equal(wav.length, 44 + frames * 4);

  const stats = analyzeAudioStats(left, right);
  assert.ok(stats.peak >= 0.49 && stats.peak <= 0.51);
  assert.ok(stats.peakDb > -6.3 && stats.peakDb < -5.8);
  assert.ok(stats.rmsDb > -12 && stats.rmsDb < -9);
});

test('exportSongToMidi generates valid multi-track SMF Type 1 binary', async () => {
  const song = await loadBundledSong();
  const midi = exportSongToMidi(song);
  const view = new DataView(midi.buffer, midi.byteOffset, midi.byteLength);

  assert.equal(Buffer.from(midi.subarray(0, 4)).toString('ascii'), 'MThd');
  assert.equal(view.getUint32(4, false), 6);
  assert.equal(view.getUint16(8, false), 1);  // Format 1
  assert.equal(view.getUint16(10, false), 6); // Tempo + Drums + 4 melodic tracks
  assert.equal(view.getUint16(12, false), 480); // 480 PPQ
  assert.equal(Buffer.from(midi.subarray(14, 18)).toString('ascii'), 'MTrk');
  assert.ok(midi.length > 5000);
});

test('scale helpers parse keys and filter in-scale MIDI notes accurately', () => {
  const k = parseKeyString('F minor');
  assert.equal(k.root, 'F');
  assert.equal(k.rootPc, 5);
  assert.equal(k.scale, 'minor');

  // F minor notes: F, G, Ab, Bb, C, Db, Eb
  assert.equal(isMidiInScale(noteToMidi('F3'), 5, 'minor'), true);
  assert.equal(isMidiInScale(noteToMidi('Ab3'), 5, 'minor'), true);
  assert.equal(isMidiInScale(noteToMidi('Db4'), 5, 'minor'), true);
  assert.equal(isMidiInScale(noteToMidi('F#3'), 5, 'minor'), false);
  assert.equal(isMidiInScale(noteToMidi('A3'), 5, 'minor'), false);
});

test('evaluateAutomation linearly interpolates breakpoints and respects enabled flag', async () => {
  const song = await loadBundledSong();
  assert.equal(evaluateAutomation(song, 'arp', 'cutoff', 0), 360);
  // Halfway between bar 0 (360) and bar 8 (680) => 520
  assert.equal(evaluateAutomation(song, 'arp', 'cutoff', 4), 520);
  // Bypassing disables evaluation
  song.automation[0].enabled = false;
  assert.equal(evaluateAutomation(song, 'arp', 'cutoff', 4), null);
});

test('validateSong rejects invalid EQ, sidechainCurve, and malformed automation lanes', async () => {
  const song = await loadBundledSong();
  song.tracks.bass.eq = { lowCut: 5000, low: 25 };
  song.tracks.bass.sidechainCurve = 'unknown-shape';
  song.automation = [{ id: 'bad', track: 'arp', param: 'bogus', min: 100, max: 50, points: [{ bar: 0, value: 10 }] }];

  const res = validateSong(song);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('eq.lowCut')));
  assert.ok(res.errors.some((e) => e.includes('eq.low')));
  assert.ok(res.errors.some((e) => e.includes('sidechainCurve')));
  assert.ok(res.errors.some((e) => e.includes('automation[0].param')));
  assert.ok(res.errors.some((e) => e.includes('min/max')));
});

test('Studio HTTP API handles valid queries, rejects invalid configs, and blocks traversal', async () => {
  const neonEntry = await findSongEntry(path.join(ROOT, 'songs'), 'neon-protocol');
  const expectedId = neonEntry.folder ? `${neonEntry.folder}/neon-protocol` : 'neon-protocol';
  const folderQuery = neonEntry.folder ? `?folder=${encodeURIComponent(neonEntry.folder)}` : '';
  const server = createStudioServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. List songs
    const listRes = await fetch(`${base}/api/songs`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.ok(listData.songs.some((s) => s.slug === 'neon-protocol' && s.id === expectedId && s.valid));

    // 2. Fetch single song
    const getRes = await fetch(`${base}/api/songs/neon-protocol${folderQuery}`);
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.song.bpm, 126);

    // 3. Reject invalid song PUT with HTTP 400 and never write to disk
    const badSlug = `invalid-test-${Date.now()}`;
    const putBad = await fetch(`${base}/api/songs/${badSlug}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bad', bpm: 999, tracks: {}, arrangement: [] })
    });
    assert.equal(putBad.status, 400);
    const badJson = await putBad.json();
    assert.ok(Array.isArray(badJson.errors) && badJson.errors.length > 0);
    await assert.rejects(() => fs.access(path.join(ROOT, 'songs', `${badSlug}.json`)));

    // 4. Reject invalid WAV payload with HTTP 400
    const badWav = await fetch(`${base}/api/export/wav?slug=bad&mp3=0`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('not-a-wav')
    });
    assert.equal(badWav.status, 400);

    // 5. Block static path traversal
    const travRes = await fetch(`${base}/..%2Fpackage.json`);
    assert.equal(travRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
