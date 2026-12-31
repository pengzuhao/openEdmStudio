// Unified Web Audio Melodic Techno Synthesizer, Arrangement Scheduler & Offline WAV Compiler.
// Uses a zero-allocation persistent voice-pool architecture (~110 total AudioNodes) so both
// real-time playback (AudioContext) and 48kHz offline WAV compilation (OfflineAudioContext)
// sound identical and render a full track in ~1-2 seconds.

import { noteToFreq, computeTotalBars, computeSongDurationSec, TRACK_IDS, evaluateAutomation, evaluateAutomationLane } from '/lib/schema.mjs';
import { encodeWavFromChannels, encodeWav24FromChannels, analyzeAudioStats } from '/lib/wav.mjs';

const STEM_ARRAYBUF_CACHE = new Map();
const STEM_PEAKS_CACHE = new Map();

export function computeBufferPeaks(audioBuffer, numBars = 240) {
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
  const len = ch0.length;
  const step = Math.max(1, Math.floor(len / numBars));
  const peaks = new Float32Array(numBars);
  let maxVal = 0.001;
  for (let i = 0; i < numBars; i++) {
    const start = i * step;
    const end = Math.min(len, start + step);
    let p = 0;
    const stride = Math.max(1, Math.floor((end - start) / 48));
    for (let j = start; j < end; j += stride) {
      const a = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
      if (a > p) p = a;
    }
    peaks[i] = p;
    if (p > maxVal) maxVal = p;
  }
  const scale = maxVal > 0.02 ? Math.min(4.5, 1 / maxVal) : 1;
  for (let i = 0; i < numBars; i++) {
    peaks[i] = Math.min(1, peaks[i] * scale);
  }
  peaks.peakDb = Number((20 * Math.log10(Math.max(maxVal, 1e-6))).toFixed(1));
  return peaks;
}

export async function decodeSongStems(ctx, song, { onProgress } = {}) {
  const audioTracks = Array.isArray(song?.audioTracks) ? song.audioTracks : [];
  const decoded = new Map();
  if (audioTracks.length === 0) return decoded;

  for (let i = 0; i < audioTracks.length; i++) {
    const at = audioTracks[i];
    if (!at?.src) continue;
    onProgress?.(0.05 + (i / audioTracks.length) * 0.25, `正在解码音轨: ${at.label || at.id}...`);
    let rawBuf = STEM_ARRAYBUF_CACHE.get(at.src);
    if (!rawBuf) {
      const res = await fetch(at.src);
      if (!res.ok) throw new Error(`音频轨加载失败 (${at.src}): HTTP ${res.status}`);
      rawBuf = await res.arrayBuffer();
      STEM_ARRAYBUF_CACHE.set(at.src, rawBuf);
    }
    const audioBuf = await ctx.decodeAudioData(rawBuf.slice(0));
    decoded.set(at.id, audioBuf);
    if (!STEM_PEAKS_CACHE.has(at.src)) {
      STEM_PEAKS_CACHE.set(at.src, computeBufferPeaks(audioBuf, 260));
    }
  }
  return decoded;
}

export function getCachedStemPeaks(src) {
  return STEM_PEAKS_CACHE.get(src) || null;
}

const EPS = 0.0001;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

const SAT_CURVE_CACHE = new Map();
function makeSaturationCurve(amount = 0.25) {
  const key = Math.round(clamp(amount, 0, 1) * 100);
  if (SAT_CURVE_CACHE.has(key)) return SAT_CURVE_CACHE.get(key);
  const n = 512;
  const curve = new Float32Array(n);
  if (key === 0) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / (n - 1) - 1;
    SAT_CURVE_CACHE.set(key, curve);
    return curve;
  }
  // Unity-gain soft clipper: preserves dynamics near 0 and warmly rounds peaks
  const k = 1 + (key / 100) * 3.2;
  const gainComp = 1 / (1 + (key / 100) * 1.35);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * k) * gainComp;
  }
  SAT_CURVE_CACHE.set(key, curve);
  return curve;
}

function createNoiseBuffer(ctx, durationSec = 4.0) {
  const len = Math.floor(ctx.sampleRate * durationSec);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 1073741823.5 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) data[i] = rand();
  }
  return buf;
}

// Procedural lush stereo cathedral/concert hall impulse response (silky, airy, non-metallic)
function createHallImpulse(ctx, seconds = 3.2, decay = 2.4) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(2, len, sr);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 1073741823.5 - 1;
  };
  // Stereo decorrelated concert-hall early reflection tap times (ms)
  const erTaps = [
    [11, 0.52], [19, -0.44], [27, 0.38], [39, -0.33], [53, 0.28], [71, -0.22]
  ];

  for (let ch = 0; ch < 2; ch++) {
    const out = buf.getChannelData(ch);
    let lp = 0;
    let lp2 = 0;
    const chOffset = ch === 0 ? 0 : 3.5;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      // Smooth fade-in over first 18ms for silky bloom + exponential hall decay
      const attack = Math.min(1, i / (sr * 0.018));
      const env = Math.pow(1 - t, decay) * attack;
      // Airy bright start gently warming over the tail
      const coeff = 0.42 * (1 - t * 0.68) + 0.06;
      const white = rand();
      lp += coeff * (white - lp);
      lp2 += coeff * 0.9 * (lp - lp2);
      out[i] = lp2 * 1.38 * env;
    }
    for (const [ms, amp] of erTaps) {
      const idx = Math.floor(((ms + chOffset) / 1000) * sr);
      if (idx > 0 && idx < len - 2) {
        const sign = ch === 0 ? 1 : -1;
        out[idx] += amp * sign * 0.35;
        out[idx + 1] += amp * sign * 0.18;
      }
    }
  }
  return buf;
}

// ── Persistent Voice Builders ──────────────────────────────────────────────

function buildKickVoice(ctx, dest) {
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = 44;

  const env = ctx.createGain();
  env.gain.value = EPS;

  const shaper = ctx.createWaveShaper();
  shaper.curve = makeSaturationCurve(0.3);

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 5500;

  osc.connect(env);
  env.connect(shaper);
  shaper.connect(lp);
  lp.connect(dest);

  // Transient click voice
  const clickOsc = ctx.createOscillator();
  clickOsc.type = 'triangle';
  clickOsc.frequency.value = 2200;
  const clickGain = ctx.createGain();
  clickGain.gain.value = EPS;
  clickOsc.connect(clickGain);
  clickGain.connect(dest);

  osc.start(0);
  clickOsc.start(0);

  return { osc, env, shaper, clickOsc, clickGain, lastDrive: 0.3 };
}

function buildDrumKit(ctx, dest, noiseBuffer) {
  const makeNoise = () => {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    src.start(0);
    return src;
  };

  // Clap
  const clapNoise = makeNoise();
  const clapBp = ctx.createBiquadFilter();
  clapBp.type = 'bandpass';
  clapBp.frequency.value = 1250;
  clapBp.Q.value = 1.35;
  const clapHp = ctx.createBiquadFilter();
  clapHp.type = 'highpass';
  clapHp.frequency.value = 420;
  const clapGain = ctx.createGain();
  clapGain.gain.value = EPS;
  clapNoise.connect(clapBp);
  clapBp.connect(clapHp);
  clapHp.connect(clapGain);
  clapGain.connect(dest);

  // Closed Hat
  const chNoise = makeNoise();
  const chHp = ctx.createBiquadFilter();
  chHp.type = 'highpass';
  chHp.frequency.value = 7600;
  const chGain = ctx.createGain();
  chGain.gain.value = EPS;
  const chPan = ctx.createStereoPanner();
  chPan.pan.value = 0.14;
  chNoise.connect(chHp);
  chHp.connect(chGain);
  chGain.connect(chPan);
  chPan.connect(dest);

  // Open Hat
  const ohNoise = makeNoise();
  const ohHp = ctx.createBiquadFilter();
  ohHp.type = 'highpass';
  ohHp.frequency.value = 6400;
  const ohRing = ctx.createOscillator();
  ohRing.type = 'square';
  ohRing.frequency.value = 612;
  const ohRingGain = ctx.createGain();
  ohRingGain.gain.value = 0.14;
  const ohGain = ctx.createGain();
  ohGain.gain.value = EPS;
  const ohPan = ctx.createStereoPanner();
  ohPan.pan.value = -0.18;
  ohNoise.connect(ohHp);
  ohRing.connect(ohRingGain);
  ohRingGain.connect(ohHp);
  ohHp.connect(ohGain);
  ohGain.connect(ohPan);
  ohPan.connect(dest);
  ohRing.start(0);

  // Perc / Techno Rim
  const percOsc = ctx.createOscillator();
  percOsc.type = 'triangle';
  percOsc.frequency.value = 440;
  const percBp = ctx.createBiquadFilter();
  percBp.type = 'bandpass';
  percBp.frequency.value = 980;
  percBp.Q.value = 2.2;
  const percGain = ctx.createGain();
  percGain.gain.value = EPS;
  const percPan = ctx.createStereoPanner();
  percPan.pan.value = 0.28;
  percOsc.connect(percBp);
  percBp.connect(percGain);
  percGain.connect(percPan);
  percPan.connect(dest);
  percOsc.start(0);

  return {
    clap: { bp: clapBp, gain: clapGain },
    ch: { hp: chHp, gain: chGain },
    oh: { hp: ohHp, gain: ohGain },
    perc: { osc: percOsc, bp: percBp, gain: percGain }
  };
}

function buildBassVoice(ctx, dest) {
  const subOsc = ctx.createOscillator();
  subOsc.type = 'sine';
  subOsc.frequency.value = 43.65;
  const subGain = ctx.createGain();
  subGain.gain.value = 0.58;

  const saw1 = ctx.createOscillator();
  saw1.type = 'sawtooth';
  saw1.frequency.value = 43.65;
  saw1.detune.value = -9;

  const saw2 = ctx.createOscillator();
  saw2.type = 'sawtooth';
  saw2.frequency.value = 43.65;
  saw2.detune.value = 9;

  const sawMix = ctx.createGain();
  sawMix.gain.value = 0.44;

  // Cascaded 24dB/oct analog-style lowpass filter
  const lp1 = ctx.createBiquadFilter();
  lp1.type = 'lowpass';
  lp1.frequency.value = 240;
  lp1.Q.value = 2.6;

  const lp2 = ctx.createBiquadFilter();
  lp2.type = 'lowpass';
  lp2.frequency.value = 260;
  lp2.Q.value = 1.8;

  const shaper = ctx.createWaveShaper();
  shaper.curve = makeSaturationCurve(0.26);

  const amp = ctx.createGain();
  amp.gain.value = EPS;

  saw1.connect(sawMix);
  saw2.connect(sawMix);
  sawMix.connect(lp1);
  lp1.connect(lp2);
  lp2.connect(shaper);
  shaper.connect(amp);
  subOsc.connect(subGain);
  subGain.connect(amp);
  amp.connect(dest);

  subOsc.start(0);
  saw1.start(0);
  saw2.start(0);

  return { subOsc, subGain, saw1, saw2, lp1, lp2, shaper, amp, lastDrive: 0.26 };
}

function buildArpPool(ctx, dest, poolSize = 4) {
  const voices = [];
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 180;
  hp.connect(dest);

  for (let i = 0; i < poolSize; i++) {
    const sawL = ctx.createOscillator();
    sawL.type = 'sawtooth';
    sawL.frequency.value = 220;
    const sawR = ctx.createOscillator();
    sawR.type = 'sawtooth';
    sawR.frequency.value = 220;
    const shimmerOsc = ctx.createOscillator();
    shimmerOsc.type = 'triangle';
    shimmerOsc.frequency.value = 440;

    const gL = ctx.createGain();
    gL.gain.value = 0.46;
    const gR = ctx.createGain();
    gR.gain.value = 0.46;
    const gShim = ctx.createGain();
    gShim.gain.value = 0.1;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 800;
    filter.Q.value = 3.8;

    const amp = ctx.createGain();
    amp.gain.value = EPS;

    const pan = ctx.createStereoPanner();
    pan.pan.value = i % 2 === 0 ? -0.26 : 0.26;

    sawL.connect(gL);
    sawR.connect(gR);
    shimmerOsc.connect(gShim);
    gL.connect(filter);
    gR.connect(filter);
    gShim.connect(filter);
    filter.connect(amp);
    amp.connect(pan);
    pan.connect(hp);

    sawL.start(0);
    sawR.start(0);
    shimmerOsc.start(0);

    voices.push({ sawL, sawR, shimmerOsc, gShim, filter, amp });
  }
  return { voices, cursor: 0 };
}

function buildPadPool(ctx, dest, poolSize = 8) {
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 155;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 980;
  lp.Q.value = 1.7;
  hp.connect(lp);
  lp.connect(dest);

  const voices = [];
  for (let i = 0; i < poolSize; i++) {
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = 220;
    const tri = ctx.createOscillator();
    tri.type = 'triangle';
    tri.frequency.value = 220;

    const amp = ctx.createGain();
    amp.gain.value = EPS;
    const pan = ctx.createStereoPanner();
    pan.pan.value = ((i % 4) / 3) * 1.1 - 0.55;

    saw.connect(amp);
    tri.connect(amp);
    amp.connect(pan);
    pan.connect(hp);

    saw.start(0);
    tri.start(0);
    voices.push({ saw, tri, amp });
  }
  return { voices, lp, cursor: 0 };
}

function buildLeadVoice(ctx, dest) {
  const saw1 = ctx.createOscillator();
  saw1.type = 'sawtooth';
  saw1.frequency.value = 440;
  const saw2 = ctx.createOscillator();
  saw2.type = 'sawtooth';
  saw2.frequency.value = 440;
  const sub = ctx.createOscillator();
  sub.type = 'triangle';
  sub.frequency.value = 220;

  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5.2;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = 7;
  lfo.connect(lfoGain);
  lfoGain.connect(saw1.detune);
  lfoGain.connect(saw2.detune);

  const g1 = ctx.createGain();
  g1.gain.value = 0.44;
  const g2 = ctx.createGain();
  g2.gain.value = 0.44;
  const gSub = ctx.createGain();
  gSub.gain.value = 0.24;

  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 2200;
  lp.Q.value = 2.9;

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 210;

  const shaper = ctx.createWaveShaper();
  shaper.curve = makeSaturationCurve(0.16);

  const amp = ctx.createGain();
  amp.gain.value = EPS;

  saw1.connect(g1);
  saw2.connect(g2);
  sub.connect(gSub);
  g1.connect(lp);
  g2.connect(lp);
  gSub.connect(lp);
  lp.connect(hp);
  hp.connect(shaper);
  shaper.connect(amp);
  amp.connect(dest);

  saw1.start(0);
  saw2.start(0);
  sub.start(0);
  lfo.start(0);

  return { saw1, saw2, sub, lfoGain, lp, amp };
}

function buildFxVoices(ctx, dest, noiseBuffer) {
  // Impact sub + crash
  const sub = ctx.createOscillator();
  sub.type = 'sine';
  sub.frequency.value = 60;
  const subGain = ctx.createGain();
  subGain.gain.value = EPS;
  sub.connect(subGain);
  subGain.connect(dest);
  sub.start(0);

  const crashNoise = ctx.createBufferSource();
  crashNoise.buffer = noiseBuffer;
  crashNoise.loop = true;
  const crashBp = ctx.createBiquadFilter();
  crashBp.type = 'bandpass';
  crashBp.frequency.value = 2400;
  crashBp.Q.value = 0.7;
  const crashGain = ctx.createGain();
  crashGain.gain.value = EPS;
  crashNoise.connect(crashBp);
  crashBp.connect(crashGain);
  crashGain.connect(dest);
  crashNoise.start(0);

  // Riser noise + tension saw
  const riserNoise = ctx.createBufferSource();
  riserNoise.buffer = noiseBuffer;
  riserNoise.loop = true;
  const riserBp = ctx.createBiquadFilter();
  riserBp.type = 'bandpass';
  riserBp.frequency.value = 400;
  riserBp.Q.value = 2.6;
  const riserGain = ctx.createGain();
  riserGain.gain.value = EPS;
  riserNoise.connect(riserBp);
  riserBp.connect(riserGain);
  riserGain.connect(dest);
  riserNoise.start(0);

  const riserOsc = ctx.createOscillator();
  riserOsc.type = 'sawtooth';
  riserOsc.frequency.value = 174.61;
  const riserLp = ctx.createBiquadFilter();
  riserLp.type = 'lowpass';
  riserLp.frequency.value = 600;
  const riserOscGain = ctx.createGain();
  riserOscGain.gain.value = EPS;
  riserOsc.connect(riserLp);
  riserLp.connect(riserOscGain);
  riserOscGain.connect(dest);
  riserOsc.start(0);

  return {
    impact: { sub, subGain, crashBp, crashGain },
    riser: { bp: riserBp, gain: riserGain, osc: riserOsc, lp: riserLp, oscGain: riserOscGain }
  };
}

// ── Shared Audio Graph (Live + Offline Identical) ──────────────────────────

export function createAudioGraph(ctx, song, { enableAnalyser = false } = {}) {
  const bpm = song.bpm || 126;
  const beatSec = 60 / bpm;
  const masterCfg = song.master || {};
  const isStemProject = Array.isArray(song.audioTracks) && song.audioTracks.length > 0;

  // Master Bus: Sum -> Sub-HPF -> Analog Warmth -> Glue Comp -> Limiter -> Gain -> Dest
  // Pre-mastered multi-stem projects get transparent wide-dynamic mastering headroom.
  const masterSum = ctx.createGain();
  masterSum.gain.value = isStemProject ? 0.84 : 0.52;

  const masterHp = ctx.createBiquadFilter();
  masterHp.type = 'highpass';
  masterHp.frequency.value = isStemProject ? 24 : 28;
  masterHp.Q.value = 0.7;

  const masterDrive = ctx.createWaveShaper();
  masterDrive.curve = makeSaturationCurve(masterCfg.drive ?? (isStemProject ? 0 : 0.14));
  masterDrive.oversample = '2x';

  // Audiophile Mastering Tone & Anti-Harshness Chain for multi-stem playback
  const masterSubWarm = ctx.createBiquadFilter();
  masterSubWarm.type = 'lowshelf';
  masterSubWarm.frequency.value = 58;
  masterSubWarm.gain.value = isStemProject ? 0.55 : 0;

  const masterDeHarsh = ctx.createBiquadFilter();
  masterDeHarsh.type = 'peaking';
  masterDeHarsh.frequency.value = 3350;
  masterDeHarsh.Q.value = 1.35;
  masterDeHarsh.gain.value = isStemProject ? -0.95 : 0;

  const masterAir = ctx.createBiquadFilter();
  masterAir.type = 'highshelf';
  masterAir.frequency.value = 12000;
  masterAir.gain.value = isStemProject ? 0.85 : 0;

  const masterComp = ctx.createDynamicsCompressor();
  masterComp.threshold.value = isStemProject ? -10 : -14;
  masterComp.knee.value = isStemProject ? 20 : 12;
  masterComp.ratio.value = isStemProject ? 1.35 : 2.4;
  masterComp.attack.value = isStemProject ? 0.022 : 0.012;
  masterComp.release.value = isStemProject ? 0.18 : 0.16;

  const masterLimiter = ctx.createDynamicsCompressor();
  masterLimiter.threshold.value = isStemProject ? -1.0 : -1.5;
  masterLimiter.knee.value = isStemProject ? 2.0 : 1.0;
  masterLimiter.ratio.value = isStemProject ? 12 : 14;
  masterLimiter.attack.value = isStemProject ? 0.002 : 0.003;
  masterLimiter.release.value = 0.075;

  const masterGain = ctx.createGain();
  masterGain.gain.value = clamp(masterCfg.gain ?? 0.9, 0, 1.4);

  let analyser = null;
  let leftAnalyser = null;
  let rightAnalyser = null;
  let masterBypass = false;
  let lastMasterDriveKey = Math.round(clamp(masterCfg.drive ?? (isStemProject ? 0 : 0.14), 0, 1) * 100);
  masterSum.connect(masterHp);
  masterHp.connect(masterDrive);
  masterDrive.connect(masterSubWarm);
  masterSubWarm.connect(masterDeHarsh);
  masterDeHarsh.connect(masterAir);
  masterAir.connect(masterComp);
  masterComp.connect(masterLimiter);
  masterLimiter.connect(masterGain);

  if (enableAnalyser) {
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;
    masterGain.connect(analyser);
    analyser.connect(ctx.destination);

    const splitter = ctx.createChannelSplitter(2);
    leftAnalyser = ctx.createAnalyser();
    leftAnalyser.fftSize = 512;
    leftAnalyser.smoothingTimeConstant = 0.65;
    rightAnalyser = ctx.createAnalyser();
    rightAnalyser.fftSize = 512;
    rightAnalyser.smoothingTimeConstant = 0.65;
    masterGain.connect(splitter);
    splitter.connect(leftAnalyser, 0);
    splitter.connect(rightAnalyser, 1);
  } else {
    masterGain.connect(ctx.destination);
  }

  // Global Concert/Cathedral Hall Reverb Send Bus
  const reverbInput = ctx.createGain();
  const reverbPreDelay = ctx.createDelay(0.2);
  reverbPreDelay.delayTime.value = isStemProject ? 0.032 : 0.022;

  const reverbHp = ctx.createBiquadFilter();
  reverbHp.type = 'highpass';
  reverbHp.frequency.value = 160;

  const reverbLp = ctx.createBiquadFilter();
  reverbLp.type = 'lowpass';
  reverbLp.frequency.value = isStemProject ? 9200 : 5200;

  const convolver = ctx.createConvolver();
  convolver.buffer = createHallImpulse(ctx, clamp(masterCfg.reverbDecay ?? (isStemProject ? 3.2 : 2.0), 1.0, 4.0), 2.35);

  const reverbReturn = ctx.createGain();
  reverbReturn.gain.value = clamp(masterCfg.reverbReturn ?? 0.62, 0, 1.5);

  reverbInput.connect(reverbPreDelay);
  reverbPreDelay.connect(reverbHp);
  reverbHp.connect(reverbLp);
  reverbLp.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(masterSum);

  // Global Tempo-Synced Stereo Ping-Pong Delay Bus (dotted 8th = 0.75 beat)
  const delayInput = ctx.createGain();
  const delayTimeSec = clamp(beatSec * 0.75, 0.08, 1.8);

  const delayL = ctx.createDelay(2.0);
  const delayR = ctx.createDelay(2.0);
  delayL.delayTime.value = delayTimeSec;
  delayR.delayTime.value = delayTimeSec;

  const delayFbL = ctx.createGain();
  const delayFbR = ctx.createGain();
  const fbAmt = clamp(masterCfg.delayFeedback ?? 0.42, 0, 0.78);
  delayFbL.gain.value = fbAmt;
  delayFbR.gain.value = fbAmt;

  const delayFilter = ctx.createBiquadFilter();
  delayFilter.type = 'bandpass';
  delayFilter.frequency.value = 1650;
  delayFilter.Q.value = 0.65;

  const panL = ctx.createStereoPanner();
  const panR = ctx.createStereoPanner();
  panL.pan.value = -0.78;
  panR.pan.value = 0.78;

  const delayReturn = ctx.createGain();
  delayReturn.gain.value = clamp(masterCfg.delayReturn ?? 0.52, 0, 1.5);

  delayInput.connect(delayFilter);
  delayFilter.connect(delayL);
  delayL.connect(panL);
  panL.connect(delayReturn);
  delayL.connect(delayFbL);
  delayFbL.connect(delayR);
  delayR.connect(panR);
  panR.connect(delayReturn);
  delayR.connect(delayFbR);
  delayFbR.connect(delayL);
  delayReturn.connect(masterSum);

  // Shared Noise & FX Bus
  const noiseBuffer = createNoiseBuffer(ctx, 4.0);
  const fxBus = ctx.createGain();
  fxBus.gain.value = 0.82;
  fxBus.connect(masterSum);
  fxBus.connect(reverbInput);

  // Per-Track Channel Strips with 3-Band Parametric EQ + Low Cut
  const channels = {};
  for (const id of TRACK_IDS) {
    const tr = song.tracks[id] || {};
    const eq = tr.eq || {};
    const input = ctx.createGain();

    const eqHp = ctx.createBiquadFilter();
    eqHp.type = 'highpass';
    eqHp.frequency.value = clamp(eq.lowCut ?? (id === 'kick' || id === 'bass' ? 24 : 120), 20, 1200);
    eqHp.Q.value = 0.72;

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 120;
    eqLow.gain.value = clamp(eq.low ?? 0, -12, 12);

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 1250;
    eqMid.Q.value = 1.05;
    eqMid.gain.value = clamp(eq.mid ?? 0, -12, 12);

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 6200;
    eqHigh.gain.value = clamp(eq.high ?? 0, -12, 12);

    const sidechainGain = ctx.createGain();
    sidechainGain.gain.value = 1.0;

    const fader = ctx.createGain();
    fader.gain.value = tr.gain ?? 0.8;

    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(tr.pan ?? 0, -1, 1);

    const reverbSend = ctx.createGain();
    reverbSend.gain.value = clamp(tr.reverb ?? 0, 0, 1.2);

    const delaySend = ctx.createGain();
    delaySend.gain.value = clamp(tr.delay ?? 0, 0, 1.2);

    input.connect(eqHp);
    eqHp.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(sidechainGain);
    sidechainGain.connect(fader);
    fader.connect(panner);
    panner.connect(masterSum);
    fader.connect(reverbSend);
    reverbSend.connect(reverbInput);
    fader.connect(delaySend);
    delaySend.connect(delayInput);

    channels[id] = { input, eqHp, eqLow, eqMid, eqHigh, sidechainGain, fader, panner, reverbSend, delaySend };
  }

  // Per-AudioTrack (Vocal & Stem) Channel Strips with Lowpass + 3-Band EQ + Sidechain + Sends
  const audioChannels = {};
  const audioTracksList = Array.isArray(song.audioTracks) ? song.audioTracks : [];
  for (const at of audioTracksList) {
    if (!at?.id) continue;
    const eq = at.eq || {};
    const input = ctx.createGain();

    const lpFilter = ctx.createBiquadFilter();
    lpFilter.type = 'lowpass';
    const rawCut = clamp(at.cutoff ?? 20000, 200, 20000);
    lpFilter.frequency.value = rawCut >= 19500 ? Math.min(22000, ctx.sampleRate * 0.46) : rawCut;
    lpFilter.Q.value = clamp(at.resonance ?? 0.7, 0.5, 10);

    const eqHp = ctx.createBiquadFilter();
    eqHp.type = 'highpass';
    eqHp.frequency.value = clamp(eq.lowCut ?? (at.id === 'vocals' ? 110 : 28), 20, 1200);
    eqHp.Q.value = 0.72;

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 120;
    eqLow.gain.value = clamp(eq.low ?? 0, -12, 12);

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = at.id === 'vocals' ? 2800 : 1800;
    eqMid.Q.value = at.id === 'vocals' ? 0.85 : 1.0;
    eqMid.gain.value = clamp(eq.mid ?? 0, -12, 12);

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = at.id === 'vocals' ? 6200 : 6800;
    eqHigh.gain.value = clamp(eq.high ?? 0, -12, 12);

    const sidechainGain = ctx.createGain();
    sidechainGain.gain.value = 1.0;

    const fader = ctx.createGain();
    fader.gain.value = clamp(at.gain ?? 0.9, 0, 1.5);

    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(at.pan ?? 0, -1, 1);

    const reverbSend = ctx.createGain();
    reverbSend.gain.value = clamp(at.reverb ?? 0, 0, 1.2);

    const delaySend = ctx.createGain();
    delaySend.gain.value = clamp(at.delay ?? 0, 0, 1.2);

    input.connect(lpFilter);
    lpFilter.connect(eqHp);
    eqHp.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(sidechainGain);
    sidechainGain.connect(fader);
    fader.connect(panner);
    panner.connect(masterSum);
    fader.connect(reverbSend);
    reverbSend.connect(reverbInput);
    fader.connect(delaySend);
    delaySend.connect(delayInput);

    audioChannels[at.id] = { input, lpFilter, eqHp, eqLow, eqMid, eqHigh, sidechainGain, fader, panner, reverbSend, delaySend };
  }

  // Persistent Instrument Voices (allocated ONCE per graph!)
  const voices = {
    kick: buildKickVoice(ctx, channels.kick.input),
    drums: buildDrumKit(ctx, channels.drums.input, noiseBuffer),
    bass: buildBassVoice(ctx, channels.bass.input),
    arp: buildArpPool(ctx, channels.arp.input, 4),
    pad: buildPadPool(ctx, channels.pad.input, 8),
    lead: buildLeadVoice(ctx, channels.lead.input),
    fx: buildFxVoices(ctx, fxBus, noiseBuffer)
  };

  const graph = {
    ctx,
    masterGain,
    satShaper: masterDrive,
    reverbReturn,
    delayReturn,
    delayL,
    delayR,
    delayFbL,
    delayFbR,
    channels,
    audioChannels,
    voices,
    analyser,
    leftAnalyser,
    rightAnalyser,
    setMasterBypass(bypassed, currentSong = song, now = ctx.currentTime) {
      masterBypass = Boolean(bypassed);
      const t = Math.max(0, now);
      const tc = 0.02;
      const m = currentSong?.master || {};
      if (masterBypass) {
        reverbReturn.gain.setTargetAtTime(0, t, tc);
        delayReturn.gain.setTargetAtTime(0, t, tc);
        masterDrive.curve = makeSaturationCurve(0);
        lastMasterDriveKey = 0;
      } else {
        reverbReturn.gain.setTargetAtTime(clamp(m.reverbReturn ?? 0.62, 0, 1.5), t, tc);
        delayReturn.gain.setTargetAtTime(clamp(m.delayReturn ?? 0.52, 0, 1.5), t, tc);
        const drv = clamp(m.drive ?? (isStemProject ? 0 : 0.14), 0, 1);
        const drvKey = Math.round(drv * 100);
        if (drvKey !== lastMasterDriveKey) {
          masterDrive.curve = makeSaturationCurve(drv);
          lastMasterDriveKey = drvKey;
        }
      }
    },
    syncFromSong(currentSong, now = ctx.currentTime) {
      const m = currentSong.master || {};
      const t = Math.max(0, now);
      const tc = 0.02;
      masterGain.gain.setTargetAtTime(clamp(m.gain ?? 0.9, 0, 1.4), t, tc);
      if (masterBypass) {
        reverbReturn.gain.setTargetAtTime(0, t, tc);
        delayReturn.gain.setTargetAtTime(0, t, tc);
      } else {
        reverbReturn.gain.setTargetAtTime(clamp(m.reverbReturn ?? 0.62, 0, 1.5), t, tc);
        delayReturn.gain.setTargetAtTime(clamp(m.delayReturn ?? 0.52, 0, 1.5), t, tc);
        const drv = clamp(m.drive ?? (isStemProject ? 0 : 0.14), 0, 1);
        const drvKey = Math.round(drv * 100);
        if (drvKey !== lastMasterDriveKey) {
          masterDrive.curve = makeSaturationCurve(drv);
          lastMasterDriveKey = drvKey;
        }
      }
      const fb = clamp(m.delayFeedback ?? 0.42, 0, 0.78);
      delayFbL.gain.setTargetAtTime(fb, t, tc);
      delayFbR.gain.setTargetAtTime(fb, t, tc);
      const dSec = clamp((60 / (currentSong.bpm || 126)) * 0.75, 0.08, 1.8);
      delayL.delayTime.setTargetAtTime(dSec, t, 0.04);
      delayR.delayTime.setTargetAtTime(dSec, t, 0.04);

      const curAudioTracks = Array.isArray(currentSong.audioTracks) ? currentSong.audioTracks : [];
      const anySolo = TRACK_IDS.some((id) => Boolean(currentSong.tracks[id]?.solo))
        || curAudioTracks.some((at) => Boolean(at?.solo));

      for (const id of TRACK_IDS) {
        const tr = currentSong.tracks[id] || {};
        const eq = tr.eq || {};
        const ch = channels[id];
        const audible = !tr.muted && (!anySolo || Boolean(tr.solo));
        ch.eqHp.frequency.setTargetAtTime(clamp(eq.lowCut ?? (id === 'kick' || id === 'bass' ? 24 : 120), 20, 1200), t, tc);
        ch.eqLow.gain.setTargetAtTime(clamp(eq.low ?? 0, -12, 12), t, tc);
        ch.eqMid.gain.setTargetAtTime(clamp(eq.mid ?? 0, -12, 12), t, tc);
        ch.eqHigh.gain.setTargetAtTime(clamp(eq.high ?? 0, -12, 12), t, tc);
        ch.fader.gain.setTargetAtTime(audible ? clamp(tr.gain ?? 0.8, 0, 1.5) : 0, t, tc);
        ch.panner.pan.setTargetAtTime(clamp(tr.pan ?? 0, -1, 1), t, tc);
        ch.reverbSend.gain.setTargetAtTime(audible ? clamp(tr.reverb ?? 0, 0, 1.2) : 0, t, tc);
        ch.delaySend.gain.setTargetAtTime(audible ? clamp(tr.delay ?? 0, 0, 1.2) : 0, t, tc);
      }

      for (const at of curAudioTracks) {
        const ch = audioChannels[at.id];
        if (!ch) continue;
        const eq = at.eq || {};
        const audible = !at.muted && (!anySolo || Boolean(at.solo));
        ch.lpFilter.frequency.setTargetAtTime(clamp(at.cutoff ?? 18000, 200, 20000), t, tc);
        ch.lpFilter.Q.setTargetAtTime(clamp(at.resonance ?? 0.8, 0.5, 10), t, tc);
        ch.eqHp.frequency.setTargetAtTime(clamp(eq.lowCut ?? (at.id === 'vocals' ? 110 : 28), 20, 1200), t, tc);
        ch.eqLow.gain.setTargetAtTime(clamp(eq.low ?? 0, -12, 12), t, tc);
        ch.eqMid.gain.setTargetAtTime(clamp(eq.mid ?? 0, -12, 12), t, tc);
        ch.eqHigh.gain.setTargetAtTime(clamp(eq.high ?? 0, -12, 12), t, tc);
        ch.fader.gain.setTargetAtTime(audible ? clamp(at.gain ?? 0.9, 0, 1.5) : 0, t, tc);
        ch.panner.pan.setTargetAtTime(clamp(at.pan ?? 0, -1, 1), t, tc);
        ch.reverbSend.gain.setTargetAtTime(audible ? clamp(at.reverb ?? 0, 0, 1.2) : 0, t, tc);
        ch.delaySend.gain.setTargetAtTime(audible ? clamp(at.delay ?? 0, 0, 1.2) : 0, t, tc);
      }
    },
    silenceAll(now = ctx.currentTime) {
      const t = Math.max(0, now);
      const stopParam = (p) => {
        p.cancelScheduledValues(t);
        p.setTargetAtTime(EPS, t, 0.015);
      };
      stopParam(voices.kick.env.gain);
      stopParam(voices.kick.clickGain.gain);
      stopParam(voices.drums.clap.gain.gain);
      stopParam(voices.drums.ch.gain.gain);
      stopParam(voices.drums.oh.gain.gain);
      stopParam(voices.drums.perc.gain.gain);
      stopParam(voices.bass.amp.gain);
      stopParam(voices.lead.amp.gain);
      voices.arp.voices.forEach((v) => stopParam(v.amp.gain));
      voices.pad.voices.forEach((v) => stopParam(v.amp.gain));
      stopParam(voices.fx.impact.subGain.gain);
      stopParam(voices.fx.impact.crashGain.gain);
      stopParam(voices.fx.riser.gain.gain);
      stopParam(voices.fx.riser.oscGain.gain);
    }
  };

  // Immediate initial channel gain setup (crucial for OfflineAudioContext at t=0)
  const anySolo = TRACK_IDS.some((id) => Boolean(song.tracks[id]?.solo))
    || audioTracksList.some((at) => Boolean(at?.solo));
  for (const id of TRACK_IDS) {
    const tr = song.tracks[id] || {};
    const ch = channels[id];
    const audible = !tr.muted && (!anySolo || Boolean(tr.solo));
    ch.fader.gain.value = audible ? clamp(tr.gain ?? 0.8, 0, 1.5) : 0;
    ch.reverbSend.gain.value = audible ? clamp(tr.reverb ?? 0, 0, 1.2) : 0;
    ch.delaySend.gain.value = audible ? clamp(tr.delay ?? 0, 0, 1.2) : 0;
  }
  for (const at of audioTracksList) {
    const ch = audioChannels[at.id];
    if (!ch) continue;
    const audible = !at.muted && (!anySolo || Boolean(at.solo));
    ch.fader.gain.value = audible ? clamp(at.gain ?? 0.9, 0, 1.5) : 0;
    ch.reverbSend.gain.value = audible ? clamp(at.reverb ?? 0, 0, 1.2) : 0;
    ch.delaySend.gain.value = audible ? clamp(at.delay ?? 0, 0, 1.2) : 0;
  }

  return graph;
}

// ── Trigger Routines (Sample-Accurate Automation on Persistent Voices) ─────

function applySidechainToGain(g, amount, curve, time, beatSec) {
  g.cancelScheduledValues(time);
  g.setValueAtTime(1.0, time);

  if (curve === 'pump') {
    const floor = Math.max(0.04, 1 - amount * 0.92);
    g.linearRampToValueAtTime(floor, time + 0.008);
    g.setValueAtTime(floor, time + beatSec * 0.22);
    g.exponentialRampToValueAtTime(1.0, time + clamp(beatSec * 0.72, 0.14, 0.52));
  } else if (curve === 'offbeat') {
    const floor = Math.max(0.05, 1 - amount * 0.88);
    g.linearRampToValueAtTime(floor, time + 0.006);
    g.setValueAtTime(floor, time + beatSec * 0.34);
    g.exponentialRampToValueAtTime(1.0, time + clamp(beatSec * 0.56, 0.12, 0.42));
  } else if (curve === 'gentle') {
    const floor = Math.max(0.18, 1 - amount * 0.62);
    g.linearRampToValueAtTime(floor, time + 0.014);
    g.exponentialRampToValueAtTime(1.0, time + clamp(beatSec * 0.5, 0.1, 0.4));
  } else {
    const floor = Math.max(0.06, 1 - amount * 0.86);
    g.linearRampToValueAtTime(floor, time + 0.006);
    g.exponentialRampToValueAtTime(1.0, time + clamp(beatSec * 0.38, 0.08, 0.32));
  }
}

function triggerSidechain(graph, song, time, beatSec) {
  for (const id of ['bass', 'arp', 'pad', 'lead']) {
    const tr = song.tracks[id];
    const amount = clamp(tr?.sidechain ?? 0, 0, 1);
    if (amount <= 0.01) continue;
    applySidechainToGain(graph.channels[id].sidechainGain.gain, amount, tr?.sidechainCurve || 'tight', time, beatSec);
  }
  const audioTracks = Array.isArray(song.audioTracks) ? song.audioTracks : [];
  for (const at of audioTracks) {
    const ch = graph.audioChannels?.[at.id];
    if (!ch) continue;
    const amount = clamp(at?.sidechain ?? 0, 0, 1);
    if (amount <= 0.01) continue;
    applySidechainToGain(ch.sidechainGain.gain, amount, at?.sidechainCurve || 'pump', time, beatSec);
  }
}

function triggerKick(graph, song, time, vel = 1.0, beatSec = 0.476) {
  const v = graph.voices.kick;
  const p = song.tracks.kick.synth || {};

  const startFreq = clamp(p.pitchStart ?? 158, 80, 320);
  const endFreq = clamp(p.pitchEnd ?? 43.65, 30, 80);
  const punchSec = clamp(p.punch ?? 0.048, 0.015, 0.12);
  const decaySec = clamp(p.decay ?? 0.38, 0.12, 0.75);
  const clickAmt = clamp(p.click ?? 0.32, 0, 1);
  const driveAmt = clamp(p.drive ?? 0.3, 0, 1);

  if (Math.abs(driveAmt - v.lastDrive) > 0.01) {
    v.shaper.curve = makeSaturationCurve(driveAmt);
    v.lastDrive = driveAmt;
  }

  v.osc.frequency.cancelScheduledValues(time);
  v.osc.frequency.setValueAtTime(startFreq, time);
  v.osc.frequency.exponentialRampToValueAtTime(endFreq * 1.45, time + punchSec * 0.45);
  v.osc.frequency.exponentialRampToValueAtTime(endFreq, time + punchSec);

  v.env.gain.cancelScheduledValues(time);
  v.env.gain.setValueAtTime(EPS, time);
  v.env.gain.linearRampToValueAtTime(vel * 1.15, time + 0.003);
  v.env.gain.exponentialRampToValueAtTime(vel * 0.42, time + decaySec * 0.42);
  v.env.gain.exponentialRampToValueAtTime(EPS, time + decaySec);

  if (clickAmt > 0.01) {
    v.clickOsc.frequency.cancelScheduledValues(time);
    v.clickOsc.frequency.setValueAtTime(2200, time);
    v.clickOsc.frequency.exponentialRampToValueAtTime(160, time + 0.012);
    v.clickGain.gain.cancelScheduledValues(time);
    v.clickGain.gain.setValueAtTime(vel * clickAmt * 0.52, time);
    v.clickGain.gain.exponentialRampToValueAtTime(EPS, time + 0.016);
  }

  const kickAudible = !song.tracks.kick.muted && (song.tracks.kick.gain ?? 0.9) > 0.05;
  if (kickAudible) {
    triggerSidechain(graph, song, time, beatSec);
  }
}

function triggerDrum(graph, song, lane, time, vel = 0.8) {
  const kit = graph.voices.drums;
  const p = song.tracks.drums.synth || {};

  if (lane === 'clap') {
    const decay = clamp(p.clapDecay ?? 0.21, 0.06, 0.55);
    const tone = clamp(p.clapTone ?? 1260, 600, 3200);
    kit.clap.bp.frequency.setValueAtTime(tone, time);
    const g = kit.clap.gain.gain;
    g.cancelScheduledValues(time);
    // 4-tap 909 clap flam bursts into crisp tail
    g.setValueAtTime(EPS, time);
    g.linearRampToValueAtTime(vel * 0.52, time + 0.002);
    g.exponentialRampToValueAtTime(vel * 0.08, time + 0.008);
    g.linearRampToValueAtTime(vel * 0.58, time + 0.011);
    g.exponentialRampToValueAtTime(vel * 0.09, time + 0.017);
    g.linearRampToValueAtTime(vel * 0.62, time + 0.02);
    g.exponentialRampToValueAtTime(vel * 0.12, time + 0.027);
    g.linearRampToValueAtTime(vel * 0.78, time + 0.031);
    g.exponentialRampToValueAtTime(EPS, time + 0.031 + decay);
    return;
  }

  if (lane === 'ch') {
    const decay = clamp(p.chDecay ?? 0.042, 0.015, 0.14);
    const tone = clamp(p.hatTone ?? 7600, 3500, 12000);
    kit.ch.hp.frequency.setValueAtTime(tone, time);
    const g = kit.ch.gain.gain;
    g.cancelScheduledValues(time);
    g.setValueAtTime(EPS, time);
    g.linearRampToValueAtTime(vel * 0.36, time + 0.0015);
    g.exponentialRampToValueAtTime(EPS, time + decay);
    // Classic hi-hat choke: closed hat softly chokes open hat
    kit.oh.gain.gain.cancelScheduledValues(time);
    kit.oh.gain.gain.setTargetAtTime(EPS, time, 0.008);
    return;
  }

  if (lane === 'oh') {
    const decay = clamp(p.ohDecay ?? 0.25, 0.08, 0.65);
    const tone = clamp(p.hatTone ?? 7600, 3500, 12000) * 0.85;
    kit.oh.hp.frequency.setValueAtTime(tone, time);
    const g = kit.oh.gain.gain;
    g.cancelScheduledValues(time);
    g.setValueAtTime(EPS, time);
    g.linearRampToValueAtTime(vel * 0.38, time + 0.002);
    g.exponentialRampToValueAtTime(EPS, time + decay);
    return;
  }

  if (lane === 'perc') {
    const pitch = clamp(p.percPitch ?? 460, 180, 1200);
    kit.perc.osc.frequency.cancelScheduledValues(time);
    kit.perc.osc.frequency.setValueAtTime(pitch * 1.45, time);
    kit.perc.osc.frequency.exponentialRampToValueAtTime(pitch * 0.52, time + 0.028);
    kit.perc.bp.frequency.setValueAtTime(pitch * 2.2, time);
    const g = kit.perc.gain.gain;
    g.cancelScheduledValues(time);
    g.setValueAtTime(EPS, time);
    g.linearRampToValueAtTime(vel * 0.44, time + 0.002);
    g.exponentialRampToValueAtTime(EPS, time + 0.075);
  }
}

function triggerBass(graph, song, time, freq, vel, durSec, filterMult = 1.0, overrides = null) {
  const v = graph.voices.bass;
  const p = song.tracks.bass.synth || {};

  const baseCutoff = clamp(
    overrides?.cutoff != null ? overrides.cutoff : (p.cutoff ?? 235) * filterMult,
    60, 7500
  );
  const envAmt = clamp(p.envAmount ?? 1220, 0, 6000);
  const res = clamp(overrides?.resonance != null ? overrides.resonance : (p.resonance ?? 4.2), 0.5, 16);
  const fDecay = clamp(p.decay ?? 0.14, 0.03, 0.6);
  const detune = clamp(p.detune ?? 9, 0, 35);
  const subMix = clamp(p.subMix ?? 0.62, 0, 1);
  const driveAmt = clamp(p.drive ?? 0.26, 0, 1);

  if (Math.abs(driveAmt - v.lastDrive) > 0.01) {
    v.shaper.curve = makeSaturationCurve(driveAmt);
    v.lastDrive = driveAmt;
  }

  v.subOsc.frequency.setValueAtTime(freq, time);
  v.saw1.frequency.setValueAtTime(freq, time);
  v.saw2.frequency.setValueAtTime(freq, time);
  v.saw1.detune.setValueAtTime(-detune, time);
  v.saw2.detune.setValueAtTime(detune, time);
  v.subGain.gain.setValueAtTime(subMix * 0.85, time);

  v.lp1.Q.setValueAtTime(res * 0.65, time);
  v.lp2.Q.setValueAtTime(res * 0.45, time);

  const peakCut1 = clamp(baseCutoff + envAmt * vel, 80, 11000);
  const peakCut2 = clamp(baseCutoff * 1.1 + envAmt * vel * 0.9, 80, 11000);
  v.lp1.frequency.cancelScheduledValues(time);
  v.lp1.frequency.setValueAtTime(peakCut1, time);
  v.lp1.frequency.exponentialRampToValueAtTime(Math.max(55, baseCutoff), time + fDecay);

  v.lp2.frequency.cancelScheduledValues(time);
  v.lp2.frequency.setValueAtTime(peakCut2, time);
  v.lp2.frequency.exponentialRampToValueAtTime(Math.max(55, baseCutoff), time + fDecay);

  const rel = Math.max(0.045, durSec);
  v.amp.gain.cancelScheduledValues(time);
  v.amp.gain.setValueAtTime(EPS, time);
  v.amp.gain.linearRampToValueAtTime(vel * 0.86, time + 0.004);
  v.amp.gain.setValueAtTime(vel * 0.72, time + rel * 0.68);
  v.amp.gain.exponentialRampToValueAtTime(EPS, time + rel + 0.035);
}

function triggerArp(graph, song, time, freq, vel, durSec, filterMult = 1.0, overrides = null) {
  const pool = graph.voices.arp;
  const v = pool.voices[pool.cursor % pool.voices.length];
  pool.cursor += 1;

  const p = song.tracks.arp.synth || {};
  const baseCutoff = clamp(
    overrides?.cutoff != null ? overrides.cutoff : (p.cutoff ?? 760) * filterMult,
    120, 11000
  );
  const envAmt = clamp(p.envAmount ?? 2950, 0, 9000);
  const res = clamp(overrides?.resonance != null ? overrides.resonance : (p.resonance ?? 3.8), 0.5, 16);
  const fDecay = clamp(p.decay ?? 0.22, 0.04, 0.9);
  const detune = clamp(p.detune ?? 13, 0, 40);
  const shimmer = clamp(p.shimmer ?? 0.24, 0, 0.8);

  v.sawL.frequency.setValueAtTime(freq, time);
  v.sawR.frequency.setValueAtTime(freq, time);
  v.shimmerOsc.frequency.setValueAtTime(freq * 2, time);
  v.sawL.detune.setValueAtTime(-detune, time);
  v.sawR.detune.setValueAtTime(detune, time);
  v.gShim.gain.setValueAtTime(shimmer * 0.34, time);

  v.filter.Q.setValueAtTime(res, time);
  v.filter.frequency.cancelScheduledValues(time);
  v.filter.frequency.setValueAtTime(clamp(baseCutoff + envAmt * vel, 180, 14500), time);
  v.filter.frequency.exponentialRampToValueAtTime(Math.max(110, baseCutoff), time + fDecay);

  const rel = Math.max(0.08, durSec + 0.08);
  v.amp.gain.cancelScheduledValues(time);
  v.amp.gain.setValueAtTime(EPS, time);
  v.amp.gain.linearRampToValueAtTime(vel * 0.52, time + 0.005);
  v.amp.gain.exponentialRampToValueAtTime(vel * 0.14, time + rel * 0.65);
  v.amp.gain.exponentialRampToValueAtTime(EPS, time + rel + 0.11);
}

function triggerPadChord(graph, song, time, freqs, vel, durSec, filterMult = 1.0, overrides = null) {
  const pool = graph.voices.pad;
  const p = song.tracks.pad.synth || {};

  const cutoff = clamp(
    overrides?.cutoff != null ? overrides.cutoff : (p.cutoff ?? 980) * filterMult,
    180, 9000
  );
  const res = clamp(overrides?.resonance != null ? overrides.resonance : (p.resonance ?? 1.7), 0.5, 10);
  const detune = clamp(p.detune ?? 16, 0, 40);
  const attack = clamp(p.attack ?? 0.78, 0.05, 3.0);
  const release = clamp(p.release ?? 1.4, 0.15, 3.2);

  pool.lp.Q.setValueAtTime(res, time);
  pool.lp.frequency.cancelScheduledValues(time);
  pool.lp.frequency.setValueAtTime(cutoff * 0.68, time);
  pool.lp.frequency.linearRampToValueAtTime(clamp(cutoff * 1.28, 220, 10000), time + Math.min(durSec * 0.65, attack + 1.3));
  pool.lp.frequency.linearRampToValueAtTime(cutoff * 0.78, time + durSec);

  const perNoteGain = (vel * 0.36) / Math.max(1, Math.sqrt(freqs.length));
  for (const f of freqs) {
    const v = pool.voices[pool.cursor % pool.voices.length];
    pool.cursor += 1;

    v.saw.frequency.setValueAtTime(f, time);
    v.tri.frequency.setValueAtTime(f, time);
    v.saw.detune.setValueAtTime(-detune, time);
    v.tri.detune.setValueAtTime(detune, time);

    v.amp.gain.cancelScheduledValues(time);
    v.amp.gain.setValueAtTime(EPS, time);
    v.amp.gain.linearRampToValueAtTime(perNoteGain, time + Math.min(attack, durSec * 0.6));
    v.amp.gain.setValueAtTime(perNoteGain * 0.88, time + durSec);
    v.amp.gain.exponentialRampToValueAtTime(EPS, time + durSec + release);
  }
}

function triggerLead(graph, song, time, freq, vel, durSec, filterMult = 1.0, overrides = null) {
  const v = graph.voices.lead;
  const p = song.tracks.lead.synth || {};

  const baseCutoff = clamp(
    overrides?.cutoff != null ? overrides.cutoff : (p.cutoff ?? 2250) * filterMult,
    240, 12000
  );
  const envAmt = clamp(p.envAmount ?? 2500, 0, 8000);
  const res = clamp(overrides?.resonance != null ? overrides.resonance : (p.resonance ?? 2.9), 0.5, 14);
  const detune = clamp(p.detune ?? 12, 0, 35);
  const attack = clamp(p.attack ?? 0.02, 0.003, 0.25);
  const release = clamp(p.release ?? 0.34, 0.05, 1.5);
  const vibrato = clamp(p.vibrato ?? 7, 0, 28);

  v.saw1.frequency.setValueAtTime(freq, time);
  v.saw2.frequency.setValueAtTime(freq, time);
  v.sub.frequency.setValueAtTime(freq * 0.5, time);
  v.saw1.detune.setValueAtTime(-detune, time);
  v.saw2.detune.setValueAtTime(detune, time);
  v.lfoGain.gain.setValueAtTime(vibrato, time);

  v.lp.Q.setValueAtTime(res, time);
  v.lp.frequency.cancelScheduledValues(time);
  v.lp.frequency.setValueAtTime(clamp(baseCutoff + envAmt * vel, 300, 15000), time);
  v.lp.frequency.exponentialRampToValueAtTime(Math.max(240, baseCutoff), time + Math.max(0.16, durSec * 0.7));

  v.amp.gain.cancelScheduledValues(time);
  v.amp.gain.setValueAtTime(EPS, time);
  v.amp.gain.linearRampToValueAtTime(vel * 0.54, time + attack);
  v.amp.gain.setValueAtTime(vel * 0.44, time + Math.max(attack + 0.01, durSec));
  v.amp.gain.exponentialRampToValueAtTime(EPS, time + durSec + release);
}

function triggerImpact(graph, time) {
  const fx = graph.voices.fx.impact;
  fx.sub.frequency.cancelScheduledValues(time);
  fx.sub.frequency.setValueAtTime(98, time);
  fx.sub.frequency.exponentialRampToValueAtTime(32, time + 1.35);

  fx.subGain.gain.cancelScheduledValues(time);
  fx.subGain.gain.setValueAtTime(EPS, time);
  fx.subGain.gain.linearRampToValueAtTime(0.54, time + 0.006);
  fx.subGain.gain.exponentialRampToValueAtTime(EPS, time + 1.55);

  fx.crashBp.frequency.cancelScheduledValues(time);
  fx.crashBp.frequency.setValueAtTime(4200, time);
  fx.crashBp.frequency.exponentialRampToValueAtTime(650, time + 1.8);

  fx.crashGain.gain.cancelScheduledValues(time);
  fx.crashGain.gain.setValueAtTime(EPS, time);
  fx.crashGain.gain.linearRampToValueAtTime(0.32, time + 0.008);
  fx.crashGain.gain.exponentialRampToValueAtTime(EPS, time + 1.9);
}

function triggerRiser(graph, time, durSec) {
  const fx = graph.voices.fx.riser;

  fx.bp.frequency.cancelScheduledValues(time);
  fx.bp.frequency.setValueAtTime(220, time);
  fx.bp.frequency.exponentialRampToValueAtTime(7600, time + durSec);

  fx.gain.gain.cancelScheduledValues(time);
  fx.gain.gain.setValueAtTime(EPS, time);
  fx.gain.gain.exponentialRampToValueAtTime(0.28, time + durSec * 0.95);
  fx.gain.gain.linearRampToValueAtTime(EPS, time + durSec);

  fx.osc.frequency.cancelScheduledValues(time);
  fx.osc.frequency.setValueAtTime(174.61, time);
  fx.osc.frequency.exponentialRampToValueAtTime(698.46, time + durSec);

  fx.lp.frequency.cancelScheduledValues(time);
  fx.lp.frequency.setValueAtTime(400, time);
  fx.lp.frequency.exponentialRampToValueAtTime(3200, time + durSec);

  fx.oscGain.gain.cancelScheduledValues(time);
  fx.oscGain.gain.setValueAtTime(EPS, time);
  fx.oscGain.gain.exponentialRampToValueAtTime(0.11, time + durSec * 0.94);
  fx.oscGain.gain.linearRampToValueAtTime(EPS, time + durSec);
}

// ── Arrangement Flattening & Step Scheduling ───────────────────────────────

export function buildSectionTimeline(song) {
  const timeline = [];
  let barCursor = 0;
  (song.arrangement || []).forEach((sec, index) => {
    const bars = sec.bars || 4;
    timeline.push({
      index,
      name: sec.name || `Section ${index + 1}`,
      color: sec.color || '#f59e0b',
      startBar: barCursor,
      endBar: barCursor + bars,
      bars,
      tracks: sec.tracks || {},
      filterStart: sec.filterStart ?? 1.0,
      filterEnd: sec.filterEnd ?? (sec.filterStart ?? 1.0),
      riser: Boolean(sec.riser),
      impact: Boolean(sec.impact)
    });
    barCursor += bars;
  });
  return timeline;
}

function findSectionForBar(timeline, bar) {
  for (const sec of timeline) {
    if (bar >= sec.startBar && bar < sec.endBar) return sec;
  }
  return timeline[timeline.length - 1] || null;
}

function applyChannelAutomation(graph, song, exactBar, time) {
  if (!Array.isArray(song.automation) || song.automation.length === 0) return;
  const audioTracks = Array.isArray(song.audioTracks) ? song.audioTracks : [];
  const anySolo = TRACK_IDS.some((id) => Boolean(song.tracks[id]?.solo))
    || audioTracks.some((at) => Boolean(at?.solo));

  for (const lane of song.automation) {
    if (!lane || lane.enabled === false) continue;
    const scope = lane.scope;
    const val = scope
      ? evaluateAutomationLane(lane, exactBar)
      : evaluateAutomation(song, lane.track, lane.param, exactBar);
    if (val === null) continue;

    if (scope === 'master' || (!scope && lane.track === 'master')) {
      if (lane.track !== 'master') continue;
      if (lane.param === 'gain') graph.masterGain.gain.setTargetAtTime(clamp(val, 0, 1.4), time, 0.02);
      else if (lane.param === 'reverb') graph.reverbReturn.gain.setTargetAtTime(clamp(val, 0, 1.5), time, 0.02);
      else if (lane.param === 'delay') graph.delayReturn.gain.setTargetAtTime(clamp(val, 0, 1.5), time, 0.02);
      continue;
    }

    const applyAudio = () => {
      const audioCh = graph.audioChannels?.[lane.track];
      if (!audioCh) return false;
      const at = audioTracks.find((x) => x.id === lane.track);
      const audible = at && !at.muted && (!anySolo || Boolean(at.solo));
      if (lane.param === 'cutoff') audioCh.lpFilter.frequency.setTargetAtTime(clamp(val, 200, 20000), time, 0.02);
      else if (lane.param === 'resonance') audioCh.lpFilter.Q.setTargetAtTime(clamp(val, 0.5, 10), time, 0.02);
      else if (lane.param === 'gain') audioCh.fader.gain.setTargetAtTime(audible ? clamp(val, 0, 1.5) : 0, time, 0.02);
      else if (lane.param === 'reverb') audioCh.reverbSend.gain.setTargetAtTime(audible ? clamp(val, 0, 1.2) : 0, time, 0.02);
      else if (lane.param === 'delay') audioCh.delaySend.gain.setTargetAtTime(audible ? clamp(val, 0, 1.2) : 0, time, 0.02);
      return true;
    };

    const applySynth = () => {
      if (lane.param !== 'gain' && lane.param !== 'reverb' && lane.param !== 'delay') return;
      const tr = song.tracks[lane.track];
      const ch = graph.channels[lane.track];
      if (!tr || !ch) return;
      const audible = !tr.muted && (!anySolo || Boolean(tr.solo));
      const v = audible ? val : 0;
      if (lane.param === 'gain') ch.fader.gain.setTargetAtTime(clamp(v, 0, 1.5), time, 0.02);
      else if (lane.param === 'reverb') ch.reverbSend.gain.setTargetAtTime(clamp(v, 0, 1.2), time, 0.02);
      else if (lane.param === 'delay') ch.delaySend.gain.setTargetAtTime(clamp(v, 0, 1.2), time, 0.02);
    };

    if (scope === 'audio') {
      applyAudio();
      continue;
    }
    if (scope === 'synth') {
      applySynth();
      continue;
    }
    if (applyAudio()) continue;
    applySynth();
  }
}

function scheduleStepEvents(graph, song, sec, barInSection, stepInBar, time, stepSec, beatSec, onHit) {
  const exactBar = sec.startBar + barInSection + stepInBar / 16;
  const progress = sec.bars > 0 ? (barInSection + stepInBar / 16) / sec.bars : 0;
  const filterMult = sec.filterStart + (sec.filterEnd - sec.filterStart) * progress;

  applyChannelAutomation(graph, song, exactBar, time);

  // Section-level Transition FX
  if (barInSection === 0 && stepInBar === 0 && sec.impact) {
    triggerImpact(graph, time);
  }
  const riserBars = Math.min(4, sec.bars);
  if (sec.riser && barInSection === sec.bars - riserBars && stepInBar === 0) {
    triggerRiser(graph, time, riserBars * 16 * stepSec);
  }

  // 1. Kick (plus beat-synced sidechain pulse for stem-based songs)
  let kickFired = false;
  const kickPatName = sec.tracks.kick;
  if (kickPatName) {
    const pat = song.tracks.kick?.patterns?.[kickPatName];
    const vel = pat?.[stepInBar] || 0;
    if (vel > 0) {
      triggerKick(graph, song, time, vel, beatSec);
      kickFired = true;
      onHit?.('kick', vel);
    }
  }
  if (!kickFired && stepInBar % 4 === 0 && Array.isArray(song.audioTracks) && song.audioTracks.length > 0) {
    triggerSidechain(graph, song, time, beatSec);
  }

  // 2. Drums
  const drumPatName = sec.tracks.drums;
  if (drumPatName) {
    const pat = song.tracks.drums?.patterns?.[drumPatName];
    if (pat) {
      let drumHit = 0;
      for (const lane of ['clap', 'ch', 'oh', 'perc']) {
        const vel = pat[lane]?.[stepInBar] || 0;
        if (vel > 0) {
          triggerDrum(graph, song, lane, time, vel);
          drumHit = Math.max(drumHit, vel);
        }
      }
      if (drumHit > 0) onHit?.('drums', drumHit);
    }
  }

  // 3. Bass, Arp, Lead
  for (const id of ['bass', 'arp', 'lead']) {
    const patName = sec.tracks[id];
    if (!patName) continue;
    const pat = song.tracks[id]?.patterns?.[patName];
    if (!Array.isArray(pat)) continue;

    const patBars = pat.length === 32 ? 2 : 1;
    const idx = (barInSection % patBars) * 16 + stepInBar;
    const cell = pat[idx];
    if (!cell) continue;

    const noteStr = typeof cell === 'string' ? cell : cell.note;
    const freq = noteToFreq(noteStr);
    if (!freq) continue;

    const vel = typeof cell === 'object' && cell.vel !== undefined ? cell.vel : 0.85;
    const lenSteps = typeof cell === 'object' && cell.len !== undefined ? cell.len : 0.85;
    const durSec = lenSteps * stepSec;
    const overrides = {
      cutoff: evaluateAutomation(song, id, 'cutoff', exactBar, 'synth'),
      resonance: evaluateAutomation(song, id, 'resonance', exactBar, 'synth')
    };

    if (id === 'bass') triggerBass(graph, song, time, freq, vel, durSec, filterMult, overrides);
    else if (id === 'arp') triggerArp(graph, song, time, freq, vel, durSec, filterMult, overrides);
    else if (id === 'lead') triggerLead(graph, song, time, freq, vel, durSec, filterMult, overrides);
    onHit?.(id, vel);
  }

  // 4. Pad chords
  const padPatName = sec.tracks.pad;
  if (padPatName && stepInBar === 0) {
    const chords = song.tracks.pad?.patterns?.[padPatName];
    if (Array.isArray(chords) && chords.length > 0) {
      const cycleBars = Math.max(
        1,
        ...chords.map((c) => Math.ceil((c.bar || 0) + (c.lenBars || 1)))
      );
      const posInCycle = barInSection % cycleBars;
      const padOverrides = {
        cutoff: evaluateAutomation(song, 'pad', 'cutoff', exactBar, 'synth'),
        resonance: evaluateAutomation(song, 'pad', 'resonance', exactBar, 'synth')
      };
      for (const ev of chords) {
        if ((ev.bar || 0) === posInCycle) {
          const freqs = (ev.notes || []).map(noteToFreq).filter(Boolean);
          if (freqs.length > 0) {
            const clampedBars = Math.min(ev.lenBars || 1, sec.bars - barInSection);
            const durSec = clampedBars * 16 * stepSec;
            triggerPadChord(graph, song, time, freqs, ev.vel ?? 0.72, durSec, filterMult, padOverrides);
            onHit?.('pad', ev.vel ?? 0.72);
          }
        }
      }
    }
  }
}

// ── Live Real-Time Player ──────────────────────────────────────────────────

export class LivePlayer {
  constructor({ onStep, onHit, onStateChange, onTime } = {}) {
    this.onStep = onStep;
    this.onHit = onHit;
    this.onStateChange = onStateChange;
    this.onTime = onTime;

    this.ctx = null;
    this.graph = null;
    this.song = null;
    this.timeline = [];
    this.playing = false;
    this.loopSectionIndex = null;
    this.currentBar = 0;
    this.currentStep = 0;
    this.nextStepTime = 0;
    this.timerId = null;
    this.rafId = null;
    this.stemBuffers = new Map();
    this.activeStemSources = [];
    this.playStartCtxTime = 0;
    this.playStartSongSec = 0;
    this.lastSongKey = '';
    this.masterBypass = false;
  }

  _barStepToSec(bar, step = 0) {
    const bpm = clamp(this.song?.bpm || 126, 60, 200);
    return (bar * 4 + step * 0.25) * (60 / bpm);
  }

  _secToBarStep(sec) {
    const bpm = clamp(this.song?.bpm || 126, 60, 200);
    const totalSteps = Math.max(0, Math.floor((sec * bpm) / 15));
    const totalBars = Math.max(1, computeTotalBars(this.song));
    const bar = Math.min(totalBars - 1, Math.floor(totalSteps / 16));
    const step = totalSteps % 16;
    return { bar, step };
  }

  getCurrentTimeSec() {
    if (!this.song) return 0;
    if (this.playing && this.ctx) {
      const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
      const dur = Math.max(1, computeSongDurationSec(this.song));
      return Math.min(dur, this.playStartSongSec + elapsed);
    }
    return this.playStartSongSec;
  }

  _getMaxStemDurationSec() {
    let maxDur = 0;
    for (const buf of this.stemBuffers.values()) {
      if (buf && Number.isFinite(buf.duration) && buf.duration > maxDur) {
        maxDur = buf.duration;
      }
    }
    return maxDur;
  }

  _stopStemSources() {
    for (const src of this.activeStemSources) {
      try { src.stop(); } catch {}
      try { src.disconnect(); } catch {}
    }
    this.activeStemSources = [];
  }

  _startStemSources(whenCtxTime, songOffsetSec) {
    this._stopStemSources();
    if (!this.ctx || !this.graph || !Array.isArray(this.song?.audioTracks)) return;
    this.playStartCtxTime = whenCtxTime;
    this.playStartSongSec = Math.max(0, songOffsetSec);

    for (const at of this.song.audioTracks) {
      const buf = this.stemBuffers.get(at.id);
      const ch = this.graph.audioChannels?.[at.id];
      if (!buf || !ch) continue;
      const trackOffset = Number(at.offsetSec) || 0;
      const effectiveOffset = songOffsetSec - trackOffset;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ch.input);
      if (effectiveOffset >= 0) {
        if (effectiveOffset < buf.duration) {
          src.start(whenCtxTime, effectiveOffset);
          this.activeStemSources.push(src);
        }
      } else {
        src.start(whenCtxTime + Math.abs(effectiveOffset), 0);
        this.activeStemSources.push(src);
      }
    }
  }

  _startRafLoop() {
    cancelAnimationFrame(this.rafId);
    const step = () => {
      if (!this.playing) return;
      this.onTime?.(this.getCurrentTimeSec());
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  async preloadStems(song) {
    const audioTracks = Array.isArray(song?.audioTracks) ? song.audioTracks : [];
    if (audioTracks.length === 0) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 48000 });
      this.graph = createAudioGraph(this.ctx, song, { enableAnalyser: true });
    }
    this.stemBuffers = await decodeSongStems(this.ctx, song);
  }

  setSong(song) {
    const prevTrackSig = this.lastSongKey;
    const nextTrackSig = (song?.audioTracks || []).map((t) => `${t.id}:${t.src}`).join('|');
    this.song = song;
    this.timeline = buildSectionTimeline(song);
    if (this.ctx && prevTrackSig !== nextTrackSig) {
      this._stopStemSources();
      this.graph = createAudioGraph(this.ctx, song, { enableAnalyser: true });
      if (this.masterBypass) {
        this.graph.setMasterBypass(true, song, this.ctx.currentTime);
      }
      this.stemBuffers = new Map();
      this.lastSongKey = nextTrackSig;
    } else if (this.graph && this.ctx) {
      this.graph.syncFromSong(song, this.ctx.currentTime);
    }
  }

  setLoopSection(sectionIndex) {
    this.loopSectionIndex = sectionIndex;
    if (sectionIndex !== null && this.timeline[sectionIndex]) {
      const sec = this.timeline[sectionIndex];
      if (this.currentBar < sec.startBar || this.currentBar >= sec.endBar) {
        this.jumpToSection(sectionIndex);
      }
    }
  }

  jumpToSection(sectionIndex) {
    const sec = this.timeline[sectionIndex];
    if (!sec) return;
    this.seekToSec(this._barStepToSec(sec.startBar, 0));
  }

  seekToSec(targetSec) {
    if (!this.song) return;
    const dur = Math.max(1, computeSongDurationSec(this.song));
    const clamped = Math.max(0, Math.min(dur - 0.05, targetSec));
    const { bar, step } = this._secToBarStep(clamped);
    this.currentBar = bar;
    this.currentStep = step;
    this.playStartSongSec = clamped;
    const sec = findSectionForBar(this.timeline, bar);

    if (this.playing && this.ctx) {
      const when = this.ctx.currentTime + 0.04;
      this.graph?.silenceAll(this.ctx.currentTime);
      this.nextStepTime = when;
      this._startStemSources(when, clamped);
    }
    this.onTime?.(clamped);
    if (sec) {
      this.onStep?.({
        bar: this.currentBar,
        step: this.currentStep,
        sectionIndex: sec.index,
        sectionName: sec.name
      });
    }
  }

  async start(fromSectionIndex = null) {
    if (!this.song) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 48000 });
      this.graph = createAudioGraph(this.ctx, this.song, { enableAnalyser: true });
      this.lastSongKey = (this.song.audioTracks || []).map((t) => `${t.id}:${t.src}`).join('|');
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (Array.isArray(this.song.audioTracks) && this.song.audioTracks.length > 0 && this.stemBuffers.size === 0) {
      this.stemBuffers = await decodeSongStems(this.ctx, this.song);
    }
    this.graph.syncFromSong(this.song, this.ctx.currentTime);

    let startSec = this.playStartSongSec || 0;
    if (fromSectionIndex !== null && this.timeline[fromSectionIndex]) {
      this.currentBar = this.timeline[fromSectionIndex].startBar;
      this.currentStep = 0;
      startSec = this._barStepToSec(this.currentBar, 0);
    } else if (this.loopSectionIndex !== null && this.timeline[this.loopSectionIndex]) {
      const sec = this.timeline[this.loopSectionIndex];
      if (this.currentBar < sec.startBar || this.currentBar >= sec.endBar) {
        this.currentBar = sec.startBar;
        this.currentStep = 0;
        startSec = this._barStepToSec(this.currentBar, 0);
      }
    }

    const when = this.ctx.currentTime + 0.05;
    this.playing = true;
    this.nextStepTime = when;
    this._startStemSources(when, startSec);
    this.onStateChange?.(true);
    this._startRafLoop();

    clearInterval(this.timerId);
    this.timerId = setInterval(() => this._schedulerTick(), 25);
  }

  stop(resetPlayhead = false) {
    if (this.playing && !resetPlayhead) {
      this.playStartSongSec = this.getCurrentTimeSec();
    }
    this.playing = false;
    clearInterval(this.timerId);
    this.timerId = null;
    cancelAnimationFrame(this.rafId);
    this._stopStemSources();
    if (this.graph && this.ctx) {
      this.graph.silenceAll(this.ctx.currentTime);
    }
    if (resetPlayhead) {
      if (this.loopSectionIndex !== null && this.timeline[this.loopSectionIndex]) {
        this.currentBar = this.timeline[this.loopSectionIndex].startBar;
      } else {
        this.currentBar = 0;
      }
      this.currentStep = 0;
      this.playStartSongSec = this._barStepToSec(this.currentBar, 0);
      this.onTime?.(this.playStartSongSec);
    }
    this.onStateChange?.(false);
  }

  async previewNote(trackId, noteName, vel = 0.85) {
    if (!this.song) return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 48000 });
      this.graph = createAudioGraph(this.ctx, this.song, { enableAnalyser: true });
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.graph.syncFromSong(this.song, this.ctx.currentTime);
    const freq = noteToFreq(noteName);
    if (!freq) return;
    const t = this.ctx.currentTime + 0.01;
    if (trackId === 'bass') triggerBass(this.graph, this.song, t, freq, vel, 0.22, 1.0);
    else if (trackId === 'arp') triggerArp(this.graph, this.song, t, freq, vel, 0.24, 1.0);
    else if (trackId === 'lead') triggerLead(this.graph, this.song, t, freq, vel, 0.32, 1.0);
    else if (trackId === 'pad') triggerPadChord(this.graph, this.song, t, [freq], vel, 0.45, 1.0);
  }

  getAnalyser() {
    return this.graph?.analyser || null;
  }

  getStereoAnalysers() {
    if (!this.graph?.leftAnalyser || !this.graph?.rightAnalyser) return null;
    return { left: this.graph.leftAnalyser, right: this.graph.rightAnalyser };
  }

  setMasterBypass(bypassed) {
    this.masterBypass = Boolean(bypassed);
    if (this.graph && this.ctx) {
      this.graph.setMasterBypass(this.masterBypass, this.song, this.ctx.currentTime);
    }
  }

  _schedulerTick() {
    if (!this.playing || !this.ctx || !this.song) return;
    const lookaheadSec = 0.13;
    const totalBars = computeTotalBars(this.song);
    if (totalBars <= 0) return;

    while (this.nextStepTime < this.ctx.currentTime + lookaheadSec) {
      const bpm = clamp(this.song.bpm || 126, 60, 200);
      const beatSec = 60 / bpm;
      const stepSec = beatSec / 4;
      const swing = clamp(this.song.swing ?? 0, 0, 0.35);

      const sec = findSectionForBar(this.timeline, this.currentBar);
      if (!sec) break;

      const barInSec = this.currentBar - sec.startBar;
      const step = this.currentStep;
      const swingOffset = step % 2 === 1 ? stepSec * swing : 0;
      const schedTime = this.nextStepTime + swingOffset;

      const delayMs = Math.max(0, (schedTime - this.ctx.currentTime) * 1000);
      const snapBar = this.currentBar;
      const snapStep = step;
      const snapSecIdx = sec.index;
      const snapSecName = sec.name;

      scheduleStepEvents(
        this.graph,
        this.song,
        sec,
        barInSec,
        step,
        schedTime,
        stepSec,
        beatSec,
        (trackId, vel) => {
          setTimeout(() => {
            if (this.playing) this.onHit?.(trackId, vel);
          }, delayMs);
        }
      );

      setTimeout(() => {
        if (this.playing) {
          this.onStep?.({
            bar: snapBar,
            step: snapStep,
            sectionIndex: snapSecIdx,
            sectionName: snapSecName
          });
        }
      }, delayMs);

      this.nextStepTime += stepSec;
      this.currentStep += 1;
      if (this.currentStep >= 16) {
        this.currentStep = 0;
        this.currentBar += 1;
        if (this.loopSectionIndex !== null && this.timeline[this.loopSectionIndex]) {
          const loopSec = this.timeline[this.loopSectionIndex];
          if (this.currentBar >= loopSec.endBar) {
            this.currentBar = loopSec.startBar;
            if (this.stemBuffers.size > 0) {
              this._startStemSources(this.nextStepTime, this._barStepToSec(loopSec.startBar, 0));
            }
          }
        } else if (this.stemBuffers.size > 0) {
          const effectiveEndSec = Math.max(totalBars * 4 * beatSec, this._getMaxStemDurationSec());
          if (this._barStepToSec(this.currentBar, 0) >= effectiveEndSec) {
            this.currentBar = 0;
            this._startStemSources(this.nextStepTime, 0);
          }
        } else if (this.currentBar >= totalBars) {
          this.currentBar = 0;
        }
      }
    }
  }
}

// ── Offline High-Speed WAV Compiler (Bit-Identical Graph) ──────────────────

export async function renderSongOffline(song, { sampleRate = 48000, bitDepth = 16, onProgress } = {}) {
  const timeline = buildSectionTimeline(song);
  const totalBars = computeTotalBars(song);
  const bpm = clamp(song.bpm || 126, 60, 200);
  const beatSec = 60 / bpm;
  const stepSec = beatSec / 4;
  const swing = clamp(song.swing ?? 0, 0, 0.35);

  const musicDurationSec = Math.max(totalBars * 16 * stepSec, Number(song.audioDurationSec) || 0);
  const tailSec = 2.6;
  const totalSec = musicDurationSec + tailSec;
  const totalFrames = Math.ceil(totalSec * sampleRate);

  onProgress?.(0.06, `正在初始化 48kHz / ${bitDepth}-bit 离线音频管线 (${totalBars} 小节)...`);
  const offlineCtx = new OfflineAudioContext(2, totalFrames, sampleRate);
  const graph = createAudioGraph(offlineCtx, song, { enableAnalyser: false });

  // Decode & schedule Audio Stems (Vocals / Drums / Bass / Synth) into the exact same DSP graph
  const audioTracks = Array.isArray(song.audioTracks) ? song.audioTracks : [];
  if (audioTracks.length > 0) {
    const decodedStems = await decodeSongStems(offlineCtx, song, { onProgress });
    for (const at of audioTracks) {
      const buf = decodedStems.get(at.id);
      const ch = graph.audioChannels?.[at.id];
      if (!buf || !ch) continue;
      const src = offlineCtx.createBufferSource();
      src.buffer = buf;
      src.connect(ch.input);
      const off = Number(at.offsetSec) || 0;
      if (off >= 0) {
        src.start(0.02 + off, 0);
      } else {
        src.start(0.02, Math.min(buf.duration - 0.01, Math.abs(off)));
      }
    }
  }

  onProgress?.(0.32, '正在编排音轨事件、自动化曲线与侧链...');
  let timeCursor = 0.02;
  for (const sec of timeline) {
    for (let b = 0; b < sec.bars; b++) {
      for (let s = 0; s < 16; s++) {
        const swingOffset = s % 2 === 1 ? stepSec * swing : 0;
        scheduleStepEvents(
          graph,
          song,
          sec,
          b,
          s,
          timeCursor + swingOffset,
          stepSec,
          beatSec,
          null
        );
        timeCursor += stepSec;
      }
    }
  }

  // Smooth fade-out at end of reverb tail
  graph.masterGain.gain.setValueAtTime(graph.masterGain.gain.value, Math.max(0.05, totalSec - 0.5));
  graph.masterGain.gain.linearRampToValueAtTime(EPS, totalSec - 0.02);

  onProgress?.(0.48, '正在高速离线编译 32-bit 浮点混音...');
  const rendered = await offlineCtx.startRendering();

  onProgress?.(0.84, `正在编码 ${bitDepth}-bit 立体声 WAV 并分析响度...`);
  const left = rendered.getChannelData(0);
  const right = rendered.getChannelData(1);
  const stats = analyzeAudioStats(left, right);
  const wavBytes = bitDepth === 24
    ? encodeWav24FromChannels(left, right, sampleRate)
    : encodeWavFromChannels(left, right, sampleRate);

  onProgress?.(1.0, '编译完成');
  return {
    wavBytes,
    stats,
    sampleRate,
    bitDepth,
    durationSec: Number(totalSec.toFixed(2)),
    totalBars
  };
}
