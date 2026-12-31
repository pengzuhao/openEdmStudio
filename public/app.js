import {
  TRACK_IDS,
  DRUM_LANES,
  ROOT_NAMES,
  validateSong,
  noteToMidi,
  midiToNote,
  parseKeyString,
  isMidiInScale,
  computeTotalBars,
  computeSongDurationSec,
  sanitizeSlug,
  isValidSongSlug,
  normalizeFolderPath,
  isValidFolderPath,
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_LENGTH
} from '/lib/schema.mjs';
import { LivePlayer, buildSectionTimeline, renderSongOffline, getCachedStemPeaks } from './engine.js';
import { parseLrc, formatLrc, getActiveLyricIndex, joinLyricTokens } from '/lib/lrc.mjs';
import {
  state,
  DEFAULT_MACROS,
  captureMacroBase,
  resetHistory,
  commitHistoryNow,
  scheduleHistoryCommit,
  undoHistory,
  redoHistory,
  canUndo,
  canRedo,
  switchAbSlot as storeSwitchAbSlot,
  copyAbSlotToOther,
  markSaved,
  prepareSaveAsClone,
  syncDirtyFlag,
  setDrawerTab,
  forceDrawerTab,
  setTier,
  setRegionLoop,
  setWaveformZoom,
  recordCaptureEvent,
  clearCaptureEvents,
  songHasMidiNotes
} from './state/store.js';
import { applyMacrosToSong, renderMacroRack, renderMixPresetBar } from './ui/macros.js';
import {
  CHORD_PROGRESSIONS,
  MIX_PRESETS,
  buildProgressionChords,
  applyChordProgressionToSong,
  applyMixPreset,
  getScaleKeyboardMap,
  quantizeCaptureToPattern
} from './ui/composer.js';

const AUDIO_TRACK_DEFS = [
  { key: 'cutoff', label: '低通滤波 Cutoff', min: 250, max: 20000, step: 50, unit: 'Hz' },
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
  { key: 'drive', label: '母带饱和', min: 0, max: 0.65, step: 0.02, unit: '%' },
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

const AUTO_PARAM_META_BY_SCOPE = {
  audio: {
    cutoff: { label: 'Cutoff 滤波', min: 200, max: 20000, unit: 'Hz' },
    resonance: { label: 'Resonance 共鸣', min: 0.5, max: 10, unit: '' },
    reverb: { label: 'Reverb 混响发送', min: 0, max: 1, unit: '%' },
    delay: { label: 'Delay 延迟发送', min: 0, max: 1, unit: '%' },
    gain: { label: 'Gain 音量', min: 0, max: 1.25, unit: '%' }
  },
  synth: {
    cutoff: { label: 'Cutoff 滤波', min: 120, max: 5200, unit: 'Hz' },
    resonance: { label: 'Resonance 共鸣', min: 0.6, max: 12, unit: '' },
    reverb: { label: 'Reverb 混响发送', min: 0, max: 1, unit: '%' },
    delay: { label: 'Delay 延迟发送', min: 0, max: 1, unit: '%' },
    gain: { label: 'Gain 音量', min: 0, max: 1.25, unit: '%' }
  },
  master: {
    reverb: { label: 'Reverb 混响发送', min: 0, max: 1, unit: '%' },
    delay: { label: 'Delay 延迟发送', min: 0, max: 1, unit: '%' },
    gain: { label: 'Gain 音量', min: 0, max: 1.25, unit: '%' }
  }
};

function getSupportedAutoParams(scope, trackId) {
  const table = AUTO_PARAM_META_BY_SCOPE[scope] || AUTO_PARAM_META_BY_SCOPE.synth;
  if (scope === 'master') return ['gain', 'reverb', 'delay'];
  if (scope === 'synth' && (trackId === 'kick' || trackId === 'drums')) {
    return ['gain', 'reverb', 'delay'];
  }
  return Object.keys(table);
}

function getAutoLaneScope(lane) {
  if (lane?.scope === 'audio' || lane?.scope === 'synth' || lane?.scope === 'master') {
    return lane.scope;
  }
  if (lane?.track === 'master') return 'master';
  if (findAudioTrack(lane?.track)) return 'audio';
  return 'synth';
}

function getAutoParamMeta(scope, param) {
  return AUTO_PARAM_META_BY_SCOPE[scope]?.[param] || AUTO_PARAM_META_BY_SCOPE.synth[param] || null;
}

function parseAutoTrackValue(raw) {
  const str = String(raw || '');
  const sep = str.indexOf(':');
  if (sep > 0) {
    const scope = str.slice(0, sep);
    const id = str.slice(sep + 1);
    if (scope === 'audio' || scope === 'synth' || scope === 'master') {
      return { scope, id };
    }
  }
  if (str === 'master') return { scope: 'master', id: 'master' };
  if (findAudioTrack(str)) return { scope: 'audio', id: str };
  return { scope: 'synth', id: str };
}

// ── DOM References ─────────────────────────────────────────────────────────

// Save-As slug validation reuses isValidSongSlug from /lib/schema.mjs (single source of truth)

const el = {
  appShell: document.getElementById('app-shell'),
  topbar: document.getElementById('topbar'),
  fileMenuWrap: document.getElementById('file-menu-wrap'),
  btnFileMenu: document.getElementById('btn-file-menu'),
  fileMenuPopover: document.getElementById('file-menu-popover'),
  exportMenuWrap: document.getElementById('export-menu-wrap'),
  btnExportMenu: document.getElementById('btn-export-menu'),
  exportMenuPopover: document.getElementById('export-menu-popover'),
  btnTopbarMore: document.getElementById('btn-topbar-more'),
  topbarMorePopover: document.getElementById('topbar-more-popover'),
  songSelect: document.getElementById('song-select'),
  songPickerWrap: document.getElementById('song-picker-wrap'),
  btnSongPicker: document.getElementById('btn-song-picker'),
  songPickerFolder: document.getElementById('song-picker-folder'),
  songPickerSep: document.getElementById('song-picker-sep'),
  songPickerTitle: document.getElementById('song-picker-title'),
  songPickerBpm: document.getElementById('song-picker-bpm'),
  songLibraryPopover: document.getElementById('song-library-popover'),
  songLibraryBackdrop: document.getElementById('song-library-backdrop'),
  btnCloseSongLibrary: document.getElementById('btn-close-song-library'),
  songLibTree: document.getElementById('song-lib-tree'),
  songLibSearch: document.getElementById('song-lib-search'),
  songLibBreadcrumb: document.getElementById('song-lib-breadcrumb'),
  songLibCount: document.getElementById('song-lib-count'),
  songLibList: document.getElementById('song-lib-list'),
  btnFolderNew: document.getElementById('btn-folder-new'),
  folderRenameWrap: document.getElementById('folder-rename-wrap'),
  btnFolderRename: document.getElementById('btn-folder-rename'),
  btnLibImportHere: document.getElementById('btn-lib-import-here'),
  dirtyBadge: document.getElementById('dirty-badge'),
  dirtyDot: document.getElementById('dirty-dot'),
  btnPlay: document.getElementById('btn-play'),
  playIcon: document.getElementById('play-icon'),
  playLabel: document.getElementById('play-label'),
  btnSoloVocal: document.getElementById('btn-solo-vocal'),
  btnLoopSec: document.getElementById('btn-loop-sec'),
  posReadout: document.getElementById('pos-readout'),
  timeReadout: document.getElementById('time-readout'),
  secReadout: document.getElementById('sec-readout'),
  bpmInput: document.getElementById('bpm-input'),
  lcdKey: document.getElementById('lcd-key'),
  lcdLufs: document.getElementById('lcd-lufs'),
  spectrum: document.getElementById('spectrum'),
  tierTabs: document.getElementById('tier-tabs'),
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
  btnImportAudio: document.getElementById('btn-import-audio'),
  btnToggleLyrics: document.getElementById('btn-toggle-lyrics'),
  btnToggleChords: document.getElementById('btn-toggle-chords'),
  btnToggleJson: document.getElementById('btn-toggle-json'),
  banner: document.getElementById('banner'),
  timelineBar: document.getElementById('timeline-bar'),
  timelineCaption: document.getElementById('timeline-caption'),
  timelineScrollWrap: document.getElementById('timeline-scroll-wrap'),
  timelineScroll: document.getElementById('timeline-scroll'),
  songMeta: document.getElementById('song-meta'),
  btnToggleMatrix: document.getElementById('btn-toggle-matrix'),
  btnToggleAuto: document.getElementById('btn-toggle-auto'),
  btnAutoAddQuick: document.getElementById('btn-auto-add-quick'),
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
  macroPanel: document.getElementById('macro-panel'),
  macroRackSlot: document.getElementById('macro-rack-slot'),
  mixPresetSlot: document.getElementById('mix-preset-slot'),
  mixerHint: document.getElementById('mixer-hint'),
  mixerList: document.getElementById('mixer-list'),
  masterBox: document.getElementById('master-box'),
  masterControls: document.getElementById('master-controls'),
  proStageBar: document.getElementById('pro-stage-bar'),
  proStageTabs: document.getElementById('pro-stage-tabs'),
  proStageHint: document.getElementById('pro-stage-hint'),
  studioStage: document.getElementById('studio-stage'),
  btnBeginnerSynthToggle: document.getElementById('btn-beginner-synth-toggle'),
  btnBeginnerPatternToggle: document.getElementById('btn-beginner-pattern-toggle'),
  synthPanel: document.getElementById('synth-panel'),
  patternPanel: document.getElementById('pattern-panel'),
  masterConsole: document.getElementById('master-console'),
  btnMasterBypass: document.getElementById('btn-master-bypass'),
  btnWebMidi: document.getElementById('btn-web-midi'),
  webMidiStatus: document.getElementById('web-midi-status'),
  mcLufs: document.getElementById('mc-lufs'),
  mcPeak: document.getElementById('mc-peak'),
  mcCrest: document.getElementById('mc-crest'),
  mcSpec: document.getElementById('mc-spec'),
  masterLufsCanvas: document.getElementById('master-lufs-canvas'),
  masterSpectrumCanvas: document.getElementById('master-spectrum-canvas'),
  masterScopeCanvas: document.getElementById('master-scope-canvas'),
  masterLissajousCanvas: document.getElementById('master-lissajous-canvas'),
  phaseCorrVal: document.getElementById('phase-corr-val'),
  phaseCorrNeedle: document.getElementById('phase-corr-needle'),
  masterConsoleFaders: document.getElementById('master-console-faders'),
  waveformPanel: document.getElementById('waveform-panel'),
  waveformZoomTabs: document.getElementById('waveform-zoom-tabs'),
  waveformLanes: document.getElementById('waveform-lanes'),
  stemLoadStatus: document.getElementById('stem-load-status'),
  regionReadout: document.getElementById('region-readout'),
  btnClearRegion: document.getElementById('btn-clear-region'),
  activeTrackName: document.getElementById('active-track-name'),
  inspectorTabs: document.getElementById('inspector-tabs'),
  inspTabFirst: document.getElementById('insp-tab-first'),
  seqModeTabs: document.getElementById('seq-mode-tabs'),
  synthGrid: document.getElementById('synth-grid'),
  patternTabs: document.getElementById('pattern-tabs'),
  btnToggleKeySynth: document.getElementById('btn-toggle-keysynth'),
  keySynthBar: document.getElementById('keysynth-bar'),
  patternSubbar: document.getElementById('pattern-subbar'),
  patternEditor: document.getElementById('pattern-editor'),
  lyricsPanel: document.getElementById('lyrics-panel'),
  lyricsList: document.getElementById('lyrics-list'),
  lyricsCountLabel: document.getElementById('lyrics-count-label'),
  lrcOffsetReadout: document.getElementById('lrc-offset-readout'),
  btnLrcMinus: document.getElementById('btn-lrc-minus'),
  btnLrcPlus: document.getElementById('btn-lrc-plus'),
  btnEditLrcInline: document.getElementById('btn-edit-lrc-inline'),
  chordsPanel: document.getElementById('chords-panel'),
  chordsKeyPill: document.getElementById('chords-key-pill'),
  chordsBody: document.getElementById('chords-body'),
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
  compileWarnings: document.getElementById('compile-warnings'),
  compileStats: document.getElementById('compile-stats'),
  compileAudio: document.getElementById('compile-audio'),
  compileLinks: document.getElementById('compile-links'),
  compilePaths: document.getElementById('compile-paths'),
  saveAsModal: document.getElementById('save-as-modal'),
  saveAsForm: document.getElementById('save-as-form'),
  saveAsSlug: document.getElementById('save-as-slug'),
  saveAsTitle: document.getElementById('save-as-title'),
  saveAsError: document.getElementById('save-as-error'),
  saveAsOverwriteWrap: document.getElementById('save-as-overwrite-wrap'),
  saveAsOverwriteText: document.getElementById('save-as-overwrite-text'),
  saveAsOverwriteCheck: document.getElementById('save-as-overwrite-check'),
  saveAsPreview: document.getElementById('save-as-preview'),
  btnCloseSaveAs: document.getElementById('btn-close-save-as'),
  btnSaveAsCancel: document.getElementById('btn-save-as-cancel'),
  btnSaveAsConfirm: document.getElementById('btn-save-as-confirm'),
  autoAddModal: document.getElementById('auto-add-modal'),
  autoAddForm: document.getElementById('auto-add-form'),
  autoAddTrack: document.getElementById('auto-add-track'),
  autoAddParam: document.getElementById('auto-add-param'),
  btnCloseAutoAdd: document.getElementById('btn-close-auto-add'),
  btnAutoAddCancel: document.getElementById('btn-auto-add-cancel'),
  confirmModal: document.getElementById('confirm-modal'),
  confirmModalTitle: document.getElementById('confirm-modal-title'),
  confirmModalMessage: document.getElementById('confirm-modal-message'),
  btnCloseConfirm: document.getElementById('btn-close-confirm'),
  btnConfirmCancel: document.getElementById('btn-confirm-cancel'),
  btnConfirmOk: document.getElementById('btn-confirm-ok'),
  importBgBar: document.getElementById('import-bg-bar'),
  importBgText: document.getElementById('import-bg-text'),
  importBgElapsed: document.getElementById('import-bg-elapsed'),
  importBgFill: document.getElementById('import-bg-fill'),
  btnImportBgOpen: document.getElementById('btn-import-bg-open'),
  btnImportBgCancel: document.getElementById('btn-import-bg-cancel'),
  importAudioModal: document.getElementById('import-audio-modal'),
  btnCloseImportModal: document.getElementById('btn-close-import-modal'),
  importFormView: document.getElementById('import-form-view'),
  importModeGroup: document.getElementById('import-mode-group'),
  importDemucsBadge: document.getElementById('import-demucs-badge'),
  importDemucsSub: document.getElementById('import-demucs-sub'),
  importDemucsHint: document.getElementById('import-demucs-hint'),
  importDemucsReason: document.getElementById('import-demucs-reason'),
  importDemucsCmd: document.getElementById('import-demucs-cmd'),
  btnImportCopyCmd: document.getElementById('btn-import-copy-cmd'),
  btnImportRefreshCaps: document.getElementById('btn-import-refresh-caps'),
  importDropzone: document.getElementById('import-dropzone'),
  importAudioFileInput: document.getElementById('import-audio-file-input'),
  importDropzoneSub: document.getElementById('import-dropzone-sub'),
  importFileList: document.getElementById('import-file-list'),
  importFolderSelect: document.getElementById('import-folder-select'),
  importMoreOptions: document.getElementById('import-more-options'),
  importTitleInput: document.getElementById('import-title-input'),
  importSlugInput: document.getElementById('import-slug-input'),
  importSlugPreview: document.getElementById('import-slug-preview'),
  importOverwriteWrap: document.getElementById('import-overwrite-wrap'),
  importOverwriteCheck: document.getElementById('import-overwrite-check'),
  importBpmInput: document.getElementById('import-bpm-input'),
  importFormatSelect: document.getElementById('import-format-select'),
  importFfmpegNote: document.getElementById('import-ffmpeg-note'),
  importAudioError: document.getElementById('import-audio-error'),
  importFooterHint: document.getElementById('import-footer-hint'),
  btnImportCancel: document.getElementById('btn-import-cancel'),
  btnImportSubmit: document.getElementById('btn-import-submit'),
  importProgressView: document.getElementById('import-progress-view'),
  importJobStage: document.getElementById('import-job-stage'),
  importJobElapsed: document.getElementById('import-job-elapsed'),
  importJobProgressBar: document.getElementById('import-job-progress-bar'),
  importJobLogTail: document.getElementById('import-job-log-tail'),
  importJobWarnings: document.getElementById('import-job-warnings'),
  importJobHint: document.getElementById('import-job-hint'),
  btnImportRunBg: document.getElementById('btn-import-run-bg'),
  btnImportCancelJob: document.getElementById('btn-import-cancel-job'),
  folderModal: document.getElementById('folder-modal'),
  folderModalTitle: document.getElementById('folder-modal-title'),
  folderModalContext: document.getElementById('folder-modal-context'),
  folderModalLabel: document.getElementById('folder-modal-label'),
  folderModalForm: document.getElementById('folder-modal-form'),
  folderModalInput: document.getElementById('folder-modal-input'),
  folderModalError: document.getElementById('folder-modal-error'),
  folderModalPreview: document.getElementById('folder-modal-preview'),
  btnCloseFolderModal: document.getElementById('btn-close-folder-modal'),
  btnFolderModalCancel: document.getElementById('btn-folder-modal-cancel'),
  btnFolderModalConfirm: document.getElementById('btn-folder-modal-confirm')
};

// ── Live Player, Meters & Spectrum Loop ────────────────────────────────────

const ledTimers = {};
const meterHistory = {
  lufs: [],
  maxSamples: 140,
  smoothedLufs: -48,
  smoothedPhase: 0,
  lastSampleTs: 0,
  peakHoldDb: -60
};
let stereoLeftBins = null;
let stereoRightBins = null;
let webMidiAccess = null;

let regionDragDraft = null; // { startSec, endSec } while dragging on waveform

const player = new LivePlayer({
  onTime: (sec) => {
    // Non-invasive Region Loop enforced directly inside onTime (no edits to engine.js)
    if (state.regionLoop && player.playing && sec >= state.regionLoop.endSec) {
      player.seekToSec(state.regionLoop.startSec);
      return;
    }
    state.currentSec = sec;
    if (el.timeReadout) el.timeReadout.textContent = formatClock(sec);
    updateWaveformPlayheads();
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
    if (!state.isDecodingStems) {
      el.playIcon.textContent = playing ? '■' : '▶';
      el.playLabel.textContent = playing ? '停止' : '播放';
    }
    if (!playing) {
      state.activeStep = -1;
      updateStepPlayhead(-1);
    }
  }
});

function setPlayDecoding(loading) {
  state.isDecodingStems = loading;
  el.btnPlay.disabled = loading;
  el.btnPlay.classList.toggle('loading', loading);
  if (loading) {
    el.playIcon.textContent = '⋯';
    el.playLabel.textContent = '解码中';
  } else {
    el.playIcon.textContent = player.playing ? '■' : '▶';
    el.playLabel.textContent = player.playing ? '停止' : '播放';
  }
}

function startSpectrumAndMeterLoop() {
  const ctx2d = el.spectrum.getContext('2d');
  const w = el.spectrum.width;
  const h = el.spectrum.height;
  let freqBins = null;
  let timeBins = null;

  function draw(now) {
    // 1. Mini LCD spectrum
    ctx2d.fillStyle = '#080a0c';
    ctx2d.fillRect(0, 0, w, h);

    const analyser = player.getAnalyser();
    let estLufs = null;
    let peakDb = -60;
    let crestDb = 0;

    if (analyser && player.playing) {
      if (!freqBins || freqBins.length !== analyser.frequencyBinCount) {
        freqBins = new Uint8Array(analyser.frequencyBinCount);
      }
      if (!timeBins || timeBins.length !== analyser.fftSize) {
        timeBins = new Float32Array(analyser.fftSize);
      }
      analyser.getByteFrequencyData(freqBins);
      analyser.getFloatTimeDomainData(timeBins);

      // Compute RMS / Peak / Estimated momentary LUFS
      let sumSq = 0;
      let peak = 0.00001;
      for (let i = 0; i < timeBins.length; i++) {
        const v = Math.abs(timeBins[i]);
        sumSq += timeBins[i] * timeBins[i];
        if (v > peak) peak = v;
      }
      const rms = Math.sqrt(sumSq / timeBins.length);
      const rmsDb = rms > 0.0001 ? 20 * Math.log10(rms) : -60;
      peakDb = Math.max(-60, 20 * Math.log10(peak));
      estLufs = Math.max(-48, Math.min(0, rmsDb - 0.69));
      crestDb = Math.max(0, peakDb - rmsDb);

      meterHistory.smoothedLufs = meterHistory.smoothedLufs * 0.78 + estLufs * 0.22;
      meterHistory.peakHoldDb = Math.max(peakDb, meterHistory.peakHoldDb - 0.18);

      const barCount = 22;
      const bw = w / barCount;
      for (let i = 0; i < barCount; i++) {
        const idx = Math.floor(Math.pow(i / barCount, 1.45) * (freqBins.length * 0.65));
        const val = freqBins[idx] / 255;
        const bh = Math.max(2, val * (h - 4));
        ctx2d.fillStyle = val > 0.78 ? '#f59e0b' : '#2dd4bf';
        ctx2d.fillRect(i * bw + 1, h - bh - 1, Math.max(2, bw - 2), bh);
      }

      if (el.lcdLufs) {
        el.lcdLufs.textContent = `${meterHistory.smoothedLufs.toFixed(1)} LUFS`;
        el.lcdLufs.style.color = meterHistory.smoothedLufs > -8.5 ? '#f59e0b' : '#2dd4bf';
      }

      if (now - meterHistory.lastSampleTs >= 60) {
        meterHistory.lastSampleTs = now;
        meterHistory.lufs.push(meterHistory.smoothedLufs);
        if (meterHistory.lufs.length > meterHistory.maxSamples) meterHistory.lufs.shift();
      }
    } else {
      // Subtle idle tick baseline so the LCD spectrum doesn't look like a dead black box
      ctx2d.strokeStyle = 'rgba(100, 116, 139, 0.25)';
      ctx2d.lineWidth = 1;
      ctx2d.setLineDash([2, 3]);
      ctx2d.beginPath();
      ctx2d.moveTo(0, Math.floor(h * 0.5) + 0.5);
      ctx2d.lineTo(w, Math.floor(h * 0.5) + 0.5);
      ctx2d.stroke();
      ctx2d.setLineDash([]);

      const barCount = 22;
      const bw = w / barCount;
      for (let i = 0; i < barCount; i++) {
        ctx2d.fillStyle = i % 4 === 0 ? '#334155' : '#242934';
        ctx2d.fillRect(i * bw + 1, h - 3, Math.max(2, bw - 2), i % 4 === 0 ? 3 : 2);
      }
      if (el.lcdLufs && !player.playing) {
        el.lcdLufs.textContent = '--.- LUFS';
        el.lcdLufs.style.color = '#8b92a3';
      }
    }

    // 2. Expert Pro Plan C Mastering & Acoustic Meter Console
    if (state.tier === 'pro' && state.proTab === 'master') {
      drawMasterConsoleMeters(freqBins, timeBins, estLufs, peakDb, crestDb);
    }

    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

function sizeCanvasHiDpi(canvas) {
  if (!canvas) return null;
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const w = Math.floor(rect.width * dpr);
  const h = Math.floor(rect.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { ctx: canvas.getContext('2d'), w, h, dpr };
}

function drawMasterConsoleMeters(freqBins, timeBins, estLufs, peakDb, crestDb) {
  if (el.mcLufs) {
    el.mcLufs.textContent = estLufs !== null ? `${meterHistory.smoothedLufs.toFixed(1)}` : '--.-';
    el.mcLufs.style.color = estLufs !== null && meterHistory.smoothedLufs > -8.5 ? '#f59e0b' : '#2dd4bf';
  }
  if (el.mcPeak) {
    el.mcPeak.textContent = estLufs !== null ? `${meterHistory.peakHoldDb.toFixed(1)}` : '--.-';
    el.mcPeak.style.color = estLufs !== null && meterHistory.peakHoldDb > -1.0 ? '#ef4444' : '#f8fafc';
  }
  if (el.mcCrest) {
    el.mcCrest.textContent = estLufs !== null ? `${crestDb.toFixed(1)} dB` : '--.- dB';
  }
  if (el.mcSpec && state.song) {
    const stemCount = getAudioTracks().length;
    el.mcSpec.textContent = stemCount > 0 ? `48kHz · ${stemCount} Stems` : '48kHz · Synth';
  }

  // Rolling LUFS History Chart (-36..0 LUFS) with -14 / -8 reference lines
  const lufsSurface = sizeCanvasHiDpi(el.masterLufsCanvas);
  if (lufsSurface) {
    const { ctx, w, h, dpr } = lufsSurface;
    ctx.fillStyle = '#08090c';
    ctx.fillRect(0, 0, w, h);

    const minDb = -36;
    const maxDb = 0;
    const padL = 42 * dpr;
    const padR = 10 * dpr;
    const padY = 12 * dpr;
    const innerW = w - padL - padR;
    const innerH = h - padY * 2;
    const dbToY = (db) => padY + (1 - (Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * innerH;

    // Horizontal grid lines
    ctx.font = `${10 * dpr}px ui-monospace, Menlo, monospace`;
    ctx.textBaseline = 'middle';
    for (const gridDb of [-6, -12, -18, -24, -30]) {
      const y = dbToY(gridDb);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(`${gridDb}`, 8 * dpr, y);
    }

    // Reference lines: -14 LUFS 流媒体 & -8 LUFS 俱乐部 (offset above/below to avoid label collision)
    const refs = [
      { db: -14, label: '-14 LUFS 流媒体', color: '#2dd4bf', yOffset: 10, xAlign: 'right' },
      { db: -8, label: '-8 LUFS 俱乐部', color: '#f59e0b', yOffset: -9, xAlign: 'left' }
    ];
    ctx.setLineDash([5 * dpr, 4 * dpr]);
    for (const ref of refs) {
      const y = dbToY(ref.db);
      ctx.strokeStyle = ref.color;
      ctx.lineWidth = 1.3 * dpr;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = ref.color;
      const lx = ref.xAlign === 'left' ? padL + 10 * dpr : w - padR - 104 * dpr;
      ctx.fillText(ref.label, lx, y + ref.yOffset * dpr);
    }
    ctx.setLineDash([]);

    // Rolling curve
    const data = meterHistory.lufs;
    if (data.length > 1) {
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const x = padL + (i / (meterHistory.maxSamples - 1)) * innerW;
        const y = dbToY(data[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();

      // Subtle fill under curve
      const lastX = padL + ((data.length - 1) / (meterHistory.maxSamples - 1)) * innerW;
      ctx.lineTo(lastX, h - padY);
      ctx.lineTo(padL, h - padY);
      ctx.closePath();
      ctx.fillStyle = 'rgba(45, 212, 191, 0.10)';
      ctx.fill();
    } else {
      ctx.fillStyle = '#475569';
      ctx.fillText('播放音频后实时绘制滚动估算响度曲线', padL + 12 * dpr, h / 2);
    }
  }

  // Dynamic FFT Spectrum Canvas
  const specSurface = sizeCanvasHiDpi(el.masterSpectrumCanvas);
  if (specSurface) {
    const { ctx, w, h, dpr } = specSurface;
    ctx.fillStyle = '#08090c';
    ctx.fillRect(0, 0, w, h);

    const bars = 48;
    const bw = w / bars;
    if (freqBins && player.playing) {
      for (let i = 0; i < bars; i++) {
        const idx = Math.floor(Math.pow(i / bars, 1.55) * (freqBins.length * 0.8));
        const val = (freqBins[idx] || 0) / 255;
        const bh = Math.max(2 * dpr, val * (h - 14 * dpr));
        ctx.fillStyle = val > 0.8 ? '#f59e0b' : val > 0.55 ? '#2dd4bf' : '#334155';
        ctx.fillRect(i * bw + dpr, h - bh - 4 * dpr, Math.max(2, bw - 2 * dpr), bh);
      }
    } else {
      ctx.fillStyle = '#1f2430';
      for (let i = 0; i < bars; i++) {
        ctx.fillRect(i * bw + dpr, h - 6 * dpr, Math.max(2, bw - 2 * dpr), 2 * dpr);
      }
      ctx.save();
      ctx.fillStyle = '#475569';
      ctx.font = `${11 * dpr}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('播放音频后实时绘制动态频谱', w / 2, h / 2);
      ctx.restore();
    }
  }

  // Real-Time Time-Domain Scope Canvas
  const scopeSurface = sizeCanvasHiDpi(el.masterScopeCanvas);
  if (scopeSurface) {
    const { ctx, w, h, dpr } = scopeSurface;
    ctx.fillStyle = '#08090c';
    ctx.fillRect(0, 0, w, h);

    const mid = h / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(w, mid);
    ctx.stroke();

    ctx.strokeStyle = player.playing ? '#2dd4bf' : '#334155';
    ctx.lineWidth = 1.6 * dpr;
    ctx.beginPath();
    if (timeBins && player.playing) {
      for (let i = 0; i < timeBins.length; i++) {
        const x = (i / (timeBins.length - 1)) * w;
        const y = mid - Math.max(-0.95, Math.min(0.95, timeBins[i] * 1.4)) * (h * 0.42);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    } else {
      ctx.moveTo(0, mid);
      ctx.lineTo(w, mid);
    }
    ctx.stroke();

    if (!player.playing) {
      ctx.save();
      const idleLabel = '播放音频后实时绘制时域波形';
      ctx.font = `${11 * dpr}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labelW = ctx.measureText(idleLabel).width;
      ctx.fillStyle = '#08090c';
      ctx.fillRect(w / 2 - labelW / 2 - 8 * dpr, mid - 9 * dpr, labelW + 16 * dpr, 18 * dpr);
      ctx.fillStyle = '#475569';
      ctx.fillText(idleLabel, w / 2, mid);
      ctx.restore();
    }
  }

  // Real Stereo Lissajous XY Vectorscope & Phase Correlation Meter
  drawStereoLissajousAndPhase();
}

function drawStereoLissajousAndPhase() {
  const surface = sizeCanvasHiDpi(el.masterLissajousCanvas);
  const stereo = typeof player.getStereoAnalysers === 'function' ? player.getStereoAnalysers() : null;
  const hasSignal = Boolean(stereo && stereo.left && stereo.right && player.playing);

  if (hasSignal) {
    const n = stereo.left.fftSize;
    if (!stereoLeftBins || stereoLeftBins.length !== n) stereoLeftBins = new Float32Array(n);
    if (!stereoRightBins || stereoRightBins.length !== n) stereoRightBins = new Float32Array(n);
    stereo.left.getFloatTimeDomainData(stereoLeftBins);
    stereo.right.getFloatTimeDomainData(stereoRightBins);

    // Pearson phase correlation: sum(L*R) / sqrt(sum(L^2) * sum(R^2))
    let sumLR = 0;
    let sumLL = 0;
    let sumRR = 0;
    for (let i = 0; i < n; i++) {
      const l = stereoLeftBins[i];
      const r = stereoRightBins[i];
      sumLR += l * r;
      sumLL += l * l;
      sumRR += r * r;
    }
    const denom = Math.sqrt(sumLL * sumRR);
    const corr = denom > 1e-6 ? Math.max(-1, Math.min(1, sumLR / denom)) : 0;
    meterHistory.smoothedPhase = meterHistory.smoothedPhase * 0.8 + corr * 0.2;

    if (el.phaseCorrVal) {
      const p = meterHistory.smoothedPhase;
      el.phaseCorrVal.textContent = `${p >= 0 ? '+' : ''}${p.toFixed(2)}`;
      el.phaseCorrVal.style.color = p >= 0.2 ? '#2dd4bf' : p >= -0.2 ? '#f59e0b' : '#ef4444';
    }
    if (el.phaseCorrNeedle) {
      const pct = ((meterHistory.smoothedPhase + 1) / 2) * 100;
      el.phaseCorrNeedle.style.left = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    }
  } else {
    if (el.phaseCorrVal) {
      el.phaseCorrVal.textContent = '--';
      el.phaseCorrVal.style.color = '#8b92a3';
    }
    if (el.phaseCorrNeedle) {
      el.phaseCorrNeedle.style.left = '50%';
    }
  }

  if (!surface) return;
  const { ctx, w, h, dpr } = surface;
  ctx.fillStyle = '#08090c';
  ctx.fillRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const rad = Math.min(w, h) * 0.42;

  // Crosshair & diagonal M/S guides
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = dpr;
  ctx.beginPath();
  ctx.moveTo(cx, 6 * dpr);
  ctx.lineTo(cx, h - 6 * dpr);
  ctx.moveTo(6 * dpr, cy);
  ctx.lineTo(w - 6 * dpr, cy);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(45, 212, 191, 0.14)';
  ctx.setLineDash([3 * dpr, 4 * dpr]);
  ctx.beginPath();
  ctx.moveTo(cx - rad, cy + rad);
  ctx.lineTo(cx + rad, cy - rad);
  ctx.moveTo(cx - rad, cy - rad);
  ctx.lineTo(cx + rad, cy + rad);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = `${9.5 * dpr}px ui-monospace, Menlo, monospace`;
  ctx.fillStyle = '#64748b';
  ctx.fillText('L', 8 * dpr, cy - 6 * dpr);
  ctx.fillText('R', w - 16 * dpr, cy - 6 * dpr);
  ctx.fillText('M', cx + 4 * dpr, 14 * dpr);

  if (hasSignal && stereoLeftBins && stereoRightBins) {
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.85)';
    ctx.lineWidth = 1.4 * dpr;
    ctx.beginPath();
    const len = stereoLeftBins.length;
    for (let i = 0; i < len; i++) {
      const l = stereoLeftBins[i];
      const r = stereoRightBins[i];
      // Standard 45-degree rotated Lissajous: X = (R - L), Y = (L + R)
      const px = cx + Math.max(-1, Math.min(1, (r - l) * 1.15)) * rad;
      const py = cy - Math.max(-1, Math.min(1, (l + r) * 0.95)) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else {
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.fillText('待播放 L/R 矢量', cx, cy + rad * 0.72);
    ctx.textAlign = 'left';
  }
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

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Local CJK edge check for karaoke tokenization (token joining reuses joinLyricTokens from /lib/lrc.mjs)
const CJK_CHAR_RE = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/;
function isCjkEdge(a, b) {
  if (!a || !b) return false;
  return CJK_CHAR_RE.test(a[a.length - 1]) || CJK_CHAR_RE.test(b[0]);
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

function getAudioTracksSig(song) {
  return (song?.audioTracks || []).map((t) => `${t.id}:${t.src}`).join('|');
}

// ── History, Dirty Sync & A/B Snapshots ────────────────────────────────────

function syncDirtyBadge() {
  const isDirty = syncDirtyFlag();
  // Keep topbar height strictly constant (0px jump) via inline dot inside #btn-save
  el.dirtyDot?.classList.toggle('hidden', !isDirty);
  el.dirtyBadge?.classList.add('hidden');
  if (el.btnSave) {
    el.btnSave.title = isDirty ? '有未保存修改，点击保存配置到磁盘 (⌘S)' : '保存配置到磁盘 (⌘S)';
  }
}

function updateHistoryButtons() {
  el.btnUndo.disabled = !canUndo();
  el.btnRedo.disabled = !canRedo();
}

function updateAbUi() {
  el.abTabs.querySelectorAll('[data-ab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.ab === state.abSlot);
  });
  el.btnAbCopy.textContent = state.abSlot === 'A' ? 'A→B' : 'B→A';
}

function applySnapshotJson(jsonStr, label) {
  try {
    state.song = JSON.parse(jsonStr);
  } catch {
    return;
  }
  captureMacroBase(state.song, true);
  syncDirtyBadge();
  player.setSong(state.song);
  if (state.drawerTab === 'json') el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
  ensureValidSelectedPattern();
  renderAll();
  updateHistoryButtons();
  if (label) showBanner(label, 'info', 2200);
}

function performUndo() {
  const prev = undoHistory();
  if (!prev) return;
  applySnapshotJson(prev, '已撤销上一步修改');
}

function performRedo() {
  const next = redoHistory();
  if (!next) return;
  applySnapshotJson(next, '已重做修改');
}

function handleSwitchAbSlot(slot) {
  const res = storeSwitchAbSlot(slot);
  if (!res) return;
  if (res.cloned) {
    showBanner(`已将当前配置克隆到快照 ${slot}（独立撤销栈）`, 'info', 2800);
  } else {
    applySnapshotJson(res.json, `已切换到快照 ${slot}（独立撤销栈）`);
  }
  updateAbUi();
  updateHistoryButtons();
}

function markDirty({ syncJson = true, immediateHistory = false } = {}) {
  if (!state.song) return;
  player.setSong(state.song);
  updateSongMeta();
  updateMidiButton();
  if (syncJson && state.drawerTab === 'json') {
    el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
  }
  syncDirtyBadge();
  if (immediateHistory) {
    commitHistoryNow();
    syncDirtyBadge();
    updateHistoryButtons();
  } else {
    scheduleHistoryCommit(300, () => {
      syncDirtyBadge();
      updateHistoryButtons();
    });
  }
}

function updateSongMeta() {
  if (!state.song) return;
  const bars = computeTotalBars(state.song);
  const dur = computeSongDurationSec(state.song);
  const hasStems = getAudioTracks().length > 0;
  const isImported = Boolean(
    state.currentSlug?.startsWith('import-')
    || state.song.genre === 'Imported Audio'
    || state.song.artist === 'Local Import'
  );
  el.songMeta.textContent = `${state.song.key || '-'} · ${state.song.bpm} BPM · ${bars} bars · ${formatDuration(dur)}`;
  el.bpmInput.value = state.song.bpm;
  el.bpmInput.title = isImported
    ? '参考节拍网格（默认 120 BPM，不改变导入音频播放速度）'
    : (hasStems
      ? '仅影响合成器叠轨与小节网格速度，不改变 FLAC 音频分轨速度'
      : '调整工程速度 (BPM)');
  if (el.lcdKey) {
    el.lcdKey.textContent = state.song.key || '-';
    const keyTitle = isImported
      ? '默认调性占位（未自动检测调性）'
      : '当前工程调性';
    el.lcdKey.title = keyTitle;
    const keyCell = el.lcdKey.closest('.lcd-key-cell');
    if (keyCell) keyCell.title = keyTitle;
  }
}

function updateMidiButton() {
  if (!el.btnMidi) return;
  const hasNotes = songHasMidiNotes(state.song);
  el.btnMidi.disabled = !hasNotes;
  el.btnMidi.title = hasNotes
    ? '导出多轨 MIDI (.mid)'
    : '当前歌曲仅含音频分轨，无可导出的 MIDI 音符';
}

function updateRegionUi() {
  const region = regionDragDraft || state.regionLoop;
  const hasRegion = Boolean(region && region.endSec - region.startSec >= 0.25);
  if (el.regionReadout) {
    el.regionReadout.classList.toggle('hidden', !hasRegion);
    if (hasRegion) {
      el.regionReadout.textContent = `循环选区 ${formatClock(region.startSec)} – ${formatClock(region.endSec)}`;
    }
  }
  if (el.btnClearRegion) {
    el.btnClearRegion.classList.toggle('hidden', !state.regionLoop);
  }
}

// ── Tier, Pro Stage & Right Drawer Sync ────────────────────────────────────

function syncTimelineCaption() {
  if (!el.timelineCaption) return;
  el.timelineCaption.textContent = (state.matrixOpen && state.tier !== 'beginner')
    ? '多轨编排总览（点段落头跳播 · 双击循环 · 点音轨块切换样式）'
    : '段落总览（点段落头跳播 · 双击循环）';
}

function syncCompileButtonLabel() {
  if (!el.btnCompile) return;
  el.btnCompile.textContent = '编译导出';
}

function syncLayoutUi() {
  el.appShell.classList.remove('tier-beginner', 'tier-standard', 'tier-pro');
  el.appShell.classList.add(`tier-${state.tier}`);

  el.tierTabs.querySelectorAll('[data-tier]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tier === state.tier);
  });

  // Beginner hides raw JSON button & master bus box; Expert Pro Master Console hides duplicate left master box
  const isPro = state.tier === 'pro';
  const isBeginner = state.tier === 'beginner';
  const showMasterConsole = isPro && state.proTab === 'master';
  el.btnToggleJson.classList.toggle('hidden', isBeginner);
  el.masterBox.classList.toggle('hidden', isBeginner || showMasterConsole);
  if (el.mixerHint) {
    el.mixerHint.textContent = isBeginner
      ? '拖动推子或点「仅听人声干声」'
      : '点击轨道调音色与音序';
  }

  // Expert Pro stage switcher
  el.proStageBar.classList.toggle('hidden', !isPro);
  el.proStageTabs.querySelectorAll('[data-pro-tab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.proTab === state.proTab);
  });
  el.timelineBar?.classList.toggle('hidden', showMasterConsole);
  el.studioStage.classList.toggle('hidden', showMasterConsole);
  el.masterConsole.classList.toggle('hidden', !showMasterConsole);
  if (el.proStageHint) {
    el.proStageHint.textContent = showMasterConsole
      ? '编排区已折叠，切回『编排与混音』恢复'
      : '专家 Pro 工作台 · 实时声学分析与母带总线直控';
  }

  // Beginner Jam hides heavy synth/EQ inspector behind a friendly toggle
  const hasStems = getAudioTracks().length > 0;
  if (el.btnBeginnerSynthToggle) {
    el.btnBeginnerSynthToggle.classList.toggle('hidden', !isBeginner);
    el.btnBeginnerSynthToggle.textContent = state.beginnerSynthExpanded
      ? '▾ 收起高级音色与 EQ 参数'
      : '▸ 展开高级音色与 EQ 参数';
    el.btnBeginnerSynthToggle.setAttribute('aria-expanded', String(Boolean(state.beginnerSynthExpanded)));
  }
  if (el.synthPanel) {
    el.synthPanel.classList.toggle('hidden', isBeginner && !state.beginnerSynthExpanded);
  }

  // Beginner Jam collapses synth sequencer on stem songs by default to reduce visual noise
  const showBeginnerPatternToggle = isBeginner && hasStems;
  if (el.btnBeginnerPatternToggle) {
    el.btnBeginnerPatternToggle.classList.toggle('hidden', !showBeginnerPatternToggle);
    el.btnBeginnerPatternToggle.textContent = state.beginnerPatternExpanded
      ? '▾ 收起合成器音序器'
      : '▸ 展开合成器音序器（可叠加鼓点与和弦）';
    el.btnBeginnerPatternToggle.setAttribute('aria-expanded', String(Boolean(state.beginnerPatternExpanded)));
  }
  if (el.patternPanel) {
    el.patternPanel.classList.toggle('hidden', showBeginnerPatternToggle && !state.beginnerPatternExpanded);
  }

  syncTopbarMoreUi();

  // Strictly mutually exclusive 3-tab right drawer: lyrics | chords | json
  const lyricsOpen = state.drawerTab === 'lyrics';
  const chordsOpen = state.drawerTab === 'chords';
  const jsonOpen = state.drawerTab === 'json';
  el.lyricsPanel.classList.toggle('hidden', !lyricsOpen);
  el.chordsPanel?.classList.toggle('hidden', !chordsOpen);
  el.jsonPanel.classList.toggle('hidden', !jsonOpen);
  el.workspace.classList.toggle('with-lyrics', lyricsOpen);
  el.workspace.classList.toggle('with-chords', chordsOpen);
  el.workspace.classList.toggle('with-json', jsonOpen);
  el.btnToggleLyrics.classList.toggle('active', lyricsOpen);
  el.btnToggleChords?.classList.toggle('active', chordsOpen);
  el.btnToggleJson.classList.toggle('active', jsonOpen);

  el.timelineBar?.classList.toggle('matrix-open', Boolean(state.matrixOpen));
  syncTimelineCaption();
  syncCompileButtonLabel();
  syncWaveformZoomUi();
  syncMasterBypassUi();
  syncKeySynthUi();

  if (jsonOpen && state.song) {
    el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
  }
  if (lyricsOpen && state.song) {
    renderLyricsPanel();
  }
  if (chordsOpen && state.song) {
    renderChordsPanel();
  }
  renderMacroSection();
  if (showMasterConsole) renderMasterConsoleFaders();
  requestAnimationFrame(() => {
    drawAllStemWaveforms();
    updateTimelineScrollHint();
  });
}

const mobilePopoverSlots = [];
const mobileMq = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 900px)') : null;
let fileMenuOpen = false;
let exportMenuOpen = false;

function isMobileViewport() {
  return mobileMq ? mobileMq.matches : window.innerWidth <= 900;
}

function syncFileMenuUi() {
  const open = !isMobileViewport() && fileMenuOpen;
  if (isMobileViewport() && fileMenuOpen) fileMenuOpen = false;
  el.fileMenuPopover?.classList.toggle('hidden', !open);
  el.btnFileMenu?.classList.toggle('active', open);
  el.btnFileMenu?.setAttribute('aria-expanded', String(open));
}

function closeFileMenu() {
  if (!fileMenuOpen) return;
  fileMenuOpen = false;
  syncFileMenuUi();
}

function syncExportMenuUi() {
  const open = !isMobileViewport() && exportMenuOpen;
  if (isMobileViewport() && exportMenuOpen) exportMenuOpen = false;
  el.exportMenuPopover?.classList.toggle('hidden', !open);
  el.btnExportMenu?.classList.toggle('active', open);
  el.btnExportMenu?.setAttribute('aria-expanded', String(open));
}

function closeExportMenu() {
  if (!exportMenuOpen) return;
  exportMenuOpen = false;
  syncExportMenuUi();
}

function syncSongLibraryUi() {
  const open = Boolean(state.libraryOpen);
  el.songLibraryPopover?.classList.toggle('hidden', !open);
  el.songLibraryBackdrop?.classList.toggle('hidden', !open);
  el.btnSongPicker?.classList.toggle('open', open);
  el.btnSongPicker?.setAttribute('aria-expanded', String(open));
}

function closeSongLibrary() {
  if (!state.libraryOpen) return;
  state.libraryOpen = false;
  syncSongLibraryUi();
}

function openSongLibrary() {
  closeFileMenu();
  closeExportMenu();
  if (state.topbarMoreOpen) {
    state.topbarMoreOpen = false;
    syncTopbarMoreUi();
  }
  state.libraryOpen = true;
  if (state.currentFolder) {
    expandFolderAncestors(state.currentFolder);
  }
  syncSongLibraryUi();
  renderSongLibraryTree();
  renderSongLibraryList();
  setTimeout(() => {
    if (!isMobileViewport()) el.songLibSearch?.focus();
  }, 20);
}

const MOBILE_POPOVER_GROUPS = [
  { id: 'transport', title: '走带与 A/B', hideBeginner: false },
  { id: 'file', title: '工程与导入', hideBeginner: false },
  { id: 'export', title: '导出', hideBeginner: false }
];

function getMobilePopoverGroupId(node) {
  if (node.classList?.contains('lcd-bar')) return 'transport';
  if (node.id === 'btn-solo-vocal' || node.id === 'btn-loop-sec' || node.id === 'ab-tabs') return 'transport';
  if (node.querySelector?.('#btn-undo')) return 'transport';
  if (node.id === 'btn-midi' || node.dataset?.exportQuality) return 'export';
  return 'file';
}

function collectMobilePopoverNodes() {
  if (!el.topbar || !el.topbarMorePopover || mobilePopoverSlots.length > 0) return;
  const nodes = [];
  const lcd = el.topbar.querySelector(':scope > .lcd-bar');
  if (lcd) nodes.push(lcd);
  el.topbar.querySelectorAll('.mobile-secondary').forEach((n) => nodes.push(n));
  for (const node of nodes) {
    const anchor = document.createComment('topbar-popover-slot');
    const groupId = getMobilePopoverGroupId(node);
    mobilePopoverSlots.push({ node, anchor, groupId });
  }
}

function syncTopbarMoreUi() {
  const mobile = isMobileViewport();
  const open = mobile && Boolean(state.topbarMoreOpen);
  if (!mobile && state.topbarMoreOpen) {
    state.topbarMoreOpen = false;
  }
  if (mobile || open) {
    closeFileMenu();
    closeExportMenu();
  }
  el.topbar?.classList.toggle('more-open', open);
  if (el.topbarMorePopover) {
    if (open) {
      collectMobilePopoverNodes();
      const hasGroups = el.topbarMorePopover.querySelector('.topbar-more-group');
      if (!hasGroups) {
        const groupBodies = new Map();
        for (const grp of MOBILE_POPOVER_GROUPS) {
          const section = document.createElement('div');
          section.className = `topbar-more-group${grp.hideBeginner ? ' hide-beginner' : ''}`;
          section.dataset.group = grp.id;
          const heading = document.createElement('div');
          heading.className = 'topbar-more-group-title';
          heading.textContent = grp.title;
          const body = document.createElement('div');
          body.className = 'topbar-more-group-body';
          section.append(heading, body);
          el.topbarMorePopover.appendChild(section);
          groupBodies.set(grp.id, body);
        }
        for (const slot of mobilePopoverSlots) {
          const targetBody = groupBodies.get(slot.groupId) || groupBodies.get('file');
          if (slot.node.parentNode !== targetBody) {
            slot.node.parentNode?.insertBefore(slot.anchor, slot.node);
            targetBody.appendChild(slot.node);
          }
        }
      }
      el.topbarMorePopover.classList.remove('hidden');
    } else {
      el.topbarMorePopover.classList.add('hidden');
      for (const slot of mobilePopoverSlots) {
        if (slot.anchor.parentNode) {
          slot.anchor.parentNode.insertBefore(slot.node, slot.anchor);
          slot.anchor.remove();
        }
      }
      el.topbarMorePopover.replaceChildren();
    }
  }
  syncFileMenuUi();
  syncExportMenuUi();
  if (el.btnTopbarMore) {
    el.btnTopbarMore.textContent = open ? '收起 ▴' : '更多 ▾';
    el.btnTopbarMore.classList.toggle('active', open);
    el.btnTopbarMore.setAttribute('aria-expanded', String(open));
  }
}

let confirmResolver = null;
function closeConfirmModal(result = false) {
  el.confirmModal?.classList.add('hidden');
  if (confirmResolver) {
    const fn = confirmResolver;
    confirmResolver = null;
    fn(Boolean(result));
  }
}

function openConfirmModal({
  title = '确认操作',
  message = '确定要继续吗？',
  confirmLabel = '确认继续',
  cancelLabel = '取消',
  danger = false
} = {}) {
  if (!el.confirmModal) return Promise.resolve(false);
  if (confirmResolver) closeConfirmModal(false);
  if (el.confirmModalTitle) el.confirmModalTitle.textContent = title;
  if (el.confirmModalMessage) el.confirmModalMessage.textContent = message;
  if (el.btnConfirmOk) {
    el.btnConfirmOk.textContent = confirmLabel;
    el.btnConfirmOk.className = `btn btn-xs ${danger ? 'btn-danger' : 'btn-primary'}`;
  }
  if (el.btnConfirmCancel) el.btnConfirmCancel.textContent = cancelLabel;
  el.confirmModal.classList.remove('hidden');
  setTimeout(() => el.btnConfirmCancel?.focus(), 20);
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function syncWaveformZoomUi() {
  if (el.waveformZoomTabs) {
    el.waveformZoomTabs.querySelectorAll('[data-zoom]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.zoom) === state.waveformZoom);
    });
  }
  if (el.waveformLanes) {
    el.waveformLanes.style.setProperty('--wave-zoom', String(state.waveformZoom || 1));
  }
}

function syncMasterBypassUi() {
  if (!el.btnMasterBypass) return;
  const bypassed = Boolean(state.masterBypass);
  el.btnMasterBypass.textContent = bypassed ? '旁通干声 A/B' : '效果已启用';
  el.btnMasterBypass.classList.toggle('active', !bypassed);
  el.btnMasterBypass.classList.toggle('btn-bypass-on', bypassed);
}

function syncKeySynthUi() {
  if (el.btnToggleKeySynth) {
    el.btnToggleKeySynth.classList.toggle('active', Boolean(state.keySynthEnabled));
  }
  if (el.keySynthBar) {
    el.keySynthBar.classList.toggle('hidden', !state.keySynthEnabled);
    if (state.keySynthEnabled) renderKeySynthBar();
  }
}

function renderMacroSection() {
  if (!el.macroPanel || !state.song) return;
  const rackTarget = el.macroRackSlot || el.macroPanel;
  const variant = state.tier === 'beginner' ? 'hero' : 'compact';
  renderMacroRack(rackTarget, state.macros, {
    variant,
    onInput: (key, val) => {
      state.macros[key] = val;
      state.activeMixPreset = null;
      if (!state.macroBaseSong) captureMacroBase(state.song, false);
      applyMacrosToSong(state.macroBaseSong, state.song, state.macros);
      markDirty({ syncJson: true, immediateHistory: false });
      renderMasterControls();
      if (state.tier === 'pro' && state.proTab === 'master') renderMasterConsoleFaders();
      if (state.inspectorTab !== 'sidechain' || !findAudioTrack(state.selectedTrack)) {
        renderTrackInspector();
      }
      renderMixPresetStrip();
    },
    onCommit: () => {
      commitHistoryNow();
      syncDirtyBadge();
      updateHistoryButtons();
    },
    onReset: () => {
      state.macros = { ...DEFAULT_MACROS };
      state.activeMixPreset = 'original';
      if (state.macroBaseSong) {
        applyMacrosToSong(state.macroBaseSong, state.song, state.macros);
      }
      markDirty({ syncJson: true, immediateHistory: true });
      renderAll();
      showBanner('Macro 宏控制已全部归零', 'info', 1800);
    }
  });
  renderMixPresetStrip();
}

function renderMixPresetStrip() {
  if (!el.mixPresetSlot || !state.song) return;
  renderMixPresetBar(el.mixPresetSlot, MIX_PRESETS, state.activeMixPreset, {
    showChordBtn: false,
    onSelect: (presetId) => {
      if (presetId === 'original' && state.initialSongSnapshot) {
        try {
          state.song = JSON.parse(state.initialSongSnapshot);
          captureMacroBase(state.song, true);
        } catch {
          if (!state.macroBaseSong) captureMacroBase(state.song, false);
          applyMixPreset(state.macroBaseSong, state.song, presetId);
        }
      } else {
        if (!state.macroBaseSong) captureMacroBase(state.song, false);
        applyMixPreset(state.macroBaseSong, state.song, presetId);
      }
      state.activeMixPreset = presetId;
      state.macros = { ...DEFAULT_MACROS };
      markDirty({ syncJson: true, immediateHistory: true });
      renderMacroSection();
      renderMixer();
      renderMasterControls();
      if (state.tier === 'pro' && state.proTab === 'master') renderMasterConsoleFaders();
      renderTrackInspector();
      renderWaveformPanel();
      updateSoloVocalButton();
      const chosen = MIX_PRESETS.find((p) => p.id === presetId);
      if (chosen) showBanner(`已应用混音预设：${chosen.label} — ${chosen.desc}`, 'info', 2600);
    },
    onOpenChords: () => {
      forceDrawerTab('chords');
      syncLayoutUi();
    }
  });
  el.mixPresetSlot.title = '一键重配当前曲目混音（可 ⌘Z 撤销）';
}

// ── Folder Helpers & API Calls ─────────────────────────────────────────────

function safeFolderPath(raw) {
  return normalizeFolderPath(String(raw ?? '')) ?? '';
}

function buildFolderQuery(folder = '', extra = {}) {
  const params = new URLSearchParams();
  const cleanFolder = safeFolderPath(folder);
  if (cleanFolder) params.set('folder', cleanFolder);
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function formatSongRelPath(slug, folder = '') {
  const cleanFolder = safeFolderPath(folder);
  return cleanFolder ? `songs/${cleanFolder}/${slug}.json` : `songs/${slug}.json`;
}

function getSongCompatId(slug, folder = '') {
  const cleanFolder = safeFolderPath(folder);
  return cleanFolder ? `${cleanFolder}/${slug}` : String(slug || '');
}

function normalizeFoldersFromCatalog(folders, songs) {
  const set = new Set();
  const addWithAncestors = (raw) => {
    const clean = safeFolderPath(raw);
    if (!clean) return;
    const parts = clean.split('/');
    for (let i = 1; i <= parts.length; i++) {
      set.add(parts.slice(0, i).join('/'));
    }
  };
  if (Array.isArray(folders)) folders.forEach(addWithAncestors);
  if (Array.isArray(songs)) songs.forEach((s) => addWithAncestors(s?.folder));
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function applyCatalogPayload(data) {
  const songs = Array.isArray(data?.songs)
    ? data.songs.map((item) => {
      const folder = safeFolderPath(item.folder);
      return { ...item, folder, id: item.id || getSongCompatId(item.slug, folder) };
    })
    : [];
  state.songsList = songs;
  state.foldersList = normalizeFoldersFromCatalog(data?.folders, songs);
  if (state.libSelectedFolder && !state.foldersList.includes(state.libSelectedFolder)) {
    state.libSelectedFolder = '';
  }
  // Auto-expand top-level folders once when catalog first populates
  if (state.expandedFolders.size === 0 && state.foldersList.length > 0) {
    for (const f of state.foldersList) {
      if (!f.includes('/')) state.expandedFolders.add(f);
    }
  }
  renderSongSelect();
  syncSongPickerHeader();
  syncImportFolderSelect();
  if (state.libraryOpen) {
    renderSongLibraryTree();
    renderSongLibraryList();
  }
}

function expandFolderAncestors(folderPath) {
  const clean = safeFolderPath(folderPath);
  if (!clean) return;
  const parts = clean.split('/');
  for (let i = 1; i <= parts.length; i++) {
    state.expandedFolders.add(parts.slice(0, i).join('/'));
  }
}

function syncImportFolderSelect(preselectFolder = null) {
  if (!el.importFolderSelect) return;
  const desired = preselectFolder !== null
    ? safeFolderPath(preselectFolder)
    : safeFolderPath(el.importFolderSelect.value);
  el.importFolderSelect.innerHTML = '';
  const rootOpt = document.createElement('option');
  rootOpt.value = '';
  rootOpt.textContent = '根目录 (songs/)';
  el.importFolderSelect.appendChild(rootOpt);
  for (const folder of state.foldersList) {
    const opt = document.createElement('option');
    opt.value = folder;
    opt.textContent = folder.split('/').join(' / ');
    el.importFolderSelect.appendChild(opt);
  }
  el.importFolderSelect.value = state.foldersList.includes(desired) ? desired : '';
}

async function fetchSongsList() {
  const res = await fetch('/api/songs');
  if (!res.ok) throw new Error('无法获取歌曲列表');
  const data = await res.json();
  applyCatalogPayload(data);
}

async function loadSong(slug, folder = '') {
  const targetFolder = safeFolderPath(folder);
  const res = await fetch(`/api/songs/${encodeURIComponent(slug)}${buildFolderQuery(targetFolder)}`);
  const data = await res.json();
  if (!res.ok) {
    showBanner(data.error || `加载失败 (${res.status})`, 'error', 0);
    return;
  }

  // Stop & hard-reset playback counters/UI cleanly
  player.stop(true);
  player.currentBar = 0;
  player.currentStep = 0;
  player.playStartSongSec = 0;

  state.currentSlug = data.slug;
  state.currentFolder = safeFolderPath(data.folder ?? targetFolder);
  state.song = data.song;
  state.dirty = false;
  state.loopSectionIndex = null;
  state.regionLoop = null;
  regionDragDraft = null;
  state.activeSectionIndex = 0;
  state.activeBar = 0;
  state.activeStep = -1;
  state.currentSec = 0;
  state.patternBarPage = 0;
  state.synthOverlayExpanded = false;
  state.beginnerPatternExpanded = false;
  state.waveformZoom = 1;
  state.masterBypass = false;
  clearCaptureEvents();
  player.setMasterBypass?.(false);

  const parsedKey = parseKeyString(data.song.key || 'F minor');
  state.scaleRootPc = parsedKey.rootPc;
  state.scaleName = parsedKey.scale;
  state.selectedAutoId = data.song.automation?.[0]?.id || null;

  resetHistory(data.song);
  meterHistory.lufs = [];
  meterHistory.lastSampleTs = 0;
  meterHistory.peakHoldDb = -60;

  el.dirtyBadge?.classList.add('hidden');
  el.dirtyDot?.classList.add('hidden');
  if (el.songSelect) el.songSelect.value = getSongCompatId(data.slug, state.currentFolder);
  syncSongSelectTitle();
  syncSongPickerHeader();
  if (el.jsonPathLabel) el.jsonPathLabel.textContent = formatSongRelPath(data.slug, state.currentFolder);
  el.jsonTextarea.value = JSON.stringify(data.song, null, 2);
  el.jsonErrors.classList.add('hidden');
  el.posReadout.textContent = '01.01';
  el.timeReadout.textContent = '00:00.0';
  el.secReadout.textContent = data.song.arrangement?.[0]?.name || '-';

  if (!data.validation?.valid) {
    showBanner(`配置存在校验警告: ${data.validation.errors.join('；')}`, 'error', 0);
  } else {
    hideBanner();
  }

  player.setSong(state.song);
  player.setLoopSection(null);
  updateLoopButton();
  updateRegionUi();
  updateHistoryButtons();
  updateAbUi();
  updateMidiButton();

  const hasStems = getAudioTracks().length > 0;
  state.matrixOpen = !hasStems;
  el.btnToggleMatrix.textContent = `多轨编排: ${state.matrixOpen ? '开' : '关'}`;
  el.btnToggleMatrix.classList.toggle('active', state.matrixOpen);
  el.timelineBar?.classList.toggle('matrix-open', state.matrixOpen);
  syncTimelineCaption();

  // Collapse empty 100px automation canvas by default; keep compact toolbar action
  const hasAuto = Array.isArray(data.song.automation) && data.song.automation.length > 0;
  state.autoOpen = hasAuto;
  syncAutomationToggleUi();

  if (hasStems) {
    state.selectedTrack = getAudioTracks()[0].id;
    forceDrawerTab(state.song.lyrics?.src || state.song.lyrics?.content ? 'lyrics' : null);
  } else {
    if (!TRACK_IDS.includes(state.selectedTrack)) state.selectedTrack = 'bass';
    forceDrawerTab(state.song.lyrics?.src || state.song.lyrics?.content ? 'lyrics' : null);
  }

  await loadSongLyrics();
  syncLayoutUi();
  renderAll();

  if (hasStems) {
    setPlayDecoding(true);
    if (el.stemLoadStatus) el.stemLoadStatus.textContent = '正在解码 48 kHz 无损分轨波形...';
    try {
      await player.preloadStems(state.song);
      if (el.stemLoadStatus) el.stemLoadStatus.textContent = '单击跳播 · 按住拖动创建琥珀色选区循环';
      drawAllStemWaveforms();
    } catch (err) {
      if (el.stemLoadStatus) el.stemLoadStatus.textContent = `分轨加载失败: ${err.message}`;
      showBanner(`分轨加载失败: ${err.message}`, 'error', 0);
    } finally {
      setPlayDecoding(false);
    }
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

function syncAutomationToggleUi() {
  const hasAuto = Array.isArray(state.song?.automation) && state.song.automation.length > 0;
  el.btnToggleAuto.textContent = `自动化曲线: ${state.autoOpen ? '开' : '关'}`;
  el.btnToggleAuto.classList.toggle('active', state.autoOpen);
  if (el.btnAutoAddQuick) {
    el.btnAutoAddQuick.classList.toggle('hidden', state.autoOpen || hasAuto);
  }
}

function isVocalOnlySolo() {
  const vocal = findAudioTrack('vocals');
  return Boolean(vocal) && !vocal.muted && Boolean(vocal.solo) && getAudioTracks().every((t) => t.id === 'vocals' || !t.solo);
}

function updateSoloVocalButton() {
  const vocal = findAudioTrack('vocals');
  el.btnSoloVocal.classList.toggle('hidden', !vocal);
  if (!vocal) return;
  const isOnlyVocal = isVocalOnlySolo();
  el.btnSoloVocal.classList.toggle('active', isOnlyVocal);
  el.btnSoloVocal.textContent = isOnlyVocal ? '✓ 人声干声中' : '仅听人声干声';
}

async function saveSong(targetSlug = state.currentSlug, songOverride = null, targetFolder = state.currentFolder, { onError = null } = {}) {
  const songToSave = songOverride || state.song;
  const cleanFolder = safeFolderPath(targetFolder);
  if (!songToSave || !targetSlug) return false;
  const check = validateSong(songToSave);
  if (!check.valid) {
    const msg = `保存被阻止 — 配置校验失败: ${check.errors[0]}`;
    showBanner(msg, 'error', 0);
    if (typeof onError === 'function') onError(msg);
    return false;
  }
  const res = await fetch(`/api/songs/${encodeURIComponent(targetSlug)}${buildFolderQuery(cleanFolder)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(songToSave)
  });
  const data = await res.json();
  if (!res.ok) {
    const detail = data.errors ? data.errors.join('；') : data.error;
    showBanner(`保存失败: ${detail}`, 'error', 0);
    if (typeof onError === 'function') onError(detail || `保存失败 (HTTP ${res.status})`);
    return false;
  }
  if (songOverride) {
    state.song = songOverride;
  }
  const savedFolder = safeFolderPath(data.folder ?? cleanFolder);
  markSaved(state.song, data.slug, savedFolder);
  captureMacroBase(state.song, true);
  el.dirtyBadge?.classList.add('hidden');
  el.dirtyDot?.classList.add('hidden');
  if (el.jsonPathLabel) el.jsonPathLabel.textContent = formatSongRelPath(data.slug, savedFolder);
  if (state.drawerTab === 'json') el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
  await fetchSongsList();
  if (el.songSelect) el.songSelect.value = getSongCompatId(data.slug, savedFolder);
  syncSongSelectTitle();
  syncSongPickerHeader();
  updateSongMeta();
  renderMacroSection();
  showBanner(`已写入配置: ${data.path}`, 'info');
  return true;
}

// ── Song Library Picker (Option A: Anchored Dual-Pane Multi-Level Tree) ────

function syncSongSelectTitle() {
  const opt = el.songSelect?.selectedOptions?.[0];
  if (el.songSelect) {
    el.songSelect.title = opt?.textContent || '切换歌曲配置文件';
  }
}

function syncSongPickerHeader() {
  if (!el.songPickerTitle) return;
  const activeItem = state.songsList.find(
    (item) => item.slug === state.currentSlug && safeFolderPath(item.folder) === safeFolderPath(state.currentFolder)
  );
  const title = state.song?.title || activeItem?.title || (state.songsList.length === 0 ? '暂无歌曲' : '选择歌曲');
  const bpm = state.song?.bpm ?? activeItem?.bpm ?? '';
  const folder = safeFolderPath(state.currentFolder || activeItem?.folder);
  const shortFolder = folder ? folder.split('/').slice(-2).join(' / ') : '';

  el.songPickerTitle.textContent = title;
  if (el.songPickerFolder) {
    el.songPickerFolder.textContent = shortFolder;
    el.songPickerFolder.classList.toggle('hidden', !shortFolder);
    el.songPickerFolder.title = folder || '';
  }
  if (el.songPickerSep) {
    el.songPickerSep.classList.toggle('hidden', !shortFolder);
  }
  if (el.songPickerBpm) {
    el.songPickerBpm.textContent = bpm ? String(bpm) : '';
  }
  if (el.btnSongPicker) {
    const folderPrefix = folder ? `[${folder}] ` : '';
    el.btnSongPicker.title = `${folderPrefix}${title}${bpm ? ` · ${bpm} BPM` : ''}（点击打开多级目录曲库）`;
  }
}

function renderSongSelect() {
  if (!el.songSelect) return;
  el.songSelect.innerHTML = '';
  const stemSongs = state.songsList.filter((item) => item.valid && item.hasStems);
  const synthSongs = state.songsList.filter((item) => item.valid && !item.hasStems);
  const invalidSongs = state.songsList.filter((item) => !item.valid);

  const appendGroup = (label, items) => {
    if (items.length === 0) return;
    const grp = document.createElement('optgroup');
    grp.label = `${label} (${items.length})`;
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = getSongCompatId(item.slug, item.folder);
      opt.dataset.slug = item.slug;
      opt.dataset.folder = item.folder || '';
      const dirHint = item.folder ? `[${item.folder}] ` : '';
      opt.textContent = item.valid
        ? `${dirHint}${item.title} (${item.bpm} BPM${item.hasStems ? ` · ${item.stemCount} Stems` : ''})`
        : `[错误] ${dirHint}${item.filename}`;
      opt.title = opt.textContent;
      grp.appendChild(opt);
    }
    el.songSelect.appendChild(grp);
  };

  appendGroup('🎤 多轨人声分轨', stemSongs);
  appendGroup('⚡ 合成器电音', synthSongs);
  appendGroup('⚠ 异常配置', invalidSongs);

  if (state.currentSlug) el.songSelect.value = getSongCompatId(state.currentSlug, state.currentFolder);
  syncSongSelectTitle();
}

function countSongsInFolder(prefix) {
  if (!prefix) return state.songsList.length;
  return state.songsList.filter((s) => {
    const f = safeFolderPath(s.folder);
    return f === prefix || f.startsWith(`${prefix}/`);
  }).length;
}

function folderHasChildren(path) {
  return state.foldersList.some((f) => {
    const idx = f.lastIndexOf('/');
    return idx > 0 && f.slice(0, idx) === path;
  });
}

function folderAncestorsExpanded(path) {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const anc = parts.slice(0, i).join('/');
    if (!state.expandedFolders.has(anc)) return false;
  }
  return true;
}

function renderSongLibraryTree() {
  if (!el.songLibTree) return;
  el.songLibTree.innerHTML = '';

  const allRow = document.createElement('div');
  allRow.className = `lib-tree-row${state.libSelectedFolder === '' ? ' active' : ''}`;
  allRow.setAttribute('role', 'treeitem');
  allRow.setAttribute('aria-selected', String(state.libSelectedFolder === ''));
  allRow.innerHTML = `
    <span class="lib-tree-chevron" aria-hidden="true">•</span>
    <span class="lib-tree-name">全部歌曲</span>
    <span class="lib-tree-count">${state.songsList.length}</span>
  `;
  allRow.addEventListener('click', () => {
    state.libSelectedFolder = '';
    renderSongLibraryTree();
    renderSongLibraryList();
  });
  el.songLibTree.appendChild(allRow);

  if (state.foldersList.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'lib-tree-empty';
    hint.textContent = '暂无子目录，点「+ 子目录」分类';
    el.songLibTree.appendChild(hint);
  }

  for (const folder of state.foldersList) {
    if (!folderAncestorsExpanded(folder)) continue;
    const parts = folder.split('/');
    const depth = parts.length - 1;
    const name = parts[parts.length - 1];
    const hasKids = folderHasChildren(folder);
    const expanded = state.expandedFolders.has(folder);
    const selected = state.libSelectedFolder === folder;

    const row = document.createElement('div');
    row.className = `lib-tree-row${selected ? ' active' : ''}`;
    row.style.paddingLeft = `${7 + depth * 13}px`;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-selected', String(selected));

    const chevron = document.createElement('span');
    chevron.className = 'lib-tree-chevron';
    chevron.textContent = hasKids ? (expanded ? '▾' : '▸') : '';
    if (hasKids) {
      chevron.title = expanded ? '折叠子目录' : '展开子目录';
      chevron.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.expandedFolders.has(folder)) state.expandedFolders.delete(folder);
        else state.expandedFolders.add(folder);
        renderSongLibraryTree();
      });
    }

    const icon = document.createElement('span');
    icon.className = 'lib-tree-icon';
    icon.textContent = hasKids && expanded ? '📂' : '📁';

    const label = document.createElement('span');
    label.className = 'lib-tree-name';
    label.textContent = name;
    label.title = folder;

    const count = document.createElement('span');
    count.className = 'lib-tree-count';
    count.textContent = String(countSongsInFolder(folder));

    row.append(chevron, icon, label, count);
    row.addEventListener('click', () => {
      state.libSelectedFolder = folder;
      if (hasKids && !expanded) state.expandedFolders.add(folder);
      renderSongLibraryTree();
      renderSongLibraryList();
    });
    el.songLibTree.appendChild(row);
  }

  if (el.btnFolderRename) {
    el.btnFolderRename.disabled = !state.libSelectedFolder;
  }
  if (el.folderRenameWrap) {
    el.folderRenameWrap.title = state.libSelectedFolder
      ? `重命名目录：${state.libSelectedFolder}`
      : '请先选中具体子目录';
  }
}

async function handleSelectSongFromLibrary(targetSlug, targetFolder) {
  const cleanFolder = safeFolderPath(targetFolder);
  if (targetSlug === state.currentSlug && cleanFolder === safeFolderPath(state.currentFolder)) {
    closeSongLibrary();
    return;
  }
  if (state.dirty) {
    const ok = await openConfirmModal({
      title: '切换歌曲确认',
      message: '当前配置有未保存修改，切换歌曲将丢弃这些修改，确定继续吗？',
      confirmLabel: '丢弃并切换',
      cancelLabel: '留在当前曲目',
      danger: true
    });
    if (!ok) return;
  }
  closeSongLibrary();
  await loadSong(targetSlug, cleanFolder);
}

async function handleMoveSongFolder(item, toFolderRaw) {
  const fromFolder = safeFolderPath(item.folder);
  const toFolder = safeFolderPath(toFolderRaw);
  if (fromFolder === toFolder) return;

  try {
    const res = await fetch('/api/folders/move-song', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: item.slug, fromFolder, toFolder })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `移动失败 (${res.status})`);

    const nextFolder = safeFolderPath(data.toFolder ?? toFolder);
    if (item.slug === state.currentSlug && fromFolder === safeFolderPath(state.currentFolder)) {
      state.currentFolder = nextFolder;
      if (el.jsonPathLabel) el.jsonPathLabel.textContent = formatSongRelPath(state.currentSlug, nextFolder);
    }
    if (nextFolder) expandFolderAncestors(nextFolder);
    if (Array.isArray(data.songs) && Array.isArray(data.folders)) {
      applyCatalogPayload(data);
    } else {
      await fetchSongsList();
    }
    syncSongPickerHeader();
    renderSongLibraryTree();
    renderSongLibraryList();
    showBanner(`已将「${item.title || item.slug}」移动到 ${nextFolder ? nextFolder : '根目录 (songs/)'}`, 'info', 2800);
  } catch (err) {
    showBanner(`移动歌曲失败：${err.message}`, 'error', 5000);
    renderSongLibraryList();
  }
}

function renderSongLibraryList() {
  if (!el.songLibList) return;
  const q = String(state.libSearch || '').trim().toLowerCase();
  const selFolder = safeFolderPath(state.libSelectedFolder);

  const filtered = state.songsList.filter((item) => {
    const itemFolder = safeFolderPath(item.folder);
    const matchFolder = q
      ? true
      : (!selFolder || itemFolder === selFolder || itemFolder.startsWith(`${selFolder}/`));
    if (!matchFolder) return false;
    if (!q) return true;
    const title = String(item.title || item.filename || item.slug || '').toLowerCase();
    const bpm = String(item.bpm || '').toLowerCase();
    return title.includes(q) || itemFolder.toLowerCase().includes(q) || bpm.includes(q);
  });

  if (el.songLibBreadcrumb) {
    el.songLibBreadcrumb.textContent = q
      ? `跨目录搜索 “${state.libSearch.trim()}”`
      : (selFolder ? selFolder.split('/').join(' / ') : '全部歌曲');
  }
  if (el.songLibCount) {
    el.songLibCount.textContent = `${filtered.length} 首`;
  }

  el.songLibList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'lib-empty-state';
    empty.textContent = q
      ? '没有匹配搜索条件的歌曲'
      : '当前目录暂无歌曲，可点击「+ 导入到此目录」';
    el.songLibList.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const itemFolder = safeFolderPath(item.folder);
    const isActive = item.slug === state.currentSlug && itemFolder === safeFolderPath(state.currentFolder);

    const row = document.createElement('div');
    row.className = `lib-song-row${isActive ? ' active' : ''}${item.valid ? '' : ' invalid'}`;

    const main = document.createElement('div');
    main.className = 'lib-song-main';
    const titleEl = document.createElement('div');
    titleEl.className = 'lib-song-title';
    titleEl.textContent = item.valid ? (item.title || item.slug) : `[异常] ${item.filename || item.slug}`;
    titleEl.title = titleEl.textContent;
    const pathEl = document.createElement('div');
    pathEl.className = 'lib-song-path';
    pathEl.textContent = itemFolder ? itemFolder.split('/').join(' / ') : '根目录';
    main.append(titleEl, pathEl);

    const meta = document.createElement('div');
    meta.className = 'lib-song-meta';
    if (item.valid) {
      const bpmBadge = document.createElement('span');
      bpmBadge.className = 'lib-badge';
      bpmBadge.textContent = `${item.bpm}`;
      const stemBadge = document.createElement('span');
      stemBadge.className = 'lib-badge';
      stemBadge.textContent = item.hasStems ? `${item.stemCount} 轨` : '合成器';
      meta.append(bpmBadge, stemBadge);
    } else {
      const errBadge = document.createElement('span');
      errBadge.className = 'lib-badge lib-badge-err';
      errBadge.textContent = '配置错误';
      errBadge.title = Array.isArray(item.errors) ? item.errors.join('；') : '';
      meta.appendChild(errBadge);
    }

    const moveTargets = [];
    if (itemFolder !== '') {
      moveTargets.push({ value: '', label: '根目录 (songs/)' });
    }
    for (const f of state.foldersList) {
      if (f === itemFolder) continue;
      moveTargets.push({ value: f, label: f });
    }
    if (moveTargets.length > 0) {
      const moveSel = document.createElement('select');
      moveSel.className = 'lib-move-select';
      moveSel.title = '移动到其他目录';
      moveSel.setAttribute('aria-label', `移动 ${item.title || item.slug} 到目录`);
      const placeholder = document.createElement('option');
      placeholder.value = '__noop__';
      placeholder.textContent = '移动…';
      moveSel.appendChild(placeholder);
      for (const t of moveTargets) {
        const opt = document.createElement('option');
        opt.value = t.value;
        opt.textContent = t.label;
        moveSel.appendChild(opt);
      }
      moveSel.addEventListener('click', (e) => e.stopPropagation());
      moveSel.addEventListener('change', (e) => {
        e.stopPropagation();
        const val = moveSel.value;
        if (val === '__noop__') return;
        moveSel.value = '__noop__';
        handleMoveSongFolder(item, val);
      });
      meta.appendChild(moveSel);
    }

    row.append(main, meta);
    row.addEventListener('click', () => {
      handleSelectSongFromLibrary(item.slug, itemFolder);
    });
    el.songLibList.appendChild(row);
  }
}

// ── Folder Create / Rename Modal (Zero window.prompt) ──────────────────────

const folderModalState = {
  mode: 'create', // 'create' | 'rename'
  basePath: ''
};

function validateFolderInput(rawPath) {
  const raw = String(rawPath ?? '');
  if (!raw.trim()) return { ok: false, error: '请输入目录名称' };
  const normalized = normalizeFolderPath(raw);
  if (normalized === null || !isValidFolderPath(raw)) {
    return {
      ok: false,
      error: `非法目录路径：不能为空，最多 ${MAX_FOLDER_DEPTH} 层、总长 ≤ ${MAX_FOLDER_LENGTH} 字符，且不能包含 ..、隐藏段、.json 后缀、\\ 或特殊字符`
    };
  }
  if (normalized === '') return { ok: false, error: '请输入目录名称' };
  return { ok: true, path: normalized };
}

function computeFolderModalTargetPath() {
  const raw = String(el.folderModalInput?.value || '');
  if (!raw.trim()) return '';
  if (folderModalState.mode === 'create') {
    return folderModalState.basePath ? `${folderModalState.basePath}/${raw.trim()}` : raw;
  }
  // rename mode: plain name renames basename inside parent; path containing / sets full relative path
  if (raw.includes('/')) return raw;
  const idx = folderModalState.basePath.lastIndexOf('/');
  const parent = idx > 0 ? folderModalState.basePath.slice(0, idx) : '';
  return parent ? `${parent}/${raw.trim()}` : raw;
}

function syncFolderModalPreview() {
  const target = computeFolderModalTargetPath();
  if (!target) {
    if (el.folderModalPreview) el.folderModalPreview.textContent = 'songs/...';
    if (el.folderModalError) {
      el.folderModalError.textContent = '';
      el.folderModalError.classList.add('hidden');
    }
    if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.disabled = false;
    return;
  }
  const check = validateFolderInput(target);
  if (check.ok) {
    if (el.folderModalPreview) el.folderModalPreview.textContent = `songs/${check.path}`;
    if (el.folderModalError) {
      el.folderModalError.textContent = '';
      el.folderModalError.classList.add('hidden');
    }
    if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.disabled = false;
  } else {
    if (el.folderModalPreview) el.folderModalPreview.textContent = '路径无效';
    if (el.folderModalError) {
      el.folderModalError.textContent = check.error;
      el.folderModalError.classList.remove('hidden');
    }
    if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.disabled = true;
  }
}

function openFolderModal(mode) {
  if (!el.folderModal) return;
  if (mode === 'rename' && !state.libSelectedFolder) {
    showBanner('根目录不可重命名，请先选择一个子目录', 'warn', 2600);
    return;
  }
  folderModalState.mode = mode;
  folderModalState.basePath = safeFolderPath(state.libSelectedFolder);
  el.folderModalError?.classList.add('hidden');
  if (el.folderModalError) el.folderModalError.textContent = '';

  if (mode === 'create') {
    if (el.folderModalTitle) el.folderModalTitle.textContent = '新建子目录';
    if (el.folderModalContext) {
      el.folderModalContext.textContent = folderModalState.basePath
        ? `父目录：songs/${folderModalState.basePath}`
        : '父目录：根目录 (songs/)';
    }
    if (el.folderModalLabel) el.folderModalLabel.textContent = '新目录名（可用 / 一次创建多级目录）';
    if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.textContent = '创建';
    if (el.folderModalInput) {
      el.folderModalInput.value = '';
      el.folderModalInput.placeholder = '例如：翻唱 / 2026 精选';
    }
  } else {
    const baseName = folderModalState.basePath.split('/').pop() || folderModalState.basePath;
    if (el.folderModalTitle) el.folderModalTitle.textContent = '重命名目录';
    if (el.folderModalContext) el.folderModalContext.textContent = `原路径：songs/${folderModalState.basePath}`;
    if (el.folderModalLabel) el.folderModalLabel.textContent = '新目录名称（或输入含 / 的新相对路径）';
    if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.textContent = '保存重命名';
    if (el.folderModalInput) {
      el.folderModalInput.value = baseName;
      el.folderModalInput.placeholder = baseName;
    }
  }
  syncFolderModalPreview();
  el.folderModal.classList.remove('hidden');
  setTimeout(() => {
    el.folderModalInput?.focus();
    el.folderModalInput?.select();
  }, 20);
}

function closeFolderModal() {
  el.folderModal?.classList.add('hidden');
}

async function handleFolderModalSubmit(e) {
  e.preventDefault();
  const targetRaw = computeFolderModalTargetPath();
  const check = validateFolderInput(targetRaw);
  if (!check.ok) {
    if (el.folderModalError) {
      el.folderModalError.textContent = check.error;
      el.folderModalError.classList.remove('hidden');
    }
    el.folderModalInput?.focus();
    return;
  }
  const targetPath = check.path;
  if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.disabled = true;
  try {
    if (folderModalState.mode === 'create') {
      const res = await fetch('/api/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetPath })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `创建目录失败 (${res.status})`);
      const created = safeFolderPath(data.path || targetPath);
      state.foldersList = normalizeFoldersFromCatalog(data.folders || [...state.foldersList, created], state.songsList);
      expandFolderAncestors(created);
      state.libSelectedFolder = created;
      syncImportFolderSelect();
      renderSongLibraryTree();
      renderSongLibraryList();
      closeFolderModal();
      showBanner(`已创建目录：songs/${created}`, 'info', 2800);
    } else {
      const fromPath = folderModalState.basePath;
      if (targetPath === fromPath) {
        closeFolderModal();
        return;
      }
      const res = await fetch('/api/folders/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromPath, to: targetPath })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `重命名失败 (${res.status})`);
      const nextTo = safeFolderPath(data.to || targetPath);

      const remapPrefix = (p) => {
        const clean = safeFolderPath(p);
        if (clean === fromPath) return nextTo;
        if (clean.startsWith(`${fromPath}/`)) return `${nextTo}${clean.slice(fromPath.length)}`;
        return clean;
      };
      state.currentFolder = remapPrefix(state.currentFolder);
      state.libSelectedFolder = remapPrefix(state.libSelectedFolder);
      const nextExpanded = new Set();
      for (const f of state.expandedFolders) nextExpanded.add(remapPrefix(f));
      state.expandedFolders = nextExpanded;
      expandFolderAncestors(nextTo);

      if (Array.isArray(data.songs) && Array.isArray(data.folders)) {
        applyCatalogPayload(data);
      } else {
        await fetchSongsList();
      }
      if (state.currentSlug && el.jsonPathLabel) {
        el.jsonPathLabel.textContent = formatSongRelPath(state.currentSlug, state.currentFolder);
      }
      syncSongPickerHeader();
      renderSongLibraryTree();
      renderSongLibraryList();
      closeFolderModal();
      showBanner(`已将目录重命名为：songs/${nextTo}`, 'info', 2800);
    }
  } catch (err) {
    if (el.folderModalError) {
      el.folderModalError.textContent = err.message;
      el.folderModalError.classList.remove('hidden');
    }
  } finally {
    if (el.btnFolderModalConfirm) el.btnFolderModalConfirm.disabled = false;
  }
}

function renderAll() {
  if (!state.song) return;
  updateSongMeta();
  updateMidiButton();
  renderMacroSection();
  renderTimeline();
  renderArrangementMatrix();
  renderAutomationPanel();
  renderMixer();
  renderMasterControls();
  if (state.tier === 'pro' && state.proTab === 'master') renderMasterConsoleFaders();
  renderWaveformPanel();
  renderTrackInspector();
  renderPatternEditor();
  renderLyricsPanel();
  if (state.drawerTab === 'chords') renderChordsPanel();
  if (state.keySynthEnabled) renderKeySynthBar();
  updateSoloVocalButton();
  updateRegionUi();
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
    name.title = name.textContent;
    block.title = `${name.textContent} · ${sec.bars} 小节（单击跳播 · 双击循环）`;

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
  requestAnimationFrame(updateTimelineScrollHint);
}

function updateTimelineScrollHint() {
  if (!el.timelineScroll || !el.timelineScrollWrap) return;
  const atEnd = el.timelineScroll.scrollLeft + el.timelineScroll.clientWidth >= el.timelineScroll.scrollWidth - 2;
  el.timelineScrollWrap.classList.toggle('at-end', atEnd);
}

function renderArrangementMatrix() {
  el.timelineBar?.classList.toggle('matrix-open', Boolean(state.matrixOpen));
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
        markDirty({ immediateHistory: true });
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
  requestAnimationFrame(updateTimelineScrollHint);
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
  const hasStems = audioTracks.length > 0;

  if (hasStems) {
    const hdr = document.createElement('div');
    hdr.className = 'mixer-group-label';
    hdr.innerHTML = '<span>人声与音频分轨</span><span style="color:var(--teal)">48kHz</span>';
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
            <span class="channel-name" title="${escapeHtml(at.label || at.id)}">${escapeHtml(at.label || at.id)}</span>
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
        markDirty({ immediateHistory: true });
        renderMixer();
        drawAllStemWaveforms();
        updateSoloVocalButton();
      });
      strip.querySelector('[data-action="solo"]').addEventListener('click', (e) => {
        e.stopPropagation();
        at.solo = !at.solo;
        markDirty({ immediateHistory: true });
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

    // Folded Synth Overlay expander bar on stem songs (default collapsed)
    const activeSynthCount = TRACK_IDS.filter((id) => !state.song.tracks[id]?.muted).length;
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'synth-folder-toggle';
    toggleBtn.innerHTML = `
      <span>${state.synthOverlayExpanded ? '▾' : '▸'} 合成器叠轨 · ${TRACK_IDS.length} 轨</span>
      <span class="synth-folder-meta">${activeSynthCount > 0 ? `${activeSynthCount} 轨开启` : '全部静音'}</span>
    `;
    toggleBtn.addEventListener('click', () => {
      state.synthOverlayExpanded = !state.synthOverlayExpanded;
      renderMixer();
    });
    el.mixerList.appendChild(toggleBtn);

    if (!state.synthOverlayExpanded) {
      return;
    }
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
          <span class="channel-name" title="${escapeHtml(tr.label || id)}">${escapeHtml(tr.label || id)}</span>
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
      markDirty({ immediateHistory: true });
      renderMixer();
      renderArrangementMatrix();
    });

    strip.querySelector('[data-action="solo"]').addEventListener('click', (e) => {
      e.stopPropagation();
      tr.solo = !tr.solo;
      markDirty({ immediateHistory: true });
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
    const val = m[def.key] ?? (def.key === 'drive' ? 0 : 0.5);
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
      captureMacroBase(state.song, false);
      markDirty();
      if (state.tier === 'pro' && state.proTab === 'master') renderMasterConsoleFaders();
    });
    el.masterControls.appendChild(row);
  }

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
    if (state.tier === 'pro' && state.proTab === 'master') renderMasterConsoleFaders();
  });
  el.masterControls.appendChild(swingRow);
}

function renderMasterConsoleFaders() {
  if (!el.masterConsoleFaders || !state.song) return;
  el.masterConsoleFaders.innerHTML = '';
  const m = state.song.master;
  for (const def of MASTER_DEFS) {
    const val = m[def.key] ?? (def.key === 'drive' ? 0 : 0.5);
    const card = buildParamCard(def.label, val, def, 'accent-teal', (nv) => {
      m[def.key] = nv;
      captureMacroBase(state.song, false);
      markDirty();
      renderMasterControls();
    });
    el.masterConsoleFaders.appendChild(card);
  }
  const swCard = buildParamCard(
    '摇摆 Swing',
    state.song.swing ?? 0,
    { min: 0, max: 0.28, step: 0.01, unit: '%' },
    'accent-amber',
    (nv) => {
      state.song.swing = nv;
      markDirty();
      renderMasterControls();
    }
  );
  el.masterConsoleFaders.appendChild(swCard);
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
  syncAutomationToggleUi();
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
    const scope = getAutoLaneScope(lane);
    const audioMatch = findAudioTrack(lane.track);
    const synthMatch = state.song.tracks?.[lane.track];
    let trLabel;
    if (scope === 'master' || lane.track === 'master') {
      trLabel = 'Master';
    } else if (scope === 'audio') {
      trLabel = audioMatch?.label || lane.track;
    } else if (scope === 'synth') {
      trLabel = synthMatch?.label || lane.track;
    } else {
      trLabel = audioMatch?.label || synthMatch?.label || lane.track;
    }
    const pm = getAutoParamMeta(scope, lane.param)?.label || lane.param;
    const scopeTag = (scope === 'audio' && synthMatch) ? ' [分轨]' : (scope === 'synth' && audioMatch) ? ' [合成]' : '';
    const opt = document.createElement('option');
    opt.value = lane.id;
    opt.textContent = `${trLabel}${scopeTag} · ${pm}${lane.enabled === false ? ' (停用)' : ''}`;
    opt.title = opt.textContent;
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
  const unit = getAutoParamMeta(getAutoLaneScope(lane), lane.param)?.unit || '';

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

  svgParts.push(`<line x1="0" y1="${PAD_Y}" x2="${W}" y2="${PAD_Y}" stroke="#1f232b" stroke-width="1" />`);
  svgParts.push(`<line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#1f232b" stroke-dasharray="3 4" stroke-width="1" />`);
  svgParts.push(`<line x1="0" y1="${H - PAD_Y}" x2="${W}" y2="${H - PAD_Y}" stroke="#1f232b" stroke-width="1" />`);

  for (const sec of timeline) {
    if (sec.startBar > 0) {
      const sx = barToX(sec.startBar);
      svgParts.push(`<line x1="${sx}" y1="0" x2="${sx}" y2="${H}" stroke="#262b36" stroke-width="1" />`);
    }
  }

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

  const phX = barToX(state.activeBar + Math.max(0, state.activeStep) / 16);
  svgParts.push(`<line id="auto-playhead" x1="${phX}" y1="0" x2="${phX}" y2="${H}" stroke="#f59e0b" stroke-width="1.5" opacity="${player.playing ? 0.9 : 0.35}" />`);

  svgParts.push(`<text x="6" y="13" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">${formatParamValue(maxV, unit)}</text>`);
  svgParts.push(`<text x="6" y="${H - 4}" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">${formatParamValue(minV, unit)}</text>`);

  pts.forEach((p, idx) => {
    const cx = barToX(p.bar);
    const cy = valToY(p.value);
    svgParts.push(
      `<circle class="auto-point" data-pt-idx="${idx}" cx="${cx}" cy="${cy}" r="5.5" fill="${enabled ? '#2dd4bf' : '#71717a'}" stroke="#111215" stroke-width="1.5" />`
    );
  });

  el.autoSvg.innerHTML = svgParts.join('');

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
        commitHistoryNow();
        syncDirtyBadge();
        updateHistoryButtons();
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
      markDirty({ immediateHistory: true });
      drawAutomationSvg(lane);
    });
  });

  el.autoSvg.onclick = (e) => {
    if (e.target.classList?.contains('auto-point')) return;
    const { x, y } = toSvgCoords(e);
    const newPt = { bar: xToBar(x), value: yToVal(y) };
    lane.points.push(newPt);
    lane.points.sort((a, b) => a.bar - b.bar);
    el.autoReadout.textContent = `已添加控制点: Bar ${newPt.bar.toFixed(2)} · ${formatParamValue(newPt.value, unit)}`;
    markDirty({ immediateHistory: true });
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

function populateAutoAddParamOptions(scope, trId = '', preferredParam = null) {
  if (!el.autoAddParam) return;
  const table = AUTO_PARAM_META_BY_SCOPE[scope] || AUTO_PARAM_META_BY_SCOPE.synth;
  const allowedKeys = getSupportedAutoParams(scope, trId);
  const prevVal = preferredParam || el.autoAddParam.value;
  el.autoAddParam.innerHTML = '';
  for (const key of allowedKeys) {
    const meta = table[key];
    if (!meta) continue;
    const opt = document.createElement('option');
    opt.value = key;
    const rangeText = meta.unit === '%'
      ? `${Math.round(meta.min * 100)}–${Math.round(meta.max * 100)}%`
      : `${meta.min}–${meta.max}${meta.unit ? ` ${meta.unit}` : ''}`;
    opt.textContent = `${meta.label} (${rangeText})`;
    el.autoAddParam.appendChild(opt);
  }
  const fallback = allowedKeys.includes('cutoff') ? 'cutoff' : allowedKeys[0];
  el.autoAddParam.value = allowedKeys.includes(prevVal) ? prevVal : fallback;
}

function openAutoAddModal() {
  if (!state.song || !el.autoAddModal) return;
  el.autoAddTrack.innerHTML = '';
  const audioTracks = getAudioTracks();
  if (audioTracks.length > 0) {
    const grpA = document.createElement('optgroup');
    grpA.label = '音频分轨 (Audio Stems)';
    for (const at of audioTracks) {
      const opt = document.createElement('option');
      opt.value = `audio:${at.id}`;
      opt.textContent = at.label || at.id;
      grpA.appendChild(opt);
    }
    el.autoAddTrack.appendChild(grpA);
  }
  const grpS = document.createElement('optgroup');
  grpS.label = '合成器轨道 (Synth)';
  for (const id of TRACK_IDS) {
    const opt = document.createElement('option');
    opt.value = `synth:${id}`;
    opt.textContent = state.song.tracks?.[id]?.label || id;
    grpS.appendChild(opt);
  }
  el.autoAddTrack.appendChild(grpS);

  const grpM = document.createElement('optgroup');
  grpM.label = '母带总线 (Master)';
  const masterOpt = document.createElement('option');
  masterOpt.value = 'master:master';
  masterOpt.textContent = 'Master 母带总线';
  grpM.appendChild(masterOpt);
  el.autoAddTrack.appendChild(grpM);

  let initialVal = `synth:${state.selectedTrack}`;
  if (findAudioTrack(state.selectedTrack)) initialVal = `audio:${state.selectedTrack}`;
  else if (state.selectedTrack === 'master') initialVal = 'master:master';
  el.autoAddTrack.value = initialVal;

  const { scope, id: trId } = parseAutoTrackValue(el.autoAddTrack.value);
  const defaultParam = scope === 'synth' && (trId === 'kick' || trId === 'drums')
    ? 'reverb'
    : scope === 'master'
      ? 'gain'
      : 'cutoff';
  populateAutoAddParamOptions(scope, trId, defaultParam);
  el.autoAddModal.classList.remove('hidden');
}

function handleAutoAddSubmit(e) {
  e.preventDefault();
  if (!state.song) return;
  if (!Array.isArray(state.song.automation)) state.song.automation = [];
  const { scope, id: trId } = parseAutoTrackValue(el.autoAddTrack.value);
  const param = el.autoAddParam.value;
  if (!getSupportedAutoParams(scope, trId).includes(param)) return;
  const meta = getAutoParamMeta(scope, param);
  if (!meta) return;
  const targetObj = scope === 'audio'
    ? findAudioTrack(trId)
    : scope === 'master'
      ? state.song.master
      : state.song.tracks?.[trId];
  const totalBars = Math.max(4, computeTotalBars(state.song));
  let curVal;
  if (scope === 'audio') {
    const audioDefaults = { cutoff: 20000, resonance: 0.7, reverb: 0, delay: 0, gain: 0.9 };
    curVal = targetObj?.[param] ?? audioDefaults[param] ?? meta.max;
  } else if (scope === 'master') {
    if (param === 'reverb') curVal = targetObj?.reverbReturn ?? 0.5;
    else if (param === 'delay') curVal = targetObj?.delayReturn ?? 0.5;
    else if (param === 'gain') curVal = targetObj?.gain ?? 1.0;
    else curVal = (meta.min + meta.max) * 0.4;
  } else {
    curVal = (param === 'cutoff' || param === 'resonance')
      ? (targetObj?.synth?.[param] ?? targetObj?.[param] ?? (meta.min + meta.max) * 0.4)
      : (targetObj?.[param] ?? 0.5);
  }
  const clamped = Math.max(meta.min, Math.min(meta.max, curVal));
  const newLane = {
    id: `${scope}-${trId}-${param}-${Date.now().toString(36)}`,
    scope,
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
  state.autoOpen = true;
  el.autoAddModal.classList.add('hidden');
  markDirty({ immediateHistory: true });
  renderAutomationPanel();
  const displayLabel = scope === 'master' ? 'Master' : (targetObj?.label || trId);
  showBanner(`已新增自动化轨: ${displayLabel} · ${meta.label}`, 'info');
}

function findSongBySlug(slug) {
  const target = String(slug || '').trim().toLowerCase();
  if (!target) return null;
  return state.songsList.find((item) => String(item?.slug || '').toLowerCase() === target) || null;
}

function saveAsSlugExists(slug) {
  return Boolean(findSongBySlug(slug));
}

function updateSaveAsValidationUi({ resetConfirm = false } = {}) {
  const raw = el.saveAsSlug.value.trim();
  const valid = isValidSongSlug(raw);
  if (el.saveAsPreview) {
    if (!raw) el.saveAsPreview.textContent = state.currentFolder ? `songs/${state.currentFolder}/...json` : 'songs/...json';
    else if (!valid) el.saveAsPreview.textContent = '文件名不合法';
    else el.saveAsPreview.textContent = formatSongRelPath(raw, state.currentFolder);
  }
  const existing = valid ? findSongBySlug(raw) : null;
  const exists = Boolean(existing);
  const existingFolder = existing ? safeFolderPath(existing.folder) : '';
  const inOtherFolder = exists && existingFolder !== safeFolderPath(state.currentFolder);
  const checkLabel = el.saveAsOverwriteCheck?.closest('label.modal-confirm-check');
  if (el.saveAsOverwriteWrap) {
    el.saveAsOverwriteWrap.classList.toggle('hidden', !exists);
  }
  if (el.saveAsOverwriteText && exists) {
    if (inOtherFolder) {
      const folderLabel = existingFolder ? `目录「${existingFolder}」` : '根目录';
      el.saveAsOverwriteText.textContent = `⚠ 同名 ID 已存在于${folderLabel}，请更换 ID 或先移动原曲`;
    } else {
      el.saveAsOverwriteText.textContent = '⚠ 同名歌曲已存在于当前目录，继续将覆盖原文件';
    }
  }
  if (checkLabel) {
    checkLabel.classList.toggle('hidden', inOtherFolder);
  }
  if (el.saveAsOverwriteCheck) {
    el.saveAsOverwriteCheck.disabled = inOtherFolder;
    if (!exists || inOtherFolder || resetConfirm) {
      el.saveAsOverwriteCheck.checked = false;
    }
  }
  if (el.btnSaveAsConfirm) {
    el.btnSaveAsConfirm.disabled = inOtherFolder;
  }
}

function openSaveAsModal() {
  if (!state.song || !el.saveAsModal) return;
  const suggestedSlug = `${state.currentSlug || 'track'}-v2`;
  const baseTitle = String(state.song.title || suggestedSlug).replace(/\s*\([^()]+\)\s*$/, '').trim() || state.song.title;
  el.saveAsSlug.value = suggestedSlug;
  el.saveAsTitle.value = `${baseTitle} (v2)`;
  el.saveAsError.classList.add('hidden');
  updateSaveAsValidationUi({ resetConfirm: true });
  el.saveAsModal.classList.remove('hidden');
  setTimeout(() => {
    el.saveAsSlug.focus();
    el.saveAsSlug.select();
  }, 20);
}

async function handleSaveAsSubmit(e) {
  e.preventDefault();
  if (!state.song) return;
  const rawSlug = el.saveAsSlug.value.trim();
  if (!rawSlug) {
    el.saveAsError.textContent = '请输入文件名（仅限英文字母、数字、- 或 _，1–64 字符）';
    el.saveAsError.classList.remove('hidden');
    el.saveAsSlug.focus();
    return;
  }
  if (!isValidSongSlug(rawSlug)) {
    el.saveAsError.textContent = '文件名不合法：须以英文字母、数字或下划线开头，仅允许英文字母、数字、-、_，禁止中文、空格、斜杠或 ..';
    el.saveAsError.classList.remove('hidden');
    el.saveAsSlug.focus();
    return;
  }
  const existingSlugItem = findSongBySlug(rawSlug);
  if (existingSlugItem) {
    const existingFolder = safeFolderPath(existingSlugItem.folder);
    const inOtherFolder = existingFolder !== safeFolderPath(state.currentFolder);
    const folderLabel = existingFolder ? `目录「${existingFolder}」` : '根目录';
    if (inOtherFolder) {
      updateSaveAsValidationUi({ resetConfirm: true });
      el.saveAsError.textContent = `同名 ID 已存在于${folderLabel}，请更换 ID 或先移动原曲`;
      el.saveAsError.classList.remove('hidden');
      el.saveAsSlug.focus();
      return;
    }
    if (!el.saveAsOverwriteCheck?.checked) {
      el.saveAsOverwriteWrap?.classList.remove('hidden');
      el.saveAsError.textContent = '同名歌曲已存在，请先勾选「我已知晓，确认覆盖原文件」再继续保存';
      el.saveAsError.classList.remove('hidden');
      el.saveAsOverwriteCheck?.focus();
      return;
    }
  }
  el.saveAsError.classList.add('hidden');
  const customTitle = el.saveAsTitle.value.trim() || null;
  const clonedSong = prepareSaveAsClone(state.song, rawSlug, customTitle);
  let saveErrorMsg = '';
  const ok = await saveSong(rawSlug, clonedSong, state.currentFolder, {
    onError: (msg) => { saveErrorMsg = msg; }
  });
  if (ok) {
    el.saveAsModal.classList.add('hidden');
  } else {
    el.saveAsError.textContent = saveErrorMsg || '保存失败，请查看顶部错误提示';
    el.saveAsError.classList.remove('hidden');
  }
}

// ── Track Inspector (Dynamic Tab Label: Audio Stem vs Synth) ───────────────

function renderTrackInspector() {
  const id = state.selectedTrack;
  const audioTr = findAudioTrack(id);

  // Dynamic first tab label matching track type
  if (el.inspTabFirst) {
    el.inspTabFirst.textContent = audioTr ? '音频处理与发送' : '合成器与发送';
  }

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
      const curVal = audioTr[def.key] ?? (def.key === 'cutoff' ? 20000 : def.key === 'resonance' ? 0.7 : 0);
      const card = buildParamCard(def.label, curVal, def, 'accent-teal', (newVal) => {
        audioTr[def.key] = newVal;
        captureMacroBase(state.song, false);
        markDirty();
      });
      el.synthGrid.appendChild(card);
    }

    for (const def of SEND_DEFS) {
      const curVal = audioTr[def.key] ?? 0;
      const card = buildParamCard(def.label, curVal, def, 'accent-amber', (newVal) => {
        audioTr[def.key] = newVal;
        captureMacroBase(state.song, false);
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
      captureMacroBase(state.song, false);
      markDirty();
    });
    el.synthGrid.appendChild(card);
  }

  for (const def of SEND_DEFS) {
    if (def.melodicOnly && (id === 'kick' || id === 'drums')) continue;
    const curVal = tr[def.key] ?? 0;
    const card = buildParamCard(def.label, curVal, def, 'accent-amber', (newVal) => {
      tr[def.key] = newVal;
      captureMacroBase(state.song, false);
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
      const freq = 20 * Math.pow(1000, norm);
      let db = 0;
      if (freq < lc * 1.4) {
        const ratio = freq / Math.max(20, lc);
        db += -24 * Math.max(0, Math.log2(1 / Math.max(0.05, ratio)));
      }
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
      <text x="4" y="104" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">20</text>
      <text x="86" y="104" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">200</text>
      <text x="168" y="104" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">1.2k</text>
      <text x="256" y="104" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">20k</text>
      <polygon points="0,${midY} ${line} ${W},${midY}" fill="rgba(45, 212, 191, 0.14)" />
      <polyline points="${line}" fill="none" stroke="#2dd4bf" stroke-width="2" />
    `;
  };

  for (const def of eqDefs) {
    const val = eq[def.key] ?? 0;
    const card = buildParamCard(def.label, val, def, 'accent-teal', (nv) => {
      eq[def.key] = nv;
      captureMacroBase(state.song, false);
      markDirty();
      drawEqSvg();
    });
    ctrlGrid.appendChild(card);
  }

  vizCard.querySelector('#btn-eq-reset').addEventListener('click', () => {
    tr.eq = { lowCut: id === 'kick' || id === 'bass' ? 24 : 120, low: 0, mid: 0, high: 0 };
    captureMacroBase(state.song, false);
    markDirty({ immediateHistory: true });
    renderTrackInspector();
  });

  split.append(vizCard, ctrlGrid);
  el.synthGrid.appendChild(split);
  drawEqSvg();
}

function renderTrackSidechainInspector(id, tr) {
  // Only block synth Kick / Drums trigger sources; allow audio stem "Drums & Perc"
  if (!findAudioTrack(id) && (id === 'kick' || id === 'drums')) {
    const note = document.createElement('div');
    note.className = 'tag-muted';
    note.style.gridColumn = '1 / -1';
    note.textContent = '合成器 Kick 是侧链触发源（合成器 Drums 不受侧链抽吸）。请选中 Rolling Bass / Melodic Arp / Dark Pad / Cyber Lead 或任意音频分轨调节侧链包络曲线。';
    el.synthGrid.appendChild(note);
    return;
  }

  const split = document.createElement('div');
  split.className = 'dsp-split';

  const vizCard = document.createElement('div');
  vizCard.className = 'dsp-viz-card';
  vizCard.innerHTML = `
    <div class="dsp-viz-head">
      <span class="mono-muted">1-Beat 侧链抽吸包络</span>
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
    const botY = 90;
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
      <text x="4" y="106" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">Beat 0</text>
      <text x="136" y="106" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">1/8</text>
      <text x="252" y="106" fill="#64748b" font-size="11" font-family="ui-monospace,monospace">Beat 1</text>
    `;
  };

  const presetRow = document.createElement('div');
  presetRow.className = 'curve-preset-row';
  for (const pr of SIDECHAIN_PRESETS) {
    const b = document.createElement('button');
    b.className = `btn btn-xs btn-ghost${(tr.sidechainCurve || 'tight') === pr.id ? ' active' : ''}`;
    b.textContent = pr.label;
    b.addEventListener('click', () => {
      tr.sidechainCurve = pr.id;
      captureMacroBase(state.song, false);
      markDirty({ immediateHistory: true });
      renderTrackInspector();
    });
    presetRow.appendChild(b);
  }
  ctrlGrid.appendChild(presetRow);

  const depthCard = buildParamCard(
    '侧链深度 Depth',
    tr.sidechain ?? 0,
    { min: 0, max: 1, step: 0.02, unit: '%' },
    'accent-amber',
    (nv) => {
      tr.sidechain = nv;
      captureMacroBase(state.song, false);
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

// ── Pattern Sequencer & Piano Roll ─────────────────────────────────────────

function renderPatternEditor() {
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
    el.patternEditor.innerHTML = '<div class="lrc-empty">当前选中音频分轨（Audio Stem）— 请在上方波形区单击跳播或拖动创建选区循环，或展开左侧「合成器叠轨」编辑 MIDI 音序。</div>';
    return;
  }
  const patNames = Object.keys(tr.patterns || {});
  if (!tr.patterns[state.selectedPattern]) state.selectedPattern = patNames[0];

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

  if (id === 'kick') renderKickPattern(pat);
  else if (id === 'drums') renderDrumsPattern(pat);
  else if (id === 'pad') renderPadPattern(pat);
  else renderMelodicPattern(id, pat);
}

function renderAllTracksSequencer() {
  const secIdx = state.activeSectionIndex;
  const sec = state.song.arrangement[secIdx] || state.song.arrangement[0];
  el.patternSubbar.innerHTML = '';
  el.patternEditor.innerHTML = '';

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
    btn.title = isSub ? `${tr.label || trackId} · ${title}` : (tr.label || title);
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
        markDirty({ immediateHistory: true });
        renderArrangementMatrix();
        updateMixerPatternBadges();
        renderPatternEditor();
      });
      wrap.appendChild(sel);
    }

    return { wrap, assignedPat, displayPat };
  };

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
        markDirty({ immediateHistory: true });
        renderPatternEditor();
      });
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }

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
          markDirty({ immediateHistory: true });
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
        markDirty({ immediateHistory: true });
        renderPatternEditor();
      });
      row.appendChild(cell);
    }
    grid.appendChild(row);
  }

  {
    const { wrap, assignedPat, displayPat } = makeLaneMeta('pad', 'Dark Pad');
    const chords = state.song.tracks.pad.patterns[displayPat] || [];
    const row = document.createElement('div');
    row.className = `all-lane-row${assignedPat ? '' : ' inactive-in-sec'}`;
    row.style.setProperty('--lane-color', TRACK_COLORS.pad);
    row.appendChild(wrap);

    const strip = document.createElement('div');
    strip.className = 'all-pad-strip';
    chords.forEach((ch) => {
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
  el.patternSubbar.innerHTML = '<span class="tag-muted">点击步进切换：关闭 / 标准 / 重音</span>';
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
      markDirty({ immediateHistory: true });
      renderPatternEditor();
    });
    row.appendChild(pad);
  }
  grid.appendChild(row);
  el.patternEditor.appendChild(grid);
}

function renderDrumsPattern(pat) {
  el.patternSubbar.innerHTML = '<span class="tag-muted">点击切换击打 · 4 轨 909 鼓机</span>';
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
        if (e.shiftKey) arr[s] = v >= 0.85 ? 0.45 : 0.92;
        else arr[s] = v > 0 ? 0 : 0.78;
        markDirty({ immediateHistory: true });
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

  const ghostBtn = document.createElement('button');
  ghostBtn.type = 'button';
  ghostBtn.id = 'btn-toggle-ghost';
  ghostBtn.className = `btn btn-xs btn-ghost${state.ghostNotes ? ' active' : ''}`;
  ghostBtn.textContent = state.ghostNotes ? '鬼影音符: 开' : '鬼影音符: 关';
  ghostBtn.title = '柔和标示当前段落 Pad 和弦组成音行';
  ghostBtn.addEventListener('click', () => {
    state.ghostNotes = !state.ghostNotes;
    renderPatternEditor();
  });

  leftTools.append(lockLbl, rootSel, scaleSel, foldBtn, ghostBtn);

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
      markDirty({ immediateHistory: true });
      renderPatternEditor();
    });
    rightTools.appendChild(tb);
  }

  toolbar.append(leftTools, rightTools);
  wrap.appendChild(toolbar);

  const defaultRanges = {
    bass: [24, 48],
    arp: [48, 72],
    lead: [60, 84]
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

  const ghostPcs = state.ghostNotes ? getCurrentPadGhostPitchClasses() : new Set();

  if (state.ghostNotes && ghostPcs.size === 0) {
    const noPadTag = document.createElement('span');
    noPadTag.className = 'tag-muted';
    noPadTag.textContent = '（当前段落无 Pad 和弦）';
    rightTools.appendChild(noPadTag);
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
    const isGhost = ghostPcs.has(midi % 12);

    const row = document.createElement('div');
    row.className = `pr-row${!inSc ? ' out-of-scale' : ''}${isRoot ? ' root-row' : ''}${isGhost ? ' ghost-row' : ''}`;

    const keyBtn = document.createElement('button');
    keyBtn.className = `pr-key${blackPcs.has(midi % 12) ? ' black-key' : ''}${inSc ? ' in-scale' : ''}${isRoot ? ' root-key' : ''}${isGhost ? ' ghost-key' : ''}`;
    const marker = isRoot ? '◆' : isGhost ? '<span class="pr-ghost-dot">·</span>' : '';
    keyBtn.innerHTML = `<span>${marker}</span><span>${noteName}</span>`;
    keyBtn.title = `点击试听 ${noteName}${isGhost ? '（当前 Pad 和弦组成音）' : ''}`;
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
          markDirty({ immediateHistory: true });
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
          markDirty({ immediateHistory: true });
          renderPatternEditor();
        });
      }

      row.appendChild(cell);
    }

    grid.appendChild(row);
  }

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
          commitHistoryNow();
          syncDirtyBadge();
          updateHistoryButtons();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    col.appendChild(bar);
    velLane.appendChild(col);
  }
  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'pr-scroll-wrap';
  const scrollInner = document.createElement('div');
  scrollInner.className = 'pr-scroll-inner';
  scrollInner.append(grid, velLane);
  scrollWrap.appendChild(scrollInner);
  wrap.appendChild(scrollWrap);

  const updateScrollHint = () => {
    const atEnd = scrollInner.scrollLeft + scrollInner.clientWidth >= scrollInner.scrollWidth - 2;
    scrollWrap.classList.toggle('at-end', atEnd);
  };
  scrollInner.addEventListener('scroll', updateScrollHint, { passive: true });
  requestAnimationFrame(updateScrollHint);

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
  if (typeof cur === 'string') pat[idx] = { note: nextNote, vel: 0.85, len: 0.85 };
  else cur.note = nextNote;
  markDirty({ immediateHistory: true });
  renderPatternEditor();
}

function renderPadPattern(chords) {
  el.patternSubbar.innerHTML = '<span class="tag-muted">逗号分隔和弦音名，回车生效（如 F2, C3, G3, Ab3）</span>';
  const list = document.createElement('div');
  list.className = 'pad-list';

  chords.forEach((ev) => {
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
      markDirty({ immediateHistory: true });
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

// ── Multi-Track Audio Stem Waveforms with Click-to-Seek & Drag Region Loop ──

function renderWaveformPanel() {
  const audioTracks = getAudioTracks();
  el.waveformPanel.classList.toggle('hidden', audioTracks.length === 0);
  if (audioTracks.length === 0) return;

  el.waveformLanes.style.setProperty('--wave-zoom', String(state.waveformZoom || 1));
  el.waveformLanes.innerHTML = '';
  for (const at of audioTracks) {
    const lane = document.createElement('div');
    lane.className = `wave-lane${state.selectedTrack === at.id ? ' selected' : ''}${isAudioTrackAudible(at) ? '' : ' muted'}`;
    const peaks = getCachedStemPeaks(at.src);
    const isQuietStem = typeof peaks?.peakDb === 'number' && Number.isFinite(peaks.peakDb) && peaks.peakDb < -12;
    lane.innerHTML = `
      <div class="wave-lane-meta">
        <div class="wave-lane-title-row">
          <span class="wave-lane-name" style="color:${at.color || '#2dd4bf'}" title="${escapeHtml(at.label || at.id)}">${escapeHtml(at.label || at.id)}</span>
          <span class="stem-peak-badge${isQuietStem ? '' : ' hidden'}" data-peak-badge="${at.id}"${isQuietStem ? ` title="分轨原始峰值 ${peaks.peakDb.toFixed(1)} dBFS，波形已适度放大便于查看"` : ''}>${isQuietStem ? `轻轨 ${Math.round(peaks.peakDb)}dB` : ''}</span>
        </div>
        <span class="mono-muted">${Math.round((at.gain ?? 0.9) * 100)}% · Rev ${Math.round((at.reverb ?? 0) * 100)}%</span>
      </div>
      <div class="wave-canvas-wrap">
        <canvas class="wave-canvas" data-stem-canvas="${at.id}"></canvas>
      </div>
    `;
    lane.querySelector('.wave-lane-meta').addEventListener('click', () => selectTrack(at.id));

    const canvas = lane.querySelector('canvas');
    const clientXToSec = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const dur = Math.max(1, computeSongDurationSec(state.song));
      return ratio * dur;
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      canvas.setPointerCapture(e.pointerId);
      const startClientX = e.clientX;
      const startSec = clientXToSec(e.clientX);
      let dragged = false;

      const onMove = (me) => {
        if (Math.abs(me.clientX - startClientX) > 6) {
          dragged = true;
          const curSec = clientXToSec(me.clientX);
          regionDragDraft = {
            startSec: Math.min(startSec, curSec),
            endSec: Math.max(startSec, curSec)
          };
          updateRegionUi();
          drawAllStemWaveforms();
        }
      };

      const onUp = (ue) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (dragged && regionDragDraft) {
          const applied = setRegionLoop(regionDragDraft.startSec, regionDragDraft.endSec);
          regionDragDraft = null;
          updateRegionUi();
          if (applied) {
            player.seekToSec(applied.startSec);
            if (!player.playing) player.start();
            showBanner(`已设置选区循环: ${formatClock(applied.startSec)} – ${formatClock(applied.endSec)}`, 'info', 2600);
          }
          drawAllStemWaveforms();
        } else {
          regionDragDraft = null;
          const targetSec = clientXToSec(ue.clientX);
          selectTrack(at.id);
          player.seekToSec(targetSec);
          if (!player.playing) player.start();
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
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
  const activeRegion = regionDragDraft || state.regionLoop;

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

    // Amber Region Loop overlay
    if (activeRegion && activeRegion.endSec > activeRegion.startSec) {
      const rx1 = Math.max(0, Math.min(1, activeRegion.startSec / dur)) * w;
      const rx2 = Math.max(0, Math.min(1, activeRegion.endSec / dur)) * w;
      ctx2d.fillStyle = 'rgba(245, 158, 11, 0.16)';
      ctx2d.fillRect(rx1, 0, Math.max(2 * dpr, rx2 - rx1), h);
      ctx2d.fillStyle = '#f59e0b';
      ctx2d.fillRect(rx1, 0, 2 * dpr, h);
      ctx2d.fillRect(rx2 - 2 * dpr, 0, 2 * dpr, h);
    }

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
    const badgeEl = el.waveformLanes.querySelector(`.stem-peak-badge[data-peak-badge="${at.id}"]`);
    if (badgeEl) {
      const isQuietStem = typeof peaks?.peakDb === 'number' && Number.isFinite(peaks.peakDb) && peaks.peakDb < -12;
      const nextText = isQuietStem ? `轻轨 ${Math.round(peaks.peakDb)}dB` : '';
      if (badgeEl.textContent !== nextText) {
        badgeEl.textContent = nextText;
        badgeEl.classList.toggle('hidden', !isQuietStem);
        if (isQuietStem) {
          badgeEl.title = `分轨原始峰值 ${peaks.peakDb.toFixed(1)} dBFS，波形已适度放大便于查看`;
        } else {
          badgeEl.removeAttribute('title');
        }
      }
    }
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
    ctx2d.fillStyle = '#f8fafc';
    ctx2d.fillRect(px - dpr, 0, dpr * 2, h);
  }
}

function updateWaveformPlayheads() {
  if (getAudioTracks().length > 0) drawAllStemWaveforms();
}

// ── Chord Progression Assistant Drawer, Ghost Notes, Key Synth & Web MIDI ──

function getCurrentPadGhostPitchClasses() {
  const pcs = new Set();
  if (!state.song) return pcs;
  const sec = state.song.arrangement?.[state.activeSectionIndex] || state.song.arrangement?.[0];
  const patName = sec?.tracks?.pad;
  if (!patName) return pcs; // Section has no active Pad: never fake ghost notes from an inactive pattern
  const chords = state.song.tracks?.pad?.patterns?.[patName];
  if (!Array.isArray(chords) || chords.length === 0) return pcs;
  // Highlight only the active bar's chord tones (3–4 pitch classes), not the union of all 4 bars
  const cycleBars = Math.max(
    1,
    ...chords.map((c) => Math.ceil((c?.bar || 0) + (c?.lenBars || 1)))
  );
  const targetBar = (state.patternBarPage || 0) % cycleBars;
  const matching = chords.filter((ch) => {
    const start = Number(ch?.bar) || 0;
    const end = start + (Number(ch?.lenBars) || 1);
    return targetBar >= start && targetBar < end;
  });
  const activeChords = matching.length > 0 ? matching : [chords[0]];
  for (const ch of activeChords) {
    for (const n of ch?.notes || []) {
      const m = noteToMidi(n);
      if (m !== null) pcs.add(m % 12);
    }
  }
  return pcs;
}

function getActiveSynthPreviewTrack() {
  if (state.selectedTrack === 'bass' || state.selectedTrack === 'arp' || state.selectedTrack === 'lead') {
    return state.selectedTrack;
  }
  return 'lead';
}

function auditionChord(notes, cardEl = null) {
  if (!Array.isArray(notes) || notes.length === 0) return;
  if (cardEl) {
    cardEl.classList.add('playing');
    setTimeout(() => cardEl.classList.remove('playing'), 280);
  }
  notes.forEach((note, idx) => {
    setTimeout(() => {
      player.previewNote('pad', note, 0.72);
    }, idx * 22);
  });
}

function renderChordsPanel() {
  if (!el.chordsBody || !state.song) return;
  const keyStr = state.song.key || 'F minor';
  if (el.chordsKeyPill) el.chordsKeyPill.textContent = keyStr;

  const chords = buildProgressionChords(keyStr, state.activeChordProg);
  el.chordsBody.innerHTML = '';

  const progSection = document.createElement('div');
  const progLabel = document.createElement('div');
  progLabel.className = 'chord-section-label';
  progLabel.textContent = '选择经典和弦进行（4 套）';
  progSection.appendChild(progLabel);

  const progGrid = document.createElement('div');
  progGrid.className = 'chord-prog-grid';
  for (const prog of CHORD_PROGRESSIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chord-prog-btn${prog.id === state.activeChordProg ? ' active' : ''}`;
    btn.dataset.progId = prog.id;
    btn.innerHTML = `
      <span class="chord-prog-name">${escapeHtml(prog.label)}</span>
      <span class="chord-prog-num">${escapeHtml(prog.numerals)}</span>
      <span class="chord-prog-mood">${escapeHtml(prog.mood)}</span>
    `;
    btn.addEventListener('click', () => {
      state.activeChordProg = prog.id;
      renderChordsPanel();
    });
    progGrid.appendChild(btn);
  }
  progSection.appendChild(progGrid);
  el.chordsBody.appendChild(progSection);

  const cardSection = document.createElement('div');
  const cardLabel = document.createElement('div');
  cardLabel.className = 'chord-section-label';
  cardLabel.textContent = '点击和弦卡片真声试听（Pad 音色）';
  cardSection.appendChild(cardLabel);

  const cardGrid = document.createElement('div');
  cardGrid.className = 'chord-card-grid';
  for (const ch of chords) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'chord-card';
    card.innerHTML = `
      <div class="chord-card-top">
        <span class="chord-symbol">${escapeHtml(ch.symbol)}</span>
        <span class="chord-bar">Bar ${ch.bar + 1}</span>
      </div>
      <div class="chord-notes">${escapeHtml((ch.notes || []).join(' · '))}</div>
    `;
    card.addEventListener('click', () => auditionChord(ch.notes, card));
    cardGrid.appendChild(card);
  }
  cardSection.appendChild(cardGrid);
  el.chordsBody.appendChild(cardSection);

  const hasStems = getAudioTracks().length > 0;
  if (hasStems) {
    const stemNotice = document.createElement('div');
    stemNotice.className = 'chord-stem-notice';
    stemNotice.textContent = songHasMidiNotes(state.song)
      ? '本曲包含音频分轨，点击写入将更新额外叠加的合成器轨（pad / bass / arp）'
      : '本曲为纯音频分轨，点击写入将额外叠加合成器轨（pad / bass / arp）';
    el.chordsBody.appendChild(stemNotice);
  }

  const applyBtn = document.createElement('button');
  applyBtn.type = 'button';
  applyBtn.id = 'btn-apply-chords';
  applyBtn.className = 'btn btn-primary chord-apply-btn';
  applyBtn.textContent = '一键写入音序与和弦';
  applyBtn.addEventListener('click', () => {
    const res = applyChordProgressionToSong(state.song, state.activeChordProg, {
      sectionIndex: state.activeSectionIndex
    });
    if (!res?.changed) return;
    if (res.unmutedSynth) {
      state.synthOverlayExpanded = true;
    }
    state.beginnerPatternExpanded = true;
    markDirty({ immediateHistory: true });
    syncLayoutUi();
    renderMixer();
    renderArrangementMatrix();
    renderTrackInspector();
    renderPatternEditor();
    const prog = CHORD_PROGRESSIONS.find((p) => p.id === state.activeChordProg);
    const msg = res.unmutedSynth
      ? `已将「${prog?.label || state.activeChordProg}」写入样式 ${res.patternName}，并自动开启与展开合成器叠轨（pad / bass / arp）`
      : `已将「${prog?.label || state.activeChordProg}」写入样式 ${res.patternName}（pad / bass / arp）`;
    showBanner(msg, 'info', 4200);
  });
  el.chordsBody.appendChild(applyBtn);

  const hint = document.createElement('div');
  hint.className = 'mono-muted chord-note-hint';
  hint.textContent = '提示：写入会同步更新当前段落的 Pad 和弦、Rolling Bass 与 Melodic Arp 样式，并可随时 ⌘Z 撤销。';
  el.chordsBody.appendChild(hint);
}

function renderKeySynthBar() {
  if (!el.keySynthBar) return;
  const mapping = getScaleKeyboardMap(state.scaleRootPc, state.scaleName);
  const previewTrack = getActiveSynthPreviewTrack();
  el.keySynthBar.innerHTML = '';

  const keysWrap = document.createElement('div');
  keysWrap.className = 'keysynth-keys';

  for (const item of mapping) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'keysynth-key';
    btn.dataset.synthKey = item.key;
    btn.innerHTML = `<span class="keysynth-k">${item.key.toUpperCase()}</span><span class="keysynth-n">${escapeHtml(item.note)}</span>`;
    btn.title = `按 ${item.key.toUpperCase()} 键试听 ${item.note} (${previewTrack})`;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      triggerKeySynthNote(item);
    });
    keysWrap.appendChild(btn);
  }

  const actions = document.createElement('div');
  actions.className = 'keysynth-actions';

  const trackHint = document.createElement('span');
  trackHint.className = 'mono-muted';
  trackHint.textContent = `音色: ${previewTrack.toUpperCase()}`;

  const flushBtn = document.createElement('button');
  flushBtn.type = 'button';
  flushBtn.id = 'btn-flashback-write';
  flushBtn.className = `btn btn-xs ${state.captureEvents.length > 0 ? 'btn-primary' : 'btn-ghost'}`;
  flushBtn.textContent = `回溯写入 (${state.captureEvents.length})`;
  flushBtn.disabled = state.captureEvents.length === 0;
  flushBtn.title = '将最近 16 拍内弹奏的音符量化写入当前 Pattern';
  flushBtn.addEventListener('click', handleFlashbackWrite);

  actions.append(trackHint, flushBtn);
  el.keySynthBar.append(keysWrap, actions);
}

function triggerKeySynthNote(item, vel = 0.85) {
  if (!item?.note) return;
  const targetTrack = getActiveSynthPreviewTrack();
  player.previewNote(targetTrack, item.note, vel);
  recordCaptureEvent(item.note, performance.now(), state.song?.bpm || 126);

  if (el.keySynthBar) {
    const keyBtn = el.keySynthBar.querySelector(`[data-synth-key="${item.key}"]`);
    if (keyBtn) {
      keyBtn.classList.add('active');
      setTimeout(() => keyBtn.classList.remove('active'), 160);
    }
    const flushBtn = el.keySynthBar.querySelector('#btn-flashback-write');
    if (flushBtn) {
      flushBtn.textContent = `回溯写入 (${state.captureEvents.length})`;
      flushBtn.disabled = state.captureEvents.length === 0;
      flushBtn.className = `btn btn-xs ${state.captureEvents.length > 0 ? 'btn-primary' : 'btn-ghost'}`;
    }
  }
}

function handleFlashbackWrite() {
  if (!state.song || state.captureEvents.length === 0) return;
  const targetTrack = getActiveSynthPreviewTrack();
  const tr = state.song.tracks?.[targetTrack];
  if (!tr) return;
  if (!tr.patterns) tr.patterns = {};

  const sec = state.song.arrangement?.[state.activeSectionIndex] || state.song.arrangement?.[0];
  const patName = (state.selectedTrack === targetTrack && tr.patterns[state.selectedPattern])
    ? state.selectedPattern
    : (sec?.tracks?.[targetTrack] && tr.patterns[sec.tracks[targetTrack]]
      ? sec.tracks[targetTrack]
      : (Object.keys(tr.patterns)[0] || 'A'));

  const existing = tr.patterns[patName];
  const targetLen = Array.isArray(existing) && existing.length === 32 ? 32 : 16;
  const quantized = quantizeCaptureToPattern(state.captureEvents, state.song.bpm || 126, targetLen);
  const noteCount = state.captureEvents.length;

  tr.patterns[patName] = quantized;
  if (sec) {
    if (!sec.tracks) sec.tracks = {};
    sec.tracks[targetTrack] = patName;
  }
  let autoUnmuted = false;
  if (getAudioTracks().length > 0 && tr.muted) {
    tr.muted = false;
    state.synthOverlayExpanded = true;
    autoUnmuted = true;
  }

  state.selectedTrack = targetTrack;
  state.selectedPattern = patName;
  clearCaptureEvents();
  markDirty({ immediateHistory: true });
  renderMixer();
  renderArrangementMatrix();
  renderTrackInspector();
  renderPatternEditor();
  renderKeySynthBar();
  showBanner(
    `已将 ${noteCount} 个灵感音符量化写入 ${tr.label || targetTrack} · 样式 ${patName}${autoUnmuted ? '（已自动展开叠轨）' : ''}`,
    'info',
    3500
  );
}

async function handleConnectWebMidi() {
  const statusText = (msg, isWarn = false) => {
    if (el.webMidiStatus) {
      el.webMidiStatus.textContent = msg;
      el.webMidiStatus.style.color = isWarn ? '#fcd34d' : '#2dd4bf';
    }
  };
  if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
    const msg = '未检测到外接 MIDI 设备，可点 🎹 键琴用电脑键盘弹奏';
    statusText(msg, true);
    showBanner(msg, 'warn', 4500);
    return;
  }
  try {
    webMidiAccess = await navigator.requestMIDIAccess();
    const inputs = Array.from(webMidiAccess.inputs.values());
    if (inputs.length === 0) {
      state.midiConnected = false;
      const msg = '未检测到外接 MIDI 设备，可点 🎹 键琴用电脑键盘弹奏';
      statusText(msg, true);
      showBanner(msg, 'warn', 4500);
      return;
    }
    const attachInput = (input) => {
      input.onmidimessage = (evt) => {
        const [status, noteNum, velocity] = evt.data || [];
        if ((status & 0xf0) === 0x90 && velocity > 0) {
          const noteName = midiToNote(noteNum);
          const vel = Math.max(0.25, Math.min(1, velocity / 127));
          player.previewNote(getActiveSynthPreviewTrack(), noteName, vel);
          recordCaptureEvent(noteName, performance.now(), state.song?.bpm || 126);
          if (state.keySynthEnabled) renderKeySynthBar();
        }
      };
    };
    inputs.forEach(attachInput);
    webMidiAccess.onstatechange = (e) => {
      if (e.port?.type === 'input' && e.port.state === 'connected') attachInput(e.port);
    };
    state.midiConnected = true;
    const msg = `已连接 MIDI 输入: ${inputs[0].name || `${inputs.length} 台设备`}`;
    statusText(msg, false);
    if (el.btnWebMidi) {
      el.btnWebMidi.textContent = `MIDI 已连接 (${inputs.length})`;
      el.btnWebMidi.classList.add('active');
    }
    showBanner(msg, 'info', 3500);
  } catch {
    const msg = '未检测到外接 MIDI 设备，可点 🎹 键琴用电脑键盘弹奏';
    statusText(msg, true);
    showBanner(msg, 'warn', 4500);
  }
}

// ── Real-Time Lyrics Panel (CJK-Aware Karaoke Rendering) ───────────────────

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
        点击顶部 <strong>文件 → 导入歌词</strong>（窄屏在 <strong>更多</strong>）或下方按钮即可粘贴/导入 <code>.lrc</code> / <code>.srt</code>。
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

function tokenizeUntimedLine(text) {
  if (!text) return [];
  if (CJK_CHAR_RE.test(text)) {
    const out = [];
    let asciiBuf = '';
    for (const ch of text) {
      if (CJK_CHAR_RE.test(ch)) {
        if (asciiBuf.trim()) out.push(asciiBuf.trim());
        asciiBuf = '';
        out.push(ch);
      } else if (/\s/.test(ch)) {
        if (asciiBuf.trim()) out.push(asciiBuf.trim());
        asciiBuf = '';
      } else {
        asciiBuf += ch;
      }
    }
    if (asciiBuf.trim()) out.push(asciiBuf.trim());
    return out;
  }
  return text.split(/\s+/).filter(Boolean);
}

function buildKaraokeLineHtml(line, sec, offsetSec) {
  const t = sec - offsetSec;
  if (Array.isArray(line.words) && line.words.length > 0) {
    const spans = line.words.map((w, idx) => {
      const nextT = idx < line.words.length - 1 ? line.words[idx + 1].time : line.end;
      const cls = t >= nextT ? 'sung' : t >= w.time ? 'now' : 'next';
      return { raw: w.word, html: `<span class="lrc-word ${cls}">${escapeHtml(w.word)}</span>` };
    });
    let out = spans[0].html;
    for (let i = 1; i < spans.length; i++) {
      out += (isCjkEdge(spans[i - 1].raw, spans[i].raw) ? '' : ' ') + spans[i].html;
    }
    return out;
  }

  const span = Math.max(0.4, (line.end || line.time + 4.5) - line.time);
  const ratio = Math.max(0, Math.min(1, (t - line.time) / span));
  const tokens = tokenizeUntimedLine(line.text || '');
  if (tokens.length === 0) return '';
  const act = Math.min(tokens.length - 1, Math.floor(ratio * tokens.length));
  const spans = tokens.map((tok, idx) => {
    const cls = idx < act ? 'sung' : idx === act ? 'now' : 'next';
    return { raw: tok, html: `<span class="lrc-word ${cls}">${escapeHtml(tok)}</span>` };
  });
  let out = spans[0].html;
  for (let i = 1; i < spans.length; i++) {
    out += (isCjkEdge(spans[i - 1].raw, spans[i].raw) ? '' : ' ') + spans[i].html;
  }
  return out;
}

function updateLiveLyricsHighlight(sec) {
  if (state.drawerTab !== 'lyrics' || state.lyricLines.length === 0) return;
  const off = Number(state.song?.lyrics?.offsetSec) || 0;
  const idx = getActiveLyricIndex(state.lyricLines, sec, off);

  if (idx !== state.activeLyricIdx) {
    if (state.activeLyricIdx >= 0) {
      const prevRow = el.lyricsList.querySelector(`.lrc-row[data-lrc-idx="${state.activeLyricIdx}"]`);
      if (prevRow) {
        prevRow.classList.remove('active');
        const pt = prevRow.querySelector('[data-lrc-text]');
        if (pt && state.lyricLines[state.activeLyricIdx]) {
          const ln = state.lyricLines[state.activeLyricIdx];
          pt.textContent = Array.isArray(ln.words) && ln.words.length > 0
            ? joinLyricTokens(ln.words.map((w) => w.word))
            : ln.text;
        }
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
  markDirty({ immediateHistory: true });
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
    const res = await fetch(`/api/lyrics/${encodeURIComponent(slug)}${buildFolderQuery(state.currentFolder)}`, {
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
    forceDrawerTab('lyrics');
    syncLayoutUi();
    markDirty({ immediateHistory: true });
    renderLyricsPanel();
    el.lrcModal.classList.add('hidden');
    showBanner(`已导入并保存 ${parsed.lines.length} 句同步歌词 -> ${data.src}`, 'info');
  } catch (err) {
    showBanner(`歌词保存失败: ${err.message}`, 'error', 5000);
  }
}

// ── Compile WAV/FLAC & Export MIDI ─────────────────────────────────────────

async function handleCompileWav() {
  if (!state.song) return;
  const check = validateSong(state.song);
  if (!check.valid) {
    showBanner(`无法编译 — 配置校验失败: ${check.errors[0]}`, 'error', 0);
    return;
  }

  const quality = el.qualitySelect?.value || 'standard';
  const bitDepth = quality === 'standard' ? 16 : 24;

  el.compileModal.classList.remove('hidden');
  el.compileResult.classList.add('hidden');
  el.compileWarnings.classList.add('hidden');
  el.compileWarnings.innerHTML = '';
  el.compileProgressBar.style.width = '5%';
  el.compileStatusText.textContent = quality === 'master192'
    ? '准备离线渲染 192 kHz / 24-bit FLAC (母带润色+升采样)...'
    : quality === 'hires'
      ? '准备离线渲染 96 kHz / 24-bit FLAC (母带润色+升采样)...'
      : '准备离线渲染原生 48 kHz / 16-bit WAV...';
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
      ? '正在执行 192 kHz / 24-bit 母带润色、升采样与 FLAC 封装...'
      : quality === 'hires'
        ? '正在执行 96 kHz / 24-bit 母带润色、升采样与 FLAC 封装...'
        : '正在写入 exports/ 并封装 320k MP3...';
    const slug = state.currentSlug || sanitizeSlug(state.song.title);
    const url = `/api/export/wav${buildFolderQuery(state.currentFolder, {
      slug,
      mp3: 1,
      quality,
      peakDb: compiled.stats.peakDb,
      rmsDb: compiled.stats.rmsDb,
      durationSec: compiled.durationSec
    })}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: compiled.wavBytes
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `导出失败 (${res.status})`);

    // Honestly present actual output format & spec (no fake green on downgrade)
    const primaryFormat = String(data.primaryFormat || (data.flacUrl ? 'flac' : 'wav')).toUpperCase();
    const specLabel = data.masterSpec || (primaryFormat === 'FLAC' ? 'FLAC 无损音频' : 'PCM WAV');

    const warnings = [];
    if (data.masterNote) warnings.push(`母带升采样已回退：${data.masterNote}`);
    if (data.mp3Note) warnings.push(`MP3 转码已跳过：${data.mp3Note}`);

    if (warnings.length > 0) {
      el.compileWarnings.innerHTML = warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join('');
      el.compileWarnings.classList.remove('hidden');
      el.compileStatusText.textContent = `编译完成但存在降级提示 — 实际规格：${specLabel}`;
    } else {
      el.compileStatusText.textContent = `编译完成（${specLabel}）— 可直接试听或下载`;
    }

    el.compileProgressBar.style.width = '100%';
    el.compileResult.classList.remove('hidden');

    const arrDur = computeSongDurationSec(state.song);
    const tailNote = Number.isFinite(compiled.durationSec) && Number.isFinite(arrDur) && compiled.durationSec > arrDur + 0.5 ? ' (含尾音)' : '';
    el.compileStats.innerHTML = `
      <div class="stat-tile"><div class="stat-tile-k">实际格式 / 时长</div><div class="stat-tile-v">${formatDuration(compiled.durationSec)}${tailNote} · ${primaryFormat}</div></div>
      <div class="stat-tile"><div class="stat-tile-k">峰值 Peak</div><div class="stat-tile-v">${compiled.stats.peakDb} dBFS</div></div>
      <div class="stat-tile"><div class="stat-tile-k">响度 RMS</div><div class="stat-tile-v">${compiled.stats.rmsDb} dBFS</div></div>
    `;

    el.compileAudio.src = `${(data.flacUrl || data.wavUrl || data.mp3Url)}?t=${Date.now()}`;
    const links = [];
    if (data.flacUrl) {
      const flacMb = data.flacBytes ? ` (${(data.flacBytes / 1024 / 1024).toFixed(1)} MB)` : '';
      links.push(`<a class="btn btn-primary" href="${data.flacUrl}" download="${data.flacFile}">下载 ${escapeHtml(specLabel)}${flacMb}</a>`);
    }
    if (data.wavUrl) {
      const wavMb = data.wavBytes ? ` (${(data.wavBytes / 1024 / 1024).toFixed(1)} MB)` : '';
      links.push(`<a class="btn ${data.flacUrl ? 'btn-secondary' : 'btn-primary'}" href="${data.wavUrl}" download="${data.wavFile}">下载 WAV${wavMb}</a>`);
    }
    if (data.mp3Url) {
      const mp3Mb = data.mp3Bytes ? ` (${(data.mp3Bytes / 1024 / 1024).toFixed(1)} MB)` : '';
      links.push(`<a class="btn btn-secondary" href="${data.mp3Url}" download="${data.mp3File}">下载 MP3 320k${mp3Mb}</a>`);
    }
    if (data.lrcUrl) {
      links.push(`<a class="btn btn-ghost" href="${data.lrcUrl}" download="${data.lrcFile}">下载同步歌词 (.lrc)</a>`);
    }
    el.compileLinks.innerHTML = links.join('\n');

    const paths = [`SPEC: ${specLabel}`];
    if (data.flacPath) paths.push(`FLAC: ${data.flacPath}`);
    if (data.wavPath) paths.push(`WAV:  ${data.wavPath}`);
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
  if (!songHasMidiNotes(state.song)) {
    showBanner('当前歌曲仅含音频分轨，无可导出的 MIDI 音符', 'warn', 3500);
    return;
  }
  const slug = state.currentSlug || sanitizeSlug(state.song.title);
  const res = await fetch(`/api/export/midi${buildFolderQuery(state.currentFolder, { slug })}`, {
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

// ── Local Audio Import & Optional Async Demucs 4-Stem ──────────────────────

const IMPORT_ALLOWED_EXTS = ['.wav', '.flac', '.mp3', '.m4a', '.ogg'];
const IMPORT_STEM_ROLES = [
  { value: 'vocal', label: '人声 Vocal' },
  { value: 'drums', label: '鼓组 Drums' },
  { value: 'bass', label: '贝斯 Bass' },
  { value: 'backing', label: '伴奏 Backing' }
];

const importState = {
  capabilities: null,
  mode: 'single',
  modeUserSelected: false,
  files: [], // [{ file, role, uploadId, durationSec, sampleRate }]
  uploading: false,
  uploadAbort: null,
  activeJobId: null,
  jobStatus: null, // 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  jobStage: '',
  jobProgress: 0,
  jobElapsedMs: 0,
  jobLogTail: '',
  jobWarnings: [],
  pollTimer: null,
  pollToken: 0,
  runInBg: false
};

function isImportBusy() {
  return importState.uploading || (Boolean(importState.activeJobId) && (importState.jobStatus === 'queued' || importState.jobStatus === 'running'));
}

function stripAudioExt(name) {
  return String(name || '').replace(/\.[^.]+$/, '').trim();
}

function getFileExtLower(name) {
  const m = String(name || '').toLowerCase().match(/(\.[a-z0-9]+)$/);
  return m ? m[1] : '';
}

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function guessStemRole(filename) {
  const base = stripAudioExt(filename).toLowerCase();
  if (/vocal|vox|人声|acapella|lead.?vocal|sing/.test(base)) return 'vocal';
  if (/drum|kick|snare|perc|hi.?hat|鼓/.test(base)) return 'drums';
  if (/bass|贝斯|低音/.test(base)) return 'bass';
  return 'backing';
}

function setImportError(msg) {
  if (!el.importAudioError) return;
  if (!msg) {
    el.importAudioError.textContent = '';
    el.importAudioError.classList.add('hidden');
  } else {
    el.importAudioError.textContent = msg;
    el.importAudioError.classList.remove('hidden');
  }
}

function updateImportSlugPreview() {
  if (!el.importSlugPreview) return;
  const folder = safeFolderPath(el.importFolderSelect?.value);
  const prefix = folder ? `songs/${folder}` : 'songs';
  const rawSlug = (el.importSlugInput?.value || '').trim();
  if (rawSlug) {
    if (isValidSongSlug(rawSlug)) {
      el.importSlugPreview.textContent = `${prefix}/${rawSlug}.json`;
      el.importSlugPreview.style.color = '';
    } else {
      el.importSlugPreview.textContent = 'Slug 须以英文/数字/下划线开头，仅含 ASCII 字母、数字、-、_';
      el.importSlugPreview.style.color = '#fca5a5';
    }
    return;
  }
  const titleVal = (el.importTitleInput?.value || '').trim();
  const ascii = sanitizeSlug(titleVal);
  if (ascii && ascii !== 'untitled' && isValidSongSlug(ascii)) {
    el.importSlugPreview.textContent = `自动：${prefix}/${ascii}.json（冲突自动加序号）`;
    el.importSlugPreview.style.color = '';
  } else {
    el.importSlugPreview.textContent = `自动生成：${prefix}/import-YYYYMMDD-xxxx.json`;
    el.importSlugPreview.style.color = '';
  }
}

function updateImportBgBar() {
  if (!el.importBgBar) return;
  const show = isImportBusy() && (importState.runInBg || el.importAudioModal?.classList.contains('hidden'));
  el.importBgBar.classList.toggle('hidden', !show);
  if (!show) return;
  const pct = Math.max(0, Math.min(100, Math.round(importState.jobProgress * 100)));
  if (el.importBgText) el.importBgText.textContent = importState.jobStage || '后台导入音频处理中…';
  if (el.importBgElapsed) el.importBgElapsed.textContent = `${(importState.jobElapsedMs / 1000).toFixed(0)}s`;
  if (el.importBgFill) el.importBgFill.style.width = `${pct}%`;
}

function showImportView(view) {
  const showProgress = view === 'progress';
  el.importFormView?.classList.toggle('hidden', showProgress);
  el.importProgressView?.classList.toggle('hidden', !showProgress);
}

function syncImportModeUi() {
  const caps = importState.capabilities;
  const demucsAvail = Boolean(caps?.demucs?.available);
  const maxStems = caps?.limits?.maxStems || 6;
  const maxMb = Math.round((caps?.limits?.maxFileBytes || 209715200) / (1024 * 1024));
  const maxMin = Math.round((caps?.limits?.maxDurationSec || 900) / 60);

  el.importModeGroup?.querySelectorAll('.import-mode-btn').forEach((btn) => {
    const m = btn.dataset.mode;
    const active = m === importState.mode;
    btn.classList.toggle('active', active);
    btn.classList.toggle('unavailable', m === 'demucs4' && Boolean(caps) && !demucsAvail);
    btn.setAttribute('aria-checked', String(active));
  });

  const rawReason = String(caps?.demucs?.reason || '');
  const demucsDisabled = Boolean(caps?.demucs?.disabled === true || rawReason.includes('禁用'));

  if (el.importDemucsBadge) {
    el.importDemucsBadge.classList.toggle('hidden', !caps || demucsAvail);
    el.importDemucsBadge.textContent = demucsDisabled ? '已禁用' : '未安装';
  }
  if (el.importDemucsSub) {
    if (caps && demucsAvail) {
      el.importDemucsSub.textContent = '预计 20–90s（纯 CPU 更久）';
    } else {
      el.importDemucsSub.textContent = 'htdemucs · 人声/鼓/贝斯/其他';
    }
  }
  if (el.importDemucsHint) {
    const showHint = Boolean(caps) && !demucsAvail;
    el.importDemucsHint.classList.toggle('hidden', !showHint);
    if (showHint) {
      if (el.importDemucsReason) {
        const hasInternalEnum = /OPENEDM_DISABLE_DEMUCS|not_found/i.test(rawReason);
        if (demucsDisabled) {
          el.importDemucsReason.textContent = 'AI 自动拆轨当前已禁用，仍可使用单曲直导或已有分轨多选。';
        } else if (!rawReason || hasInternalEnum) {
          el.importDemucsReason.textContent = '本机尚未安装 Demucs，仍可使用单曲直导或已有分轨多选。';
        } else {
          el.importDemucsReason.textContent = rawReason.includes('仍可使用')
            ? rawReason
            : `${rawReason}，仍可使用单曲直导或已有分轨多选。`;
        }
      }
      if (el.importDemucsCmd) {
        const rawCmd = String(caps.demucs?.installHint || 'pipx install demucs');
        const cleanCmd = rawCmd.split(/\s+#/)[0].trim() || 'pipx install demucs';
        el.importDemucsCmd.textContent = cleanCmd;
      }
    }
  }

  if (el.importAudioFileInput) {
    if (importState.mode === 'stems') el.importAudioFileInput.setAttribute('multiple', '');
    else el.importAudioFileInput.removeAttribute('multiple');
  }
  if (el.importDropzoneSub) {
    el.importDropzoneSub.textContent = importState.mode === 'stems'
      ? `可一次多选 2–${maxStems} 个分轨文件 · 支持 WAV / FLAC / MP3 / M4A / OGG · 单文件 ≤ ${maxMb} MB`
      : `支持 WAV / FLAC / MP3 / M4A / OGG · 单文件 ≤ ${maxMb} MB · ≤ ${maxMin} 分钟`;
  }

  syncImportFormatUi();
  updateImportSubmitState();
}

function syncImportFormatUi() {
  if (!el.importFormatSelect) return;
  const caps = importState.capabilities;
  const ffmpegAvail = caps ? Boolean(caps.ffmpeg?.available) : true;
  const flacOpt = el.importFormatSelect.querySelector('option[value="flac"]');
  if (flacOpt) {
    flacOpt.disabled = !ffmpegAvail;
    flacOpt.textContent = ffmpegAvail ? 'FLAC 无损省空间' : 'FLAC（缺 ffmpeg，将自动回退原格式/WAV）';
  }
  if (!ffmpegAvail && el.importFormatSelect.value === 'flac') {
    el.importFormatSelect.value = 'wav';
  }
  if (el.importFfmpegNote) {
    if (caps && !ffmpegAvail) {
      el.importFfmpegNote.textContent = '未检测到 ffmpeg，导入时将保留原格式/WAV。';
      el.importFfmpegNote.classList.remove('hidden');
    } else {
      el.importFfmpegNote.textContent = '';
      el.importFfmpegNote.classList.add('hidden');
    }
  }
}

function updateImportSubmitState() {
  if (!el.btnImportSubmit) return;
  const caps = importState.capabilities;
  const demucsUnavailable = importState.mode === 'demucs4' && Boolean(caps) && !caps.demucs?.available;
  const count = importState.files.length;
  let canSubmit = count > 0 && !isImportBusy() && !demucsUnavailable;
  if (importState.mode === 'stems' && count < 2) canSubmit = false;
  el.btnImportSubmit.disabled = !canSubmit;

  if (el.importFooterHint) {
    if (demucsUnavailable) {
      el.importFooterHint.textContent = 'Demucs 未安装，请切换「单曲直导」或先安装后点击重新检测';
    } else if (count === 0) {
      el.importFooterHint.textContent = importState.mode === 'stems' ? '请至少选择 2 个分轨文件' : '请选择要导入的本地音频';
    } else if (importState.mode === 'stems' && count < 2) {
      el.importFooterHint.textContent = '已有分轨模式请至少选择 2 个文件（单文件请切到「单曲直导」）';
    } else {
      const totalBytes = importState.files.reduce((sum, item) => sum + (item.file?.size || 0), 0);
      el.importFooterHint.textContent = `已选 ${count} 个文件 · 合计 ${formatFileSize(totalBytes)}`;
    }
  }
}

function renderImportFileList() {
  if (!el.importFileList) return;
  el.importFileList.innerHTML = '';
  if (importState.files.length === 0) {
    el.importFileList.classList.add('hidden');
    updateImportSubmitState();
    return;
  }
  el.importFileList.classList.remove('hidden');
  importState.files.forEach((entry, idx) => {
    const row = document.createElement('div');
    row.className = 'import-file-row';

    const info = document.createElement('div');
    info.className = 'import-file-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'import-file-name';
    nameEl.textContent = entry.file.name;
    nameEl.title = entry.file.name;
    const metaEl = document.createElement('div');
    metaEl.className = 'import-file-meta';
    const parts = [formatFileSize(entry.file.size)];
    if (Number.isFinite(entry.durationSec) && entry.durationSec > 0) {
      parts.push(formatDuration(entry.durationSec));
    }
    if (Number.isFinite(entry.sampleRate) && entry.sampleRate > 0) {
      parts.push(`${(entry.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')}kHz`);
    }
    if (entry.uploadId) parts.push('已上传');
    metaEl.textContent = parts.join(' · ');
    info.appendChild(nameEl);
    info.appendChild(metaEl);
    row.appendChild(info);

    if (importState.mode === 'stems') {
      const sel = document.createElement('select');
      sel.className = 'select-input select-xs import-role-select';
      sel.setAttribute('aria-label', `${entry.file.name} 的分轨角色`);
      for (const optDef of IMPORT_STEM_ROLES) {
        const opt = document.createElement('option');
        opt.value = optDef.value;
        opt.textContent = optDef.label;
        sel.appendChild(opt);
      }
      sel.value = entry.role || 'backing';
      sel.addEventListener('change', () => {
        entry.role = sel.value;
      });
      row.appendChild(sel);
    }

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'btn btn-xs btn-ghost import-file-remove';
    rmBtn.textContent = '×';
    rmBtn.title = '移除此文件';
    rmBtn.setAttribute('aria-label', `移除 ${entry.file.name}`);
    rmBtn.addEventListener('click', () => {
      importState.files.splice(idx, 1);
      el.importOverwriteWrap?.classList.add('hidden');
      if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
      setImportError('');
      renderImportFileList();
    });
    row.appendChild(rmBtn);

    el.importFileList.appendChild(row);
  });
  updateImportSubmitState();
}

function applyImportFiles(fileList) {
  const incoming = Array.from(fileList || []);
  if (incoming.length === 0) return;

  const caps = importState.capabilities;
  const maxBytes = caps?.limits?.maxFileBytes || 209715200;
  const maxStems = caps?.limits?.maxStems || 6;
  const rejected = [];
  const accepted = [];

  for (const f of incoming) {
    const ext = getFileExtLower(f.name);
    if (!IMPORT_ALLOWED_EXTS.includes(ext)) {
      rejected.push(`${f.name}（不支持格式，仅限 WAV/FLAC/MP3/M4A/OGG）`);
      continue;
    }
    if (f.size > maxBytes) {
      rejected.push(`${f.name}（超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限）`);
      continue;
    }
    accepted.push(f);
  }

  if (accepted.length > 0) {
    if (importState.mode === 'stems') {
      const merged = [...importState.files];
      for (const f of accepted) {
        if (merged.length >= maxStems) {
          rejected.push(`${f.name}（最多支持 ${maxStems} 个分轨）`);
          continue;
        }
        const dup = merged.some((it) => it.file.name === f.name && it.file.size === f.size && it.file.lastModified === f.lastModified);
        if (!dup) {
          merged.push({ file: f, role: guessStemRole(f.name), uploadId: null, durationSec: null, sampleRate: null });
        }
      }
      importState.files = merged;
    } else {
      const picked = accepted[0];
      importState.files = [{ file: picked, role: 'full', uploadId: null, durationSec: null, sampleRate: null }];
      if (accepted.length > 1) {
        rejected.push('当前模式仅支持单文件，已保留第一个文件（多轨请切换「已有分轨多选」）');
      }
    }

    if (el.importTitleInput && !el.importTitleInput.value.trim() && importState.files.length > 0) {
      el.importTitleInput.value = stripAudioExt(importState.files[0].file.name);
      updateImportSlugPreview();
    }
    el.importOverwriteWrap?.classList.add('hidden');
    if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
  }

  setImportError(rejected.length > 0 ? rejected.join('；') : '');
  renderImportFileList();
}

function setImportMode(mode, { fromUser = true } = {}) {
  if (!['single', 'demucs4', 'stems'].includes(mode)) return;
  importState.mode = mode;
  if (fromUser) importState.modeUserSelected = true;
  if (mode !== 'stems' && importState.files.length > 1) {
    importState.files = [importState.files[0]];
  }
  el.importOverwriteWrap?.classList.add('hidden');
  if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
  setImportError('');
  syncImportModeUi();
  renderImportFileList();
}

async function fetchImportCapabilities({ refresh = false } = {}) {
  if (el.btnImportRefreshCaps) {
    el.btnImportRefreshCaps.disabled = true;
    el.btnImportRefreshCaps.textContent = '检测中…';
  }
  try {
    const url = refresh ? '/api/import/capabilities?refresh=1' : '/api/import/capabilities';
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `检测导入能力失败 (${res.status})`);
    }
    importState.capabilities = data;
    if (!importState.modeUserSelected) {
      importState.mode = data.demucs?.available ? 'demucs4' : 'single';
    }
    if (data.ffmpeg?.available && el.importFormatSelect) {
      el.importFormatSelect.value = 'flac';
    }
    syncImportModeUi();
    if (refresh) {
      setImportError('');
      showBanner(
        data.demucs?.available
          ? `已检测到 Demucs（${data.demucs.deviceHint === 'mps' ? 'Apple MPS 加速' : 'CPU 模式'}），可使用 AI 自动拆 4 轨`
          : '仍未检测到 Demucs，可继续使用单曲直导或已有分轨多选',
        data.demucs?.available ? 'info' : 'warn',
        3200
      );
    }
  } catch (err) {
    setImportError(`无法检测本机导入能力：${err.message}`);
  } finally {
    if (el.btnImportRefreshCaps) {
      el.btnImportRefreshCaps.disabled = false;
      el.btnImportRefreshCaps.textContent = '重新检测';
    }
  }
}

async function copyDemucsCommand() {
  const cmd = el.importDemucsCmd?.textContent?.trim();
  if (!cmd) return;
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(cmd);
      copied = true;
    } catch {}
  }
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = cmd;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    } catch {}
  }
  if (el.btnImportCopyCmd) {
    el.btnImportCopyCmd.textContent = copied ? '已复制 ✓' : '复制失败';
    setTimeout(() => {
      if (el.btnImportCopyCmd) el.btnImportCopyCmd.textContent = '复制命令';
    }, 1800);
  }
}

function openImportModal(preselectFolder = null) {
  if (!el.importAudioModal) return;
  closeFileMenu();
  closeExportMenu();
  closeSongLibrary();
  if (state.topbarMoreOpen) {
    state.topbarMoreOpen = false;
    syncTopbarMoreUi();
  }
  importState.runInBg = false;
  syncImportFolderSelect(preselectFolder !== null ? preselectFolder : state.currentFolder);
  el.importAudioModal.classList.remove('hidden');

  if (isImportBusy()) {
    showImportView('progress');
    updateImportBgBar();
    return;
  }

  importState.modeUserSelected = false;
  setImportError('');
  el.importOverwriteWrap?.classList.add('hidden');
  if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
  showImportView('form');
  syncImportModeUi();
  renderImportFileList();
  updateImportSlugPreview();
  updateImportBgBar();
  fetchImportCapabilities({ refresh: false });
}

function closeImportModal() {
  if (!el.importAudioModal || el.importAudioModal.classList.contains('hidden')) return;
  if (isImportBusy()) {
    // Never accidentally cancel an active job on Escape/backdrop click
    importState.runInBg = true;
    el.importAudioModal.classList.add('hidden');
    updateImportBgBar();
    showBanner('音频导入任务已转为后台运行，完成后将自动打开新歌', 'info', 3000);
    return;
  }
  el.importAudioModal.classList.add('hidden');
  updateImportBgBar();
}

function stopImportPolling() {
  importState.pollToken += 1;
  if (importState.pollTimer) {
    clearTimeout(importState.pollTimer);
    importState.pollTimer = null;
  }
}

function updateImportProgressUi({ stage, progress, elapsedMs, logTail, warnings }) {
  if (stage !== undefined) importState.jobStage = stage;
  if (Number.isFinite(progress)) importState.jobProgress = Math.max(0, Math.min(1, progress));
  if (Number.isFinite(elapsedMs)) importState.jobElapsedMs = elapsedMs;
  if (logTail !== undefined) importState.jobLogTail = logTail;
  if (Array.isArray(warnings)) importState.jobWarnings = warnings;

  if (el.importJobStage) el.importJobStage.textContent = importState.jobStage || '正在处理…';
  if (el.importJobElapsed) el.importJobElapsed.textContent = `${(importState.jobElapsedMs / 1000).toFixed(1)}s`;
  if (el.importJobProgressBar) {
    el.importJobProgressBar.style.width = `${Math.round(importState.jobProgress * 100)}%`;
  }
  if (el.importJobLogTail) {
    el.importJobLogTail.textContent = importState.jobLogTail || '正在处理…';
  }
  if (el.importJobWarnings) {
    if (importState.jobWarnings.length > 0) {
      el.importJobWarnings.innerHTML = importState.jobWarnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join('');
      el.importJobWarnings.classList.remove('hidden');
    } else {
      el.importJobWarnings.innerHTML = '';
      el.importJobWarnings.classList.add('hidden');
    }
  }
  updateImportBgBar();
}

function formatImportErrorStatus(status, data, fallback) {
  if (status === 413) return data?.error || '文件超出大小上限（单文件最大 200 MB）';
  if (status === 403) return data?.error || '请求被安全策略拒绝（仅允许本机回环地址访问）';
  if (data?.error) return data.error;
  return `${fallback} (${status})`;
}

async function uploadImportFiles() {
  const total = importState.files.length;
  const uploadedIds = [];
  for (let i = 0; i < total; i++) {
    const entry = importState.files[i];
    if (entry.uploadId) {
      uploadedIds.push(entry.uploadId);
      continue;
    }
    updateImportProgressUi({
      stage: `正在上传文件 (${i + 1}/${total})：${entry.file.name}`,
      progress: 0.04 + (i / total) * 0.14,
      elapsedMs: 0,
      logTail: `POST /api/import/upload · ${formatFileSize(entry.file.size)}`,
      warnings: []
    });

    const controller = new AbortController();
    importState.uploadAbort = controller;
    let res;
    try {
      res = await fetch('/api/import/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(entry.file.name)
        },
        body: entry.file,
        signal: controller.signal
      });
    } finally {
      if (importState.uploadAbort === controller) importState.uploadAbort = null;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(formatImportErrorStatus(res.status, data, '上传失败'));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    entry.uploadId = data.uploadId;
    if (Number.isFinite(data.durationSec)) entry.durationSec = data.durationSec;
    if (Number.isFinite(data.sampleRate)) entry.sampleRate = data.sampleRate;
    uploadedIds.push(data.uploadId);
  }
  return uploadedIds;
}

function resetImportFormFiles() {
  importState.files = [];
  if (el.importAudioFileInput) el.importAudioFileInput.value = '';
  if (el.importTitleInput) el.importTitleInput.value = '';
  if (el.importSlugInput) el.importSlugInput.value = '';
  el.importOverwriteWrap?.classList.add('hidden');
  if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
  if (el.importMoreOptions) el.importMoreOptions.open = false;
  updateImportSlugPreview();
  renderImportFileList();
}

function startImportPolling(jobId) {
  stopImportPolling();
  const token = importState.pollToken;
  importState.activeJobId = jobId;
  importState.jobStatus = 'queued';
  updateImportBgBar();

  const tick = async () => {
    if (token !== importState.pollToken || importState.activeJobId !== jobId) return;
    try {
      const res = await fetch(`/api/import/jobs/${encodeURIComponent(jobId)}`);
      const data = await res.json().catch(() => ({}));
      if (token !== importState.pollToken) return;
      if (!res.ok) {
        throw new Error(formatImportErrorStatus(res.status, data, '查询任务状态失败'));
      }

      importState.jobStatus = data.status;
      updateImportProgressUi({
        stage: data.stage || (data.status === 'queued' ? '排队中…' : '正在处理…'),
        progress: typeof data.progress === 'number' ? data.progress : importState.jobProgress,
        elapsedMs: typeof data.elapsedMs === 'number' ? data.elapsedMs : importState.jobElapsedMs,
        logTail: data.logTail || '',
        warnings: Array.isArray(data.warnings) ? data.warnings : []
      });

      if (data.status === 'done') {
        stopImportPolling();
        importState.activeJobId = null;
        importState.runInBg = false;
        updateImportBgBar();
        const result = data.result || {};
        const warnings = Array.isArray(result.warnings) && result.warnings.length > 0
          ? result.warnings
          : (Array.isArray(data.warnings) ? data.warnings : []);
        const targetSlug = result.slug || data.slug;
        const targetFolder = safeFolderPath(result.folder ?? data.folder);
        const displayTitle = result.title || data.title || targetSlug;
        try {
          await fetchSongsList();
          if (targetSlug) await loadSong(targetSlug, targetFolder);
        } catch (loadErr) {
          showBanner(`歌曲已导入，但自动加载失败：${loadErr.message}`, 'warn', 7000);
        }
        el.importAudioModal?.classList.add('hidden');
        showImportView('form');
        resetImportFormFiles();
        const metaParts = [];
        if (result.stemCount) metaParts.push(`${result.stemCount} 轨`);
        if (result.format) metaParts.push(String(result.format).toUpperCase());
        const baseMsg = `已导入「${displayTitle}」${metaParts.length ? `（${metaParts.join(' · ')}）` : ''}`;
        if (warnings.length > 0) {
          showBanner(`${baseMsg} — 注意：${warnings.join('；')}`, 'warn', 9000);
        } else {
          showBanner(baseMsg, 'info', 4500);
        }
        return;
      }

      if (data.status === 'failed') {
        stopImportPolling();
        importState.activeJobId = null;
        importState.runInBg = false;
        updateImportBgBar();
        showImportView('form');
        renderImportFileList();
        el.importAudioModal?.classList.remove('hidden');
        setImportError(`导入失败：${data.error || '未知错误'}`);
        showBanner(`音频导入失败：${data.error || '未知错误'}`, 'error', 0);
        return;
      }

      if (data.status === 'cancelled') {
        stopImportPolling();
        importState.activeJobId = null;
        importState.runInBg = false;
        updateImportBgBar();
        showImportView('form');
        renderImportFileList();
        setImportError('');
        showBanner('已取消音频导入任务', 'info', 3000);
        return;
      }
    } catch (err) {
      if (token !== importState.pollToken) return;
      stopImportPolling();
      importState.activeJobId = null;
      importState.jobStatus = 'failed';
      importState.runInBg = false;
      updateImportBgBar();
      showImportView('form');
      renderImportFileList();
      el.importAudioModal?.classList.remove('hidden');
      setImportError(`轮询任务状态失败：${err.message}`);
      return;
    }

    if (token === importState.pollToken) {
      importState.pollTimer = setTimeout(tick, 700);
    }
  };

  tick();
}

async function handleImportSubmit(e) {
  e.preventDefault();
  if (isImportBusy()) return;
  if (importState.files.length === 0) {
    setImportError('请先选择要导入的音频文件');
    return;
  }
  if (importState.mode === 'stems' && importState.files.length < 2) {
    setImportError('已有分轨模式请至少选择 2 个分轨文件（单文件请切换到「单曲直导」）');
    return;
  }
  if (importState.mode === 'demucs4' && importState.capabilities && !importState.capabilities.demucs?.available) {
    setImportError('本机未安装 Demucs，请切换到「单曲直导」或先安装后点击「重新检测」');
    return;
  }

  const customSlug = (el.importSlugInput?.value || '').trim();
  if (customSlug && !isValidSongSlug(customSlug)) {
    if (el.importMoreOptions) el.importMoreOptions.open = true;
    setImportError('工程 ID（Slug）不合法：须以英文字母、数字或下划线开头，仅允许 ASCII 字母、数字、-、_');
    el.importSlugInput?.focus();
    return;
  }

  const bpmRaw = Number(el.importBpmInput?.value);
  const bpm = Number.isFinite(bpmRaw) ? Math.max(60, Math.min(200, Math.round(bpmRaw))) : 120;
  if (el.importBpmInput) el.importBpmInput.value = String(bpm);

  const title = (el.importTitleInput?.value || '').trim() || stripAudioExt(importState.files[0].file.name);
  const format = el.importFormatSelect?.value || 'flac';
  const overwrite = Boolean(el.importOverwriteCheck?.checked);

  setImportError('');
  importState.uploading = true;
  importState.runInBg = false;
  showImportView('progress');
  updateImportProgressUi({
    stage: '准备上传音频文件…',
    progress: 0.03,
    elapsedMs: 0,
    logTail: '',
    warnings: []
  });

  try {
    const uploadIds = await uploadImportFiles();
    updateImportProgressUi({
      stage: '正在创建导入任务…',
      progress: 0.2,
      logTail: 'POST /api/import/jobs'
    });

    const payload = {
      mode: importState.mode,
      uploadIds,
      title,
      bpm,
      format,
      overwrite,
      folder: safeFolderPath(el.importFolderSelect?.value)
    };
    if (customSlug) payload.slug = customSlug;
    if (importState.mode === 'stems') {
      payload.stemRoles = importState.files.map((entry) => ({
        uploadId: entry.uploadId,
        role: entry.role || 'backing',
        label: stripAudioExt(entry.file.name)
      }));
    }

    const res = await fetch('/api/import/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && data.code === 'SLUG_EXISTS') {
      importState.uploading = false;
      showImportView('form');
      renderImportFileList();
      if (el.importMoreOptions) el.importMoreOptions.open = true;
      if (el.importSlugInput && !el.importSlugInput.value.trim() && data.slug) {
        el.importSlugInput.value = data.slug;
        updateImportSlugPreview();
      }
      el.importOverwriteWrap?.classList.remove('hidden');
      if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
      setImportError(`目标工程「${data.slug}」已存在。请修改 Slug，或勾选下方「确认覆盖原文件」后重试。`);
      el.importOverwriteCheck?.focus();
      return;
    }
    if (!res.ok) {
      throw new Error(formatImportErrorStatus(res.status, data, '创建导入任务失败'));
    }

    importState.uploading = false;
    startImportPolling(data.jobId);
  } catch (err) {
    importState.uploading = false;
    if (err?.name === 'AbortError') {
      showImportView('form');
      renderImportFileList();
      updateImportBgBar();
      showBanner('已取消上传', 'info', 2500);
      return;
    }
    showImportView('form');
    renderImportFileList();
    updateImportBgBar();
    setImportError(err.message || '导入请求失败');
  }
}

async function handleCancelImportJob() {
  if (importState.uploading && importState.uploadAbort) {
    importState.uploadAbort.abort();
    return;
  }
  const jobId = importState.activeJobId;
  if (!jobId) return;
  if (el.btnImportCancelJob) el.btnImportCancelJob.disabled = true;
  if (el.btnImportBgCancel) el.btnImportBgCancel.disabled = true;
  try {
    const res = await fetch(`/api/import/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(formatImportErrorStatus(res.status, data, '取消任务失败'));
    stopImportPolling();
    importState.activeJobId = null;
    importState.jobStatus = 'cancelled';
    importState.runInBg = false;
    updateImportBgBar();
    showImportView('form');
    renderImportFileList();
    setImportError('');
    showBanner('已取消音频导入任务', 'info', 3000);
  } catch (err) {
    setImportError(`取消失败：${err.message}`);
    showBanner(`取消任务失败：${err.message}`, 'error', 5000);
  } finally {
    if (el.btnImportCancelJob) el.btnImportCancelJob.disabled = false;
    if (el.btnImportBgCancel) el.btnImportBgCancel.disabled = false;
  }
}

// ── Event Bindings ─────────────────────────────────────────────────────────

el.songSelect?.addEventListener('change', async () => {
  const opt = el.songSelect.selectedOptions?.[0];
  const nextSlug = opt?.dataset?.slug || el.songSelect.value;
  const nextFolder = safeFolderPath(opt?.dataset?.folder);
  if (state.dirty) {
    const ok = await openConfirmModal({
      title: '切换歌曲确认',
      message: '当前配置有未保存修改，切换歌曲将丢弃这些修改，确定继续吗？',
      confirmLabel: '丢弃并切换',
      cancelLabel: '留在当前曲目',
      danger: true
    });
    if (!ok) {
      el.songSelect.value = getSongCompatId(state.currentSlug, state.currentFolder);
      syncSongSelectTitle();
      return;
    }
  }
  syncSongSelectTitle();
  loadSong(nextSlug, nextFolder);
});

el.btnSongPicker?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (state.libraryOpen) closeSongLibrary();
  else openSongLibrary();
});

el.btnCloseSongLibrary?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeSongLibrary();
});

el.songLibraryBackdrop?.addEventListener('click', () => {
  closeSongLibrary();
});

el.songLibSearch?.addEventListener('input', () => {
  state.libSearch = el.songLibSearch.value || '';
  renderSongLibraryList();
});

el.btnFolderNew?.addEventListener('click', () => openFolderModal('create'));
el.btnFolderRename?.addEventListener('click', () => openFolderModal('rename'));
el.btnLibImportHere?.addEventListener('click', () => {
  const targetFolder = state.libSelectedFolder || '';
  openImportModal(targetFolder);
});

el.folderModalInput?.addEventListener('input', () => {
  syncFolderModalPreview();
});
el.folderModalForm?.addEventListener('submit', handleFolderModalSubmit);
el.btnCloseFolderModal?.addEventListener('click', closeFolderModal);
el.btnFolderModalCancel?.addEventListener('click', closeFolderModal);
el.folderModal?.addEventListener('click', (e) => {
  if (e.target === el.folderModal) closeFolderModal();
});

el.btnPlay.addEventListener('click', () => {
  if (state.isDecodingStems) return;
  if (player.playing) player.stop(false);
  else player.start();
});

el.btnSoloVocal.addEventListener('click', () => {
  const vocal = findAudioTrack('vocals');
  if (!vocal) return;
  const nextSolo = !isVocalOnlySolo();
  if (nextSolo) {
    vocal.muted = false;
    vocal.solo = true;
    for (const t of getAudioTracks()) {
      if (t.id !== 'vocals') t.solo = false;
    }
    for (const id of TRACK_IDS) {
      if (state.song?.tracks?.[id]) state.song.tracks[id].solo = false;
    }
    state.activeMixPreset = null;
  } else {
    vocal.solo = false;
  }
  markDirty({ immediateHistory: true });
  renderMixPresetStrip();
  renderMixer();
  drawAllStemWaveforms();
  updateSoloVocalButton();
});

el.btnClearRegion.addEventListener('click', () => {
  setRegionLoop(null, null);
  regionDragDraft = null;
  updateRegionUi();
  drawAllStemWaveforms();
  showBanner('已清除选区循环', 'info', 1800);
});

el.tierTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tier]');
  if (!btn) return;
  setTier(btn.dataset.tier);
  syncLayoutUi();
});

el.proStageTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pro-tab]');
  if (!btn) return;
  state.proTab = btn.dataset.proTab;
  syncLayoutUi();
});

// Strictly mutually exclusive topbar popovers
el.btnFileMenu?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeExportMenu();
  closeSongLibrary();
  fileMenuOpen = !fileMenuOpen;
  syncFileMenuUi();
});

el.fileMenuPopover?.addEventListener('click', (e) => {
  if (e.target.closest('button')) closeFileMenu();
});

el.btnExportMenu?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeFileMenu();
  closeSongLibrary();
  exportMenuOpen = !exportMenuOpen;
  syncExportMenuUi();
});

el.topbar?.addEventListener('click', (e) => {
  const qBtn = e.target.closest('[data-export-quality]');
  if (!qBtn) return;
  const q = qBtn.dataset.exportQuality;
  if (el.qualitySelect && ['standard', 'hires', 'master192'].includes(q)) {
    el.qualitySelect.value = q;
  }
  closeExportMenu();
  if (state.topbarMoreOpen) {
    state.topbarMoreOpen = false;
    syncTopbarMoreUi();
  }
  handleCompileWav();
});

el.btnMidi?.addEventListener('click', () => {
  closeExportMenu();
  if (state.topbarMoreOpen) {
    state.topbarMoreOpen = false;
    syncTopbarMoreUi();
  }
});

el.btnTopbarMore?.addEventListener('click', () => {
  closeSongLibrary();
  state.topbarMoreOpen = !state.topbarMoreOpen;
  syncTopbarMoreUi();
});

el.btnBeginnerSynthToggle?.addEventListener('click', () => {
  state.beginnerSynthExpanded = !state.beginnerSynthExpanded;
  syncLayoutUi();
});

el.btnBeginnerPatternToggle?.addEventListener('click', () => {
  state.beginnerPatternExpanded = !state.beginnerPatternExpanded;
  syncLayoutUi();
});

mobileMq?.addEventListener?.('change', () => syncTopbarMoreUi());
document.addEventListener('pointerdown', (e) => {
  if (fileMenuOpen && !el.fileMenuWrap?.contains(e.target)) {
    closeFileMenu();
  }
  if (exportMenuOpen && !el.exportMenuWrap?.contains(e.target)) {
    closeExportMenu();
  }
  if (state.libraryOpen && !el.songPickerWrap?.contains(e.target) && !el.folderModal?.contains(e.target)) {
    closeSongLibrary();
  }
  if (state.topbarMoreOpen && !el.topbar?.contains(e.target)) {
    state.topbarMoreOpen = false;
    syncTopbarMoreUi();
  }
});

el.btnToggleLyrics.addEventListener('click', () => {
  setDrawerTab('lyrics');
  syncLayoutUi();
});

el.btnToggleChords?.addEventListener('click', () => {
  setDrawerTab('chords');
  syncLayoutUi();
});

el.btnToggleJson.addEventListener('click', () => {
  setDrawerTab('json');
  syncLayoutUi();
});

el.waveformZoomTabs?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-zoom]');
  if (!btn) return;
  setWaveformZoom(btn.dataset.zoom);
  syncWaveformZoomUi();
  requestAnimationFrame(() => drawAllStemWaveforms());
});

el.btnToggleKeySynth?.addEventListener('click', () => {
  state.keySynthEnabled = !state.keySynthEnabled;
  syncKeySynthUi();
});

el.btnMasterBypass?.addEventListener('click', () => {
  state.masterBypass = !state.masterBypass;
  player.setMasterBypass?.(state.masterBypass);
  syncMasterBypassUi();
  showBanner(state.masterBypass ? '主总线效果已旁通（监听干声 A/B）' : '已恢复主总线混响 / 延迟 / 饱和效果', 'info', 2200);
});

el.btnWebMidi?.addEventListener('click', handleConnectWebMidi);

el.btnImportAudio?.addEventListener('click', () => openImportModal(state.currentFolder));
el.btnCloseImportModal?.addEventListener('click', closeImportModal);
el.btnImportCancel?.addEventListener('click', closeImportModal);
el.btnImportRunBg?.addEventListener('click', closeImportModal);
el.btnImportBgOpen?.addEventListener('click', () => openImportModal());
el.btnImportBgCancel?.addEventListener('click', handleCancelImportJob);
el.btnImportCancelJob?.addEventListener('click', handleCancelImportJob);
el.btnImportCopyCmd?.addEventListener('click', copyDemucsCommand);
el.btnImportRefreshCaps?.addEventListener('click', () => fetchImportCapabilities({ refresh: true }));
el.importFormView?.addEventListener('submit', handleImportSubmit);
el.importAudioModal?.addEventListener('click', (e) => {
  if (e.target === el.importAudioModal) closeImportModal();
});
el.importModeGroup?.addEventListener('click', (e) => {
  const btn = e.target.closest('.import-mode-btn');
  if (!btn) return;
  setImportMode(btn.dataset.mode, { fromUser: true });
});
el.importDropzone?.addEventListener('click', () => el.importAudioFileInput?.click());
el.importDropzone?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    el.importAudioFileInput?.click();
  }
});
el.importDropzone?.addEventListener('dragover', (e) => {
  e.preventDefault();
  el.importDropzone.classList.add('dragover');
});
el.importDropzone?.addEventListener('dragleave', () => {
  el.importDropzone.classList.remove('dragover');
});
el.importDropzone?.addEventListener('drop', (e) => {
  e.preventDefault();
  el.importDropzone.classList.remove('dragover');
  if (e.dataTransfer?.files?.length) applyImportFiles(e.dataTransfer.files);
});
el.importAudioFileInput?.addEventListener('change', (e) => {
  if (e.target.files?.length) applyImportFiles(e.target.files);
  e.target.value = '';
});
el.importFolderSelect?.addEventListener('change', updateImportSlugPreview);
el.importTitleInput?.addEventListener('input', updateImportSlugPreview);
el.importSlugInput?.addEventListener('input', () => {
  el.importOverwriteWrap?.classList.add('hidden');
  if (el.importOverwriteCheck) el.importOverwriteCheck.checked = false;
  updateImportSlugPreview();
});

el.btnEditLrcInline?.addEventListener('click', openLrcModal);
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
el.timelineScroll?.addEventListener('scroll', updateTimelineScrollHint, { passive: true });
window.addEventListener('resize', () => {
  drawAllStemWaveforms();
  updateTimelineScrollHint();
});

el.btnLoopSec.addEventListener('click', () => {
  if (state.loopSectionIndex === null) state.loopSectionIndex = state.activeSectionIndex;
  else state.loopSectionIndex = null;
  player.setLoopSection(state.loopSectionIndex);
  updateLoopButton();
  renderTimeline();
});

el.bpmInput.addEventListener('change', () => {
  const bpm = Math.max(60, Math.min(200, Number(el.bpmInput.value) || 126));
  el.bpmInput.value = bpm;
  state.song.bpm = bpm;
  markDirty({ immediateHistory: true });
});

el.btnReload.addEventListener('click', async () => {
  if (!state.currentSlug) return;
  if (state.dirty) {
    const ok = await openConfirmModal({
      title: '从磁盘重载确认',
      message: '当前有未保存修改，从磁盘重载将丢弃这些修改，确定继续吗？',
      confirmLabel: '丢弃并重载',
      cancelLabel: '取消',
      danger: true
    });
    if (!ok) return;
  }
  player.stop(true);
  await fetchSongsList();
  await loadSong(state.currentSlug, state.currentFolder);
  showBanner('已重新扫描目录并从磁盘重载当前工程', 'info');
});

el.btnSave.addEventListener('click', () => saveSong());

el.btnSaveAs.addEventListener('click', openSaveAsModal);
el.btnCloseSaveAs?.addEventListener('click', () => el.saveAsModal?.classList.add('hidden'));
el.btnSaveAsCancel?.addEventListener('click', () => el.saveAsModal?.classList.add('hidden'));
el.saveAsSlug?.addEventListener('input', () => {
  updateSaveAsValidationUi({ resetConfirm: true });
  el.saveAsError?.classList.add('hidden');
});
el.saveAsOverwriteCheck?.addEventListener('change', () => {
  if (el.saveAsOverwriteCheck.checked) {
    el.saveAsError?.classList.add('hidden');
  }
});
el.saveAsForm?.addEventListener('submit', handleSaveAsSubmit);

el.btnMidi.addEventListener('click', handleExportMidi);
el.qualitySelect?.addEventListener('change', syncCompileButtonLabel);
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
  handleSwitchAbSlot(btn.dataset.ab);
});

el.btnAbCopy.addEventListener('click', () => {
  const target = copyAbSlotToOther();
  if (!target) return;
  showBanner(`已将快照 ${state.abSlot} 复制到快照 ${target}`, 'info', 2400);
});

el.btnToggleMatrix.addEventListener('click', () => {
  state.matrixOpen = !state.matrixOpen;
  el.btnToggleMatrix.textContent = `多轨编排: ${state.matrixOpen ? '开' : '关'}`;
  el.btnToggleMatrix.classList.toggle('active', state.matrixOpen);
  el.timelineBar?.classList.toggle('matrix-open', state.matrixOpen);
  syncTimelineCaption();
  renderArrangementMatrix();
});

el.btnToggleAuto.addEventListener('click', () => {
  state.autoOpen = !state.autoOpen;
  renderAutomationPanel();
});

el.btnAutoAddQuick?.addEventListener('click', openAutoAddModal);
el.btnAutoAdd.addEventListener('click', openAutoAddModal);
el.autoAddTrack?.addEventListener('change', () => {
  const { scope, id: trId } = parseAutoTrackValue(el.autoAddTrack.value);
  populateAutoAddParamOptions(scope, trId, el.autoAddParam?.value);
});
el.btnCloseAutoAdd?.addEventListener('click', () => el.autoAddModal?.classList.add('hidden'));
el.btnAutoAddCancel?.addEventListener('click', () => el.autoAddModal?.classList.add('hidden'));
el.autoAddForm?.addEventListener('submit', handleAutoAddSubmit);

el.btnCloseConfirm?.addEventListener('click', () => closeConfirmModal(false));
el.btnConfirmCancel?.addEventListener('click', () => closeConfirmModal(false));
el.btnConfirmOk?.addEventListener('click', () => closeConfirmModal(true));
el.confirmModal?.addEventListener('click', (e) => {
  if (e.target === el.confirmModal) closeConfirmModal(false);
});

el.autoLaneSelect.addEventListener('change', () => {
  state.selectedAutoId = el.autoLaneSelect.value;
  renderAutomationPanel();
});

el.btnAutoToggleEnable.addEventListener('click', () => {
  const lane = getSelectedAutoLane();
  if (!lane) return;
  lane.enabled = lane.enabled === false;
  markDirty({ immediateHistory: true });
  renderAutomationPanel();
});

el.btnAutoDel.addEventListener('click', () => {
  if (!Array.isArray(state.song?.automation)) return;
  const idx = state.song.automation.findIndex((l) => l.id === state.selectedAutoId);
  if (idx < 0) return;
  state.song.automation.splice(idx, 1);
  state.selectedAutoId = state.song.automation[0]?.id || null;
  if (state.song.automation.length === 0) state.autoOpen = false;
  markDirty({ immediateHistory: true });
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

el.btnApplyJson.addEventListener('click', async () => {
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

  const prevAudioSig = getAudioTracksSig(state.song);
  const nextAudioSig = getAudioTracksSig(parsed);

  state.song = parsed;
  const parsedKey = parseKeyString(parsed.key || 'F minor');
  state.scaleRootPc = parsedKey.rootPc;
  state.scaleName = parsedKey.scale;
  captureMacroBase(state.song, true);
  ensureValidSelectedPattern();
  await loadSongLyrics();
  markDirty({ syncJson: false, immediateHistory: true });
  renderAll();

  if (prevAudioSig !== nextAudioSig && getAudioTracks().length > 0) {
    setPlayDecoding(true);
    try {
      await player.preloadStems(state.song);
      drawAllStemWaveforms();
    } catch (err) {
      showBanner(`分轨重载失败: ${err.message}`, 'error', 0);
    } finally {
      setPlayDecoding(false);
    }
  } else {
    drawAllStemWaveforms();
  }

  showBanner('已应用 JSON 配置到当前会话（按 ⌘S 或点击「保存配置」落盘）', 'info');
});

// Keyboard shortcuts: Space Play/Stop, Cmd/Ctrl+S Save, Cmd/Ctrl+Z Undo/Redo, A-K Key Synth, Esc Close Modals
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (fileMenuOpen) {
      closeFileMenu();
    }
    if (exportMenuOpen) {
      closeExportMenu();
    }
    if (el.folderModal && !el.folderModal.classList.contains('hidden')) {
      closeFolderModal();
      return;
    }
    if (state.libraryOpen) {
      closeSongLibrary();
      return;
    }
    if (state.topbarMoreOpen) {
      state.topbarMoreOpen = false;
      syncTopbarMoreUi();
    }
    if (el.importAudioModal && !el.importAudioModal.classList.contains('hidden')) {
      closeImportModal();
      return;
    }
    if (el.confirmModal && !el.confirmModal.classList.contains('hidden')) {
      closeConfirmModal(false);
    }
    el.saveAsModal?.classList.add('hidden');
    el.autoAddModal?.classList.add('hidden');
    el.lrcModal?.classList.add('hidden');
    if (el.compileModal && !el.compileModal.classList.contains('hidden')) {
      el.compileAudio?.pause();
      el.compileModal.classList.add('hidden');
    }
    return;
  }
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(document.activeElement?.isContentEditable);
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
    if (state.isDecodingStems) return;
    if (player.playing) player.stop(false);
    else player.start();
    return;
  }
  if (state.keySynthEnabled && !inInput && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat) {
    const k = e.key.toLowerCase();
    const mapping = getScaleKeyboardMap(state.scaleRootPc, state.scaleName);
    const match = mapping.find((item) => item.key === k);
    if (match) {
      e.preventDefault();
      triggerKeySynthNote(match, 0.85);
    }
  }
});

// ── Boot ───────────────────────────────────────────────────────────────────

async function init() {
  startSpectrumAndMeterLoop();
  syncLayoutUi();
  try {
    await fetchSongsList();
    if (state.songsList.length > 0) {
      await loadSong(state.songsList[0].slug, state.songsList[0].folder || '');
    } else {
      showBanner('songs/ 目录下暂无歌曲配置文件', 'error', 0);
    }
  } catch (err) {
    showBanner(`初始化失败: ${err.message}`, 'error', 0);
  }
}

init();
