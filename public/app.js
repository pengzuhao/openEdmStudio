import {
  TRACK_IDS,
  DRUM_LANES,
  validateSong,
  noteToMidi,
  midiToNote,
  computeTotalBars,
  computeSongDurationSec,
  sanitizeSlug
} from '/lib/schema.mjs';
import { LivePlayer, buildSectionTimeline, renderSongOffline } from './engine.js';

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

// ── Application State ──────────────────────────────────────────────────────

const state = {
  songsList: [],
  currentSlug: null,
  song: null,
  dirty: false,
  selectedTrack: 'bass',
  selectedPattern: 'A',
  seqMode: 'all', // 'all' = all tracks aligned simultaneously | 'single' = detailed single track
  matrixOpen: true,
  patternBarPage: 0, // 0 = steps 0..15, 1 = steps 16..31
  activeSectionIndex: 0,
  activeStep: -1,
  activeBar: 0,
  loopSectionIndex: null,
  jsonOpen: false
};

// ── DOM References ─────────────────────────────────────────────────────────

const el = {
  songSelect: document.getElementById('song-select'),
  dirtyBadge: document.getElementById('dirty-badge'),
  btnPlay: document.getElementById('btn-play'),
  playIcon: document.getElementById('play-icon'),
  playLabel: document.getElementById('play-label'),
  btnLoopSec: document.getElementById('btn-loop-sec'),
  posReadout: document.getElementById('pos-readout'),
  secReadout: document.getElementById('sec-readout'),
  bpmInput: document.getElementById('bpm-input'),
  spectrum: document.getElementById('spectrum'),
  btnReload: document.getElementById('btn-reload'),
  btnSave: document.getElementById('btn-save'),
  btnSaveAs: document.getElementById('btn-save-as'),
  btnMidi: document.getElementById('btn-midi'),
  btnCompile: document.getElementById('btn-compile'),
  btnToggleJson: document.getElementById('btn-toggle-json'),
  banner: document.getElementById('banner'),
  songMeta: document.getElementById('song-meta'),
  btnToggleMatrix: document.getElementById('btn-toggle-matrix'),
  timelineTrack: document.getElementById('timeline-track'),
  arrangementMatrix: document.getElementById('arrangement-matrix'),
  workspace: document.getElementById('workspace'),
  mixerList: document.getElementById('mixer-list'),
  masterControls: document.getElementById('master-controls'),
  activeTrackName: document.getElementById('active-track-name'),
  seqModeTabs: document.getElementById('seq-mode-tabs'),
  synthGrid: document.getElementById('synth-grid'),
  patternTabs: document.getElementById('pattern-tabs'),
  patternSubbar: document.getElementById('pattern-subbar'),
  patternEditor: document.getElementById('pattern-editor'),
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

function markDirty(syncJson = true) {
  state.dirty = true;
  el.dirtyBadge.classList.remove('hidden');
  if (state.song) {
    player.setSong(state.song);
    updateSongMeta();
    if (syncJson && state.jsonOpen) {
      el.jsonTextarea.value = JSON.stringify(state.song, null, 2);
    }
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
  updateLoopButton();
  ensureValidSelectedPattern();
  renderAll();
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
      ? `${item.title} (${item.bpm} BPM · ${item.slug}.json)`
      : `[错误] ${item.filename}`;
    el.songSelect.appendChild(opt);
  }
  if (state.currentSlug) el.songSelect.value = state.currentSlug;
}

function renderAll() {
  updateSongMeta();
  renderTimeline();
  renderArrangementMatrix();
  renderMixer();
  renderMasterControls();
  renderTrackInspector();
  renderPatternEditor();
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

function renderTrackInspector() {
  const id = state.selectedTrack;
  const tr = state.song.tracks[id];
  if (!tr.synth) tr.synth = {};
  el.activeTrackName.textContent = `${tr.label || id} — 合成器与效果参数`;

  el.synthGrid.innerHTML = '';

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
  hint.textContent = '点音名开关音符 · ▲/▼ 升降半音';
  el.patternSubbar.appendChild(hint);

  const defaultNote = trackId === 'bass' ? 'F1' : trackId === 'lead' ? 'C5' : 'F3';
  const offset = isTwoBar ? state.patternBarPage * 16 : 0;
  const grid = document.createElement('div');
  grid.className = 'melodic-grid';

  for (let s = 0; s < 16; s++) {
    const idx = offset + s;
    const raw = pat[idx];
    const active = Boolean(raw);
    const noteStr = active ? (typeof raw === 'string' ? raw : raw.note) : '—';

    const cell = document.createElement('div');
    cell.className = `melodic-cell${s % 4 === 0 ? ' beat-start' : ''}${active ? ' active' : ''}`;
    cell.dataset.step = String(s);

    const stepIdx = document.createElement('span');
    stepIdx.className = 'cell-step-idx';
    stepIdx.textContent = String(s + 1).padStart(2, '0');

    const toggle = document.createElement('button');
    toggle.className = 'cell-toggle';
    toggle.textContent = noteStr;
    toggle.addEventListener('click', () => {
      if (pat[idx]) {
        pat[idx] = null;
      } else {
        pat[idx] = { note: defaultNote, vel: 0.85, len: trackId === 'lead' ? 1.8 : 0.85 };
      }
      markDirty();
      renderPatternEditor();
    });

    const pitchRow = document.createElement('div');
    pitchRow.className = 'cell-pitch-btns';

    const upBtn = document.createElement('button');
    upBtn.className = 'pitch-btn';
    upBtn.textContent = '▲';
    upBtn.disabled = !active;
    upBtn.addEventListener('click', () => shiftStepPitch(pat, idx, +1));

    const dnBtn = document.createElement('button');
    dnBtn.className = 'pitch-btn';
    dnBtn.textContent = '▼';
    dnBtn.disabled = !active;
    dnBtn.addEventListener('click', () => shiftStepPitch(pat, idx, -1));

    pitchRow.append(upBtn, dnBtn);
    cell.append(stepIdx, toggle, pitchRow);
    grid.appendChild(cell);
  }
  el.patternEditor.appendChild(grid);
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

// ── Compile WAV & Export MIDI ──────────────────────────────────────────────

async function handleCompileWav() {
  if (!state.song) return;
  const check = validateSong(state.song);
  if (!check.valid) {
    showBanner(`无法编译 — 配置校验失败: ${check.errors[0]}`, 'error', 0);
    return;
  }

  el.compileModal.classList.remove('hidden');
  el.compileResult.classList.add('hidden');
  el.compileProgressBar.style.width = '5%';
  el.compileStatusText.textContent = '准备离线渲染...';
  el.btnCompile.disabled = true;

  try {
    const compiled = await renderSongOffline(state.song, {
      sampleRate: 48000,
      onProgress: (ratio, msg) => {
        el.compileProgressBar.style.width = `${Math.round(ratio * 100)}%`;
        el.compileStatusText.textContent = msg;
      }
    });

    el.compileStatusText.textContent = '正在写入磁盘 exports/ 并生成 320k MP3...';
    const slug = state.currentSlug || sanitizeSlug(state.song.title);
    const url = `/api/export/wav?slug=${encodeURIComponent(slug)}&mp3=1&peakDb=${compiled.stats.peakDb}&rmsDb=${compiled.stats.rmsDb}&durationSec=${compiled.durationSec}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: compiled.wavBytes
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `导出失败 (${res.status})`);

    el.compileProgressBar.style.width = '100%';
    el.compileStatusText.textContent = '编译完成 — 可直接试听或下载';
    el.compileResult.classList.remove('hidden');

    el.compileStats.innerHTML = `
      <div class="stat-tile"><div class="stat-tile-k">时长 / 采样率</div><div class="stat-tile-v">${formatDuration(compiled.durationSec)} · 48kHz</div></div>
      <div class="stat-tile"><div class="stat-tile-k">峰值 Peak</div><div class="stat-tile-v">${compiled.stats.peakDb} dBFS</div></div>
      <div class="stat-tile"><div class="stat-tile-k">响度 RMS</div><div class="stat-tile-v">${compiled.stats.rmsDb} dBFS</div></div>
    `;

    el.compileAudio.src = `${data.wavUrl}?t=${Date.now()}`;
    el.compileLinks.innerHTML = `
      <a class="btn btn-primary" href="${data.wavUrl}" download="${data.wavFile}">下载 WAV (${(data.wavBytes / 1024 / 1024).toFixed(1)} MB)</a>
      ${data.mp3Url ? `<a class="btn btn-secondary" href="${data.mp3Url}" download="${data.mp3File}">下载 MP3 320k (${(data.mp3Bytes / 1024 / 1024).toFixed(1)} MB)</a>` : ''}
    `;

    const paths = [`WAV: ${data.wavPath}`];
    if (data.mp3Path) paths.push(`MP3: ${data.mp3Path}`);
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

el.btnToggleMatrix.addEventListener('click', () => {
  state.matrixOpen = !state.matrixOpen;
  el.btnToggleMatrix.textContent = `多轨编排: ${state.matrixOpen ? '开' : '关'}`;
  el.btnToggleMatrix.classList.toggle('active', state.matrixOpen);
  renderArrangementMatrix();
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

// Keyboard shortcuts: Space to Play/Stop, Cmd/Ctrl+S to Save
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveSong();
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
