// Pure music-theory chord progressions, mix presets, scale keyboard mapping,
// and flashback capture quantization.
// Pure ESM, zero build step, compatible with both browser (/ui/composer.js) and Node tests.

import {
  TRACK_IDS,
  SCALES,
  ROOT_NAMES,
  noteToMidi,
  midiToNote,
  parseKeyString
} from '../../lib/schema.mjs';

export const CHORD_PROGRESSIONS = [
  {
    id: 'melodic-dark',
    label: '深邃暗黑 (Melodic)',
    mood: 'Melodic Techno 经典史诗感',
    numerals: 'i – VI – III – VII'
  },
  {
    id: 'emotional-pop',
    label: '抒情流行 (Emotional)',
    mood: '温暖大气 · 流行 / Future Bass',
    numerals: 'I – V – vi – IV'
  },
  {
    id: 'city-pop',
    label: '都市微醺 (City Pop)',
    mood: '七和弦丝滑律动 · 城市流行',
    numerals: 'IVmaj7 – iii7 – vi7 – ii7'
  },
  {
    id: 'phrygian-rave',
    label: '暗夜弗里几亚 (Rave)',
    mood: '紧张推进 · 暗黑 Rave / Techno',
    numerals: 'i – bII – bVII – i'
  }
];

export const MIX_PRESETS = [
  {
    id: 'original',
    label: '平衡原味',
    desc: '恢复当前曲目的基线混音参数'
  },
  {
    id: 'vocal-clear',
    label: '人声清亮',
    desc: '突出人声空气感与清晰度，微收伴奏中频'
  },
  {
    id: 'karaoke',
    label: '纯伴奏 / 去人声',
    desc: '静音人声主轨，保留其余全部音轨'
  },
  {
    id: 'club-sub',
    label: '俱乐部重低音',
    desc: '强化低频下潜与侧链抽吸律动感'
  },
  {
    id: 'late-hall',
    label: '深夜大厅',
    desc: '宽广空间混响与柔和延迟，暗色温暖氛围'
  }
];

const PROGRESSION_DEFS = {
  'melodic-dark': [
    { offset: 0, intervals: [0, 3, 7], suffix: 'm' },
    { offset: 8, intervals: [0, 4, 7], suffix: '' },
    { offset: 3, intervals: [0, 4, 7], suffix: '' },
    { offset: 10, intervals: [0, 4, 7], suffix: '' }
  ],
  'emotional-pop': [
    { offset: 0, intervals: [0, 4, 7], suffix: '' },
    { offset: 7, intervals: [0, 4, 7], suffix: '' },
    { offset: 9, intervals: [0, 3, 7], suffix: 'm' },
    { offset: 5, intervals: [0, 4, 7], suffix: '' }
  ],
  'city-pop': [
    { offset: 5, intervals: [0, 4, 7, 11], suffix: 'maj7' },
    { offset: 4, intervals: [0, 3, 7, 10], suffix: 'm7' },
    { offset: 9, intervals: [0, 3, 7, 10], suffix: 'm7' },
    { offset: 2, intervals: [0, 3, 7, 10], suffix: 'm7' }
  ],
  'phrygian-rave': [
    { offset: 0, intervals: [0, 3, 7], suffix: 'm' },
    { offset: 1, intervals: [0, 4, 7], suffix: '' },
    { offset: 10, intervals: [0, 4, 7], suffix: '' },
    { offset: 0, intervals: [0, 3, 7], suffix: 'm' }
  ]
};

const KEYBOARD_KEYS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k'];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round(v, digits = 2) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function isVocalStem(track) {
  return Boolean(track) && (track.id === 'vocals' || track.role === 'vocal');
}

function isDrumsStem(track) {
  return Boolean(track) && (track.id === 'drums' || track.role === 'drums');
}

function isBassStem(track) {
  return Boolean(track) && (track.id === 'bass' || track.role === 'bass');
}

function ensureEq(target, fallbackLowCut = 28) {
  if (!target.eq || typeof target.eq !== 'object') {
    target.eq = { lowCut: fallbackLowCut, low: 0, mid: 0, high: 0 };
  }
  return target.eq;
}

function copyEq(baseEq, targetEq, fallbackLowCut = 28) {
  const beq = baseEq || {};
  targetEq.lowCut = round(clamp(beq.lowCut ?? fallbackLowCut, 20, 1200), 0);
  targetEq.low = round(clamp(beq.low ?? 0, -12, 12), 1);
  targetEq.mid = round(clamp(beq.mid ?? 0, -12, 12), 1);
  targetEq.high = round(clamp(beq.high ?? 0, -12, 12), 1);
}

/**
 * Generates 4 bar-aligned chord objects transposed to `keyStr`.
 * Every note string uses schema-valid `midiToNote` formatting.
 */
export function buildProgressionChords(keyStr, presetId = 'melodic-dark') {
  const { rootPc } = parseKeyString(keyStr);
  const defs = PROGRESSION_DEFS[presetId] || PROGRESSION_DEFS['melodic-dark'];

  return defs.map((def, bar) => {
    const chordRootPc = (rootPc + def.offset) % 12;
    const symbol = `${ROOT_NAMES[chordRootPc]}${def.suffix}`;
    const bassRoot = 36 + chordRootPc; // Octave 2 (e.g. F2 = 41)
    let rawMidi;

    if (def.intervals.length >= 4) {
      // Open 7th voicing: root in octave 2 + 3rd/5th/7th in octave 3-4
      rawMidi = [
        bassRoot,
        48 + chordRootPc + def.intervals[1],
        48 + chordRootPc + def.intervals[2],
        48 + chordRootPc + def.intervals[3]
      ];
    } else {
      // Lush melodic triad voicing: root (oct 2), 5th (oct 2/3), root (oct 3), 3rd (oct 3)
      rawMidi = [
        bassRoot,
        bassRoot + 7,
        48 + chordRootPc,
        48 + chordRootPc + def.intervals[1]
      ];
    }

    const midi = [...new Set(rawMidi.map((m) => clamp(Math.round(m), 24, 84)))].sort((a, b) => a - b);
    const notes = midi.map(midiToNote);
    return {
      bar,
      lenBars: 1,
      symbol,
      notes,
      midi,
      vel: 0.78
    };
  });
}

function buildBassPatternFromChords(chords) {
  // 32-step (2-bar) rolling bass covering all 4 chords (8 steps each)
  const pat = Array(32).fill(null);
  for (let i = 0; i < 4; i++) {
    const chord = chords[i] || chords[0];
    const pc = chord.midi[0] % 12;
    let base = 24 + pc; // Octave 1 (C1..B1)
    if (base < 28) base += 12; // Keep >= E1 so fundamental stays punchy
    const fifth = clamp(base + 7, 28, 52);
    const oct = clamp(base + 12, 28, 52);
    const start = i * 8;
    pat[start + 1] = { note: midiToNote(base), vel: 0.78, len: 0.85 };
    pat[start + 2] = { note: midiToNote(base), vel: 0.9, len: 0.85 };
    pat[start + 3] = { note: midiToNote(oct), vel: 0.8, len: 0.7 };
    pat[start + 5] = { note: midiToNote(base), vel: 0.76, len: 0.85 };
    pat[start + 6] = { note: midiToNote(base), vel: 0.88, len: 0.85 };
    pat[start + 7] = { note: midiToNote(fifth), vel: 0.78, len: 0.75 };
  }
  return pat;
}

function buildArpPatternFromChords(chords) {
  // 32-step (2-bar) melodic arpeggio aligned to all 4 chords (8 steps each)
  const pat = Array(32).fill(null);
  for (let i = 0; i < 4; i++) {
    const chord = chords[i] || chords[0];
    const tones = chord.midi.slice(1).map((m) => clamp(m + 12, 52, 84));
    const safeTones = tones.length > 0 ? tones : [clamp(chord.midi[0] + 24, 52, 84)];
    const t0 = safeTones[0];
    const t1 = safeTones[1 % safeTones.length];
    const t2 = safeTones[2 % safeTones.length];
    const start = i * 8;
    pat[start + 0] = { note: midiToNote(t0), vel: 0.84, len: 0.88 };
    pat[start + 3] = { note: midiToNote(t2), vel: 0.76, len: 0.82 };
    pat[start + 6] = { note: midiToNote(t1), vel: 0.82, len: 0.88 };
  }
  return pat;
}

/**
 * Applies a chord progression directly into pad/bass/arp patterns of `song`
 * and links the target arrangement section to `patternName`.
 * Auto-unmutes muted synth overlays on stem-based songs at restrained levels.
 */
export function applyChordProgressionToSong(song, presetId, { sectionIndex = 0 } = {}) {
  if (!song || typeof song !== 'object') {
    return { changed: false, unmutedSynth: false, chords: [], patternName: 'A' };
  }
  if (!song.tracks || typeof song.tracks !== 'object') song.tracks = {};
  for (const id of ['pad', 'bass', 'arp']) {
    if (!song.tracks[id] || typeof song.tracks[id] !== 'object') {
      song.tracks[id] = { gain: 0.45, patterns: {} };
    }
    if (!song.tracks[id].patterns || typeof song.tracks[id].patterns !== 'object') {
      song.tracks[id].patterns = {};
    }
  }

  const arrangement = Array.isArray(song.arrangement) ? song.arrangement : [];
  const sec = arrangement[sectionIndex] || arrangement[0] || null;
  const padPatterns = song.tracks.pad.patterns;
  const preferred = sec?.tracks?.pad;
  const patternName = (preferred && padPatterns[preferred])
    ? preferred
    : (Object.keys(padPatterns)[0] || 'A');

  const chords = buildProgressionChords(song.key, presetId);
  song.tracks.pad.patterns[patternName] = chords.map((c) => ({
    bar: c.bar,
    lenBars: c.lenBars,
    symbol: c.symbol,
    notes: [...c.notes],
    vel: c.vel
  }));
  song.tracks.bass.patterns[patternName] = buildBassPatternFromChords(chords);
  song.tracks.arp.patterns[patternName] = buildArpPatternFromChords(chords);

  if (sec) {
    if (!sec.tracks || typeof sec.tracks !== 'object') sec.tracks = {};
    sec.tracks.pad = patternName;
    sec.tracks.bass = patternName;
    sec.tracks.arp = patternName;
  }

  let unmutedSynth = false;
  const hasAudioTracks = Array.isArray(song.audioTracks) && song.audioTracks.length > 0;
  if (hasAudioTracks) {
    const overlayGains = { pad: 0.44, bass: 0.48, arp: 0.42 };
    for (const id of ['pad', 'bass', 'arp']) {
      const tr = song.tracks[id];
      if (tr && tr.muted) {
        tr.muted = false;
        tr.gain = overlayGains[id];
        unmutedSynth = true;
      }
    }
  }

  return { changed: true, unmutedSynth, chords, patternName };
}

/**
 * Applies a mix preset relative to `baseSong` onto `targetSong` in-place
 * without cumulative drift. All output values stay within validateSong bounds.
 */
export function applyMixPreset(baseSong, targetSong, presetId = 'original') {
  if (!baseSong || !targetSong) {
    return { changed: false, presetId: 'original' };
  }
  const validPreset = MIX_PRESETS.some((p) => p.id === presetId) ? presetId : 'original';

  // Restore master from baseline snapshot
  const bm = baseSong.master || {};
  if (!targetSong.master || typeof targetSong.master !== 'object') targetSong.master = {};
  const tm = targetSong.master;
  tm.gain = round(clamp(bm.gain ?? 0.9, 0, 1.4), 3);
  tm.drive = round(clamp(bm.drive ?? 0, 0, 0.7), 3);
  tm.reverbReturn = round(clamp(bm.reverbReturn ?? 0.56, 0, 1.5), 3);
  tm.delayReturn = round(clamp(bm.delayReturn ?? 0.42, 0, 1.5), 3);
  if (bm.reverbDecay !== undefined) tm.reverbDecay = round(clamp(bm.reverbDecay, 1.0, 4.0), 2);
  if (bm.delayFeedback !== undefined) tm.delayFeedback = round(clamp(bm.delayFeedback, 0, 0.78), 2);

  // Restore audio stem tracks from baseline snapshot
  const baseAudio = Array.isArray(baseSong.audioTracks) ? baseSong.audioTracks : [];
  const targetAudio = Array.isArray(targetSong.audioTracks) ? targetSong.audioTracks : [];
  const audioCount = Math.min(baseAudio.length, targetAudio.length);
  for (let i = 0; i < audioCount; i++) {
    const ba = baseAudio[i];
    const ta = targetAudio[i];
    if (!ba || !ta) continue;
    const defaultLowCut = isVocalStem(ba) ? 110 : 28;
    ta.gain = round(clamp(ba.gain ?? 0.9, 0, 1.5), 3);
    ta.pan = round(clamp(ba.pan ?? 0, -1, 1), 2);
    ta.reverb = round(clamp(ba.reverb ?? 0, 0, 1.2), 2);
    ta.delay = round(clamp(ba.delay ?? 0, 0, 1.2), 2);
    ta.sidechain = round(clamp(ba.sidechain ?? 0, 0, 1), 2);
    ta.cutoff = Math.round(clamp(ba.cutoff ?? 20000, 200, 20000));
    ta.resonance = round(clamp(ba.resonance ?? 0.7, 0.5, 10), 2);
    if (validPreset !== 'karaoke' || isVocalStem(ba)) {
      ta.muted = Boolean(ba.muted);
    }
    if (validPreset === 'original') {
      ta.solo = Boolean(ba.solo);
    }
    copyEq(ba.eq, ensureEq(ta, defaultLowCut), defaultLowCut);
  }

  // Restore synth tracks from baseline snapshot
  for (const id of TRACK_IDS) {
    const bt = baseSong.tracks?.[id];
    const tt = targetSong.tracks?.[id];
    if (!bt || !tt) continue;
    const defaultLowCut = (id === 'kick' || id === 'bass') ? 24 : 120;
    tt.gain = round(clamp(bt.gain ?? 0.8, 0, 1.5), 3);
    tt.pan = round(clamp(bt.pan ?? 0, -1, 1), 2);
    tt.reverb = round(clamp(bt.reverb ?? 0, 0, 1.2), 2);
    tt.delay = round(clamp(bt.delay ?? 0, 0, 1.2), 2);
    if (bt.sidechain !== undefined || tt.sidechain !== undefined) {
      tt.sidechain = round(clamp(bt.sidechain ?? 0, 0, 1), 2);
    }
    if (validPreset === 'original') {
      tt.muted = Boolean(bt.muted);
      tt.solo = Boolean(bt.solo);
    }
    copyEq(bt.eq, ensureEq(tt, defaultLowCut), defaultLowCut);
  }

  if (validPreset === 'original') {
    return { changed: true, presetId: validPreset };
  }

  if (validPreset === 'karaoke') {
    for (const ta of targetAudio) {
      ta.solo = false;
      if (isVocalStem(ta)) {
        ta.muted = true;
      }
    }
    for (const id of TRACK_IDS) {
      if (targetSong.tracks?.[id]) {
        targetSong.tracks[id].solo = false;
      }
    }
    return { changed: true, presetId: validPreset };
  }

  if (validPreset === 'vocal-clear') {
    tm.reverbReturn = round(clamp(tm.reverbReturn + 0.04, 0, 1.5), 3);
    for (const ta of targetAudio) {
      const eq = ensureEq(ta, isVocalStem(ta) ? 110 : 28);
      if (isVocalStem(ta)) {
        ta.gain = round(clamp(ta.gain * 1.12, 0, 1.5), 3);
        eq.lowCut = round(clamp(Math.max(eq.lowCut, 115), 20, 1200), 0);
        eq.mid = round(clamp(eq.mid + 1.8, -12, 12), 1);
        eq.high = round(clamp(eq.high + 2.8, -12, 12), 1);
        ta.reverb = round(clamp(ta.reverb + 0.04, 0, 1.2), 2);
      } else if (isDrumsStem(ta)) {
        ta.gain = round(clamp(ta.gain * 0.96, 0, 1.5), 3);
      } else if (isBassStem(ta)) {
        ta.gain = round(clamp(ta.gain * 0.94, 0, 1.5), 3);
      } else {
        ta.gain = round(clamp(ta.gain * 0.88, 0, 1.5), 3);
        eq.mid = round(clamp(eq.mid - 1.8, -12, 12), 1);
      }
    }
    for (const id of TRACK_IDS) {
      const tt = targetSong.tracks?.[id];
      if (!tt) continue;
      const eq = ensureEq(tt, (id === 'kick' || id === 'bass') ? 24 : 120);
      if (id === 'lead') {
        tt.gain = round(clamp(tt.gain * 1.12, 0, 1.5), 3);
        eq.mid = round(clamp(eq.mid + 1.5, -12, 12), 1);
        eq.high = round(clamp(eq.high + 2.5, -12, 12), 1);
      } else if (id === 'pad' || id === 'arp') {
        tt.gain = round(clamp(tt.gain * 0.92, 0, 1.5), 3);
        eq.mid = round(clamp(eq.mid - 1.5, -12, 12), 1);
      }
    }
    return { changed: true, presetId: validPreset };
  }

  if (validPreset === 'club-sub') {
    tm.gain = round(clamp(tm.gain * 1.03, 0, 1.4), 3);
    tm.drive = round(clamp(tm.drive + 0.14, 0, 0.7), 3);
    for (const ta of targetAudio) {
      const eq = ensureEq(ta, isVocalStem(ta) ? 110 : 28);
      if (isBassStem(ta)) {
        ta.gain = round(clamp(ta.gain * 1.16, 0, 1.5), 3);
        eq.low = round(clamp(eq.low + 3.5, -12, 12), 1);
        eq.mid = round(clamp(eq.mid + 0.5, -12, 12), 1);
        ta.sidechain = round(clamp(Math.max(ta.sidechain, 0.45), 0, 1), 2);
      } else if (isDrumsStem(ta)) {
        ta.gain = round(clamp(ta.gain * 1.1, 0, 1.5), 3);
        eq.low = round(clamp(eq.low + 2.5, -12, 12), 1);
        eq.high = round(clamp(eq.high + 1.0, -12, 12), 1);
      } else if (isVocalStem(ta)) {
        eq.lowCut = round(clamp(Math.max(eq.lowCut, 100), 20, 1200), 0);
      } else {
        ta.sidechain = round(clamp(Math.max(ta.sidechain, 0.35), 0, 1), 2);
      }
    }
    for (const id of TRACK_IDS) {
      const tt = targetSong.tracks?.[id];
      if (!tt) continue;
      const eq = ensureEq(tt, (id === 'kick' || id === 'bass') ? 24 : 120);
      if (id === 'kick') {
        tt.gain = round(clamp(tt.gain * 1.12, 0, 1.5), 3);
        eq.low = round(clamp(eq.low + 3.0, -12, 12), 1);
        eq.high = round(clamp(eq.high + 1.0, -12, 12), 1);
      } else if (id === 'bass') {
        tt.gain = round(clamp(tt.gain * 1.14, 0, 1.5), 3);
        eq.low = round(clamp(eq.low + 3.2, -12, 12), 1);
        tt.sidechain = round(clamp(Math.max(tt.sidechain ?? 0, 0.75), 0, 1), 2);
      } else if (id === 'drums') {
        eq.low = round(clamp(eq.low + 1.5, -12, 12), 1);
        eq.high = round(clamp(eq.high + 1.2, -12, 12), 1);
      } else if (id === 'pad' || id === 'arp') {
        tt.sidechain = round(clamp(Math.max(tt.sidechain ?? 0, 0.55), 0, 1), 2);
      }
    }
    return { changed: true, presetId: validPreset };
  }

  // 'late-hall'
  tm.reverbReturn = round(clamp(tm.reverbReturn + 0.36, 0, 1.5), 3);
  tm.delayReturn = round(clamp(tm.delayReturn + 0.24, 0, 1.5), 3);
  tm.reverbDecay = round(clamp(Math.max(tm.reverbDecay ?? 3.2, 3.6), 1.0, 4.0), 2);
  for (const ta of targetAudio) {
    const eq = ensureEq(ta, isVocalStem(ta) ? 110 : 28);
    if (isDrumsStem(ta)) {
      ta.reverb = round(clamp(ta.reverb + 0.12, 0, 1.2), 2);
      eq.high = round(clamp(eq.high - 1.2, -12, 12), 1);
    } else if (isBassStem(ta)) {
      eq.low = round(clamp(eq.low + 1.5, -12, 12), 1);
      eq.high = round(clamp(eq.high - 1.5, -12, 12), 1);
    } else {
      ta.reverb = round(clamp(ta.reverb + 0.22, 0, 1.2), 2);
      ta.delay = round(clamp(ta.delay + 0.14, 0, 1.2), 2);
      eq.high = round(clamp(eq.high - 1.5, -12, 12), 1);
      ta.cutoff = Math.round(clamp(ta.cutoff * 0.78, 200, 20000));
    }
  }
  for (const id of TRACK_IDS) {
    const tt = targetSong.tracks?.[id];
    if (!tt) continue;
    const eq = ensureEq(tt, (id === 'kick' || id === 'bass') ? 24 : 120);
    if (id === 'pad' || id === 'arp' || id === 'lead') {
      tt.reverb = round(clamp(tt.reverb + 0.25, 0, 1.2), 2);
      tt.delay = round(clamp(tt.delay + 0.18, 0, 1.2), 2);
      eq.high = round(clamp(eq.high - 1.5, -12, 12), 1);
    } else if (id === 'drums') {
      tt.reverb = round(clamp(tt.reverb + 0.15, 0, 1.2), 2);
    }
  }
  return { changed: true, presetId: validPreset };
}

/**
 * Maps home-row keys `a s d f g h j k` to 8 consecutive in-scale notes starting at octave 3.
 */
export function getScaleKeyboardMap(rootPc, scaleName = 'minor') {
  const normRoot = ((Math.round(Number(rootPc) || 0) % 12) + 12) % 12;
  const intervals = SCALES[scaleName] || SCALES.minor;
  const baseMidi = 48 + normRoot; // Octave 3 (e.g. F3 = 53)

  return KEYBOARD_KEYS.map((key, idx) => {
    const octOffset = Math.floor(idx / intervals.length);
    const interval = intervals[idx % intervals.length];
    const midi = clamp(baseMidi + octOffset * 12 + interval, 0, 127);
    return {
      key,
      note: midiToNote(midi),
      midi
    };
  });
}

/**
 * Quantizes captured `{ note, timeMs, vel?, len? }` events into a step pattern
 * array of length `targetLen` containing `null` or `{ note, vel, len }`.
 */
export function quantizeCaptureToPattern(events, bpm, targetLen = 16) {
  const len = targetLen === 32 ? 32 : Math.max(1, Math.floor(Number(targetLen) || 16));
  const pattern = Array(len).fill(null);
  if (!Array.isArray(events) || events.length === 0) return pattern;

  const valid = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const midi = noteToMidi(ev.note);
    const timeMs = Number(ev.timeMs);
    if (midi === null || !Number.isFinite(timeMs)) continue;
    valid.push({
      midi,
      note: midiToNote(midi),
      timeMs,
      vel: round(clamp(Number(ev.vel ?? 0.82), 0.1, 1), 2),
      len: round(clamp(Number(ev.len ?? 0.85), 0.25, 4), 2)
    });
  }
  if (valid.length === 0) return pattern;

  valid.sort((a, b) => a.timeMs - b.timeMs);
  const safeBpm = clamp(Number(bpm) || 126, 60, 200);
  const stepMs = (60000 / safeBpm) / 4;
  const t0 = valid[0].timeMs;

  for (const ev of valid) {
    const relMs = Math.max(0, ev.timeMs - t0);
    const idx = Math.round(relMs / stepMs) % len;
    pattern[idx] = {
      note: ev.note,
      vel: ev.vel,
      len: ev.len
    };
  }
  return pattern;
}
