import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateSong,
  noteToMidi,
  parseKeyString,
  isMidiInScale
} from '../lib/schema.mjs';
import {
  CHORD_PROGRESSIONS,
  MIX_PRESETS,
  buildProgressionChords,
  applyChordProgressionToSong,
  applyMixPreset,
  getScaleKeyboardMap,
  quantizeCaptureToPattern
} from '../public/ui/composer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadSong(slug) {
  const raw = await fs.readFile(path.join(ROOT, 'songs', `${slug}.json`), 'utf8');
  return JSON.parse(raw);
}

test('chord progressions produce valid transposed chords and pass validateSong', async () => {
  assert.equal(CHORD_PROGRESSIONS.length, 4);
  const keys = ['F minor', 'G major', 'D minor', 'C# minor'];

  for (const prog of CHORD_PROGRESSIONS) {
    assert.ok(prog.id && prog.label && prog.mood && prog.numerals);

    for (const keyStr of keys) {
      const chords = buildProgressionChords(keyStr, prog.id);
      assert.equal(chords.length, 4, `${prog.id} (${keyStr}) should yield 4 chords`);
      chords.forEach((ch, idx) => {
        assert.equal(ch.bar, idx);
        assert.equal(ch.lenBars, 1);
        assert.ok(typeof ch.symbol === 'string' && ch.symbol.length > 0);
        assert.ok(Array.isArray(ch.notes) && ch.notes.length >= 3);
        assert.equal(ch.notes.length, ch.midi.length);
        assert.equal(ch.vel, 0.78);
        for (let i = 0; i < ch.notes.length; i++) {
          assert.equal(noteToMidi(ch.notes[i]), ch.midi[i], `Invalid note ${ch.notes[i]} in ${prog.id} ${keyStr}`);
        }
      });

      const stemSong = await loadSong('08-qing-shan-bu-yu');
      stemSong.key = keyStr;
      const res = applyChordProgressionToSong(stemSong, prog.id, { sectionIndex: 0 });
      assert.equal(res.changed, true);
      assert.equal(res.unmutedSynth, true);
      assert.equal(res.chords.length, 4);
      assert.ok(res.patternName);
      assert.equal(stemSong.tracks.pad.muted, false);
      assert.equal(stemSong.tracks.bass.muted, false);
      assert.equal(stemSong.tracks.arp.muted, false);
      assert.ok(stemSong.tracks.pad.gain >= 0.42 && stemSong.tracks.pad.gain <= 0.52);
      assert.ok(stemSong.tracks.bass.gain >= 0.42 && stemSong.tracks.bass.gain <= 0.52);
      assert.ok(stemSong.tracks.arp.gain >= 0.42 && stemSong.tracks.arp.gain <= 0.52);
      assert.equal(stemSong.arrangement[0].tracks.pad, res.patternName);
      assert.equal(stemSong.arrangement[0].tracks.bass, res.patternName);
      assert.equal(stemSong.arrangement[0].tracks.arp, res.patternName);

      const vStem = validateSong(stemSong);
      assert.equal(vStem.valid, true, `stemSong invalid for ${prog.id}/${keyStr}: ${vStem.errors.join('; ')}`);

      const synthSong = await loadSong('neon-protocol');
      synthSong.key = keyStr;
      const res2 = applyChordProgressionToSong(synthSong, prog.id, { sectionIndex: 1 });
      assert.equal(res2.changed, true);
      assert.equal(res2.unmutedSynth, false);
      const vSynth = validateSong(synthSong);
      assert.equal(vSynth.valid, true, `synthSong invalid for ${prog.id}/${keyStr}: ${vSynth.errors.join('; ')}`);
    }
  }
});

test('all 5 mix presets validate on stem & synth songs, karaoke mutes vocals only, original restores baseline', async () => {
  assert.equal(MIX_PRESETS.length, 5);
  const expectedIds = ['original', 'vocal-clear', 'karaoke', 'club-sub', 'late-hall'];
  assert.deepEqual(MIX_PRESETS.map((p) => p.id), expectedIds);

  const stemBase = await loadSong('08-qing-shan-bu-yu');
  const synthBase = await loadSong('neon-protocol');

  const stemWork = structuredClone(stemBase);
  const synthWork = structuredClone(synthBase);

  for (const preset of MIX_PRESETS) {
    applyMixPreset(stemBase, stemWork, preset.id);
    const vStem = validateSong(stemWork);
    assert.equal(vStem.valid, true, `stem mix preset ${preset.id} invalid: ${vStem.errors.join('; ')}`);

    if (preset.id === 'karaoke') {
      const vocals = stemWork.audioTracks.find((t) => t.id === 'vocals');
      assert.equal(vocals.muted, true, 'karaoke must mute vocals');
      for (const t of stemWork.audioTracks) {
        if (t.id !== 'vocals') {
          const baseTrack = stemBase.audioTracks.find((b) => b.id === t.id);
          assert.equal(t.muted, baseTrack.muted, `karaoke must not change muted of ${t.id}`);
        }
      }
    }

    if (preset.id === 'original') {
      assert.deepEqual(stemWork.master, stemBase.master);
      assert.deepEqual(stemWork.audioTracks, stemBase.audioTracks);
    }

    applyMixPreset(synthBase, synthWork, preset.id);
    const vSynth = validateSong(synthWork);
    assert.equal(vSynth.valid, true, `synth mix preset ${preset.id} invalid: ${vSynth.errors.join('; ')}`);
  }

  // Re-applying original after club-sub & late-hall must restore exact baseline without drift
  applyMixPreset(stemBase, stemWork, 'club-sub');
  applyMixPreset(stemBase, stemWork, 'late-hall');
  applyMixPreset(stemBase, stemWork, 'original');
  assert.deepEqual(stemWork.master, stemBase.master);
  assert.deepEqual(stemWork.audioTracks, stemBase.audioTracks);
  assert.deepEqual(stemWork.tracks, stemBase.tracks);

  applyMixPreset(synthBase, synthWork, 'club-sub');
  applyMixPreset(synthBase, synthWork, 'original');
  assert.deepEqual(synthWork.master, synthBase.master);
  assert.deepEqual(synthWork.tracks, synthBase.tracks);
});

test('getScaleKeyboardMap maps a-k to 8 valid in-scale notes across scales', () => {
  const cases = [
    'F minor',
    'G major',
    'D minor',
    'C# phrygian',
    'A dorian',
    'E harmonicMinor',
    'C chromatic'
  ];

  for (const keyStr of cases) {
    const { rootPc, scale } = parseKeyString(keyStr);
    const map = getScaleKeyboardMap(rootPc, scale);
    assert.equal(map.length, 8);
    assert.deepEqual(
      map.map((m) => m.key),
      ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k']
    );
    for (const entry of map) {
      assert.equal(noteToMidi(entry.note), entry.midi);
      assert.equal(
        isMidiInScale(entry.midi, rootPc, scale),
        true,
        `${entry.note} (midi ${entry.midi}) not in ${keyStr}`
      );
    }
  }

  const fMin = getScaleKeyboardMap(5, 'minor');
  assert.equal(fMin[0].key, 'a');
  assert.equal(fMin[0].note, 'F3');
  assert.equal(fMin[0].midi, 53);
});

test('quantizeCaptureToPattern handles empty input, timing quantization, and boundaries', () => {
  const empty16 = quantizeCaptureToPattern([], 120, 16);
  assert.equal(empty16.length, 16);
  assert.ok(empty16.every((x) => x === null));

  const empty32 = quantizeCaptureToPattern(null, 120, 32);
  assert.equal(empty32.length, 32);
  assert.ok(empty32.every((x) => x === null));

  // At 120 BPM, 1 step (16th note) = 125ms
  const events = [
    { note: 'f3', timeMs: 1000, vel: 0.9 },
    { note: 'Ab3', timeMs: 1245 },          // +245ms -> step 2
    { note: 'C4', timeMs: 1510, len: 1.5 }, // +510ms -> step 4
    { note: 'F4', timeMs: 3000 },           // +2000ms -> 16 % 16 = step 0 (wraps)
    { note: 'INVALID', timeMs: 1125 }       // ignored
  ];

  const pat = quantizeCaptureToPattern(events, 120, 16);
  assert.equal(pat.length, 16);
  assert.equal(pat[0].note, 'F4'); // later wrapped event wins step 0
  assert.equal(pat[1], null);
  assert.equal(pat[2].note, 'Ab3');
  assert.equal(pat[2].vel, 0.82);
  assert.equal(pat[2].len, 0.85);
  assert.equal(pat[4].note, 'C4');
  assert.equal(pat[4].len, 1.5);

  const pat32 = quantizeCaptureToPattern(events.slice(0, 4), 120, 32);
  assert.equal(pat32.length, 32);
  assert.equal(pat32[0].note, 'F3');
  assert.equal(pat32[2].note, 'Ab3');
  assert.equal(pat32[4].note, 'C4');
  assert.equal(pat32[16].note, 'F4');
  for (const step of pat32) {
    if (step !== null) {
      assert.notEqual(noteToMidi(step.note), null);
      assert.ok(step.vel >= 0.1 && step.vel <= 1);
      assert.ok(step.len >= 0.25 && step.len <= 4);
    }
  }
});
