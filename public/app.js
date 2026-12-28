import {
  TRACK_IDS,
  DRUM_LANES,
  SCALES,
  ROOT_NAMES,
  validateSong,
  noteToMidi,
  midiToNote,
  parseKeyString,
  isMidiInScale,
  computeTotalBars,
  computeSongDurationSec,
  sanitizeSlug
} from '/lib/schema.mjs';
import { LivePlayer, buildSectionTimeline, renderSongOffline, getCachedStemPeaks } from './engine.js';
import { parseLrc, formatLrc, getActiveLyricIndex } from '/lib/lrc.mjs';

const AUDIO_TRACK_DEFS = [
  { key: 'cutoff', label: '低通滤波 Cutoff', min: 250, max: 18000, step: 50, unit: 'Hz' },
  { key: 'resonance', label: '滤波共鸣 Q', min: 0.5, max: 8, step: 0.1, unit: '' },
  { key: 'offsetSec', label: '首拍对齐偏移', min: -0.5, max: 0.5, step: 0.01, unit: 's' }
];

// ── Synth Parameter Definitions per Track ──────────────────────────────────

const SYNTH_DEFS = {
  kick: [
    { key: 'pitchStart', label: '起始音高', min: 90, max: 260, step: 1, unit: 'Hz' },
    { key: 'pitchEnd', label: '基频 (音调)', min: 32, max: 70, step: 0.5, unit: 'Hz' },
    { key: 'punch', label: '下潜速度', min: 0.02, max: 0.1, step: 0.002, unit: 's' },
    { key: 'decay', label: '尾音衰减', min: 0.15, max: 0.65, step: 0.01, unit: 's' },
    { key: 'click', label: '瞬态敲击', min: 0, max: 1, step: 0.02, unit: '%' },
    { key: 'drive', label: '饱和激励', min: 0, max: 1, step: 0.02, unit: '%' }
  ],
  drums: [
    { key: 'clapTone', label: 'Clap 频率', min: 700, max: 2800, step: 20, unit: 'Hz' },
    { key: 'clapDecay', label: 'Clap 衰减', min: 0.08, max: 0.45, step: 0.01, unit: 's' },
    { key: 'hatTone', label: 'Hi-Hat 明亮度', min: 4000, max: 11500, step: 100, unit: 'Hz' },
    { key: 'chDecay', label: '闭镲衰减', min: 0.02, max: 0.12, step: 0.004, unit: 's' },
    { key: 'ohDecay', label: '开镲衰减', min: 0.1, max: 0.55, step: 0.01, unit: 's' },
    { key: 'percPitch', label: '打击乐音高', min: 220, max: 980, step: 10, unit: 'Hz' }
  ],
  bass: [
    { key: 'cutoff', label: '滤波截止 Cutoff', min: 70, max: 2600, step: 10, unit: 'Hz' },
    { key: 'envAmount', label: '滤波包络深度', min: 0, max: 4500, step: 25, unit: 'Hz' },
    { key: 'resonance', label: '滤波共鸣 Q', min: 0.6, max: 12, step: 0.2, unit: '' },
    { key: 'decay', label: '滤波衰减', min: 0.04, max: 0.45, step: 0.01, unit: 's' },
    { key: 'subMix', label: 'Sub 低频占比', min: 0, max: 1, step: 0.02, unit: '%' },
    { key: 'detune', label: '失谐厚度', min: 0, max: 28, step: 1, unit: 'ct' },
    { key: 'drive', label: '失真饱和', min: 0, max: 1, step: 0.02, unit: '%' }
  ],
  arp: [
    { key: 'cutoff', label: '滤波截止 Cutoff', min: 150, max: 6000, step: 20, unit: 'Hz' },
    { key: 'envAmount', label: '滤波包络深度', min: 0, max: 7000, step: 50, unit: 'Hz' },
    { key: 'resonance', label: '滤波共鸣 Q', min: 0.6, max: 12, step: 0.2, unit: '' },
    { key: 'decay', label: '拨弦衰减', min: 0.05, max: 0.7, step: 0.01, unit: 's' },
    { key: 'detune', label: '立体声失谐', min: 0, max: 35, step: 1, unit: 'ct' },
    { key: 'shimmer', label: '高八度泛音', min: 0, max: 0.75, step: 0.02, unit: '%' }
  ],
  pad: [
    { key: 'cutoff', label: '滤波截止 Cutoff', min: 220, max: 5200, step: 20, unit: 'Hz' },
    { key: 'resonance', label: '滤波共鸣 Q', min: 0.5, max: 8, step: 0.2, unit: '' },
    { key: 'detune', label: '宽广失谐', min: 0, max: 35, step: 1, unit: 'ct' },
    { key: 'attack', label: '渐入 Attack', min: 0.08, max: 2.4, step: 0.04, unit: 's' },
    { key: 'release', label: '渐出 Release', min: 0.2, max: 3.2, step: 0.05, unit: 's' }
  ],
  lead: [
    { key: 'cutoff', label: '滤波截止 Cutoff', min: 300, max: 8500, step: 30, unit: 'Hz' },
    { key: 'envAmount', label: '滤波包络深度', min: 0, max: 6500, step: 50, unit: 'Hz' },
    { key: 'resonance', label: '滤波共鸣 Q', min: 0.6, max: 10, step: 0.2, unit: '' },
    { key: 'detune', label: '双振荡器失谐', min: 0, max: 30, step: 1, unit: 'ct' },
    { key: 'vibrato', label: '颤音深度', min: 0, max: 24, step: 1, unit: 'ct' },
    { key: 'attack', label: '起音 Attack', min: 0.005, max: 0.2, step: 0.005, unit: 's' },
    { key: 'release', label: '释放 Release', min: 0.08, max: 1.2, step: 0.02, unit: 's' }
  ]
};

const SEND_DEFS = [
  { key: 'reverb', label: '混响发送', min: 0, max: 1, step: 0.02, unit: '%' },
  { key: 'delay', label: '延迟发送', min: 0, max: 1, step: 0.02, unit: '%' },
  { key: 'sidechain', label: '侧链抽吸', min: 0, max: 1, step: 0.02, unit: '%', melodicOnly: true },
  { key: 'pan', label: '声像 Pan', min: -1, max: 1, step: 0.05, unit: 'pan' }
];

const MASTER_DEFS = [
  { key: 'gain', label: '总音量', min: 0, max: 1.25, step: 0.02, unit: '%' },
  { key: 'reverbReturn', label: '大厅混响', min: 0, max: 1.2, step: 0.02, unit: '%' },
  { key: 'delayReturn', label: '乒乓延迟', min: 0, max: 1.1, step: 0.02, unit: '%' },
  { key: 'delayFeedback', label: '延迟反馈', min: 0, max: 0.72, step: 0.02, unit: '%' }
];

const TRACK_COLORS = {
  kick: '#f59e0b',
  drums: '#fb923c',
  bass: '#2dd4bf',
  arp: '#38bdf8',
  pad: '#818cf8',
  lead: '#f472b6'
};

const SIDECHAIN_PRESETS = [
  { id: 'tight', label: 'Tight 紧实 Techno' },
  { id: 'pump', label: 'Pump 强抽吸' },
  { id: 'offbeat', label: 'Offbeat 反拍切分' },
  { id: 'gentle', label: 'Gentle 柔和呼吸' }
];

const SCALE_LABELS = {
  minor: 'Natural Minor (小调)',
  major: 'Major (大调)',
  phrygian: 'Phrygian (暗黑)',
  dorian: 'Dorian (律动)',
  harmonicMinor: 'Harmonic Minor',
  chromatic: 'Chromatic (全部半音)'
};

const AUTO_PARAM_META = {
  cutoff: { label: 'Cutoff 滤波', min: 120, max: 5200, unit: 'Hz' },
  resonance: { label: 'Resonance 共鸣', min: 0.6, max: 12, unit: '' },
  reverb: { label: 'Reverb 混响发送', min: 0, max: 1, unit: '%' },
  delay: { label: 'Delay 延迟发送', min: 0, max: 1, unit: '%' },
  gain: { label: 'Gain 音量', min: 0, max: 1.25, unit: '%' }
};

// ── Application State ──────────────────────────────────────────────────────

const state = {
  songsList: [],
  currentSlug: null,
  song: null,
  dirty: false,
  selectedTrack: 'bass',
  selectedPattern: 'A',
  inspectorTab: 'synth', // 'synth' | 'eq' | 'sidechain'
  seqMode: 'all',        // 'all' | 'single'
  matrixOpen: true,
  autoOpen: true,
  selectedAutoId: null,
  patternBarPage: 0,
  activeSectionIndex: 0,
  activeStep: -1,
  activeBar: 0,
  loopSectionIndex: null,
  jsonOpen: false,
  lyricsOpen: false,
  lyricLines: [],
  lyricRawText: '',
  activeLyricIdx: -1,
  currentSec: 0,
  // Piano Roll + Scale Lock
  scaleRootPc: 5,        // F
  scaleName: 'minor',
  foldScale: true,
  defaultNoteLen: 0.85,
  // Undo/Redo & A/B Snapshots
  undoStack: [],
  redoStack: [],
  lastCommittedJson: '',
  historyTimer: null,
  abSlot: 'A',
  abSnapshots: { A: null, B: null }
};

// ── DOM References ─────────────────────────────────────────────────────────

const el = {
  songSelect: document.getElementById('song-select'),
  dirtyBadge: document.getElementById('dirty-badge'),
  btnPlay: document.getElementById('btn-play'),
  playIcon: document.getElementById('play-icon'),
  playLabel: document.getElementById('play-label'),
  btnSoloVocal: document.getElementById('btn-solo-vocal'),
  btnLoopSec: document.getElementById('btn-loop-sec'),
  posReadout: document.getElementById('pos-readout'),
  timeReadout: document.getElementById('time-readout'),
  secReadout: document.getElementById('sec-readout'),
  bpmInput: document.getElementById('bpm-input'),
  spectrum: document.getElementById('spectrum'),
  btnReload: document.getElementById('btn-reload'),
  btnUndo: document.getElementById('btn-undo'),
  btnRedo: document.getElementById('btn-redo'),
  abTabs: document.getElementById('ab-tabs'),
  btnAbCopy: document.getElementById('btn-ab-copy'),
  btnSave: document.getElementById('btn-save'),
  btnSaveAs: document.getElementById('btn-save-as'),
  btnMidi: document.getElementById('btn-midi'),
  qualitySelect: document.getElementById('quality-select'),
  btnCompile: document.getElementById('btn-compile'),
  btnImportLrc: document.getElementById('btn-import-lrc'),
  btnToggleLyrics: document.getElementById('btn-toggle-lyrics'),
  btnToggleJson: document.getElementById('btn-toggle-json'),
  banner: document.getElementById('banner'),
  songMeta: document.getElementById('song-meta'),
  btnToggleMatrix: document.getElementById('btn-toggle-matrix'),
  btnToggleAuto: document.getElementById('btn-toggle-auto'),
  timelineTrack: document.getElementById('timeline-track'),
  arrangementMatrix: document.getElementById('arrangement-matrix'),
  automationPanel: document.getElementById('automation-panel'),
  autoLaneSelect: document.getElementById('auto-lane-select'),
  btnAutoToggleEnable: document.getElementById('btn-auto-toggle-enable'),
  btnAutoAdd: document.getElementById('btn-auto-add'),
  btnAutoDel: document.getElementById('btn-auto-del'),
  autoReadout: document.getElementById('auto-readout'),
  autoSvg: document.getElementById('auto-svg'),
  workspace: document.getElementById('workspace'),
  mixerList: document.getElementById('mixer-list'),
  masterControls: document.getElementById('master-controls'),
  waveformPanel: document.getElementById('waveform-panel'),
  waveformLanes: document.getElementById('waveform-lanes'),
  stemLoadStatus: document.getElementById('stem-load-status'),
  activeTrackName: document.getElementById('active-track-name'),
  inspectorTabs: document.getElementById('inspector-tabs'),
  seqModeTabs: document.getElementById('seq-mode-tabs'),
  synthGrid: document.getElementById('synth-grid'),
  patternTabs: document.getElementById('pattern-tabs'),
  patternSubbar: document.getElementById('pattern-subbar'),
  patternEditor: document.getElementById('pattern-editor'),
  lyricsPanel: document.getElementById('lyrics-panel'),
  lyricsList: document.getElementById('lyrics-list'),
  lyricsCountLabel: document.getElementById('lyrics-count-label'),
  lrcOffsetReadout: document.getElementById('lrc-offset-readout'),
  btnLrcMinus: document.getElementById('btn-lrc-minus'),
  btnLrcPlus: document.getElementById('btn-lrc-plus'),
  btnEditLrcInline: document.getElementById('btn-edit-lrc-inline'),
  lrcModal: document.getElementById('lrc-modal'),
  btnCloseLrcModal: document.getElementById('btn-close-lrc-modal'),
  lrcFileInput: document.getElementById('lrc-file-input'),
  lrcModalTextarea: document.getElementById('lrc-modal-textarea'),
  btnLrcCancel: document.getElementById('btn-lrc-cancel'),
  btnLrcApply: document.getElementById('btn-lrc-apply'),
  jsonPanel: document.getElementById('json-panel'),
  jsonErrors: document.getElementById('json-errors'),
  jsonTextarea: document.getElementById('json-textarea'),
  jsonPathLabel: document.getElementById('json-path-label'),
  btnFormatJson: document.getElementById('btn-format-json'),
  btnApplyJson: document.getElementById('btn-apply-json'),
  compileModal: document.getElementById('compile-modal'),
  btnCloseModal: document.getElementById('btn-close-modal'),
  compileProgressBar: document.getElementById('compile-progress-bar'),
  compileStatusText: document.getElementById('compile-status-text'),
  compileResult: document.getElementById('compile-result'),
  compileStats: document.getElementById('compile-stats'),
  compileAudio: document.getElementById('compile-audio'),
  compileLinks: document.getElementById('compile-links'),
  compilePaths: document.getElementById('compile-paths')
};

// ── Live Player & Spectrum ─────────────────────────────────────────────────

const ledTimers = {};

const player = new LivePlayer({
  onTime: (sec) => {
    state.currentSec = sec;
    if (el.timeReadout) el.timeReadout.textContent = formatClock(sec);
    updateWaveformPlayheads(sec);
    updateLiveLyricsHighlight(sec);
  },
  onStep: ({ bar, step, sectionIndex, sectionName }) => {
    const prevBar = state.activeBar;
    state.activeBar = bar;
    state.activeStep = step;
    const secChanged = state.activeSectionIndex !== sectionIndex;
    state.activeSectionIndex = sectionIndex;

    const barStr = String(bar + 1).padStart(2, '0');
    const beatStr = String(Math.floor(step / 4) + 1).padStart(2, '0');
    el.posReadout.textContent = `${barStr}.${beatStr}`;
    el.secReadout.textContent = sectionName;

    updateTimelinePlayhead(bar, step, sectionIndex);
    updateAutoPlayhead(bar, step);
    updateStepPlayhead(step);
    if (secChanged) {
      updateMixerPatternBadges();
      renderArrangementMatrix();
      if (state.seqMode === 'all') renderPatternEditor();
    } else if (state.seqMode === 'all' && prevBar !== bar) {
      updateAllTracksPadHighlight(bar, sectionIndex);
    }
  },
  onHit: (trackId) => {
    const led = document.querySelector(`.hit-led[data-track="${trackId}"]`);
    if (!led) return;
    led.classList.add('on');
    clearTimeout(ledTimers[trackId]);
    ledTimers[trackId] = setTimeout(() => led.classList.remove('on'), 95);
  },
  onStateChange: (playing) => {
    el.btnPlay.classList.toggle('playing', playing);
    el.playIcon.textContent = playing ? '■' : '▶';
    el.playLabel.textContent = playing ? '停止' : '播放';
    if (!playing) {
      state.activeStep = -1;
      updateStepPlayhead(-1);
    }
  }
});

function startSpectrumLoop() {
  const ctx2d = el.spectrum.getContext('2d');
  const w = el.spectrum.width;
  const h = el.spectrum.height;
  let bins = null;

  function draw() {
    ctx2d.fillStyle = '#111215';
    ctx2d.fillRect(0, 0, w, h);

    const analyser = player.getAnalyser();
    if (analyser && player.playing) {
      if (!bins || bins.length !== analyser.frequencyBinCount) {
        bins = new Uint8Array(analyser.frequencyBinCount);
      }
      analyser.getByteFrequencyData(bins);
      const barCount = 24;
      const bw = w / barCount;
      for (let i = 0; i < barCount; i++) {
        const idx = Math.floor(Math.pow(i / barCount, 1.45) * (bins.length * 0.65));
        const val = bins[idx] / 255;
        const bh = Math.max(2, val * (h - 4));
        ctx2d.fillStyle = val > 0.78 ? '#f59e0b' : '#2dd4bf';
        ctx2d.fillRect(i * bw + 1, h - bh - 1, Math.max(2, bw - 2), bh);
      }
    } else {
      ctx2d.fillStyle = '#272b34';
      const barCount = 24;
      const bw = w / barCount;
      for (let i = 0; i < barCount; i++) {
        ctx2d.fillRect(i * bw + 1, h - 3, Math.max(2, bw - 2), 2);
      }
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

// ── Notifications & Helpers ────────────────────────────────────────────────

let bannerTimer = null;
function showBanner(msg, type = 'info', autoHideMs = 4500) {
  el.banner.textContent = msg;
  el.banner.className = `banner ${type}`;
  clearTimeout(bannerTimer);
  if (autoHideMs > 0 && type !== 'error') {
    bannerTimer = setTimeout(() => el.banner.classList.add('hidden'), autoHideMs);
  }
}

function hideBanner() {
  el.banner.classList.add('hidden');
}

function formatParamValue(val, unit) {
  if (unit === '%') return `${Math.round(val * 100)}%`;
  if (unit === 'Hz') return `${Math.round(val)} Hz`;
  if (unit === 'dB') return `${val > 0 ? '+' : ''}${Number(val).toFixed(1)} dB`;
  if (unit === 's') return `${Number(val).toFixed(2)}s`;
  if (unit === 'ct') return `${Math.round(val)} ct`;
  if (unit === 'pan') {
    if (Math.abs(val) < 0.03) return 'C';
    return val < 0 ? `L${Math.round(Math.abs(val) * 100)}` : `R${Math.round(val * 100)}`;
  }
  return Number(val).toFixed(1);
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

function getAudioTracks() {
  return Array.isArray(state.song?.audioTracks) ? state.song.audioTracks : [];
}

function findAudioTrack(id) {
  return getAudioTracks().find((t) => t.id === id) || null;
}

function isAudioTrackAudible(at) {
  const audioTracks = getAudioTracks();
  const anySolo = TRACK_IDS.some((id) => Boolean(state.song?.tracks?.[id]?.solo))
    || audioTracks.some((x) => Boolean(x?.solo));
  return !at.muted && (!anySolo || Boolean(at.solo));
}

function resetHistory(song) {
  const snap = JSON.stringify(song);
  state.undoStack = [];
  state.redoStack = [];
  state.lastCommittedJson = snap;
  state.abSlot = 'A';
  state.abSnapshots = { A: snap, B: null };
  updateHistoryButtons();
  updateAbUi();
}

function commitHistoryNow() {
  clearTimeout(state.historyTimer);
  state.historyTimer = null;
  if (!state.song) return;
  const nowJson = JSON.stringify(state.song);
  if (nowJson === state.lastCommittedJson) return;
  if (state.lastCommittedJson) {
    state.undoStack.push(state.lastCommittedJson);
    if (state.undoStack.length > 50) state.undoStack.shift();
  }
  state.lastCommittedJson = nowJson;
  state.redoStack = [];
  state.abSnapshots[state.abSlot] = nowJson;
  updateHistoryButtons();
}

function scheduleHistoryCommit() {
  clearTimeout(state.historyTimer);
  state.historyTimer = setTimeout(commitHistoryNow, 320);
}

function applySnapshotJson(jsonStr, label) {
  try {
    state.song = JSON.parse(jsonStr);
  } catch {
    return;
  }
  state.lastCommittedJson = jsonStr;
  state.abSnapshots[state.abSlot] = jsonStr;
  state.dirty = true;
  el.dirtyBadge.classList.remove('hidden');
  player.setSong(state.song);
  if (state.jsonOpen) el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
  ensureValidSelectedPattern();
  renderAll();
  updateHistoryButtons();
  if (label) showBanner(label, 'info', 2200);
}

function performUndo() {
  commitHistoryNow();
  if (state.undoStack.length === 0) return;
  const prev = state.undoStack.pop();
  state.redoStack.push(state.lastCommittedJson);
  applySnapshotJson(prev, '已撤销上一步修改');
}

function performRedo() {
  if (state.redoStack.length === 0) return;
  const next = state.redoStack.pop();
  state.undoStack.push(state.lastCommittedJson);
  applySnapshotJson(next, '已重做修改');
}

function updateHistoryButtons() {
  el.btnUndo.disabled = state.undoStack.length === 0;
  el.btnRedo.disabled = state.redoStack.length === 0;
}

function updateAbUi() {
  el.abTabs.querySelectorAll('[data-ab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.ab === state.abSlot);
  });
  el.btnAbCopy.textContent = state.abSlot === 'A' ? 'A→B' : 'B→A';
}

function switchAbSlot(slot) {
  if (!state.song || slot === state.abSlot) return;
  commitHistoryNow();
  state.abSnapshots[state.abSlot] = JSON.stringify(state.song);
  state.abSlot = slot;
  if (!state.abSnapshots[slot]) {
    state.abSnapshots[slot] = JSON.stringify(state.song);
    showBanner(`已将当前配置克隆到快照 ${slot}，现在可以自由实验对比`, 'info', 3000);
  } else {
    applySnapshotJson(state.abSnapshots[slot], `已切换到快照 ${slot}`);
  }
  updateAbUi();
}

function markDirty(syncJson = true) {
  state.dirty = true;
  el.dirtyBadge.classList.remove('hidden');
  if (state.song) {
    player.setSong(state.song);
    updateSongMeta();
    if (syncJson && state.jsonOpen) {
      el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
    }
    scheduleHistoryCommit();
  }
}

function updateSongMeta() {
  if (!state.song) return;
  const bars = computeTotalBars(state.song);
  const dur = computeSongDurationSec(state.song);
  el.songMeta.textContent = `${state.song.key || '-'} · ${state.song.bpm} BPM · ${bars} bars · ${formatDuration(dur)}`;
  el.bpmInput.value = state.song.bpm;
}

// ── API Calls ──────────────────────────────────────────────────────────────

async function fetchSongsList() {
  const res = await fetch('/api/songs');
  if (!res.ok) throw new Error('无法获取歌曲列表');
  const data = await res.json();
  state.songsList = data.songs || [];
  renderSongSelect();
}

async function loadSong(slug) {
  const res = await fetch(`/api/songs/${encodeURIComponent(slug)}`);
  const data = await res.json();
  if (!res.ok) {
    showBanner(data.error || `加载失败 (${res.status})`, 'error', 0);
    return;
  }
  state.currentSlug = data.slug;
  state.song = data.song;
  state.dirty = false;
  state.loopSectionIndex = null;
  state.activeSectionIndex = 0;
  state.patternBarPage = 0;
  const parsedKey = parseKeyString(data.song.key || 'F minor');
  state.scaleRootPc = parsedKey.rootPc;
  state.scaleName = parsedKey.scale;
  state.selectedAutoId = data.song.automation?.[0]?.id || null;
  resetHistory(data.song);

  el.dirtyBadge.classList.add('hidden');
  el.songSelect.value = data.slug;
  el.jsonPathLabel.textContent = `songs/${data.slug}.json`;
  el.jsonTextarea.value = JSON.stringify(data.song, null, 2);
  el.jsonErrors.classList.add('hidden');

  if (!data.validation?.valid) {
    showBanner(`配置存在校验警告: ${data.validation.errors.join('；')}`, 'error', 0);
  } else {
    hideBanner();
  }

  player.setSong(state.song);
  player.setLoopSection(null);
  state.currentSec = 0;
  if (el.timeReadout) el.timeReadout.textContent = '00:00.0';
  updateLoopButton();

  const hasStems = getAudioTracks().length > 0;
  if (hasStems) {
    state.selectedTrack = getAudioTracks()[0].id;
    state.lyricsOpen = true;
    state.matrixOpen = false;
    el.btnToggleMatrix.textContent = '多轨编排: 关';
    el.btnToggleMatrix.classList.remove('active');
  } else {
    if (!TRACK_IDS.includes(state.selectedTrack)) state.selectedTrack = 'bass';
    state.lyricsOpen = Boolean(state.song.lyrics?.src || state.song.lyrics?.content);
  }
  syncRightPanelClasses();
  updateSoloVocalButton();
  ensureValidSelectedPattern();
  await loadSongLyrics();
  renderAll();

  if (hasStems) {
    if (el.stemLoadStatus) el.stemLoadStatus.textContent = '正在解码 48 kHz 无损分轨波形...';
    player.preloadStems(state.song).then(() => {
      if (el.stemLoadStatus) el.stemLoadStatus.textContent = '点击波形任意位置即刻跳播';
      drawAllStemWaveforms();
    }).catch((err) => {
      if (el.stemLoadStatus) el.stemLoadStatus.textContent = `分轨加载失败: ${err.message}`;
    });
  }
}

async function loadSongLyrics() {
  state.lyricLines = [];
  state.lyricRawText = '';
  state.activeLyricIdx = -1;
  const lyr = state.song?.lyrics;
  if (!lyr) return;
  let raw = lyr.content || '';
  if (!raw && lyr.src) {
    try {
      const res = await fetch(`${lyr.src}?t=${Date.now()}`);
      if (res.ok) raw = await res.text();
    } catch {}
  }
  state.lyricRawText = raw;
  if (raw.trim()) {
    state.lyricLines = parseLrc(raw).lines;
  }
}

function syncRightPanelClasses() {
  el.lyricsPanel.classList.toggle('hidden', !state.lyricsOpen);
  el.workspace.classList.toggle('with-lyrics', state.lyricsOpen);
  el.btnToggleLyrics.classList.toggle('active', state.lyricsOpen);
}

function updateSoloVocalButton() {
  const vocal = findAudioTrack('vocals');
  el.btnSoloVocal.classList.toggle('hidden', !vocal);
  if (!vocal) return;
  const isOnlyVocal = Boolean(vocal.solo) && getAudioTracks().every((t) => t.id === 'vocals' || !t.solo);
  el.btnSoloVocal.classList.toggle('active', isOnlyVocal);
  el.btnSoloVocal.textContent = isOnlyVocal ? '✓ 女声清唱中' : '仅听女声清唱';
}

async function saveSong(targetSlug = state.currentSlug) {
  if (!state.song || !targetSlug) return false;
  const check = validateSong(state.song);
  if (!check.valid) {
    showBanner(`保存被阻止 — 配置校验失败: ${check.errors[0]}`, 'error', 0);
    return false;
  }
  const res = await fetch(`/api/songs/${encodeURIComponent(targetSlug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state.song)
  });
  const data = await res.json();
  if (!res.ok) {
    const detail = data.errors ? data.errors.join('；') : data.error;
    showBanner(`保存失败: ${detail}`, 'error', 0);
    return false;
  }
  state.currentSlug = data.slug;
  state.dirty = false;
  el.dirtyBadge.classList.add('hidden');
  el.jsonPathLabel.textContent = `songs/${data.slug}.json`;
  await fetchSongsList();
  el.songSelect.value = data.slug;
  showBanner(`已写入配置: ${data.path}`, 'info');
  return true;
}

// ── Renderers ──────────────────────────────────────────────────────────────

function renderSongSelect() {
  el.songSelect.innerHTML = '';
  for (const item of state.songsList) {
    const opt = document.createElement('option');
    opt.value = item.slug;
    opt.textContent = item.valid
      ? `${item.hasStems ? '🎤 ' : ''}${item.title} (${item.bpm} BPM${item.hasStems ? ` · ${item.stemCount} Stems` : ''})`
      : `[错误] ${item.filename}`;
    el.songSelect.appendChild(opt);
  }
  if (state.currentSlug) el.songSelect.value = state.currentSlug;
}

function renderAll() {
  updateSongMeta();
  renderTimeline();
  renderArrangementMatrix();
  renderAutomationPanel();
  renderMixer();
  renderMasterControls();
  renderWaveformPanel();
  renderTrackInspector();
  renderPatternEditor();
  renderLyricsPanel();
  updateSoloVocalButton();
}

function renderTimeline() {
  const timeline = buildSectionTimeline(state.song);
  el.timelineTrack.innerHTML = '';
  for (const sec of timeline) {
    const block = document.createElement('div');
    block.className = 'sec-block';
    block.dataset.secIndex = String(sec.index);
    block.style.flex = String(sec.bars);
    block.style.setProperty('--sec-color', sec.color);
    if (sec.index === state.activeSectionIndex) block.classList.add('active');
    if (sec.index === state.loopSectionIndex) block.classList.add('looped');

    const prog = document.createElement('div');
    prog.className = 'sec-progress';

    const name = document.createElement('div');
    name.className = 'sec-block-name';
    name.textContent = sec.name + (sec.riser ? ' ↑' : sec.impact ? ' ★' : '');

    const bars = document.createElement('div');
    bars.className = 'sec-block-bars';
    bars.textContent = `${sec.bars}b`;

    block.append(prog, name, bars);

    block.addEventListener('click', () => {
      state.activeSectionIndex = sec.index;
      if (state.loopSectionIndex !== null && state.loopSectionIndex !== sec.index) {
        state.loopSectionIndex = sec.index;
        player.setLoopSection(sec.index);
        updateLoopButton();
      }
      player.jumpToSection(sec.index);
      if (!player.playing) player.start(sec.index);
      updateTimelinePlayhead(sec.startBar, 0, sec.index);
      updateMixerPatternBadges();
      // Auto-switch pattern tab to what this section plays for the selected track
      const patInSec = sec.tracks[state.selectedTrack];
      if (patInSec && state.song.tracks[state.selectedTrack]?.patterns?.[patInSec]) {
        state.selectedPattern = patInSec;
      }
      renderArrangementMatrix();
      renderPatternEditor();
    });

    block.addEventListener('dblclick', (e) => {
      e.preventDefault();
      state.loopSectionIndex = state.loopSectionIndex === sec.index ? null : sec.index;
      player.setLoopSection(state.loopSectionIndex);
      updateLoopButton();
      renderTimeline();
    });

    el.timelineTrack.appendChild(block);
  }
}

function renderArrangementMatrix() {
  el.arrangementMatrix.classList.toggle('hidden', !state.matrixOpen);
  if (!state.matrixOpen || !state.song) return;

  const timeline = buildSectionTimeline(state.song);
  el.arrangementMatrix.innerHTML = '';

  for (const trackId of TRACK_IDS) {
    const tr = state.song.tracks[trackId];
    const patNames = Object.keys(tr.patterns || {});
    const row = document.createElement('div');
    row.className = 'arr-row';

    const lbl = document.createElement('button');
    lbl.className = `arr-track-label${state.selectedTrack === trackId ? ' selected' : ''}`;
    lbl.textContent = tr.label || trackId;
    lbl.title = `点击选中 ${tr.label || trackId} 调参数`;
    lbl.addEventListener('click', () => selectTrack(trackId));
    row.appendChild(lbl);

    for (const sec of timeline) {
      const secObj = state.song.arrangement[sec.index];
      const curPat = secObj.tracks?.[trackId] || '';
      const clip = document.createElement('button');
      clip.className = `arr-clip${curPat ? ' active-clip' : ''}${sec.index === state.activeSectionIndex ? ' current-sec' : ''}${tr.muted ? ' muted-clip' : ''}`;
      clip.style.flex = String(sec.bars);
      clip.style.setProperty('--clip-color', TRACK_COLORS[trackId] || '#f59e0b');
      clip.textContent = curPat || '·';
      clip.title = `${sec.name} · ${tr.label || trackId}: ${curPat ? `样式 ${curPat}` : '关闭'}（点击切换）`;

      clip.addEventListener('click', () => {
        const cycle = ['', ...patNames];
        const nextIdx = (cycle.indexOf(curPat) + 1) % cycle.length;
        const nextPat = cycle[nextIdx];
        if (!secObj.tracks) secObj.tracks = {};
        if (nextPat) secObj.tracks[trackId] = nextPat;
        else delete secObj.tracks[trackId];
        markDirty();
        renderArrangementMatrix();
        updateMixerPatternBadges();
        if (state.seqMode === 'all' && sec.index === state.activeSectionIndex) {
          renderPatternEditor();
        }
      });

      row.appendChild(clip);
    }

    el.arrangementMatrix.appendChild(row);
  }
}

function selectTrack(trackId) {
  state.selectedTrack = trackId;
  state.patternBarPage = 0;
  ensureValidSelectedPattern();
  renderArrangementMatrix();
  renderMixer();
  renderWaveformPanel();
  renderTrackInspector();
  renderPatternEditor();
}

function updateTimelinePlayhead(bar, step, sectionIndex) {
  const timeline = buildSectionTimeline(state.song);
  const blocks = el.timelineTrack.querySelectorAll('.sec-block');
  blocks.forEach((b, idx) => {
    const isAct = idx === sectionIndex;
    b.classList.toggle('active', isAct);
    b.classList.toggle('looped', idx === state.loopSectionIndex);
    const prog = b.querySelector('.sec-progress');
    if (!prog) return;
    if (isAct && timeline[idx]) {
      const sec = timeline[idx];
      const pct = ((bar - sec.startBar + step / 16) / sec.bars) * 100;
      prog.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    } else {
      prog.style.width = '0%';
    }
  });
}

function updateLoopButton() {
  const timeline = state.song ? buildSectionTimeline(state.song) : [];
  if (state.loopSectionIndex !== null && timeline[state.loopSectionIndex]) {
    el.btnLoopSec.textContent = `循环: ${timeline[state.loopSectionIndex].name}`;
    el.btnLoopSec.classList.add('active');
  } else {
    el.btnLoopSec.textContent = '循环段落: 关';
    el.btnLoopSec.classList.remove('active');
  }
}

function renderMixer() {
  el.mixerList.innerHTML = '';
  const curSec = state.song.arrangement[state.activeSectionIndex];
  const audioTracks = getAudioTracks();

  if (audioTracks.length > 0) {
    const hdr = document.createElement('div');
    hdr.className = 'mixer-group-label';
    hdr.innerHTML = '<span>人声与音频分轨 (Audio Stems)</span><span style="color:var(--teal)">48kHz</span>';
    el.mixerList.appendChild(hdr);

    for (const at of audioTracks) {
      const strip = document.createElement('div');
      strip.className = `channel-strip${state.selectedTrack === at.id ? ' selected' : ''}`;
      strip.dataset.track = at.id;
      const isVocal = at.id === 'vocals' || at.role === 'vocal';
      strip.innerHTML = `
        <div class="channel-top">
          <div class="channel-id">
            <span class="hit-led" style="background:${at.color || '#2dd4bf'};opacity:${isAudioTrackAudible(at) ? 0.9 : 0.2}"></span>
            <span class="channel-name">${at.label || at.id}</span>
            <span class="stem-badge ${isVocal ? 'vocal' : ''}">${isVocal ? 'VOCAL' : 'STEM'}</span>
          </div>
          <div class="ms-btns">
            <button class="ms-btn mute ${at.muted ? 'on' : ''}" data-action="mute" title="静音">M</button>
            <button class="ms-btn solo ${at.solo ? 'on' : ''}" data-action="solo" title="独奏">S</button>
          </div>
        </div>
        <div class="channel-fader-row">
          <input type="range" class="accent-teal" min="0" max="1.35" step="0.01" value="${at.gain ?? 0.9}" data-fader="${at.id}" />
          <span class="fader-val" data-fader-val="${at.id}">${Math.round((at.gain ?? 0.9) * 100)}%</span>
        </div>
      `;

      strip.addEventListener('click', (e) => {
        if (e.target.closest('button') || e.target.tagName === 'INPUT') return;
        selectTrack(at.id);
      });
      strip.querySelector('[data-action="mute"]').addEventListener('click', (e) => {
        e.stopPropagation();
        at.muted = !at.muted;
        markDirty();
        renderMixer();
        drawAllStemWaveforms();
        updateSoloVocalButton();
      });
      strip.querySelector('[data-action="solo"]').addEventListener('click', (e) => {
        e.stopPropagation();
        at.solo = !at.solo;
        markDirty();
        renderMixer();
        drawAllStemWaveforms();
        updateSoloVocalButton();
      });
      const fader = strip.querySelector(`[data-fader="${at.id}"]`);
      const faderVal = strip.querySelector(`[data-fader-val="${at.id}"]`);
      fader.addEventListener('input', () => {
        at.gain = Number(fader.value);
        faderVal.textContent = `${Math.round(at.gain * 100)}%`;
        markDirty();
        drawAllStemWaveforms();
      });

      el.mixerList.appendChild(strip);
    }

    const synHdr = document.createElement('div');
    synHdr.className = 'mixer-group-label';
    synHdr.innerHTML = '<span>合成器叠轨 (Synth Overlay)</span><span>MIDI</span>';
    el.mixerList.appendChild(synHdr);
  }

  for (const id of TRACK_IDS) {
    const tr = state.song.tracks[id];
    const strip = document.createElement('div');
    strip.className = `channel-strip${state.selectedTrack === id ? ' selected' : ''}`;
    strip.dataset.track = id;

    const activePat = curSec?.tracks?.[id] || '';
    strip.innerHTML = `
      <div class="channel-top">
        <div class="channel-id">
          <span class="hit-led" data-track="${id}"></span>
          <span class="channel-name">${tr.label || id}</span>
          <span class="pat-chip ${activePat ? '' : 'off'}" data-pat-badge="${id}">${activePat || 'OFF'}</span>
        </div>
        <div class="ms-btns">
          <button class="ms-btn mute ${tr.muted ? 'on' : ''}" data-action="mute" title="静音">M</button>
          <button class="ms-btn solo ${tr.solo ? 'on' : ''}" data-action="solo" title="独奏">S</button>
        </div>
      </div>
      <div class="channel-fader-row">
        <input type="range" class="accent-amber" min="0" max="1.3" step="0.01" value="${tr.gain ?? 0.8}" data-fader="${id}" />
        <span class="fader-val" data-fader-val="${id}">${Math.round((tr.gain ?? 0.8) * 100)}%</span>
      </div>
    `;

    strip.addEventListener('click', (e) => {
      if (e.target.closest('button') || e.target.tagName === 'INPUT') return;
      selectTrack(id);
    });

    strip.querySelector('[data-action="mute"]').addEventListener('click', (e) => {
      e.stopPropagation();
      tr.muted = !tr.muted;
      markDirty();
      renderMixer();
      renderArrangementMatrix();
    });

    strip.querySelector('[data-action="solo"]').addEventListener('click', (e) => {
      e.stopPropagation();
      tr.solo = !tr.solo;
      markDirty();
      renderMixer();
      renderArrangementMatrix();
    });

    const fader = strip.querySelector(`[data-fader="${id}"]`);
    const faderVal = strip.querySelector(`[data-fader-val="${id}"]`);
    fader.addEventListener('input', () => {
      tr.gain = Number(fader.value);
      faderVal.textContent = `${Math.round(tr.gain * 100)}%`;
      markDirty();
    });

    el.mixerList.appendChild(strip);
  }
}

function updateMixerPatternBadges() {
  const curSec = state.song?.arrangement?.[state.activeSectionIndex];
  for (const id of TRACK_IDS) {
    const badge = document.querySelector(`[data-pat-badge="${id}"]`);
    if (!badge) continue;
    const pat = curSec?.tracks?.[id] || '';
    badge.textContent = pat || 'OFF';
    badge.classList.toggle('off', !pat);
  }
}

function renderMasterControls() {
  el.masterControls.innerHTML = '';
  const m = state.song.master;

  for (const def of MASTER_DEFS) {
    const row = document.createElement('div');
    row.className = 'mini-param';
    const val = m[def.key] ?? 0.5;
    row.innerHTML = `
      <label>${def.label}</label>
      <input type="range" class="accent-teal" min="${def.min}" max="${def.max}" step="${def.step}" value="${val}" />
      <span class="fader-val">${formatParamValue(val, def.unit)}</span>
    `;
    const input = row.querySelector('input');
    const out = row.querySelector('.fader-val');
    input.addEventListener('input', () => {
      m[def.key] = Number(input.value);
      out.textContent = formatParamValue(m[def.key], def.unit);
      markDirty();
    });
    el.masterControls.appendChild(row);
  }

  // Swing slider
  const swingRow = document.createElement('div');
  swingRow.className = 'mini-param';
  const sw = state.song.swing ?? 0;
  swingRow.innerHTML = `
    <label>摇摆 Swing</label>
    <input type="range" class="accent-amber" min="0" max="0.28" step="0.01" value="${sw}" />
    <span class="fader-val">${Math.round(sw * 100)}%</span>
  `;
  const swInput = swingRow.querySelector('input');
  const swOut = swingRow.querySelector('.fader-val');
  swInput.addEventListener('input', () => {
    state.song.swing = Number(swInput.value);
    swOut.textContent = `${Math.round(state.song.swing * 100)}%`;
    markDirty();
  });
  el.masterControls.appendChild(swingRow);
}

// ── Interactive SVG Automation Curve Editor ────────────────────────────────

function getSelectedAutoLane() {
  const lanes = state.song?.automation;
  if (!Array.isArray(lanes) || lanes.length === 0) return null;
  let found = lanes.find((l) => l.id === state.selectedAutoId);
  if (!found) {
    found = lanes[0];
    state.selectedAutoId = found.id;
  }
  return found;
}

function renderAutomationPanel() {
  el.automationPanel.classList.toggle('hidden', !state.autoOpen);
  if (!state.autoOpen || !state.song) return;

  const lanes = Array.isArray(state.song.automation) ? state.song.automation : [];
  el.autoLaneSelect.innerHTML = '';

  if (lanes.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '暂无自动化轨（点「+ 新增轨」创建）';
    el.autoLaneSelect.appendChild(opt);
    el.btnAutoToggleEnable.disabled = true;
    el.btnAutoDel.disabled = true;
    el.autoSvg.innerHTML = '';
    return;
  }

  for (const lane of lanes) {
    const trLabel = lane.track === 'master' ? 'Master' : (state.song.tracks[lane.track]?.label || lane.track);
    const pm = AUTO_PARAM_META[lane.param]?.label || lane.param;
    const opt = document.createElement('option');
    opt.value = lane.id;
    opt.textContent = `${trLabel} · ${pm}${lane.enabled === false ? ' (停用)' : ''}`;
    el.autoLaneSelect.appendChild(opt);
  }

  const lane = getSelectedAutoLane();
  el.autoLaneSelect.value = lane.id;
  el.btnAutoToggleEnable.disabled = false;
  el.btnAutoDel.disabled = false;
  const enabled = lane.enabled !== false;
  el.btnAutoToggleEnable.textContent = enabled ? '已启用' : '已旁通';
  el.btnAutoToggleEnable.classList.toggle('active', enabled);

  drawAutomationSvg(lane);
}

function drawAutomationSvg(lane) {
  const totalBars = Math.max(1, computeTotalBars(state.song));
  const timeline = buildSectionTimeline(state.song);
  const W = 1000;
  const H = 74;
  const PAD_Y = 8;
  const innerH = H - PAD_Y * 2;
  const minV = lane.min;
  const maxV = lane.max;
  const enabled = lane.enabled !== false;
  const unit = AUTO_PARAM_META[lane.param]?.unit || '';

  const barToX = (b) => (b / totalBars) * W;
  const valToY = (v) => PAD_Y + (1 - (Math.max(minV, Math.min(maxV, v)) - minV) / Math.max(1e-6, maxV - minV)) * innerH;
  const xToBar = (x) => Math.max(0, Math.min(totalBars, Math.round(((x / W) * totalBars) * 4) / 4));
  const yToVal = (y) => {
    const ratio = 1 - Math.max(0, Math.min(1, (y - PAD_Y) / innerH));
    const raw = minV + ratio * (maxV - minV);
    return maxV > 50 ? Math.round(raw) : Number(raw.toFixed(2));
  };

  lane.points.sort((a, b) => a.bar - b.bar);
  const pts = lane.points;

  el.autoSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const svgParts = [];

  // Subtle horizontal guide lines
  svgParts.push(`<line x1="0" y1="${PAD_Y}" x2="${W}" y2="${PAD_Y}" stroke="#1f232b" stroke-width="1" />`);
  svgParts.push(`<line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#1f232b" stroke-dasharray="3 4" stroke-width="1" />`);
  svgParts.push(`<line x1="0" y1="${H - PAD_Y}" x2="${W}" y2="${H - PAD_Y}" stroke="#1f232b" stroke-width="1" />`);

  // Section boundary vertical lines
  for (const sec of timeline) {
    if (sec.startBar > 0) {
      const sx = barToX(sec.startBar);
      svgParts.push(`<line x1="${sx}" y1="0" x2="${sx}" y2="${H}" stroke="#262b36" stroke-width="1" />`);
    }
  }

  // Curve polyline & area fill
  if (pts.length > 0) {
    const coords = [];
    if (pts[0].bar > 0) coords.push([0, valToY(pts[0].value)]);
    for (const p of pts) coords.push([barToX(p.bar), valToY(p.value)]);
    if (pts[pts.length - 1].bar < totalBars) coords.push([W, valToY(pts[pts.length - 1].value)]);

    const polyStr = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const areaStr = `0,${H} ${polyStr} ${W},${H}`;
    const strokeCol = enabled ? '#2dd4bf' : '#52525b';
    const fillCol = enabled ? 'rgba(45, 212, 191, 0.14)' : 'rgba(82, 82, 91, 0.08)';
    svgParts.push(`<polygon points="${areaStr}" fill="${fillCol}" />`);
    svgParts.push(`<polyline points="${polyStr}" fill="none" stroke="${strokeCol}" stroke-width="2" />`);
  }

  // Playhead line placeholder
  const phX = barToX(state.activeBar + Math.max(0, state.activeStep) / 16);
  svgParts.push(`<line id="auto-playhead" x1="${phX}" y1="0" x2="${phX}" y2="${H}" stroke="#f59e0b" stroke-width="1.5" opacity="${player.playing ? 0.9 : 0.35}" />`);

  // Min / Max axis hints
  svgParts.push(`<text x="6" y="13" fill="#64748b" font-size="9" font-family="ui-monospace,monospace">${formatParamValue(maxV, unit)}</text>`);
  svgParts.push(`<text x="6" y="${H - 4}" fill="#64748b" font-size="9" font-family="ui-monospace,monospace">${formatParamValue(minV, unit)}</text>`);

  // Draggable control points
  pts.forEach((p, idx) => {
    const cx = barToX(p.bar);
    const cy = valToY(p.value);
    svgParts.push(
      `<circle class="auto-point" data-pt-idx="${idx}" cx="${cx}" cy="${cy}" r="5.5" fill="${enabled ? '#2dd4bf' : '#71717a'}" stroke="#111215" stroke-width="1.5" />`
    );
  });

  el.autoSvg.innerHTML = svgParts.join('');

  // Bind point drag & double-click delete
  const toSvgCoords = (evt) => {
    const rect = el.autoSvg.getBoundingClientRect();
    return {
      x: ((evt.clientX - rect.left) / Math.max(1, rect.width)) * W,
      y: ((evt.clientY - rect.top) / Math.max(1, rect.height)) * H
    };
  };

  el.autoSvg.querySelectorAll('.auto-point').forEach((circle) => {
    const idx = Number(circle.dataset.ptIdx);

    circle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      circle.setPointerCapture(e.pointerId);
      circle.classList.add('dragging');
      const pt = lane.points[idx];
      const onMove = (me) => {
        const { x, y } = toSvgCoords(me);
        pt.bar = xToBar(x);
        pt.value = yToVal(y);
        el.autoReadout.textContent = `Bar ${pt.bar.toFixed(2)} · ${formatParamValue(pt.value, unit)}`;
        markDirty();
        drawAutomationSvg(lane);
      };
      const onUp = () => {
        circle.classList.remove('dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    circle.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (lane.points.length <= 2) {
        showBanner('自动化轨至少需保留 2 个控制点', 'info', 2500);
        return;
      }
      lane.points.splice(idx, 1);
      markDirty();
      drawAutomationSvg(lane);
    });
  });

  // Click empty SVG area to insert new control point
  el.autoSvg.onclick = (e) => {
    if (e.target.classList?.contains('auto-point')) return;
    const { x, y } = toSvgCoords(e);
    const newPt = { bar: xToBar(x), value: yToVal(y) };
    lane.points.push(newPt);
    lane.points.sort((a, b) => a.bar - b.bar);
    el.autoReadout.textContent = `已添加控制点: Bar ${newPt.bar.toFixed(2)} · ${formatParamValue(newPt.value, unit)}`;
    markDirty();
    drawAutomationSvg(lane);
  };
}

function updateAutoPlayhead(bar, step) {
  if (!state.autoOpen || !state.song) return;
  const ph = document.getElementById('auto-playhead');
  if (!ph) return;
  const totalBars = Math.max(1, computeTotalBars(state.song));
  const x = ((bar + Math.max(0, step) / 16) / totalBars) * 1000;
  ph.setAttribute('x1', x.toFixed(1));
  ph.setAttribute('x2', x.toFixed(1));
  ph.setAttribute('opacity', player.playing ? '0.9' : '0.35');
}

function renderTrackInspector() {
  const id = state.selectedTrack;
  const audioTr = findAudioTrack(id);

  el.inspectorTabs.querySelectorAll('[data-insp]').forEach((b) => {
    b.classList.toggle('active', b.dataset.insp === state.inspectorTab);
  });

  el.synthGrid.innerHTML = '';

  if (audioTr) {
    if (!audioTr.eq) audioTr.eq = { lowCut: id === 'vocals' ? 110 : 28, low: 0, mid: 0, high: 0 };
    el.activeTrackName.textContent = `${audioTr.label || id} (Audio Stem)`;

    if (state.inspectorTab === 'eq') {
      renderTrackEqInspector(id, audioTr);
      return;
    }
    if (state.inspectorTab === 'sidechain') {
      renderTrackSidechainInspector(id, audioTr);
      return;
    }

    for (const def of AUDIO_TRACK_DEFS) {
      const curVal = audioTr[def.key] ?? (def.key === 'cutoff' ? 18000 : def.key === 'resonance' ? 0.8 : 0);
      const card = buildParamCard(def.label, curVal, def, 'accent-teal', (newVal) => {
        audioTr[def.key] = newVal;
        markDirty();
      });
      el.synthGrid.appendChild(card);
    }

    for (const def of SEND_DEFS) {
      const curVal = audioTr[def.key] ?? 0;
      const card = buildParamCard(def.label, curVal, def, 'accent-amber', (newVal) => {
        audioTr[def.key] = newVal;
        markDirty();
      });
      el.synthGrid.appendChild(card);
    }
    return;
  }

  const tr = state.song.tracks[id];
  if (!tr) return;
  if (!tr.synth) tr.synth = {};
  if (!tr.eq) tr.eq = { lowCut: id === 'kick' || id === 'bass' ? 24 : 120, low: 0, mid: 0, high: 0 };

  el.activeTrackName.textContent = `${tr.label || id}`;

  if (state.inspectorTab === 'eq') {
    renderTrackEqInspector(id, tr);
    return;
  }
  if (state.inspectorTab === 'sidechain') {
    renderTrackSidechainInspector(id, tr);
    return;
  }

  const synthDefs = SYNTH_DEFS[id] || [];
  for (const def of synthDefs) {
    const curVal = tr.synth[def.key] ?? def.min;
    const card = buildParamCard(def.label, curVal, def, 'accent-teal', (newVal) => {
      tr.synth[def.key] = newVal;
      markDirty();
    });
    el.synthGrid.appendChild(card);
  }

  for (const def of SEND_DEFS) {
    if (def.melodicOnly && (id === 'kick' || id === 'drums')) continue;
    const curVal = tr[def.key] ?? 0;
    const card = buildParamCard(def.label, curVal, def, 'accent-amber', (newVal) => {
      tr[def.key] = newVal;
      markDirty();
    });
    el.synthGrid.appendChild(card);
  }
}

function renderTrackEqInspector(id, tr) {
  const eq = tr.eq;
  const split = document.createElement('div');
  split.className = 'dsp-split';

  const vizCard = document.createElement('div');
  vizCard.className = 'dsp-viz-card';
  vizCard.innerHTML = `
    <div class="dsp-viz-head">
      <span class="mono-muted">频率响应 (20Hz – 20kHz)</span>
      <button class="btn btn-xs btn-ghost" id="btn-eq-reset">重置 EQ</button>
    </div>
    <svg class="dsp-viz-svg" id="eq-curve-svg" viewBox="0 0 300 110"></svg>
  `;

  const ctrlGrid = document.createElement('div');
  ctrlGrid.className = 'dsp-controls-grid';

  const eqDefs = [
    { key: 'lowCut', label: '低切 Low Cut', min: 20, max: 600, step: 5, unit: 'Hz' },
    { key: 'low', label: '低频 Low (120Hz)', min: -12, max: 12, step: 0.5, unit: 'dB' },
    { key: 'mid', label: '中频 Mid (1.2kHz)', min: -12, max: 12, step: 0.5, unit: 'dB' },
    { key: 'high', label: '高频 High (6.2kHz)', min: -12, max: 12, step: 0.5, unit: 'dB' }
  ];

  const drawEqSvg = () => {
    const svg = vizCard.querySelector('#eq-curve-svg');
    const W = 300;
    const H = 110;
    const midY = H / 2;
    const pts = [];
    const lc = eq.lowCut ?? 24;
    const low = eq.low ?? 0;
    const mid = eq.mid ?? 0;
    const high = eq.high ?? 0;

    for (let i = 0; i <= 60; i++) {
      const norm = i / 60;
      const freq = 20 * Math.pow(1000, norm); // 20Hz..20kHz log scale
      let db = 0;
      if (freq < lc * 1.4) {
        const ratio = freq / Math.max(20, lc);
        db += -24 * Math.max(0, Math.log2(1 / Math.max(0.05, ratio)));
      }
      // Smooth shelf & bell approximations for crisp visual feedback
      db += low / (1 + Math.pow(freq / 140, 2));
      db += mid * Math.exp(-Math.pow(Math.log2(freq / 1250) / 0.85, 2));
      db += high / (1 + Math.pow(5200 / freq, 2));

      const clampedDb = Math.max(-18, Math.min(15, db));
      const y = midY - (clampedDb / 16) * (H * 0.42);
      pts.push(`${(norm * W).toFixed(1)},${y.toFixed(1)}`);
    }

    const line = pts.join(' ');
    svg.innerHTML = `
      <line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="#2c303a" stroke-dasharray="3 3" />
      <text x="4" y="104" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">20Hz</text>
      <text x="90" y="104" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">200Hz</text>
      <text x="172" y="104" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">1.2k</text>
      <text x="258" y="104" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">20kHz</text>
      <polygon points="0,${midY} ${line} ${W},${midY}" fill="rgba(45, 212, 191, 0.14)" />
      <polyline points="${line}" fill="none" stroke="#2dd4bf" stroke-width="2" />
    `;
  };

  for (const def of eqDefs) {
    const val = eq[def.key] ?? 0;
    const card = buildParamCard(def.label, val, def, 'accent-teal', (nv) => {
      eq[def.key] = nv;
      markDirty();
      drawEqSvg();
    });
    ctrlGrid.appendChild(card);
  }

  vizCard.querySelector('#btn-eq-reset').addEventListener('click', () => {
    tr.eq = { lowCut: id === 'kick' || id === 'bass' ? 24 : 120, low: 0, mid: 0, high: 0 };
    markDirty();
    renderTrackInspector();
  });

  split.append(vizCard, ctrlGrid);
  el.synthGrid.appendChild(split);
  drawEqSvg();
}

function renderTrackSidechainInspector(id, tr) {
  if (id === 'kick' || id === 'drums') {
    const note = document.createElement('div');
    note.className = 'tag-muted';
    note.style.gridColumn = '1 / -1';
    note.textContent = 'Kick 是侧链触发源（Drums 不受侧链抽吸）。请选中 Rolling Bass / Melodic Arp / Dark Pad / Cyber Lead 调节侧链包络曲线。';
    el.synthGrid.appendChild(note);
    return;
  }

  const split = document.createElement('div');
  split.className = 'dsp-split';

  const vizCard = document.createElement('div');
  vizCard.className = 'dsp-viz-card';
  vizCard.innerHTML = `
    <div class="dsp-viz-head">
      <span class="mono-muted">1-Beat 侧链抽吸包络 (Kick 触发)</span>
      <span class="mono-val" id="sc-curve-badge" style="color:var(--amber);font-size:11px"></span>
    </div>
    <svg class="dsp-viz-svg" id="sc-curve-svg" viewBox="0 0 300 110"></svg>
  `;

  const ctrlGrid = document.createElement('div');
  ctrlGrid.className = 'dsp-controls-grid';

  const drawScSvg = () => {
    const amt = tr.sidechain ?? 0;
    const curve = tr.sidechainCurve || 'tight';
    vizCard.querySelector('#sc-curve-badge').textContent = `${curve.toUpperCase()} · ${Math.round(amt * 100)}%`;
    const svg = vizCard.querySelector('#sc-curve-svg');
    const W = 300;
    const H = 110;
    const topY = 14;
    const botY = 96;
    const gainToY = (g) => botY - Math.max(0, Math.min(1, g)) * (botY - topY);

    let pts;
    if (amt <= 0.01) {
      pts = [[0, 1], [1, 1]];
    } else if (curve === 'pump') {
      const fl = Math.max(0.04, 1 - amt * 0.92);
      pts = [[0, 1], [0.02, fl], [0.24, fl], [0.46, fl + (1 - fl) * 0.42], [0.72, 1], [1, 1]];
    } else if (curve === 'offbeat') {
      const fl = Math.max(0.05, 1 - amt * 0.88);
      pts = [[0, 1], [0.02, fl], [0.35, fl], [0.46, fl + (1 - fl) * 0.55], [0.58, 1], [1, 1]];
    } else if (curve === 'gentle') {
      const fl = Math.max(0.18, 1 - amt * 0.62);
      pts = [[0, 1], [0.04, fl], [0.24, fl + (1 - fl) * 0.55], [0.52, 1], [1, 1]];
    } else {
      const fl = Math.max(0.06, 1 - amt * 0.86);
      pts = [[0, 1], [0.02, fl], [0.16, fl + (1 - fl) * 0.52], [0.38, 1], [1, 1]];
    }

    const line = pts.map(([x, g]) => `${(x * W).toFixed(1)},${gainToY(g).toFixed(1)}`).join(' ');
    svg.innerHTML = `
      <line x1="0" y1="${topY}" x2="${W}" y2="${topY}" stroke="#262b36" stroke-dasharray="3 3" />
      <line x1="${W * 0.5}" y1="0" x2="${W * 0.5}" y2="${H}" stroke="#262b36" stroke-dasharray="2 4" />
      <polygon points="0,${botY} ${line} ${W},${botY}" fill="rgba(245, 158, 11, 0.16)" />
      <polyline points="${line}" fill="none" stroke="#f59e0b" stroke-width="2.2" />
      <text x="4" y="106" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">Beat 0 (Kick)</text>
      <text x="132" y="106" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">1/8</text>
      <text x="266" y="106" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">Beat 1</text>
    `;
  };

  // Preset buttons
  const presetRow = document.createElement('div');
  presetRow.className = 'curve-preset-row';
  for (const pr of SIDECHAIN_PRESETS) {
    const b = document.createElement('button');
    b.className = `btn btn-xs btn-ghost${(tr.sidechainCurve || 'tight') === pr.id ? ' active' : ''}`;
    b.textContent = pr.label;
    b.addEventListener('click', () => {
      tr.sidechainCurve = pr.id;
      markDirty();
      renderTrackInspector();
    });
    presetRow.appendChild(b);
  }
  ctrlGrid.appendChild(presetRow);

  // Depth slider
  const depthCard = buildParamCard(
    '侧链深度 Depth',
    tr.sidechain ?? 0.6,
    { min: 0, max: 1, step: 0.02, unit: '%' },
    'accent-amber',
    (nv) => {
      tr.sidechain = nv;
      markDirty();
      drawScSvg();
    }
  );
  ctrlGrid.appendChild(depthCard);

  split.append(vizCard, ctrlGrid);
  el.synthGrid.appendChild(split);
  drawScSvg();
}

function buildParamCard(label, initialVal, def, accentClass, onChange) {
  const card = document.createElement('div');
  card.className = 'param-card';
  card.innerHTML = `
    <div class="param-card-top">
      <span class="param-name">${label}</span>
      <span class="param-val">${formatParamValue(initialVal, def.unit)}</span>
    </div>
    <input type="range" class="${accentClass}" min="${def.min}" max="${def.max}" step="${def.step}" value="${initialVal}" />
  `;
  const range = card.querySelector('input');
  const valEl = card.querySelector('.param-val');
  range.addEventListener('input', () => {
    const v = Number(range.value);
    valEl.textContent = formatParamValue(v, def.unit);
    onChange(v);
  });
  return card;
}

function ensureValidSelectedPattern() {
  const tr = state.song?.tracks?.[state.selectedTrack];
  if (!tr?.patterns) return;
  const names = Object.keys(tr.patterns);
  const curSecPat = state.song.arrangement[state.activeSectionIndex]?.tracks?.[state.selectedTrack];
  if (curSecPat && tr.patterns[curSecPat]) {
    state.selectedPattern = curSecPat;
  } else if (!tr.patterns[state.selectedPattern]) {
    state.selectedPattern = names[0] || 'A';
  }
}

function renderPatternEditor() {
  // Sync mode tab UI
  el.seqModeTabs.querySelectorAll('[data-seq-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.seqMode === state.seqMode);
  });

  if (state.seqMode === 'all') {
    el.patternTabs.innerHTML = '';
    el.patternTabs.classList.add('hidden');
    renderAllTracksSequencer();
    return;
  }

  el.patternTabs.classList.remove('hidden');
  const id = state.selectedTrack;
  const tr = state.song.tracks[id];
  if (!tr) {
    el.patternTabs.innerHTML = '';
    el.patternSubbar.innerHTML = '';
    el.patternEditor.innerHTML = '<div class="lrc-empty">当前选中音频分轨（Audio Stem）— 请在上方波形区点击跳播、在通道条调节混响/EQ/侧链，或点击左侧「合成器叠轨」编辑 MIDI 音序。</div>';
    return;
  }
  const patNames = Object.keys(tr.patterns || {});
  if (!tr.patterns[state.selectedPattern]) state.selectedPattern = patNames[0];

  // Pattern A/B/C Tabs
  el.patternTabs.innerHTML = '';
  for (const name of patNames) {
    const btn = document.createElement('button');
    btn.className = `seg-tab${name === state.selectedPattern ? ' active' : ''}`;
    btn.textContent = `样式 ${name}`;
    btn.addEventListener('click', () => {
      state.selectedPattern = name;
      state.patternBarPage = 0;
      renderPatternEditor();
    });
    el.patternTabs.appendChild(btn);
  }

  const pat = tr.patterns[state.selectedPattern];
  el.patternSubbar.innerHTML = '';
  el.patternEditor.innerHTML = '';

  if (id === 'kick') {
    renderKickPattern(pat);
  } else if (id === 'drums') {
    renderDrumsPattern(pat);
  } else if (id === 'pad') {
    renderPadPattern(pat);
  } else {
    renderMelodicPattern(id, pat);
  }
}

function renderAllTracksSequencer() {
  const secIdx = state.activeSectionIndex;
  const sec = state.song.arrangement[secIdx] || state.song.arrangement[0];
  el.patternSubbar.innerHTML = '';
  el.patternEditor.innerHTML = '';

  // Bar 1 / Bar 2 toggle for 32-step melodic patterns
  const barTabs = document.createElement('div');
  barTabs.className = 'seg-tabs';
  for (let p = 0; p < 2; p++) {
    const b = document.createElement('button');
    b.className = `seg-tab${state.patternBarPage === p ? ' active' : ''}`;
    b.textContent = `第 ${p + 1} 小节`;
    b.addEventListener('click', () => {
      state.patternBarPage = p;
      renderPatternEditor();
    });
    barTabs.appendChild(b);
  }
  el.patternSubbar.appendChild(barTabs);

  const info = document.createElement('span');
  info.className = 'tag-muted';
  info.textContent = `当前段落: ${sec?.name || '-'} · 点轨名调音色 · 点格子即改音序`;
  el.patternSubbar.appendChild(info);

  const grid = document.createElement('div');
  grid.className = 'all-tracks-grid';

  // Step number header row
  const hdr = document.createElement('div');
  hdr.className = 'all-header-row';
  const hdrLbl = document.createElement('span');
  hdrLbl.className = 'mono-muted';
  hdrLbl.textContent = '轨道 / 样式';
  hdr.appendChild(hdrLbl);
  for (let s = 0; s < 16; s++) {
    const sp = document.createElement('span');
    sp.className = `step-num${s % 4 === 0 ? ' beat-start' : ''}`;
    sp.textContent = String(s + 1);
    hdr.appendChild(sp);
  }
  grid.appendChild(hdr);

  const makeLaneMeta = (trackId, title, isSub = false, showSelect = true) => {
    const tr = state.song.tracks[trackId];
    const patNames = Object.keys(tr.patterns || {});
    const assignedPat = sec?.tracks?.[trackId] || '';
    const displayPat = assignedPat || patNames[0];

    const wrap = document.createElement('div');
    wrap.className = 'all-lane-meta';

    const btn = document.createElement('button');
    btn.className = `all-lane-btn${isSub ? ' sub-lane' : ''}${state.selectedTrack === trackId && !isSub ? ' selected' : ''}`;
    btn.innerHTML = isSub
      ? `<span>${title}</span>`
      : `<span class="lane-swatch" style="--lane-color:${TRACK_COLORS[trackId]}"></span><span>${title}</span>`;
    btn.addEventListener('click', () => selectTrack(trackId));
    wrap.appendChild(btn);

    if (showSelect) {
      const sel = document.createElement('select');
      sel.className = 'mini-pat-select';
      sel.title = `切换 ${sec?.name || ''} 段落中 ${tr.label || trackId} 的样式`;
      const offOpt = document.createElement('option');
      offOpt.value = '';
      offOpt.textContent = '关';
      sel.appendChild(offOpt);
      for (const pn of patNames) {
        const opt = document.createElement('option');
        opt.value = pn;
        opt.textContent = pn;
        sel.appendChild(opt);
      }
      sel.value = assignedPat;
      sel.addEventListener('change', () => {
        if (!sec.tracks) sec.tracks = {};
        if (sel.value) sec.tracks[trackId] = sel.value;
        else delete sec.tracks[trackId];
        markDirty();
        renderArrangementMatrix();
        updateMixerPatternBadges();
        renderPatternEditor();
      });
      wrap.appendChild(sel);
    }

    return { wrap, assignedPat, displayPat };
  };

  // 1. Kick Row
  {
    const { wrap, assignedPat, displayPat } = makeLaneMeta('kick', 'Kick');
    const pat = state.song.tracks.kick.patterns[displayPat] || [];
    const row = document.createElement('div');
    row.className = `all-lane-row${assignedPat ? '' : ' inactive-in-sec'}`;
    row.style.setProperty('--lane-color', TRACK_COLORS.kick);
    row.appendChild(wrap);
    for (let s = 0; s < 16; s++) {
      const v = pat[s] || 0;
      const cell = document.createElement('button');
      cell.className = `all-step-cell${Math.floor(s / 4) % 2 === 1 ? ' beat-group' : ''}${v >= 0.9 ? ' accent' : v > 0 ? ' on' : ''}`;
      cell.dataset.step = String(s);
      cell.textContent = v > 0 ? '●' : '';
      cell.addEventListener('click', () => {
        pat[s] = v === 0 ? 1.0 : v >= 0.9 ? 0.65 : 0;
        markDirty();
        renderPatternEditor();
      });
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }

  // 2. Drums (4 lanes: CLAP, CL HAT, OP HAT, PERC)
  {
    const drumAssigned = sec?.tracks?.drums || '';
    const drumPatName = drumAssigned || Object.keys(state.song.tracks.drums.patterns)[0];
    const pat = state.song.tracks.drums.patterns[drumPatName] || {};
    const laneNames = [
      { key: 'clap', label: 'Drums · Clap', sub: false },
      { key: 'ch', label: 'CL HAT', sub: true },
      { key: 'oh', label: 'OP HAT', sub: true },
      { key: 'perc', label: 'PERC', sub: true }
    ];
    laneNames.forEach((ln, idx) => {
      if (!Array.isArray(pat[ln.key])) pat[ln.key] = new Array(16).fill(0);
      const arr = pat[ln.key];
      const { wrap } = makeLaneMeta('drums', ln.label, ln.sub, idx === 0);
      const row = document.createElement('div');
      row.className = `all-lane-row${drumAssigned ? '' : ' inactive-in-sec'}`;
      row.style.setProperty('--lane-color', TRACK_COLORS.drums);
      row.appendChild(wrap);
      for (let s = 0; s < 16; s++) {
        const v = arr[s] || 0;
        const cell = document.createElement('button');
        cell.className = `all-step-cell${Math.floor(s / 4) % 2 === 1 ? ' beat-group' : ''}${v >= 0.75 ? ' accent' : v > 0 ? ' on' : ''}`;
        cell.dataset.step = String(s);
        cell.textContent = v > 0 ? '▪' : '';
        cell.addEventListener('click', () => {
          arr[s] = v > 0 ? 0 : 0.78;
          markDirty();
          renderPatternEditor();
        });
        row.appendChild(cell);
      }
      grid.appendChild(row);
    });
  }

  const div1 = document.createElement('div');
  div1.className = 'all-divider';
  grid.appendChild(div1);

  // 3. Melodic Tracks: Bass, Arp, Lead
  const melodicTracks = [
    { id: 'bass', label: 'Rolling Bass', defNote: 'F1', defLen: 0.85 },
    { id: 'arp', label: 'Melodic Arp', defNote: 'F3', defLen: 0.85 },
    { id: 'lead', label: 'Cyber Lead', defNote: 'C5', defLen: 1.8 }
  ];

  for (const mt of melodicTracks) {
    const { wrap, assignedPat, displayPat } = makeLaneMeta(mt.id, mt.label);
    const pat = state.song.tracks[mt.id].patterns[displayPat] || [];
    const offset = pat.length === 32 ? state.patternBarPage * 16 : 0;
    const row = document.createElement('div');
    row.className = `all-lane-row${assignedPat ? '' : ' inactive-in-sec'}`;
    row.style.setProperty('--lane-color', TRACK_COLORS[mt.id]);
    row.appendChild(wrap);

    for (let s = 0; s < 16; s++) {
      const idx = offset + s;
      const raw = pat[idx];
      const active = Boolean(raw);
      const noteStr = active ? (typeof raw === 'string' ? raw : raw.note) : '';
      const cell = document.createElement('button');
      cell.className = `all-step-cell${Math.floor(s / 4) % 2 === 1 ? ' beat-group' : ''}${active ? ' on' : ''}`;
      cell.dataset.step = String(s);
      cell.textContent = noteStr;
      cell.title = active
        ? `${mt.label} Step ${s + 1}: ${noteStr}（单击关闭 · Shift+单击升半音）`
        : `${mt.label} Step ${s + 1}: 空（单击填入 ${mt.defNote}）`;
      cell.addEventListener('click', (e) => {
        if (active && e.shiftKey) {
          shiftStepPitch(pat, idx, +1);
          return;
        }
        if (pat[idx]) pat[idx] = null;
        else pat[idx] = { note: mt.defNote, vel: 0.86, len: mt.defLen };
        markDirty();
        renderPatternEditor();
      });
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }

  // 4. Pad Chord Track Row
  {
    const { wrap, assignedPat, displayPat } = makeLaneMeta('pad', 'Dark Pad');
    const chords = state.song.tracks.pad.patterns[displayPat] || [];
    const row = document.createElement('div');
    row.className = `all-lane-row${assignedPat ? '' : ' inactive-in-sec'}`;
    row.style.setProperty('--lane-color', TRACK_COLORS.pad);
    row.appendChild(wrap);

    const strip = document.createElement('div');
    strip.className = 'all-pad-strip';
    chords.forEach((ch, idx) => {
      const chip = document.createElement('button');
      chip.className = 'all-pad-chip';
      chip.dataset.padBar = String(ch.bar || 0);
      chip.style.gridColumn = `span ${Math.max(1, Math.min(4, ch.lenBars || 1))}`;
      chip.textContent = `B${(ch.bar || 0) + 1}: ${(ch.notes || []).join(' ')}`;
      chip.title = '点击切换到单轨精调编辑和弦音符';
      chip.addEventListener('click', () => {
        state.selectedTrack = 'pad';
        state.selectedPattern = displayPat;
        state.seqMode = 'single';
        renderArrangementMatrix();
        renderMixer();
        renderTrackInspector();
        renderPatternEditor();
      });
      strip.appendChild(chip);
    });
    row.appendChild(strip);
    grid.appendChild(row);
  }

  el.patternEditor.appendChild(grid);
  updateAllTracksPadHighlight(state.activeBar, secIdx);
  if (state.activeStep >= 0) updateStepPlayhead(state.activeStep);
}

function updateAllTracksPadHighlight(bar, sectionIndex) {
  const timeline = buildSectionTimeline(state.song);
  const sec = timeline[sectionIndex];
  if (!sec) return;
  const barInSec = Math.max(0, bar - sec.startBar);
  const pos4 = barInSec % 4;
  el.patternEditor.querySelectorAll('.all-pad-chip').forEach((chip) => {
    chip.classList.toggle('active-bar', Number(chip.dataset.padBar) === pos4);
  });
}

function renderKickPattern(pat) {
  el.patternSubbar.innerHTML = `<span class="tag-muted">点击步进切换：关闭 / 标准 / 重音</span>`;
  const grid = document.createElement('div');
  grid.className = 'drum-grid';
  grid.appendChild(buildStepHeaderRow());

  const row = document.createElement('div');
  row.className = 'drum-row';
  const lbl = document.createElement('span');
  lbl.className = 'lane-label';
  lbl.textContent = 'KICK';
  row.appendChild(lbl);

  for (let s = 0; s < 16; s++) {
    const pad = document.createElement('button');
    const v = pat[s] || 0;
    pad.className = `step-pad${Math.floor(s / 4) % 2 === 1 ? ' beat-group' : ''}${v >= 0.9 ? ' accent' : v > 0 ? ' on' : ''}`;
    pad.dataset.step = String(s);
    pad.title = `Step ${s + 1} (力度 ${Math.round(v * 100)}%)`;
    pad.addEventListener('click', () => {
      pat[s] = v === 0 ? 1.0 : v >= 0.9 ? 0.65 : 0;
      markDirty();
      renderPatternEditor();
    });
    row.appendChild(pad);
  }
  grid.appendChild(row);
  el.patternEditor.appendChild(grid);
}

function renderDrumsPattern(pat) {
  el.patternSubbar.innerHTML = `<span class="tag-muted">点击切换击打 · 4 轨 909 鼓机</span>`;
  const grid = document.createElement('div');
  grid.className = 'drum-grid';
  grid.appendChild(buildStepHeaderRow());

  const laneTitles = { clap: 'CLAP', ch: 'CL HAT', oh: 'OP HAT', perc: 'PERC' };
  for (const lane of DRUM_LANES) {
    if (!Array.isArray(pat[lane])) pat[lane] = new Array(16).fill(0);
    const arr = pat[lane];
    const row = document.createElement('div');
    row.className = 'drum-row';
    const lbl = document.createElement('span');
    lbl.className = 'lane-label';
    lbl.textContent = laneTitles[lane];
    row.appendChild(lbl);

    for (let s = 0; s < 16; s++) {
      const v = arr[s] || 0;
      const pad = document.createElement('button');
      pad.className = `step-pad${Math.floor(s / 4) % 2 === 1 ? ' beat-group' : ''}${v >= 0.75 ? ' accent' : v > 0 ? ' on' : ''}`;
      pad.dataset.step = String(s);
      pad.title = `${laneTitles[lane]} Step ${s + 1} (${Math.round(v * 100)}%)`;
      pad.addEventListener('click', (e) => {
        if (e.shiftKey) {
          arr[s] = v >= 0.85 ? 0.45 : 0.92;
        } else {
          arr[s] = v > 0 ? 0 : 0.78;
        }
        markDirty();
        renderPatternEditor();
      });
      row.appendChild(pad);
    }
    grid.appendChild(row);
  }
  el.patternEditor.appendChild(grid);
}

function renderMelodicPattern(trackId, pat) {
  const isTwoBar = pat.length === 32;
  const offset = isTwoBar ? state.patternBarPage * 16 : 0;

  if (isTwoBar) {
    const barTabs = document.createElement('div');
    barTabs.className = 'seg-tabs';
    for (let p = 0; p < 2; p++) {
      const b = document.createElement('button');
      b.className = `seg-tab${state.patternBarPage === p ? ' active' : ''}`;
      b.textContent = `第 ${p + 1} 小节`;
      b.addEventListener('click', () => {
        state.patternBarPage = p;
        renderPatternEditor();
      });
      barTabs.appendChild(b);
    }
    el.patternSubbar.appendChild(barTabs);
  }

  const hint = document.createElement('span');
  hint.className = 'tag-muted';
  hint.textContent = '点空白放音符并试听 · 点音符删除 · Shift+点音符切时值 · 底部拖力度';
  el.patternSubbar.appendChild(hint);

  const wrap = document.createElement('div');
  wrap.className = 'pr-wrap';

  // Piano Roll Toolbar: Scale Lock + Fold + Note Length + Transpose
  const toolbar = document.createElement('div');
  toolbar.className = 'pr-toolbar';

  const leftTools = document.createElement('div');
  leftTools.className = 'pr-tool-group';

  const lockLbl = document.createElement('span');
  lockLbl.className = 'mono-muted';
  lockLbl.textContent = '调式锁:';

  const rootSel = document.createElement('select');
  rootSel.className = 'select-input select-xs';
  ROOT_NAMES.forEach((rn, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = rn;
    rootSel.appendChild(opt);
  });
  rootSel.value = String(state.scaleRootPc);
  rootSel.addEventListener('change', () => {
    state.scaleRootPc = Number(rootSel.value);
    renderPatternEditor();
  });

  const scaleSel = document.createElement('select');
  scaleSel.className = 'select-input select-xs';
  for (const [k, label] of Object.entries(SCALE_LABELS)) {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = label;
    scaleSel.appendChild(opt);
  }
  scaleSel.value = state.scaleName;
  scaleSel.addEventListener('change', () => {
    state.scaleName = scaleSel.value;
    renderPatternEditor();
  });

  const foldBtn = document.createElement('button');
  foldBtn.className = `btn btn-xs btn-ghost${state.foldScale ? ' active' : ''}`;
  foldBtn.textContent = state.foldScale ? '仅调内音: 开' : '仅调内音: 关';
  foldBtn.addEventListener('click', () => {
    state.foldScale = !state.foldScale;
    renderPatternEditor();
  });

  leftTools.append(lockLbl, rootSel, scaleSel, foldBtn);

  const rightTools = document.createElement('div');
  rightTools.className = 'pr-tool-group';

  const lenLbl = document.createElement('span');
  lenLbl.className = 'mono-muted';
  lenLbl.textContent = '时值:';
  const lenSel = document.createElement('select');
  lenSel.className = 'select-input select-xs';
  for (const [val, txt] of [['0.85', '1/16'], ['1.8', '1/8'], ['3.5', '1/4']]) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = txt;
    lenSel.appendChild(opt);
  }
  lenSel.value = String(state.defaultNoteLen);
  lenSel.addEventListener('change', () => {
    state.defaultNoteLen = Number(lenSel.value);
  });

  const transLbl = document.createElement('span');
  transLbl.className = 'mono-muted';
  transLbl.textContent = '移调:';
  rightTools.append(lenLbl, lenSel, transLbl);

  for (const [delta, txt] of [[-12, '-8度'], [-1, '-1'], [1, '+1'], [12, '+8度']]) {
    const tb = document.createElement('button');
    tb.className = 'btn btn-xs btn-ghost';
    tb.textContent = txt;
    tb.addEventListener('click', () => {
      for (let i = 0; i < pat.length; i++) {
        if (!pat[i]) continue;
        const nStr = typeof pat[i] === 'string' ? pat[i] : pat[i].note;
        const m = noteToMidi(nStr);
        if (m === null) continue;
        const nextN = midiToNote(Math.max(24, Math.min(96, m + delta)));
        if (typeof pat[i] === 'string') pat[i] = { note: nextN, vel: 0.85, len: 0.85 };
        else pat[i].note = nextN;
      }
      markDirty();
      renderPatternEditor();
    });
    rightTools.appendChild(tb);
  }

  toolbar.append(leftTools, rightTools);
  wrap.appendChild(toolbar);

  // Determine vertical pitch range covering both track defaults and existing notes
  const defaultRanges = {
    bass: [24, 48],  // C1..C3
    arp: [48, 72],   // C3..C5
    lead: [60, 84]   // C4..C6
  };
  let [minMidi, maxMidi] = defaultRanges[trackId] || [48, 72];
  const existingMidis = new Set();
  for (let s = 0; s < 16; s++) {
    const c = pat[offset + s];
    if (!c) continue;
    const m = noteToMidi(typeof c === 'string' ? c : c.note);
    if (m !== null) {
      existingMidis.add(m);
      if (m < minMidi) minMidi = m;
      if (m > maxMidi) maxMidi = m;
    }
  }

  const rowsMidi = [];
  for (let m = maxMidi; m >= minMidi; m--) {
    const inSc = isMidiInScale(m, state.scaleRootPc, state.scaleName);
    if (!state.foldScale || inSc || existingMidis.has(m)) {
      rowsMidi.push(m);
    }
  }

  const grid = document.createElement('div');
  grid.className = 'pr-grid';
  const blackPcs = new Set([1, 3, 6, 8, 10]);

  for (const midi of rowsMidi) {
    const noteName = midiToNote(midi);
    const inSc = isMidiInScale(midi, state.scaleRootPc, state.scaleName);
    const isRoot = (midi % 12) === (state.scaleRootPc % 12);

    const row = document.createElement('div');
    row.className = `pr-row${!inSc ? ' out-of-scale' : ''}${isRoot ? ' root-row' : ''}`;

    const keyBtn = document.createElement('button');
    keyBtn.className = `pr-key${blackPcs.has(midi % 12) ? ' black-key' : ''}${inSc ? ' in-scale' : ''}${isRoot ? ' root-key' : ''}`;
    keyBtn.innerHTML = `<span>${isRoot ? '◆' : ''}</span><span>${noteName}</span>`;
    keyBtn.title = `点击试听 ${noteName}`;
    keyBtn.addEventListener('click', () => player.previewNote(trackId, noteName, 0.85));
    row.appendChild(keyBtn);

    for (let s = 0; s < 16; s++) {
      const idx = offset + s;
      const cellData = pat[idx];
      const cellMidi = cellData ? noteToMidi(typeof cellData === 'string' ? cellData : cellData.note) : null;

      const cell = document.createElement('div');
      cell.className = `pr-cell${s % 4 === 0 ? ' beat-start' : ''}`;
      cell.dataset.step = String(s);

      if (cellMidi === midi) {
        const lenSteps = typeof cellData === 'object' && cellData.len ? cellData.len : 0.85;
        const spanCols = Math.max(1, Math.min(16 - s, Math.round(lenSteps)));
        const noteEl = document.createElement('div');
        noteEl.className = 'pr-note';
        noteEl.style.setProperty('--note-color', TRACK_COLORS[trackId] || '#f59e0b');
        noteEl.style.width = `calc(${spanCols * 100}% - 2px)`;
        noteEl.textContent = noteName;
        noteEl.title = `${noteName} · 时值 ${lenSteps} 步 · 单击删除 / Shift+单击切换时值`;
        noteEl.addEventListener('click', (e) => {
          e.stopPropagation();
          if (e.shiftKey) {
            const nextLen = lenSteps < 1.2 ? 1.8 : lenSteps < 2.5 ? 3.5 : 0.85;
            if (typeof pat[idx] === 'string') pat[idx] = { note: noteName, vel: 0.85, len: nextLen };
            else pat[idx].len = nextLen;
          } else {
            pat[idx] = null;
          }
          markDirty();
          renderPatternEditor();
        });
        cell.appendChild(noteEl);
      } else {
        cell.addEventListener('click', () => {
          pat[idx] = {
            note: noteName,
            vel: typeof cellData === 'object' && cellData?.vel ? cellData.vel : 0.86,
            len: state.defaultNoteLen
          };
          player.previewNote(trackId, noteName, 0.85);
          markDirty();
          renderPatternEditor();
        });
      }

      row.appendChild(cell);
    }

    grid.appendChild(row);
  }
  wrap.appendChild(grid);

  // Velocity Lane (aligned 1:1 under steps 1..16)
  const velLane = document.createElement('div');
  velLane.className = 'vel-lane';
  const vLbl = document.createElement('span');
  vLbl.className = 'vel-label';
  vLbl.textContent = 'VEL';
  velLane.appendChild(vLbl);

  for (let s = 0; s < 16; s++) {
    const idx = offset + s;
    const raw = pat[idx];
    const col = document.createElement('div');
    col.className = `vel-col${s % 4 === 0 ? ' beat-start' : ''}${raw ? '' : ' empty'}`;
    const vel = raw ? (typeof raw === 'object' && raw.vel !== undefined ? raw.vel : 0.85) : 0;
    const bar = document.createElement('div');
    bar.className = 'vel-bar';
    bar.style.height = `${Math.round(vel * 100)}%`;
    col.title = raw ? `Step ${s + 1} 力度 ${Math.round(vel * 100)}%（点击/上下拖动调节）` : '';

    if (raw) {
      const updateVel = (evt) => {
        const rect = col.getBoundingClientRect();
        const ratio = 1 - Math.max(0, Math.min(1, (evt.clientY - rect.top) / Math.max(1, rect.height)));
        const nextVel = Number(Math.max(0.2, Math.min(1.0, ratio)).toFixed(2));
        if (typeof pat[idx] === 'string') pat[idx] = { note: pat[idx], vel: nextVel, len: 0.85 };
        else pat[idx].vel = nextVel;
        bar.style.height = `${Math.round(nextVel * 100)}%`;
        markDirty();
      };
      col.addEventListener('pointerdown', (e) => {
        col.setPointerCapture(e.pointerId);
        updateVel(e);
        const onMove = (me) => updateVel(me);
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    col.appendChild(bar);
    velLane.appendChild(col);
  }
  wrap.appendChild(velLane);

  el.patternEditor.appendChild(wrap);
  if (state.activeStep >= 0) updateStepPlayhead(state.activeStep);
}

function shiftStepPitch(pat, idx, delta) {
  const cur = pat[idx];
  if (!cur) return;
  const noteStr = typeof cur === 'string' ? cur : cur.note;
  const midi = noteToMidi(noteStr);
  if (midi === null) return;
  const nextNote = midiToNote(Math.max(24, Math.min(96, midi + delta)));
  if (typeof cur === 'string') {
    pat[idx] = { note: nextNote, vel: 0.85, len: 0.85 };
  } else {
    cur.note = nextNote;
  }
  markDirty();
  renderPatternEditor();
}

function renderPadPattern(chords) {
  el.patternSubbar.innerHTML = `<span class="tag-muted">逗号分隔和弦音名，回车生效（如 F2, C3, G3, Ab3）</span>`;
  const list = document.createElement('div');
  list.className = 'pad-list';

  chords.forEach((ev, idx) => {
    const row = document.createElement('div');
    row.className = 'pad-row';

    const barLbl = document.createElement('span');
    barLbl.className = 'mono-val';
    barLbl.textContent = `Bar ${(ev.bar || 0) + 1}`;

    const notesInput = document.createElement('input');
    notesInput.className = 'text-input';
    notesInput.value = (ev.notes || []).join(', ');
    notesInput.addEventListener('change', () => {
      const parsed = notesInput.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const invalid = parsed.filter((n) => noteToMidi(n) === null);
      if (parsed.length === 0 || invalid.length > 0) {
        showBanner(`和弦音名无效: ${invalid.join(', ') || '不能为空'}`, 'error', 5000);
        notesInput.value = (ev.notes || []).join(', ');
        return;
      }
      ev.notes = parsed;
      markDirty();
    });

    const lenLbl = document.createElement('span');
    lenLbl.className = 'mono-muted';
    lenLbl.textContent = `时值 ${ev.lenBars || 1} 小节`;

    const velInput = document.createElement('input');
    velInput.type = 'range';
    velInput.min = '0.2';
    velInput.max = '1';
    velInput.step = '0.02';
    velInput.value = String(ev.vel ?? 0.76);
    velInput.addEventListener('input', () => {
      ev.vel = Number(velInput.value);
      markDirty();
    });

    row.append(barLbl, notesInput, lenLbl, velInput);
    list.appendChild(row);
  });

  el.patternEditor.appendChild(list);
}

function buildStepHeaderRow() {
  const hdr = document.createElement('div');
  hdr.className = 'step-header-row';
  hdr.appendChild(document.createElement('span'));
  for (let s = 0; s < 16; s++) {
    const sp = document.createElement('span');
    sp.className = `step-num${s % 4 === 0 ? ' beat-start' : ''}`;
    sp.textContent = String(s + 1);
    hdr.appendChild(sp);
  }
  return hdr;
}

function updateStepPlayhead(step) {
  const nodes = el.patternEditor.querySelectorAll('[data-step]');
  nodes.forEach((n) => {
    n.classList.toggle('playhead', step >= 0 && Number(n.dataset.step) === step);
  });
}

// ── Multi-Track Audio Stem Waveforms & Variant B Real-Time Lyrics ─────────

function renderWaveformPanel() {
  const audioTracks = getAudioTracks();
  el.waveformPanel.classList.toggle('hidden', audioTracks.length === 0);
  if (audioTracks.length === 0) return;

  el.waveformLanes.innerHTML = '';
  for (const at of audioTracks) {
    const lane = document.createElement('div');
    lane.className = `wave-lane${state.selectedTrack === at.id ? ' selected' : ''}${isAudioTrackAudible(at) ? '' : ' muted'}`;
    lane.innerHTML = `
      <div class="wave-lane-meta">
        <span class="wave-lane-name" style="color:${at.color || '#2dd4bf'}">${at.label || at.id}</span>
        <span class="mono-muted">${Math.round((at.gain ?? 0.9) * 100)}% · Rev ${Math.round((at.reverb ?? 0) * 100)}%</span>
      </div>
      <div class="wave-canvas-wrap">
        <canvas class="wave-canvas" data-stem-canvas="${at.id}"></canvas>
      </div>
    `;
    lane.querySelector('.wave-lane-meta').addEventListener('click', () => selectTrack(at.id));
    const canvas = lane.querySelector('canvas');
    canvas.addEventListener('click', (e) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const dur = Math.max(1, computeSongDurationSec(state.song));
      selectTrack(at.id);
      player.seekToSec(ratio * dur);
      if (!player.playing) player.start();
    });
    el.waveformLanes.appendChild(lane);
  }
  drawAllStemWaveforms();
}

function drawAllStemWaveforms() {
  const audioTracks = getAudioTracks();
  if (audioTracks.length === 0) return;
  const dur = Math.max(1, computeSongDurationSec(state.song));
  const progress = Math.max(0, Math.min(1, (state.currentSec || 0) / dur));
  const timeline = buildSectionTimeline(state.song);
  const totalBars = Math.max(1, computeTotalBars(state.song));
  const dpr = window.devicePixelRatio || 1;

  for (const at of audioTracks) {
    const canvas = el.waveformLanes.querySelector(`canvas[data-stem-canvas="${at.id}"]`);
    if (!canvas) continue;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const w = Math.floor(rect.width * dpr);
    const h = Math.floor(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx2d = canvas.getContext('2d');
    ctx2d.clearRect(0, 0, w, h);

    // Section grid markers
    ctx2d.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx2d.lineWidth = dpr;
    for (const sec of timeline) {
      if (sec.startBar > 0) {
        const sx = (sec.startBar / totalBars) * w;
        ctx2d.beginPath();
        ctx2d.moveTo(sx, 0);
        ctx2d.lineTo(sx, h);
        ctx2d.stroke();
      }
    }

    const peaks = getCachedStemPeaks(at.src);
    const mid = h / 2;
    const audible = isAudioTrackAudible(at);
    const color = at.color || '#2dd4bf';
    const gainScale = Math.min(1.2, (at.gain ?? 0.9) / 0.9);

    if (peaks) {
      const bw = w / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(2 * dpr, peaks[i] * gainScale * (h * 0.44));
        const played = (i / peaks.length) <= progress;
        ctx2d.fillStyle = !audible ? 'rgba(100,116,139,0.22)' : played ? color : `${color}55`;
        ctx2d.fillRect(i * bw, mid - amp, Math.max(1, bw - dpr * 0.7), amp * 2);
      }
    } else {
      ctx2d.fillStyle = 'rgba(139, 146, 163, 0.25)';
      ctx2d.fillRect(0, mid - dpr, w, dpr * 2);
    }

    // Playhead
    const px = progress * w;
    ctx2d.fillStyle = '#f59e0b';
    ctx2d.fillRect(px - dpr, 0, dpr * 2, h);
  }
}

function updateWaveformPlayheads() {
  if (getAudioTracks().length > 0) drawAllStemWaveforms();
}

function renderLyricsPanel() {
  if (!el.lyricsList) return;
  const off = Number(state.song?.lyrics?.offsetSec) || 0;
  el.lrcOffsetReadout.textContent = `${off >= 0 ? '+' : ''}${off.toFixed(1)}s`;
  el.lyricsList.innerHTML = '';

  if (!state.lyricLines || state.lyricLines.length === 0) {
    el.lyricsCountLabel.textContent = '暂无歌词';
    el.lyricsList.innerHTML = `
      <div class="lrc-empty">
        当前歌曲还没有挂载 <code>.lrc</code> 歌词。<br/>
        点击顶部 <strong>导入歌词</strong> 或下方按钮即可粘贴/导入 <code>.lrc</code> / <code>.srt</code>。
      </div>
    `;
    return;
  }

  el.lyricsCountLabel.textContent = `已载入 ${state.lyricLines.length} 句同步歌词`;
  state.lyricLines.forEach((line, idx) => {
    const row = document.createElement('div');
    row.className = 'lrc-row';
    row.dataset.lrcIdx = String(idx);
    row.innerHTML = `
      <span class="lrc-ts">${formatClock(line.time)}</span>
      <div class="lrc-text" data-lrc-text="${idx}"></div>
    `;
    row.querySelector('[data-lrc-text]').textContent = line.text;
    row.addEventListener('click', () => {
      const target = Math.max(0, line.time + (Number(state.song?.lyrics?.offsetSec) || 0) + 0.02);
      player.seekToSec(target);
      if (!player.playing) player.start();
    });
    el.lyricsList.appendChild(row);
  });
  state.activeLyricIdx = -1;
  updateLiveLyricsHighlight(state.currentSec);
}

function buildKaraokeLineHtml(line, sec, offsetSec) {
  const t = sec - offsetSec;
  if (Array.isArray(line.words) && line.words.length > 0) {
    return line.words.map((w, idx) => {
      const nextT = idx < line.words.length - 1 ? line.words[idx + 1].time : line.end;
      const cls = t >= nextT ? 'sung' : t >= w.time ? 'now' : 'next';
      const safe = w.word.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `<span class="lrc-word ${cls}">${safe}</span>`;
    }).join(' ');
  }
  const span = Math.max(0.4, (line.end || line.time + 4.5) - line.time);
  const ratio = Math.max(0, Math.min(1, (t - line.time) / span));
  const words = line.text.split(/\s+/).filter(Boolean);
  const act = Math.min(words.length - 1, Math.floor(ratio * words.length));
  return words.map((w, idx) => {
    const cls = idx < act ? 'sung' : idx === act ? 'now' : 'next';
    const safe = w.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<span class="lrc-word ${cls}">${safe}</span>`;
  }).join(' ');
}

function updateLiveLyricsHighlight(sec) {
  if (!state.lyricsOpen || state.lyricLines.length === 0) return;
  const off = Number(state.song?.lyrics?.offsetSec) || 0;
  const idx = getActiveLyricIndex(state.lyricLines, sec, off);

  if (idx !== state.activeLyricIdx) {
    if (state.activeLyricIdx >= 0) {
      const prevRow = el.lyricsList.querySelector(`.lrc-row[data-lrc-idx="${state.activeLyricIdx}"]`);
      if (prevRow) {
        prevRow.classList.remove('active');
        const pt = prevRow.querySelector('[data-lrc-text]');
        if (pt && state.lyricLines[state.activeLyricIdx]) pt.textContent = state.lyricLines[state.activeLyricIdx].text;
      }
    }
    state.activeLyricIdx = idx;
    if (idx >= 0) {
      const curRow = el.lyricsList.querySelector(`.lrc-row[data-lrc-idx="${idx}"]`);
      if (curRow) {
        curRow.classList.add('active');
        curRow.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  }

  if (idx >= 0 && state.lyricLines[idx]) {
    const curText = el.lyricsList.querySelector(`[data-lrc-text="${idx}"]`);
    if (curText) curText.innerHTML = buildKaraokeLineHtml(state.lyricLines[idx], sec, off);
  }
}

function nudgeLyricOffset(delta) {
  if (!state.song) return;
  if (!state.song.lyrics) state.song.lyrics = { offsetSec: 0 };
  const next = Number(((Number(state.song.lyrics.offsetSec) || 0) + delta).toFixed(2));
  state.song.lyrics.offsetSec = next;
  el.lrcOffsetReadout.textContent = `${next >= 0 ? '+' : ''}${next.toFixed(1)}s`;
  markDirty();
  updateLiveLyricsHighlight(state.currentSec);
}

function openLrcModal() {
  const defaultTxt = state.lyricRawText || (state.lyricLines.length > 0 ? formatLrc(state.lyricLines) : '');
  el.lrcModalTextarea.value = defaultTxt;
  el.lrcModal.classList.remove('hidden');
}

async function applyLrcFromModal() {
  const raw = el.lrcModalTextarea.value.trim();
  if (!raw) {
    showBanner('歌词内容不能为空', 'error', 3500);
    return;
  }
  const parsed = parseLrc(raw);
  if (parsed.lines.length === 0) {
    showBanner('未识别到有效时间戳（支持 [mm:ss.xx] LRC 或 SRT 字幕格式）', 'error', 4500);
    return;
  }
  const normalizedLrc = raw.includes('-->') ? formatLrc(parsed.lines, { ti: state.song?.title || '' }) : raw;
  const slug = state.currentSlug || sanitizeSlug(state.song?.title || 'track');
  try {
    const res = await fetch(`/api/lyrics/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: normalizedLrc
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `保存失败 (${res.status})`);
    if (!state.song.lyrics) state.song.lyrics = {};
    state.song.lyrics.src = data.src;
    delete state.song.lyrics.content;
    state.lyricRawText = normalizedLrc;
    state.lyricLines = parsed.lines;
    state.lyricsOpen = true;
    syncRightPanelClasses();
    markDirty();
    renderLyricsPanel();
    el.lrcModal.classList.add('hidden');
    showBanner(`已导入并保存 ${parsed.lines.length} 句同步歌词 -> ${data.src}`, 'info');
  } catch (err) {
    showBanner(`歌词保存失败: ${err.message}`, 'error', 5000);
  }
}

// ── Compile WAV & Export MIDI ──────────────────────────────────────────────

async function handleCompileWav() {
  if (!state.song) return;
  const check = validateSong(state.song);
  if (!check.valid) {
    showBanner(`无法编译 — 配置校验失败: ${check.errors[0]}`, 'error', 0);
    return;
  }

  const quality = el.qualitySelect?.value || 'master192';
  const bitDepth = quality === 'standard' ? 16 : 24;

  el.compileModal.classList.remove('hidden');
  el.compileResult.classList.add('hidden');
  el.compileProgressBar.style.width = '5%';
  el.compileStatusText.textContent = quality === 'master192'
    ? '准备离线渲染 192 kHz / 24-bit 超清母带 FLAC...'
    : quality === 'hires'
      ? '准备离线渲染 96 kHz / 24-bit Hi-Res FLAC...'
      : '准备离线渲染 48 kHz / 16-bit 标准 WAV...';
  el.btnCompile.disabled = true;

  try {
    const compiled = await renderSongOffline(state.song, {
      sampleRate: 48000,
      bitDepth,
      onProgress: (ratio, msg) => {
        el.compileProgressBar.style.width = `${Math.round(ratio * 85)}%`;
        el.compileStatusText.textContent = msg;
      }
    });

    el.compileStatusText.textContent = quality === 'master192'
      ? '正在执行 192 kHz / 24-bit 空间声场母带精修与 FLAC 无损封装（请稍候约 6-12 秒）...'
      : quality === 'hires'
        ? '正在执行 96 kHz / 24-bit 空间声场精修与 FLAC 封装...'
        : '正在写入磁盘 exports/ 并生成 320k MP3...';
    const slug = state.currentSlug || sanitizeSlug(state.song.title);
    const url = `/api/export/wav?slug=${encodeURIComponent(slug)}&mp3=1&quality=${encodeURIComponent(quality)}&peakDb=${compiled.stats.peakDb}&rmsDb=${compiled.stats.rmsDb}&durationSec=${compiled.durationSec}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: compiled.wavBytes
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `导出失败 (${res.status})`);

    el.compileProgressBar.style.width = '100%';
    el.compileStatusText.textContent = `编译完成（${data.masterSpec || '192 kHz / 24-bit FLAC'}）— 可直接试听或下载`;
    el.compileResult.classList.remove('hidden');

    el.compileStats.innerHTML = `
      <div class="stat-tile"><div class="stat-tile-k">规格 / 时长</div><div class="stat-tile-v">${formatDuration(compiled.durationSec)} · ${quality === 'master192' ? '192k/24b FLAC' : quality === 'hires' ? '96k/24b FLAC' : '48k/16b WAV'}</div></div>
      <div class="stat-tile"><div class="stat-tile-k">峰值 Peak</div><div class="stat-tile-v">${compiled.stats.peakDb} dBFS</div></div>
      <div class="stat-tile"><div class="stat-tile-k">响度 RMS</div><div class="stat-tile-v">${compiled.stats.rmsDb} dBFS</div></div>
    `;

    el.compileAudio.src = `${(data.flacUrl || data.mp3Url || data.wavUrl)}?t=${Date.now()}`;
    const links = [];
    if (data.flacUrl) {
      const flacLabel = quality === 'master192' ? '下载超清母带 FLAC 192k/24b' : '下载 Hi-Res FLAC 96k/24b';
      links.push(`<a class="btn btn-primary" href="${data.flacUrl}" download="${data.flacFile}">${flacLabel} (${(data.flacBytes / 1024 / 1024).toFixed(1)} MB)</a>`);
    }
    if (data.wavUrl) {
      links.push(`<a class="btn ${data.flacUrl ? 'btn-secondary' : 'btn-primary'}" href="${data.wavUrl}" download="${data.wavFile}">下载 WAV (${(data.wavBytes / 1024 / 1024).toFixed(1)} MB)</a>`);
    }
    if (data.mp3Url) {
      links.push(`<a class="btn btn-secondary" href="${data.mp3Url}" download="${data.mp3File}">下载 MP3 320k (${(data.mp3Bytes / 1024 / 1024).toFixed(1)} MB)</a>`);
    }
    if (data.lrcUrl) {
      links.push(`<a class="btn btn-ghost" href="${data.lrcUrl}" download="${data.lrcFile}">下载同步歌词 (.lrc)</a>`);
    }
    el.compileLinks.innerHTML = links.join('\n');

    const paths = [];
    if (data.flacPath) paths.push(`FLAC: ${data.flacPath} (${(data.flacBytes / 1024 / 1024).toFixed(1)} MB)`);
    if (data.wavPath) paths.push(`WAV:  ${data.wavPath} (${(data.wavBytes / 1024 / 1024).toFixed(1)} MB)`);
    if (data.mp3Path) paths.push(`MP3:  ${data.mp3Path}`);
    if (data.lrcPath) paths.push(`LRC:  ${data.lrcPath}`);
    el.compilePaths.textContent = paths.join('\n');
  } catch (err) {
    el.compileStatusText.textContent = `编译失败: ${err.message}`;
    showBanner(`编译失败: ${err.message}`, 'error', 0);
  } finally {
    el.btnCompile.disabled = false;
  }
}

async function handleExportMidi() {
  if (!state.song) return;
  const slug = state.currentSlug || sanitizeSlug(state.song.title);
  const res = await fetch(`/api/export/midi?slug=${encodeURIComponent(slug)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state.song)
  });
  const data = await res.json();
  if (!res.ok) {
    showBanner(`导出 MIDI 失败: ${data.error}`, 'error', 0);
    return;
  }
  showBanner(`已导出多轨 MIDI: ${data.midiPath} (${data.midiBytes} bytes)`, 'info');
  const a = document.createElement('a');
  a.href = `${data.midiUrl}?t=${Date.now()}`;
  a.download = data.midiFile;
  a.click();
}

// ── Event Bindings ─────────────────────────────────────────────────────────

el.songSelect.addEventListener('change', () => {
  if (state.dirty && !confirm('当前配置有未保存修改，切换歌曲将丢弃修改，继续吗？')) {
    el.songSelect.value = state.currentSlug;
    return;
  }
  player.stop(true);
  loadSong(el.songSelect.value);
});

el.btnPlay.addEventListener('click', () => {
  if (player.playing) player.stop(false);
  else player.start();
});

el.btnSoloVocal.addEventListener('click', () => {
  const vocal = findAudioTrack('vocals');
  if (!vocal) return;
  const isOnlyVocal = Boolean(vocal.solo) && getAudioTracks().every((t) => t.id === 'vocals' || !t.solo);
  const nextSolo = !isOnlyVocal;
  for (const t of getAudioTracks()) t.solo = t.id === 'vocals' ? nextSolo : false;
  for (const id of TRACK_IDS) if (state.song?.tracks?.[id]) state.song.tracks[id].solo = false;
  markDirty();
  renderMixer();
  drawAllStemWaveforms();
  updateSoloVocalButton();
});

el.btnToggleLyrics.addEventListener('click', () => {
  state.lyricsOpen = !state.lyricsOpen;
  syncRightPanelClasses();
  if (state.lyricsOpen) renderLyricsPanel();
  drawAllStemWaveforms();
});

el.btnImportLrc.addEventListener('click', openLrcModal);
el.btnEditLrcInline.addEventListener('click', openLrcModal);
el.btnCloseLrcModal.addEventListener('click', () => el.lrcModal.classList.add('hidden'));
el.btnLrcCancel.addEventListener('click', () => el.lrcModal.classList.add('hidden'));
el.btnLrcApply.addEventListener('click', applyLrcFromModal);
el.btnLrcMinus.addEventListener('click', () => nudgeLyricOffset(-0.1));
el.btnLrcPlus.addEventListener('click', () => nudgeLyricOffset(0.1));
el.lrcFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  el.lrcModalTextarea.value = await file.text();
  e.target.value = '';
});
window.addEventListener('resize', () => drawAllStemWaveforms());

el.btnLoopSec.addEventListener('click', () => {
  if (state.loopSectionIndex === null) {
    state.loopSectionIndex = state.activeSectionIndex;
  } else {
    state.loopSectionIndex = null;
  }
  player.setLoopSection(state.loopSectionIndex);
  updateLoopButton();
  renderTimeline();
});

el.bpmInput.addEventListener('change', () => {
  const bpm = Math.max(60, Math.min(200, Number(el.bpmInput.value) || 126));
  el.bpmInput.value = bpm;
  state.song.bpm = bpm;
  markDirty();
});

el.btnReload.addEventListener('click', () => {
  if (!state.currentSlug) return;
  loadSong(state.currentSlug);
  showBanner('已从磁盘重新加载配置文件', 'info');
});

el.btnSave.addEventListener('click', () => saveSong());

el.btnSaveAs.addEventListener('click', async () => {
  const input = prompt('输入新配置文件名（英文/数字/短横线，无需 .json 后缀）:', `${state.currentSlug}-v2`);
  if (!input) return;
  const newSlug = sanitizeSlug(input);
  state.song.title = `${state.song.title} (${newSlug})`;
  await saveSong(newSlug);
});

el.btnMidi.addEventListener('click', handleExportMidi);
el.btnCompile.addEventListener('click', handleCompileWav);
el.btnCloseModal.addEventListener('click', () => {
  el.compileAudio.pause();
  el.compileModal.classList.add('hidden');
});

el.btnUndo.addEventListener('click', performUndo);
el.btnRedo.addEventListener('click', performRedo);

el.abTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ab]');
  if (!btn) return;
  switchAbSlot(btn.dataset.ab);
});

el.btnAbCopy.addEventListener('click', () => {
  if (!state.song) return;
  commitHistoryNow();
  const target = state.abSlot === 'A' ? 'B' : 'A';
  state.abSnapshots[target] = JSON.stringify(state.song);
  showBanner(`已将快照 ${state.abSlot} 复制到快照 ${target}`, 'info', 2400);
});

el.btnToggleMatrix.addEventListener('click', () => {
  state.matrixOpen = !state.matrixOpen;
  el.btnToggleMatrix.textContent = `多轨编排: ${state.matrixOpen ? '开' : '关'}`;
  el.btnToggleMatrix.classList.toggle('active', state.matrixOpen);
  renderArrangementMatrix();
});

el.btnToggleAuto.addEventListener('click', () => {
  state.autoOpen = !state.autoOpen;
  el.btnToggleAuto.textContent = `自动化曲线: ${state.autoOpen ? '开' : '关'}`;
  el.btnToggleAuto.classList.toggle('active', state.autoOpen);
  renderAutomationPanel();
});

el.autoLaneSelect.addEventListener('change', () => {
  state.selectedAutoId = el.autoLaneSelect.value;
  renderAutomationPanel();
});

el.btnAutoToggleEnable.addEventListener('click', () => {
  const lane = getSelectedAutoLane();
  if (!lane) return;
  lane.enabled = lane.enabled === false;
  markDirty();
  renderAutomationPanel();
});

el.btnAutoAdd.addEventListener('click', () => {
  if (!state.song) return;
  if (!Array.isArray(state.song.automation)) state.song.automation = [];
  const trId = state.selectedTrack;
  const targetObj = findAudioTrack(trId) || state.song.tracks[trId];
  const paramChoice = prompt(
    `为 ${targetObj?.label || trId} 新增自动化参数 (cutoff / resonance / reverb / delay / gain):`,
    trId === 'kick' || trId === 'drums' ? 'reverb' : 'cutoff'
  );
  if (!paramChoice) return;
  const param = paramChoice.trim().toLowerCase();
  const meta = AUTO_PARAM_META[param];
  if (!meta) {
    showBanner(`不支持的参数 "${param}"，请填 cutoff / resonance / reverb / delay / gain`, 'error', 4000);
    return;
  }
  const totalBars = Math.max(4, computeTotalBars(state.song));
  const curVal = param === 'cutoff' || param === 'resonance'
    ? (targetObj?.synth?.[param] ?? targetObj?.[param] ?? (meta.min + meta.max) * 0.4)
    : (targetObj?.[param] ?? 0.5);
  const clamped = Math.max(meta.min, Math.min(meta.max, curVal));
  const newLane = {
    id: `${trId}-${param}-${Date.now().toString(36)}`,
    track: trId,
    param,
    min: meta.min,
    max: meta.max,
    enabled: true,
    points: [
      { bar: 0, value: clamped },
      { bar: totalBars, value: clamped }
    ]
  };
  state.song.automation.push(newLane);
  state.selectedAutoId = newLane.id;
  markDirty();
  renderAutomationPanel();
  showBanner(`已新增自动化轨: ${trId}.${param}`, 'info');
});

el.btnAutoDel.addEventListener('click', () => {
  if (!Array.isArray(state.song?.automation)) return;
  const idx = state.song.automation.findIndex((l) => l.id === state.selectedAutoId);
  if (idx < 0) return;
  state.song.automation.splice(idx, 1);
  state.selectedAutoId = state.song.automation[0]?.id || null;
  markDirty();
  renderAutomationPanel();
});

el.inspectorTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-insp]');
  if (!btn) return;
  state.inspectorTab = btn.dataset.insp;
  renderTrackInspector();
});

el.seqModeTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-seq-mode]');
  if (!btn) return;
  state.seqMode = btn.dataset.seqMode;
  renderPatternEditor();
});

el.btnToggleJson.addEventListener('click', () => {
  state.jsonOpen = !state.jsonOpen;
  el.jsonPanel.classList.toggle('hidden', !state.jsonOpen);
  el.workspace.classList.toggle('with-json', state.jsonOpen);
  el.btnToggleJson.classList.toggle('active', state.jsonOpen);
  if (state.jsonOpen && state.song) {
    el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
  }
});

el.btnFormatJson.addEventListener('click', () => {
  try {
    const parsed = JSON.parse(el.jsonTextarea.value);
    el.jsonTextarea.value = JSON.stringify(parsed, null, 2);
    el.jsonErrors.classList.add('hidden');
  } catch (err) {
    el.jsonErrors.textContent = `JSON 语法错误: ${err.message}`;
    el.jsonErrors.classList.remove('hidden');
  }
});

el.btnApplyJson.addEventListener('click', () => {
  let parsed;
  try {
    parsed = JSON.parse(el.jsonTextarea.value);
  } catch (err) {
    el.jsonErrors.textContent = `JSON 语法错误: ${err.message}`;
    el.jsonErrors.classList.remove('hidden');
    return;
  }
  const check = validateSong(parsed);
  if (!check.valid) {
    el.jsonErrors.textContent = `校验失败:\n• ${check.errors.join('\n• ')}`;
    el.jsonErrors.classList.remove('hidden');
    return;
  }
  el.jsonErrors.classList.add('hidden');
  state.song = parsed;
  ensureValidSelectedPattern();
  markDirty(false);
  renderAll();
  showBanner('已应用 JSON 配置到当前会话（按 ⌘S 或点击「保存配置」落盘）', 'info');
});

// Keyboard shortcuts: Space to Play/Stop, Cmd/Ctrl+S to Save, Cmd/Ctrl+Z Undo/Redo
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveSong();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
    e.preventDefault();
    if (e.shiftKey) performRedo();
    else performUndo();
    return;
  }
  if (e.code === 'Space' && !inInput) {
    e.preventDefault();
    if (player.playing) player.stop(false);
    else player.start();
  }
});

// ── Boot ───────────────────────────────────────────────────────────────────

async function init() {
  startSpectrumLoop();
  try {
    await fetchSongsList();
    if (state.songsList.length > 0) {
      await loadSong(state.songsList[0].slug);
    } else {
      showBanner('songs/ 目录下暂无歌曲配置文件', 'error', 0);
    }
  } catch (err) {
    showBanner(`初始化失败: ${err.message}`, 'error', 0);
  }
}

init();
