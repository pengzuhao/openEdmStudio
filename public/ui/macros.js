// Macro Rotary Arc Knobs (Energy / Space / Warmth / Pump).
// Maps 4 musical controls directly to real song DSP parameters using a base snapshot
// so dragging never drifts or compounds rounding errors.
// Pure ESM, zero build step, dark hardware aesthetic.

import { TRACK_IDS } from '/lib/schema.mjs';

export const MACRO_DEFS = [
  {
    key: 'energy',
    label: '能量',
    en: 'ENERGY',
    color: '#f59e0b',
    hint: '亮度 / 高频 / 总能量'
  },
  {
    key: 'space',
    label: '空间',
    en: 'SPACE',
    color: '#2dd4bf',
    hint: '大厅混响 / 乒乓延迟'
  },
  {
    key: 'warmth',
    label: '温暖',
    en: 'WARMTH',
    color: '#e08b53',
    hint: '低频厚度 / 柔和饱和'
  },
  {
    key: 'pump',
    label: '抽吸',
    en: 'PUMP',
    color: '#60a5fa',
    hint: '侧链呼吸 / 律动感'
  }
];

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round(v, digits = 2) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/**
 * Applies the 4 macro knob positions (0..100, neutral = 50) relative to `baseSong`
 * onto `targetSong` in-place. Safe to call repeatedly at 60fps during dragging.
 */
export function applyMacrosToSong(baseSong, targetSong, macros) {
  if (!baseSong || !targetSong || !macros) return;

  const dEnergy = ((macros.energy ?? 50) - 50) / 50; // -1..+1
  const dSpace = ((macros.space ?? 50) - 50) / 50;   // -1..+1
  const dWarmth = ((macros.warmth ?? 50) - 50) / 50; // -1..+1
  const dPump = ((macros.pump ?? 50) - 50) / 50;     // -1..+1

  // Master bus adjustments
  if (!targetSong.master) targetSong.master = {};
  const bm = baseSong.master || {};
  targetSong.master.gain = round(clamp((bm.gain ?? 0.9) * (1 + dEnergy * 0.16), 0.1, 1.3), 3);
  targetSong.master.reverbReturn = round(clamp((bm.reverbReturn ?? 0.56) + dSpace * 0.44, 0, 1.2), 3);
  targetSong.master.delayReturn = round(clamp((bm.delayReturn ?? 0.42) + dSpace * 0.34, 0, 1.1), 3);
  const baseDrive = bm.drive ?? 0;
  targetSong.master.drive = round(clamp(baseDrive + (dWarmth > 0 ? dWarmth * 0.28 : dWarmth * baseDrive), 0, 0.65), 3);

  // Audio stem tracks
  const baseAudio = Array.isArray(baseSong.audioTracks) ? baseSong.audioTracks : [];
  const targetAudio = Array.isArray(targetSong.audioTracks) ? targetSong.audioTracks : [];
  const audioCount = Math.min(baseAudio.length, targetAudio.length);
  for (let i = 0; i < audioCount; i++) {
    const ba = baseAudio[i];
    const ta = targetAudio[i];
    if (!ba || !ta || ta.muted) continue;

    const baseCut = ba.cutoff ?? 20000;
    const nextCut = dEnergy === 0
      ? baseCut
      : clamp(baseCut * Math.pow(2, dEnergy * (dEnergy < 0 ? 1.8 : 0.65)), 250, 20000);
    ta.cutoff = Math.round(nextCut);

    if (!ta.eq) ta.eq = { lowCut: ba.id === 'vocals' ? 110 : 28, low: 0, mid: 0, high: 0 };
    const beq = ba.eq || {};
    ta.eq.low = round(clamp((beq.low ?? 0) + dWarmth * 3.2, -12, 12), 1);
    ta.eq.mid = round(clamp((beq.mid ?? 0) + dWarmth * 0.8, -12, 12), 1);
    ta.eq.high = round(clamp((beq.high ?? 0) + dEnergy * 2.8, -12, 12), 1);

    // Subtle space lift on vocal/synth/backing sends when base > 0 or user pushes space up
    const baseRev = ba.reverb ?? 0;
    if (baseRev > 0 || dSpace > 0) {
      const revWeight = (ba.id === 'vocals' || ba.id === 'synth' || ba.id === 'backing') ? 0.22 : 0.08;
      ta.reverb = round(clamp(baseRev + dSpace * revWeight, 0, 1), 2);
    }

    // Pump applies primarily to non-vocal/non-drum beds so vocals remain clean
    const isVocal = ba.id === 'vocals' || ba.role === 'vocal';
    const isDrums = ba.id === 'drums' || ba.role === 'drums';
    if (!isVocal && !isDrums) {
      const baseSc = ba.sidechain ?? 0;
      ta.sidechain = round(clamp(baseSc + dPump * 0.42, 0, 1), 2);
    } else if (isVocal && (ba.sidechain ?? 0) > 0) {
      ta.sidechain = round(clamp((ba.sidechain ?? 0) + dPump * 0.2, 0, 1), 2);
    }
  }

  // Synth tracks
  for (const id of TRACK_IDS) {
    const bt = baseSong.tracks?.[id];
    const tt = targetSong.tracks?.[id];
    if (!bt || !tt || tt.muted) continue;

    if (bt.synth && typeof bt.synth.cutoff === 'number') {
      if (!tt.synth) tt.synth = {};
      const maxCut = id === 'bass' ? 2600 : id === 'lead' ? 8500 : id === 'arp' ? 6000 : 5200;
      tt.synth.cutoff = Math.round(clamp(bt.synth.cutoff * Math.pow(2, dEnergy * 0.8), 70, maxCut));
    }

    if (!tt.eq) tt.eq = { lowCut: id === 'kick' || id === 'bass' ? 24 : 120, low: 0, mid: 0, high: 0 };
    const beq = bt.eq || {};
    tt.eq.low = round(clamp((beq.low ?? 0) + dWarmth * 3.5, -12, 12), 1);
    tt.eq.mid = round(clamp((beq.mid ?? 0) + dWarmth * 0.8, -12, 12), 1);
    tt.eq.high = round(clamp((beq.high ?? 0) + dEnergy * 3.0, -12, 12), 1);

    if (id !== 'kick' && id !== 'drums') {
      const baseSc = bt.sidechain ?? 0;
      tt.sidechain = round(clamp(baseSc + dPump * 0.45, 0, 1), 2);
      const baseRev = bt.reverb ?? 0;
      tt.reverb = round(clamp(baseRev + dSpace * 0.25, 0, 1), 2);
    }
  }
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad)
  };
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  const clampedEnd = Math.max(startAngle + 0.01, Math.min(startAngle + 359.99, endAngle));
  const start = polarToCartesian(cx, cy, r, clampedEnd);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = clampedEnd - startAngle <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function buildKnobSvg(def, value, size) {
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.36;
  const startAngle = -135;
  const sweep = 270;
  const norm = clamp((Number(value) || 0) / 100, 0, 1);
  const curAngle = startAngle + norm * sweep;
  const midAngle = 0; // 12 o'clock (50)

  const trackPath = describeArc(cx, cy, r, startAngle, startAngle + sweep);
  const activeStart = Math.min(midAngle, curAngle);
  const activeEnd = Math.max(midAngle, curAngle);
  const showActive = Math.abs(curAngle - midAngle) > 1;
  const activePath = showActive ? describeArc(cx, cy, r, activeStart, activeEnd) : '';

  const pointerTip = polarToCartesian(cx, cy, r - 2, curAngle);
  const pointerBase = polarToCartesian(cx, cy, r * 0.42, curAngle);
  const strokeW = size >= 70 ? 5.5 : 4.5;
  const fontSize = size >= 70 ? 13 : 11;

  return `
    <svg class="macro-svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
      <path d="${trackPath}" fill="none" stroke="#2a2e38" stroke-width="${strokeW}" stroke-linecap="round" />
      ${showActive ? `<path d="${activePath}" fill="none" stroke="${def.color}" stroke-width="${strokeW}" stroke-linecap="round" />` : ''}
      <circle cx="${cx}" cy="${cy}" r="${(r * 0.68).toFixed(1)}" fill="#1d2027" stroke="#363c49" stroke-width="1" />
      <line x1="${pointerBase.x.toFixed(1)}" y1="${pointerBase.y.toFixed(1)}" x2="${pointerTip.x.toFixed(1)}" y2="${pointerTip.y.toFixed(1)}" stroke="${def.color}" stroke-width="2.2" stroke-linecap="round" />
      <text x="${cx}" y="${(size - 3).toFixed(1)}" text-anchor="middle" fill="#cbd5e1" font-size="${fontSize}" font-family="ui-monospace, Menlo, monospace" font-weight="600">${Math.round(value)}</text>
    </svg>
  `;
}

/**
 * Renders the 4 interactive rotary arc Macro knobs into `container`.
 * Supports pointer vertical drag, scroll wheel, and double-click to reset to 50.
 */
export function renderMacroRack(container, macros, { variant = 'compact', onInput, onCommit, onReset } = {}) {
  if (!container) return;
  const isHero = variant === 'hero';
  const size = isHero ? 74 : 48;
  container.className = `macro-rack macro-${variant}`;
  container.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'macro-rack-head';
  head.innerHTML = `
    <span class="macro-rack-title">${isHero ? '一键音色旋钮 (Macros)' : 'Macro 宏控制'}</span>
    <button type="button" class="btn btn-xs btn-ghost macro-reset-btn" title="全部归零复位至 50">归零</button>
  `;
  head.querySelector('.macro-reset-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    onReset?.();
  });
  container.appendChild(head);

  const grid = document.createElement('div');
  grid.className = 'macro-grid';

  for (const def of MACRO_DEFS) {
    const val = Math.round(clamp(macros?.[def.key] ?? 50, 0, 100));
    const card = document.createElement('div');
    card.className = 'macro-knob';
    card.dataset.macroKey = def.key;
    card.title = `${def.label} (${def.hint}) · 上下拖动调节 · 双击归零`;
    card.setAttribute('role', 'slider');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', `${def.label} ${def.en}`);
    card.setAttribute('aria-valuemin', '0');
    card.setAttribute('aria-valuemax', '100');
    card.setAttribute('aria-valuenow', String(val));

    const svgWrap = document.createElement('div');
    svgWrap.className = 'macro-svg-wrap';
    svgWrap.innerHTML = buildKnobSvg(def, val, size);

    const lbl = document.createElement('div');
    lbl.className = 'macro-label';
    lbl.innerHTML = `<span class="macro-zh">${def.label}</span>${isHero ? `<span class="macro-hint">${def.hint}</span>` : ''}`;

    card.append(svgWrap, lbl);

    const updateVisual = (nextVal) => {
      svgWrap.innerHTML = buildKnobSvg(def, nextVal, size);
      card.setAttribute('aria-valuenow', String(Math.round(nextVal)));
    };

    card.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      card.setPointerCapture(e.pointerId);
      card.classList.add('dragging');
      const startY = e.clientY;
      const startVal = clamp(macros?.[def.key] ?? 50, 0, 100);
      let curVal = startVal;

      const onMove = (me) => {
        const dy = startY - me.clientY;
        const speed = me.shiftKey ? 0.25 : 0.65;
        curVal = Math.round(clamp(startVal + dy * speed, 0, 100));
        updateVisual(curVal);
        onInput?.(def.key, curVal);
      };

      const onUp = () => {
        card.classList.remove('dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (curVal !== startVal) {
          onCommit?.(def.key, curVal);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    card.addEventListener('dblclick', (e) => {
      e.preventDefault();
      updateVisual(50);
      onInput?.(def.key, 50);
      onCommit?.(def.key, 50);
    });

    card.addEventListener('keydown', (e) => {
      const cur = clamp(macros?.[def.key] ?? 50, 0, 100);
      const step = e.shiftKey ? 10 : 2;
      let next = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = Math.min(100, cur + step);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = Math.max(0, cur - step);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 100;
      if (next !== null) {
        e.preventDefault();
        updateVisual(next);
        onInput?.(def.key, next);
        onCommit?.(def.key, next);
      }
    });

    grid.appendChild(card);
  }

  container.appendChild(grid);
}

/**
 * Renders the 5 one-click mix preset pills (+ optional beginner Chord Assistant shortcut)
 * directly beneath the Macro rotary arc knobs.
 */
export function renderMixPresetBar(container, presets, activePresetId, { onSelect, onOpenChords, showChordBtn = false } = {}) {
  if (!container) return;
  container.className = 'mix-preset-bar';
  container.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'mix-preset-head';
  head.innerHTML = '<span class="mix-preset-title">一键混音预设</span>';
  container.appendChild(head);

  const pills = document.createElement('div');
  pills.className = 'mix-preset-pills';

  for (const preset of presets || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mix-pill${preset.id === activePresetId ? ' active' : ''}`;
    btn.dataset.mixPreset = preset.id;
    btn.textContent = String(preset.label || preset.id).replace(/\s*\/\s*去人声$/, '');
    btn.title = preset.desc || preset.label || preset.id;
    btn.addEventListener('click', () => onSelect?.(preset.id));
    pills.appendChild(btn);
  }
  container.appendChild(pills);

  if (showChordBtn) {
    const chordBtn = document.createElement('button');
    chordBtn.type = 'button';
    chordBtn.id = 'btn-beginner-chords';
    chordBtn.className = 'btn btn-teal chord-shortcut-btn';
    chordBtn.textContent = '🎹 打开和弦助手';
    chordBtn.title = '一键试听并写入 4 套经典和弦进行';
    chordBtn.addEventListener('click', () => onOpenChords?.());
    container.appendChild(chordBtn);
  }
}
