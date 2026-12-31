// Shared song configuration schema validator, music-theory scale helpers & automation evaluator.
// Used identically by the Node server/CLI and the browser Studio UI.

export const TRACK_IDS = ['kick', 'drums', 'bass', 'arp', 'pad', 'lead'];
export const DRUM_LANES = ['clap', 'ch', 'oh', 'perc'];
export const SIDECHAIN_CURVES = ['tight', 'pump', 'offbeat', 'gentle'];
export const AUTOMATION_PARAMS = ['cutoff', 'resonance', 'reverb', 'delay', 'gain'];
export const AUTOMATION_SCOPES = ['audio', 'synth', 'master'];

export const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
};

export const ROOT_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

const NOTE_OFFSETS = {
  C: 0, 'C#': 1, Db: 1,
  D: 2, 'D#': 3, Eb: 3,
  E: 4,
  F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8,
  A: 9, 'A#': 10, Bb: 10,
  B: 11
};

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
  return `${ROOT_NAMES[clamped % 12]}${octave}`;
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteToFreq(note) {
  const midi = noteToMidi(note);
  return midi === null ? null : midiToFreq(midi);
}

export function parseKeyString(keyStr) {
  if (typeof keyStr !== 'string') return { root: 'F', rootPc: 5, scale: 'minor' };
  const m = /^\s*([A-Ga-g])([#b]?)\s*(.*)$/.exec(keyStr);
  if (!m) return { root: 'F', rootPc: 5, scale: 'minor' };
  const rootKey = m[1].toUpperCase() + m[2];
  const rootPc = NOTE_OFFSETS[rootKey] ?? 5;
  const rest = (m[3] || '').toLowerCase();
  let scale = 'minor';
  if (rest.includes('phrygian')) scale = 'phrygian';
  else if (rest.includes('dorian')) scale = 'dorian';
  else if (rest.includes('harmonic')) scale = 'harmonicMinor';
  else if (rest.includes('maj') && !rest.includes('min')) scale = 'major';
  else if (rest.includes('chrom')) scale = 'chromatic';
  return { root: ROOT_NAMES[rootPc], rootPc, scale };
}

export function isMidiInScale(midi, rootPc, scaleName = 'minor') {
  const intervals = SCALES[scaleName] || SCALES.minor;
  const rel = (((midi % 12) - (rootPc % 12)) + 12) % 12;
  return intervals.includes(rel);
}

export function evaluateAutomationLane(lane, barPos) {
  if (!lane || !Array.isArray(lane.points) || lane.points.length === 0) return null;
  const pts = [...lane.points].sort((a, b) => a.bar - b.bar);
  if (barPos <= pts[0].bar) return pts[0].value;
  const last = pts[pts.length - 1];
  if (barPos >= last.bar) return last.value;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (barPos >= a.bar && barPos <= b.bar) {
      const span = b.bar - a.bar;
      if (span <= 1e-6) return b.value;
      const t = (barPos - a.bar) / span;
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}

export function evaluateAutomation(song, trackId, param, barPos, scope = null) {
  if (!song || !Array.isArray(song.automation)) return null;
  for (const lane of song.automation) {
    if (lane && lane.enabled !== false && lane.track === trackId && lane.param === param) {
      if (scope && lane.scope && lane.scope !== scope) continue;
      return evaluateAutomationLane(lane, barPos);
    }
  }
  return null;
}

export function computeTotalBars(song) {
  if (!song || !Array.isArray(song.arrangement)) return 0;
  return song.arrangement.reduce((sum, sec) => sum + (Number(sec?.bars) || 0), 0);
}

export function computeSongDurationSec(song) {
  const bars = computeTotalBars(song);
  const bpm = Number(song?.bpm) || 126;
  const gridDur = (bars * 4 * 60) / bpm;
  const audioDur = Number(song?.audioDurationSec) || 0;
  return Math.max(gridDur, audioDur);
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

      if (tr.sidechainCurve !== undefined && !SIDECHAIN_CURVES.includes(tr.sidechainCurve)) {
        errors.push(`tracks.${id}.sidechainCurve 必须是 ${SIDECHAIN_CURVES.join('/')} 之一`);
      }

      if (tr.eq !== undefined) {
        if (!isPlainObject(tr.eq)) {
          errors.push(`tracks.${id}.eq 必须是对象`);
        } else {
          if (tr.eq.lowCut !== undefined && (typeof tr.eq.lowCut !== 'number' || tr.eq.lowCut < 20 || tr.eq.lowCut > 1200)) {
            errors.push(`tracks.${id}.eq.lowCut 必须在 20–1200 Hz 之间`);
          }
          for (const band of ['low', 'mid', 'high']) {
            if (tr.eq[band] !== undefined && (typeof tr.eq[band] !== 'number' || tr.eq[band] < -12 || tr.eq[band] > 12)) {
              errors.push(`tracks.${id}.eq.${band} 必须在 -12 到 +12 dB 之间`);
            }
          }
        }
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

  let totalBars = 0;
  if (!Array.isArray(song.arrangement) || song.arrangement.length === 0) {
    errors.push('arrangement 必须是非空段落数组');
  } else {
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
    if (totalBars > 512) {
      errors.push(`总小节数 ${totalBars} 超过上限 512`);
    }
  }

  const audioTrackIds = new Set();
  if (song.audioTracks !== undefined) {
    if (!Array.isArray(song.audioTracks)) {
      errors.push('audioTracks 必须是音频分轨数组');
    } else {
      song.audioTracks.forEach((at, idx) => {
        if (!isPlainObject(at)) {
          errors.push(`audioTracks[${idx}] 必须是对象`);
          return;
        }
        if (typeof at.id !== 'string' || !at.id.trim()) {
          errors.push(`audioTracks[${idx}].id 必须是非空字符串`);
        } else {
          audioTrackIds.add(at.id);
        }
        if (typeof at.src !== 'string' || !at.src.trim()) {
          errors.push(`audioTracks[${idx}].src 缺少音频路径`);
        }
        if (at.gain !== undefined && (typeof at.gain !== 'number' || at.gain < 0 || at.gain > 1.5)) {
          errors.push(`audioTracks[${idx}].gain 必须在 0–1.5 之间`);
        }
        if (at.sidechainCurve !== undefined && !SIDECHAIN_CURVES.includes(at.sidechainCurve)) {
          errors.push(`audioTracks[${idx}].sidechainCurve 必须是 ${SIDECHAIN_CURVES.join('/')} 之一`);
        }
        if (at.eq !== undefined && isPlainObject(at.eq)) {
          if (at.eq.lowCut !== undefined && (typeof at.eq.lowCut !== 'number' || at.eq.lowCut < 20 || at.eq.lowCut > 1200)) {
            errors.push(`audioTracks[${idx}].eq.lowCut 必须在 20–1200 Hz 之间`);
          }
          for (const band of ['low', 'mid', 'high']) {
            if (at.eq[band] !== undefined && (typeof at.eq[band] !== 'number' || at.eq[band] < -12 || at.eq[band] > 12)) {
              errors.push(`audioTracks[${idx}].eq.${band} 必须在 -12 到 +12 dB 之间`);
            }
          }
        }
      });
    }
  }

  if (song.lyrics !== undefined && !isPlainObject(song.lyrics)) {
    errors.push('lyrics 必须是对象（包含 src / content / offsetSec）');
  }

  if (song.automation !== undefined) {
    if (!Array.isArray(song.automation)) {
      errors.push('automation 必须是数组');
    } else {
      song.automation.forEach((lane, idx) => {
        if (!isPlainObject(lane)) {
          errors.push(`automation[${idx}] 必须是对象`);
          return;
        }
        if (lane.scope !== undefined && !AUTOMATION_SCOPES.includes(lane.scope)) {
          errors.push(`automation[${idx}].scope 必须是 ${AUTOMATION_SCOPES.join('/')} 之一`);
        } else if (lane.scope === 'audio') {
          if (!audioTrackIds.has(lane.track)) {
            errors.push(`automation[${idx}].track 在 scope="audio" 下必须是已定义的 audioTracks id: ${lane.track}`);
          }
        } else if (lane.scope === 'synth') {
          if (!TRACK_IDS.includes(lane.track)) {
            errors.push(`automation[${idx}].track 在 scope="synth" 下必须是合成器轨道: ${lane.track}`);
          }
        } else if (lane.scope === 'master') {
          if (lane.track !== 'master') {
            errors.push(`automation[${idx}].track 在 scope="master" 下必须是 "master": ${lane.track}`);
          }
        } else if (!TRACK_IDS.includes(lane.track) && lane.track !== 'master' && !audioTrackIds.has(lane.track)) {
          errors.push(`automation[${idx}].track 无效: ${lane.track}`);
        }
        if (!AUTOMATION_PARAMS.includes(lane.param)) {
          errors.push(`automation[${idx}].param 必须是 ${AUTOMATION_PARAMS.join('/')} 之一`);
        }
        if (typeof lane.min !== 'number' || typeof lane.max !== 'number' || lane.min >= lane.max) {
          errors.push(`automation[${idx}] 的 min/max 范围无效`);
        }
        if (!Array.isArray(lane.points) || lane.points.length < 2) {
          errors.push(`automation[${idx}].points 至少需要 2 个控制点`);
        } else {
          lane.points.forEach((pt, pIdx) => {
            if (!isPlainObject(pt) || typeof pt.bar !== 'number' || pt.bar < 0 || typeof pt.value !== 'number' || !Number.isFinite(pt.value)) {
              errors.push(`automation[${idx}].points[${pIdx}] 缺少有效 bar/value`);
            }
          });
        }
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

export function isValidSongSlug(raw) {
  if (typeof raw !== 'string') return false;
  return /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(raw);
}

export const MAX_FOLDER_DEPTH = 8;
export const MAX_FOLDER_LENGTH = 240;

const INVALID_FOLDER_CHARS_RE = /[\\\x00-\x1f\x7f:*?"<>|]/;

export function normalizeFolderPath(raw) {
  if (typeof raw !== 'string') return null;
  if (INVALID_FOLDER_CHARS_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed.startsWith('/') || trimmed.endsWith('/')) return null;
  const rawParts = trimmed.split('/');
  if (rawParts.length > MAX_FOLDER_DEPTH) return null;
  const parts = [];
  for (const part of rawParts) {
    const seg = part.trim();
    if (!seg) return null;
    if (seg === '.' || seg === '..' || seg.startsWith('.')) return null;
    if (seg.toLowerCase().endsWith('.json')) return null;
    parts.push(seg);
  }
  const normalized = parts.join('/');
  if (normalized.length > MAX_FOLDER_LENGTH) return null;
  return normalized;
}

export function isValidFolderPath(raw) {
  return normalizeFolderPath(raw) !== null;
}

export function songHasEffectiveNotes(song) {
  if (!isPlainObject(song) || !Array.isArray(song.arrangement) || !isPlainObject(song.tracks)) {
    return false;
  }
  for (const sec of song.arrangement) {
    if (!isPlainObject(sec) || !isPlainObject(sec.tracks)) continue;
    for (const [trId, patName] of Object.entries(sec.tracks)) {
      if (typeof patName !== 'string' || !patName.trim()) continue;
      const pat = song.tracks[trId]?.patterns?.[patName];
      if (!pat) continue;
      if (trId === 'kick') {
        if (Array.isArray(pat) && pat.some((v) => typeof v === 'number' && v > 0)) return true;
      } else if (trId === 'drums') {
        if (
          isPlainObject(pat) &&
          DRUM_LANES.some((lane) => Array.isArray(pat[lane]) && pat[lane].some((v) => typeof v === 'number' && v > 0))
        ) {
          return true;
        }
      } else if (trId === 'pad') {
        if (
          Array.isArray(pat) &&
          pat.some((ev) => isPlainObject(ev) && Array.isArray(ev.notes) && ev.notes.some((n) => noteToMidi(n) !== null))
        ) {
          return true;
        }
      } else if (trId === 'bass' || trId === 'arp' || trId === 'lead') {
        if (
          Array.isArray(pat) &&
          pat.some((step) => {
            if (step === null || step === undefined) return false;
            const noteVal = typeof step === 'string' ? step : step?.note;
            return noteToMidi(noteVal) !== null;
          })
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function sanitizeSlug(name) {
  return String(name || 'untitled')
    .toLowerCase()
    .replace(/\.json$/i, '')
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
}

const IMPORT_AUDIO_EXT_RE = /\.(wav|flac|mp3|m4a|ogg|aac|aiff|wma|json)$/i;

function randomSlugSuffix(len = 4) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint8Array(len);
    cryptoObj.getRandomValues(buf);
    let out = '';
    for (let i = 0; i < len; i++) {
      out += alphabet[buf[i] % alphabet.length];
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

export function makeImportSlug(rawTitle, existingSlugs = new Set()) {
  const existing = new Set();
  if (existingSlugs && typeof existingSlugs[Symbol.iterator] === 'function') {
    for (const s of existingSlugs) {
      existing.add(String(s).toLowerCase());
    }
  }

  const stripped = String(rawTitle || '').trim().replace(IMPORT_AUDIO_EXT_RE, '');
  let base = stripped
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^_+/, '')
    .replace(/-{2,}/g, '-');

  if (!base || base === 'untitled' || !/^[a-z0-9]/.test(base)) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    base = `import-${y}${m}${d}-${randomSlugSuffix(4)}`;
  }

  base = base.slice(0, 56).replace(/[-_]+$/, '') || `import-${randomSlugSuffix(4)}`;
  let candidate = base;
  let counter = 2;
  while (existing.has(candidate.toLowerCase()) || !isValidSongSlug(candidate)) {
    const suffix = `-${counter}`;
    const trimmedBase = base.slice(0, 64 - suffix.length).replace(/[-_]+$/, '') || 'import';
    candidate = `${trimmedBase}${suffix}`;
    counter += 1;
  }
  return candidate;
}

const IMPORT_ROLE_META = {
  vocal: { baseId: 'vocals', role: 'vocal', color: '#2dd4bf', defaultLabel: 'Lead Vocal', lowCut: 75, reverb: 0.04 },
  vocals: { baseId: 'vocals', role: 'vocal', color: '#2dd4bf', defaultLabel: 'Lead Vocal', lowCut: 75, reverb: 0.04 },
  drums: { baseId: 'drums', role: 'drums', color: '#f59e0b', defaultLabel: 'Drums & Perc', lowCut: 28, reverb: 0 },
  bass: { baseId: 'bass', role: 'bass', color: '#38bdf8', defaultLabel: 'Sub & Bass', lowCut: 26, reverb: 0 },
  other: { baseId: 'other', role: 'backing', color: '#a78bfa', defaultLabel: 'Other / Synth', lowCut: 32, reverb: 0.04 },
  backing: { baseId: 'backing', role: 'backing', color: '#a78bfa', defaultLabel: 'Backing', lowCut: 80, reverb: 0.04 },
  full: { baseId: 'full', role: 'backing', color: '#2dd4bf', defaultLabel: 'Full Mix', lowCut: 24, reverb: 0 }
};

const IMPORT_SECTION_NAMES = [
  'Intro',
  'Verse 1',
  'Chorus 1',
  'Verse 2',
  'Chorus 2',
  'Bridge',
  'Drop',
  'Break',
  'Final Chorus',
  'Outro'
];

const IMPORT_SECTION_COLORS = [
  '#52525b',
  '#0d9488',
  '#d97706',
  '#3b82f6',
  '#f59e0b',
  '#8b5cf6',
  '#ea580c'
];

function buildImportArrangement(totalBars) {
  const clamped = Math.max(4, Math.min(512, Math.round(totalBars)));
  if (clamped <= 32) {
    return [{
      name: 'Main',
      bars: clamped,
      color: '#0d9488',
      tracks: {},
      filterStart: 1,
      filterEnd: 1
    }];
  }

  const maxPerSec = 32;
  const count = Math.ceil(clamped / maxPerSec);
  const baseBars = Math.floor(clamped / count);
  let remainder = clamped - baseBars * count;
  const arrangement = [];
  for (let i = 0; i < count; i++) {
    const bars = baseBars + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    let name = IMPORT_SECTION_NAMES[i] || `Section ${i + 1}`;
    if (i === count - 1 && count > 1) name = 'Outro';
    arrangement.push({
      name,
      bars,
      color: IMPORT_SECTION_COLORS[i % IMPORT_SECTION_COLORS.length],
      tracks: {},
      filterStart: 1,
      filterEnd: 1
    });
  }
  return arrangement;
}

export function buildImportedSong({ title, bpm = 120, durationSec = 60, tracks = [] } = {}) {
  const safeTitle = String(title || '').trim() || 'Imported Track';
  const rawBpm = Number(bpm);
  const safeBpm = Number.isFinite(rawBpm) ? Math.max(60, Math.min(200, Math.round(rawBpm * 10) / 10)) : 120;
  const rawDur = Number(durationSec);
  const safeDurationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur * 100) / 100 : 60;

  const barSec = (60 / safeBpm) * 4;
  const totalBars = Math.max(4, Math.min(512, Math.ceil(safeDurationSec / barSec)));

  const usedIds = new Set();
  const audioTracks = [];
  const inputTracks = Array.isArray(tracks) ? tracks : [];
  for (const tr of inputTracks) {
    if (!tr || typeof tr.src !== 'string' || !tr.src.trim()) continue;
    const rawRole = String(tr.role || 'backing').toLowerCase();
    const meta = IMPORT_ROLE_META[rawRole] || IMPORT_ROLE_META.backing;

    let baseId;
    if (meta.role === 'vocal') {
      baseId = 'vocals';
    } else if (typeof tr.id === 'string' && tr.id.trim()) {
      baseId = tr.id.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || meta.baseId;
    } else {
      baseId = meta.baseId;
    }

    let finalId = baseId;
    let idx = 2;
    while (usedIds.has(finalId)) {
      finalId = `${baseId}-${idx}`;
      idx += 1;
    }
    usedIds.add(finalId);

    const color = typeof tr.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(tr.color)
      ? tr.color
      : meta.color;
    const label = typeof tr.label === 'string' && tr.label.trim()
      ? tr.label.trim()
      : meta.defaultLabel;

    audioTracks.push({
      id: finalId,
      label,
      role: meta.role,
      color,
      src: tr.src.trim(),
      gain: typeof tr.gain === 'number' && tr.gain >= 0 && tr.gain <= 1.5 ? tr.gain : 1,
      pan: typeof tr.pan === 'number' && tr.pan >= -1 && tr.pan <= 1 ? tr.pan : 0,
      reverb: typeof tr.reverb === 'number' ? Math.max(0, Math.min(1, tr.reverb)) : meta.reverb,
      delay: typeof tr.delay === 'number' ? Math.max(0, Math.min(1, tr.delay)) : 0,
      sidechain: 0,
      sidechainCurve: 'pump',
      cutoff: 20000,
      resonance: 0.7,
      offsetSec: Number.isFinite(Number(tr.offsetSec)) ? Number(tr.offsetSec) : 0,
      muted: Boolean(tr.muted),
      solo: Boolean(tr.solo),
      eq: {
        lowCut: meta.lowCut,
        low: 0,
        mid: 0,
        high: 0
      }
    });
  }

  return {
    title: safeTitle,
    artist: 'Local Import',
    genre: 'Imported Audio',
    key: 'C minor',
    bpm: safeBpm,
    swing: 0,
    audioDurationSec: safeDurationSec,
    master: {
      gain: 0.94,
      drive: 0,
      reverbDecay: 2.8,
      reverbReturn: 0.35,
      delayFeedback: 0.3,
      delayReturn: 0.25
    },
    audioTracks,
    lyrics: {
      offsetSec: 0
    },
    tracks: {
      kick: {
        label: '909 Kick (叠轨)',
        gain: 0.9,
        pan: 0,
        reverb: 0.02,
        delay: 0,
        muted: true,
        solo: false,
        synth: { pitchStart: 160, pitchEnd: 44, punch: 0.045, decay: 0.36, click: 0.35, drive: 0.28 },
        patterns: { A: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
        eq: { lowCut: 26, low: 1, mid: -1, high: 0.5 }
      },
      drums: {
        label: 'Drums (叠轨)',
        gain: 0.72,
        pan: 0,
        reverb: 0.2,
        delay: 0.08,
        muted: true,
        solo: false,
        synth: { clapDecay: 0.2, clapTone: 1350, chDecay: 0.036, ohDecay: 0.24, hatTone: 8200, percPitch: 520 },
        patterns: {
          A: {
            clap: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            ch: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            oh: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            perc: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
          }
        },
        eq: { lowCut: 160, low: 0, mid: 0.5, high: 1.5 }
      },
      bass: {
        label: 'Sub Bass (叠轨)',
        gain: 0.8,
        pan: 0,
        reverb: 0.03,
        delay: 0,
        sidechain: 0.75,
        sidechainCurve: 'pump',
        muted: true,
        solo: false,
        synth: { cutoff: 260, envAmount: 1100, resonance: 3.2, decay: 0.18, detune: 10, subMix: 0.7, drive: 0.2 },
        patterns: { A: [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null] },
        eq: { lowCut: 28, low: 1.5, mid: 0, high: -1 }
      },
      arp: {
        label: 'Shimmer Arp (叠轨)',
        gain: 0.65,
        pan: 0,
        reverb: 0.6,
        delay: 0.65,
        sidechain: 0.5,
        sidechainCurve: 'pump',
        muted: true,
        solo: false,
        synth: { cutoff: 1100, envAmount: 2800, resonance: 3.2, decay: 0.22, detune: 14, shimmer: 0.4 },
        patterns: { A: [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null] },
        eq: { lowCut: 200, low: -1.5, mid: 1, high: 2 }
      },
      pad: {
        label: 'Supersaw Pad (叠轨)',
        gain: 0.58,
        pan: 0,
        reverb: 0.82,
        delay: 0.2,
        sidechain: 0.7,
        sidechainCurve: 'pump',
        muted: true,
        solo: false,
        synth: { cutoff: 1200, resonance: 1.6, detune: 20, attack: 0.6, release: 1.2 },
        patterns: { A: [] },
        eq: { lowCut: 170, low: -1, mid: 0, high: 1.5 }
      },
      lead: {
        label: 'Airy Lead (叠轨)',
        gain: 0.6,
        pan: 0,
        reverb: 0.7,
        delay: 0.65,
        sidechain: 0.4,
        sidechainCurve: 'gentle',
        muted: true,
        solo: false,
        synth: { cutoff: 2400, envAmount: 2200, resonance: 2.5, detune: 12, attack: 0.02, release: 0.35, vibrato: 8 },
        patterns: { A: [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null] },
        eq: { lowCut: 240, low: -1, mid: 1.5, high: 2 }
      }
    },
    arrangement: buildImportArrangement(totalBars),
    automation: []
  };
}
