// Unified client-side state store for OpenEdmStudio.
// Pure ESM, zero build step, zero external dependencies.

import { songHasEffectiveNotes, normalizeFolderPath } from '/lib/schema.mjs';

const MAX_HISTORY = 50;

export const VALID_TIERS = ['beginner', 'standard', 'pro'];
export const DEFAULT_MACROS = Object.freeze({ energy: 50, space: 50, warmth: 50, pump: 50 });

export const state = {
  // Workspace tier & layout
  tier: 'standard',          // 'beginner' | 'standard' | 'pro'
  drawerTab: null,           // null | 'lyrics' | 'chords' | 'json' (strictly mutually exclusive)
  proTab: 'studio',          // 'studio' | 'master'
  macroOpen: true,           // macro strip visibility in standard/pro tiers

  // Song catalog, multi-level folder library & active song
  songsList: [],
  foldersList: [],
  currentSlug: null,
  currentFolder: '',
  libSelectedFolder: '',
  libSearch: '',
  expandedFolders: new Set(),
  libraryOpen: false,
  song: null,
  dirty: false,
  lastSavedJson: '',

  // Macros (0..100, neutral 50) & Mix Presets
  macros: { ...DEFAULT_MACROS },
  macroBaseSong: null,
  initialSongSnapshot: null,
  activeMixPreset: 'original',
  activeChordProg: 'melodic-dark',

  // Selection & panels
  selectedTrack: 'bass',
  selectedPattern: 'A',
  inspectorTab: 'synth',     // 'synth' | 'eq' | 'sidechain'
  seqMode: 'all',            // 'all' | 'single'
  matrixOpen: true,
  autoOpen: true,
  selectedAutoId: null,
  synthOverlayExpanded: false,
  beginnerSynthExpanded: false,
  beginnerPatternExpanded: false,
  topbarMoreOpen: false,
  patternBarPage: 0,
  waveformZoom: 1,           // 1 | 2 | 4

  // Live Keyboard Synth & Flashback Capture
  keySynthEnabled: false,
  captureEvents: [],         // [{ note, timeMs }] within recent 16 beats

  // Pro Master Console A/B & MIDI
  masterBypass: false,
  midiConnected: false,

  // Transport & playback position
  activeSectionIndex: 0,
  activeStep: -1,
  activeBar: 0,
  loopSectionIndex: null,
  regionLoop: null,          // { startSec, endSec } | null
  currentSec: 0,
  isDecodingStems: false,

  // Lyrics
  lyricLines: [],
  lyricRawText: '',
  activeLyricIdx: -1,

  // Piano Roll + Scale Lock + Ghost Notes
  scaleRootPc: 5,            // F
  scaleName: 'minor',
  foldScale: true,
  ghostNotes: true,
  defaultNoteLen: 0.85,

  // Per-slot A/B Snapshots & Independent Undo/Redo Stacks
  abSlot: 'A',
  abSnapshots: { A: null, B: null },
  abHistory: {
    A: { undo: [], redo: [] },
    B: { undo: [], redo: [] }
  },
  lastCommittedJson: '',
  historyTimer: null
};

export function getActiveHistory() {
  if (!state.abHistory[state.abSlot]) {
    state.abHistory[state.abSlot] = { undo: [], redo: [] };
  }
  return state.abHistory[state.abSlot];
}

export function computeDirty(song = state.song) {
  if (!song || !state.lastSavedJson) return false;
  try {
    return JSON.stringify(song) !== state.lastSavedJson;
  } catch {
    return true;
  }
}

export function syncDirtyFlag() {
  state.dirty = computeDirty(state.song);
  return state.dirty;
}

export function captureMacroBase(song = state.song, resetValues = true) {
  if (!song) {
    state.macroBaseSong = null;
    return;
  }
  state.macroBaseSong = structuredClone(song);
  if (resetValues) {
    state.macros = { ...DEFAULT_MACROS };
    state.activeMixPreset = 'original';
  }
}

export function resetHistory(song) {
  clearTimeout(state.historyTimer);
  state.historyTimer = null;
  const snap = JSON.stringify(song);
  state.lastSavedJson = snap;
  state.lastCommittedJson = snap;
  state.initialSongSnapshot = snap;
  state.dirty = false;
  state.abSlot = 'A';
  state.abSnapshots = { A: snap, B: null };
  state.abHistory = {
    A: { undo: [], redo: [] },
    B: { undo: [], redo: [] }
  };
  captureMacroBase(song, true);
}

export function commitHistoryNow() {
  clearTimeout(state.historyTimer);
  state.historyTimer = null;
  if (!state.song) return false;
  const nowJson = JSON.stringify(state.song);
  if (nowJson === state.lastCommittedJson) {
    syncDirtyFlag();
    return false;
  }
  const hist = getActiveHistory();
  if (state.lastCommittedJson) {
    hist.undo.push(state.lastCommittedJson);
    if (hist.undo.length > MAX_HISTORY) hist.undo.shift();
  }
  state.lastCommittedJson = nowJson;
  hist.redo = [];
  state.abSnapshots[state.abSlot] = nowJson;
  syncDirtyFlag();
  return true;
}

export function scheduleHistoryCommit(delayMs = 300, onCommitted = null) {
  clearTimeout(state.historyTimer);
  state.historyTimer = setTimeout(() => {
    const changed = commitHistoryNow();
    if (onCommitted) onCommitted(changed);
  }, delayMs);
}

export function undoHistory() {
  commitHistoryNow();
  const hist = getActiveHistory();
  if (hist.undo.length === 0) return null;
  const prev = hist.undo.pop();
  hist.redo.push(state.lastCommittedJson);
  state.lastCommittedJson = prev;
  state.abSnapshots[state.abSlot] = prev;
  return prev;
}

export function redoHistory() {
  const hist = getActiveHistory();
  if (hist.redo.length === 0) return null;
  const next = hist.redo.pop();
  hist.undo.push(state.lastCommittedJson);
  state.lastCommittedJson = next;
  state.abSnapshots[state.abSlot] = next;
  return next;
}

export function canUndo() {
  return getActiveHistory().undo.length > 0;
}

export function canRedo() {
  return getActiveHistory().redo.length > 0;
}

export function switchAbSlot(slot) {
  if (!state.song || (slot !== 'A' && slot !== 'B') || slot === state.abSlot) {
    return null;
  }
  commitHistoryNow();
  state.abSnapshots[state.abSlot] = JSON.stringify(state.song);
  state.abSlot = slot;

  if (!state.abSnapshots[slot]) {
    const snap = JSON.stringify(state.song);
    state.abSnapshots[slot] = snap;
    state.lastCommittedJson = snap;
    // Start target slot with a fresh independent history stack
    state.abHistory[slot] = { undo: [], redo: [] };
    return { cloned: true, json: snap };
  }

  state.lastCommittedJson = state.abSnapshots[slot];
  return { cloned: false, json: state.abSnapshots[slot] };
}

export function copyAbSlotToOther() {
  if (!state.song) return null;
  commitHistoryNow();
  const target = state.abSlot === 'A' ? 'B' : 'A';
  const snap = JSON.stringify(state.song);
  state.abSnapshots[target] = snap;
  state.abHistory[target] = { undo: [], redo: [] };
  return target;
}

export function markSaved(song, slug, folder = state.currentFolder) {
  const snap = JSON.stringify(song);
  state.currentSlug = slug;
  state.currentFolder = normalizeFolderPath(folder) ?? '';
  state.lastSavedJson = snap;
  state.lastCommittedJson = snap;
  state.initialSongSnapshot = snap;
  state.abSnapshots[state.abSlot] = snap;
  state.dirty = false;
}

/**
 * Pure helper for Save As: clones song via structuredClone so the active
 * in-memory state.song is NEVER mutated if the PUT request fails.
 */
export function prepareSaveAsClone(song, newSlug, customTitle = null) {
  const cloned = structuredClone(song);
  const trimmedTitle = typeof customTitle === 'string' ? customTitle.trim() : '';
  if (trimmedTitle) {
    cloned.title = trimmedTitle;
  } else {
    const baseTitle = String(cloned.title || newSlug).replace(/\s*\([^()]+\)\s*$/, '').trim() || cloned.title;
    cloned.title = `${baseTitle} (${newSlug})`;
  }
  return cloned;
}

/**
 * Strictly mutually exclusive right drawer tab: null | 'lyrics' | 'chords' | 'json'.
 */
const VALID_DRAWER_TABS = new Set(['lyrics', 'chords', 'json']);

export function setDrawerTab(tab) {
  const next = VALID_DRAWER_TABS.has(tab) ? tab : null;
  if (next === 'json' && state.tier === 'beginner') {
    state.drawerTab = null;
    return state.drawerTab;
  }
  state.drawerTab = state.drawerTab === next ? null : next;
  return state.drawerTab;
}

export function forceDrawerTab(tab) {
  const next = VALID_DRAWER_TABS.has(tab) ? tab : null;
  state.drawerTab = (next === 'json' && state.tier === 'beginner') ? null : next;
  return state.drawerTab;
}

export function setWaveformZoom(zoom) {
  const z = Number(zoom);
  state.waveformZoom = (z === 2 || z === 4) ? z : 1;
  return state.waveformZoom;
}

/**
 * Appends a played note event to the 16-beat Flashback ring buffer.
 */
export function recordCaptureEvent(note, timeMs, bpm = 126) {
  if (!note || !Number.isFinite(timeMs)) return state.captureEvents;
  const safeBpm = Math.max(60, Math.min(200, Number(bpm) || 126));
  const windowMs = (60000 / safeBpm) * 16;
  const cutoff = timeMs - windowMs;
  const next = state.captureEvents.filter((ev) => ev && ev.timeMs >= cutoff);
  next.push({ note, timeMs });
  if (next.length > 64) next.splice(0, next.length - 64);
  state.captureEvents = next;
  return state.captureEvents;
}

export function clearCaptureEvents() {
  state.captureEvents = [];
}

export function setTier(tier) {
  if (!VALID_TIERS.includes(tier)) return state.tier;
  state.tier = tier;
  if (tier === 'beginner' && state.drawerTab === 'json') {
    state.drawerTab = null;
  }
  if (tier !== 'pro') {
    state.proTab = 'studio';
  }
  return state.tier;
}

export function setRegionLoop(startSec, endSec) {
  if (startSec === null || endSec === null || !Number.isFinite(startSec) || !Number.isFinite(endSec)) {
    state.regionLoop = null;
    return null;
  }
  const s = Math.max(0, Math.min(startSec, endSec));
  const e = Math.max(startSec, endSec);
  if (e - s < 0.25) {
    state.regionLoop = null;
    return null;
  }
  state.regionLoop = { startSec: Number(s.toFixed(3)), endSec: Number(e.toFixed(3)) };
  return state.regionLoop;
}

export function songHasMidiNotes(song) {
  return songHasEffectiveNotes(song);
}
