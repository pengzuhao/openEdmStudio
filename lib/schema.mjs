// Shared song configuration schema validator & music-theory helpers.
// Used identically by the Node server/CLI and the browser Studio UI.

export const TRACK_IDS = ['kick', 'drums', 'bass', 'arp', 'pad', 'lead'];
export const DRUM_LANES = ['clap', 'ch', 'oh', 'perc'];

const NOTE_OFFSETS = {
  C: 0, 'C#': 1, Db: 1,
  D: 2, 'D#': 3, Eb: 3,
  E: 4,
  F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8,
  A: 9, 'A#': 10, Bb: 10,
  B: 11
};

const MIDI_NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function noteToMidi(note) {
  if (typeof note === 'number' && Number.isInteger(note) && note >= 0 && note <= 127) {
    return note;
  }
  if (typeof note !== 'string') return null;
  const trimmed = note.trim();
  const match = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(trimmed);
  if (!match) return null;
  const letter = match[1].toUpperCase();
  const accidental = match[2];
  const octave = parseInt(match[3], 10);
  const key = letter + accidental;
  if (!(key in NOTE_OFFSETS)) return null;
  const midi = (octave + 1) * 12 + NOTE_OFFSETS[key];
  if (midi < 0 || midi > 127) return null;
  return midi;
}

export function midiToNote(midi) {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  return `${MIDI_NOTE_NAMES[clamped % 12]}${octave}`;
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteToFreq(note) {
  const midi = noteToMidi(note);
  return midi === null ? null : midiToFreq(midi);
}

export function computeTotalBars(song) {
  if (!song || !Array.isArray(song.arrangement)) return 0;
  return song.arrangement.reduce((sum, sec) => sum + (Number(sec?.bars) || 0), 0);
}

export function computeSongDurationSec(song) {
  const bars = computeTotalBars(song);
  const bpm = Number(song?.bpm) || 126;
  return (bars * 4 * 60) / bpm;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function validateSong(song) {
  const errors = [];

  if (!isPlainObject(song)) {
    return { valid: false, errors: ['根配置必须是 JSON 对象'] };
  }

  if (typeof song.title !== 'string' || !song.title.trim()) {
    errors.push('title 必须是非空字符串');
  }

  if (typeof song.bpm !== 'number' || !Number.isFinite(song.bpm) || song.bpm < 60 || song.bpm > 200) {
    errors.push('bpm 必须是 60–200 之间的数字');
  }

  if (song.swing !== undefined) {
    if (typeof song.swing !== 'number' || song.swing < 0 || song.swing > 0.35) {
      errors.push('swing 必须是 0–0.35 之间的数字');
    }
  }

  if (!isPlainObject(song.master)) {
    errors.push('master 配置缺失（需要 gain/reverb/delay/drive 等参数）');
  }

  if (!isPlainObject(song.tracks)) {
    errors.push('tracks 配置缺失');
  } else {
    for (const id of TRACK_IDS) {
      const tr = song.tracks[id];
      if (!isPlainObject(tr)) {
        errors.push(`tracks.${id} 缺失`);
        continue;
      }
      if (typeof tr.gain !== 'number' || tr.gain < 0 || tr.gain > 1.5) {
        errors.push(`tracks.${id}.gain 必须在 0–1.5 之间`);
      }
      if (!isPlainObject(tr.patterns) || Object.keys(tr.patterns).length === 0) {
        errors.push(`tracks.${id}.patterns 必须至少包含一个样式（如 A）`);
        continue;
      }

      for (const [patName, pat] of Object.entries(tr.patterns)) {
        if (id === 'kick') {
          if (!Array.isArray(pat) || pat.length !== 16) {
            errors.push(`tracks.kick.patterns.${patName} 必须是长度为 16 的力度数组`);
          }
        } else if (id === 'drums') {
          if (!isPlainObject(pat)) {
            errors.push(`tracks.drums.patterns.${patName} 必须是包含 clap/ch/oh/perc 的对象`);
          } else {
            for (const lane of DRUM_LANES) {
              if (pat[lane] !== undefined && (!Array.isArray(pat[lane]) || pat[lane].length !== 16)) {
                errors.push(`tracks.drums.patterns.${patName}.${lane} 必须是长度为 16 的数组`);
              }
            }
          }
        } else if (id === 'pad') {
          if (!Array.isArray(pat)) {
            errors.push(`tracks.pad.patterns.${patName} 必须是和弦事件数组`);
          } else {
            pat.forEach((ev, idx) => {
              if (!isPlainObject(ev) || !Array.isArray(ev.notes) || ev.notes.length === 0) {
                errors.push(`tracks.pad.patterns.${patName}[${idx}] 缺少有效 notes 数组`);
              } else {
                for (const n of ev.notes) {
                  if (noteToMidi(n) === null) {
                    errors.push(`tracks.pad.patterns.${patName}[${idx}] 包含无效音名: ${n}`);
                  }
                }
              }
            });
          }
        } else {
          // bass, arp, lead: 16-step or 32-step array of null | { note, vel, len } | string
          if (!Array.isArray(pat) || (pat.length !== 16 && pat.length !== 32)) {
            errors.push(`tracks.${id}.patterns.${patName} 必须是长度为 16 或 32 的步进数组`);
          } else {
            pat.forEach((step, idx) => {
              if (step === null || step === undefined) return;
              const noteVal = typeof step === 'string' ? step : step?.note;
              if (noteToMidi(noteVal) === null) {
                errors.push(`tracks.${id}.patterns.${patName}[${idx}] 包含无效音名: ${noteVal}`);
              }
            });
          }
        }
      }
    }
  }

  if (!Array.isArray(song.arrangement) || song.arrangement.length === 0) {
    errors.push('arrangement 必须是非空段落数组');
  } else {
    let totalBars = 0;
    song.arrangement.forEach((sec, idx) => {
      if (!isPlainObject(sec)) {
        errors.push(`arrangement[${idx}] 必须是对象`);
        return;
      }
      if (typeof sec.name !== 'string' || !sec.name.trim()) {
        errors.push(`arrangement[${idx}].name 不能为空`);
      }
      if (!Number.isInteger(sec.bars) || sec.bars < 1 || sec.bars > 64) {
        errors.push(`arrangement[${idx}].bars 必须是 1–64 之间的整数`);
      } else {
        totalBars += sec.bars;
      }
      if (isPlainObject(sec.tracks) && isPlainObject(song.tracks)) {
        for (const [trId, patName] of Object.entries(sec.tracks)) {
          if (!patName) continue;
          if (!TRACK_IDS.includes(trId)) {
            errors.push(`arrangement[${idx}].tracks 包含未知轨道: ${trId}`);
          } else if (song.tracks[trId]?.patterns && !song.tracks[trId].patterns[patName]) {
            errors.push(`arrangement[${idx}].tracks.${trId} 引用了不存在的样式 "${patName}"`);
          }
        }
      }
    });
    if (totalBars > 256) {
      errors.push(`总小节数 ${totalBars} 超过上限 256`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function sanitizeSlug(name) {
  return String(name || 'untitled')
    .toLowerCase()
    .replace(/\.json$/i, '')
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
}
