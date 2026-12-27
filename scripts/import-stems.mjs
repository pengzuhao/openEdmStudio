#!/usr/bin/env node
// Imports unpacked 5-stem lossless FLACs + synced .lrc lyrics from stems/<slug>/
// and generates valid OpenEdmStudio songs/<slug>.json studio project files.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSong, sanitizeSlug } from '../lib/schema.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STEMS_DIR = path.join(ROOT, 'stems');
const SONGS_DIR = path.join(ROOT, 'songs');

const TRACK_META = [
  { folder: '01_Ashes_Of_The_Eclipse', slug: '01-ashes-of-the-eclipse', title: 'Ashes of the Eclipse', genre: 'Symphonic Electronic Rock (Sawano Style)', key: 'D minor', bpm: 138, duration: 170 },
  { folder: '02_Halfway_Home_In_July', slug: '02-halfway-home-in-july', title: 'Halfway Home in July', genre: 'Cinematic Piano Melodic Bass', key: 'Eb major', bpm: 148, duration: 170 },
  { folder: '03_Crownbreaker', slug: '03-crownbreaker', title: 'CROWNBREAKER', genre: 'Dark Cyber Pop / Future Trap', key: 'F# minor', bpm: 128, duration: 155 },
  { folder: '04_Three_Seventeen_AM', slug: '04-three-seventeen-am', title: '3:17 AM (Rain on the Glass)', genre: 'Late-Night R&B / Deep Melodic House', key: 'A minor', bpm: 112, duration: 160 },
  { folder: '05_Lanterns_In_The_Storm', slug: '05-lanterns-in-the-storm', title: 'Lanterns in the Storm', genre: 'Ethereal Oriental Liquid DnB', key: 'G minor', bpm: 170, duration: 165 }
];

function probeDurationSec(filePath, fallback) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', filePath
    ], { encoding: 'utf8' }).trim();
    const val = parseFloat(out);
    return Number.isFinite(val) && val > 1 ? Number(val.toFixed(2)) : fallback;
  } catch {
    return fallback;
  }
}

function makeEmptySynthTracks() {
  const z16 = Array(16).fill(0);
  const n16 = Array(16).fill(null);
  return {
    kick: { label: '909 Kick (叠轨)', gain: 0.9, pan: 0, reverb: 0.02, delay: 0, muted: true, solo: false, synth: { pitchStart: 160, pitchEnd: 44, punch: 0.045, decay: 0.36, click: 0.35, drive: 0.28 }, patterns: { A: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] }, eq: { lowCut: 26, low: 1, mid: -1, high: 0.5 } },
    drums: { label: 'Drums (叠轨)', gain: 0.72, pan: 0, reverb: 0.2, delay: 0.08, muted: true, solo: false, synth: { clapDecay: 0.2, clapTone: 1350, chDecay: 0.036, ohDecay: 0.24, hatTone: 8200, percPitch: 520 }, patterns: { A: { clap: [0, 0, 0, 0, 0.8, 0, 0, 0, 0, 0, 0, 0, 0.85, 0, 0, 0], ch: [0, 0, 0.5, 0, 0, 0, 0.55, 0, 0, 0, 0.5, 0, 0, 0, 0.6, 0], oh: z16, perc: z16 } }, eq: { lowCut: 160, low: 0, mid: 0.5, high: 1.5 } },
    bass: { label: 'Sub Bass (叠轨)', gain: 0.8, pan: 0, reverb: 0.03, delay: 0, sidechain: 0.75, sidechainCurve: 'pump', muted: true, solo: false, synth: { cutoff: 260, envAmount: 1100, resonance: 3.2, decay: 0.18, detune: 10, subMix: 0.7, drive: 0.2 }, patterns: { A: n16 }, eq: { lowCut: 28, low: 1.5, mid: 0, high: -1 } },
    arp: { label: 'Shimmer Arp (叠轨)', gain: 0.65, pan: 0, reverb: 0.6, delay: 0.65, sidechain: 0.5, sidechainCurve: 'pump', muted: true, solo: false, synth: { cutoff: 1100, envAmount: 2800, resonance: 3.2, decay: 0.22, detune: 14, shimmer: 0.4 }, patterns: { A: n16 }, eq: { lowCut: 200, low: -1.5, mid: 1, high: 2 } },
    pad: { label: 'Supersaw Pad (叠轨)', gain: 0.58, pan: 0, reverb: 0.82, delay: 0.2, sidechain: 0.7, sidechainCurve: 'pump', muted: true, solo: false, synth: { cutoff: 1200, resonance: 1.6, detune: 20, attack: 0.6, release: 1.2 }, patterns: { A: [{ bar: 0, lenBars: 4, notes: ['C3', 'G3', 'C4'], vel: 0.7 }] }, eq: { lowCut: 170, low: -1, mid: 0, high: 1.5 } },
    lead: { label: 'Airy Lead (叠轨)', gain: 0.6, pan: 0, reverb: 0.7, delay: 0.65, sidechain: 0.4, sidechainCurve: 'gentle', muted: true, solo: false, synth: { cutoff: 2400, envAmount: 2200, resonance: 2.5, detune: 12, attack: 0.02, release: 0.35, vibrato: 8 }, patterns: { A: n16 }, eq: { lowCut: 240, low: -1, mid: 1.5, high: 2 } }
  };
}

function buildArrangementForDuration(bpm, durSec) {
  const totalBars = Math.max(16, Math.min(240, Math.round((durSec * bpm) / 240)));
  // Distribute cleanly across 7 realistic EDM vocal song sections
  const weights = [
    { name: 'Intro', w: 0.10, color: '#52525b' },
    { name: 'Verse 1', w: 0.15, color: '#0d9488' },
    { name: 'Pre-Chorus', w: 0.12, color: '#d97706' },
    { name: 'Drop 1', w: 0.22, color: '#f59e0b' },
    { name: 'Bridge', w: 0.14, color: '#3b82f6' },
    { name: 'Final Drop', w: 0.19, color: '#ea580c' },
    { name: 'Outro', w: 0.08, color: '#52525b' }
  ];
  const arr = [];
  let used = 0;
  weights.forEach((sec, idx) => {
    const bars = idx === weights.length - 1
      ? Math.max(2, totalBars - used)
      : Math.max(4, Math.min(48, Math.round((totalBars * sec.w) / 2) * 2));
    used += bars;
    arr.push({ name: sec.name, bars, color: sec.color, tracks: {}, filterStart: 1.0, filterEnd: 1.0 });
  });
  return arr;
}

async function main() {
  await fs.mkdir(SONGS_DIR, { recursive: true });
  let count = 0;

  for (const meta of TRACK_META) {
    const folderPath = path.join(STEMS_DIR, meta.folder);
    try {
      await fs.access(folderPath);
    } catch {
      continue;
    }

    const stemSpecs = [
      { id: 'vocals', label: 'Lead Vocal (Dry)', role: 'vocal', color: '#2dd4bf', gain: 1.0, reverb: 0.0, delay: 0.0, sidechain: 0.0, cutoff: 20000, resonance: 0.7, eq: { lowCut: 80, low: 0, mid: 0, high: 0 } },
      { id: 'backing', label: 'Backing & Hall Air', role: 'backing', color: '#f472b6', gain: 0.92, reverb: 0.0, delay: 0.0, sidechain: 0.0, cutoff: 20000, resonance: 0.7, eq: { lowCut: 120, low: 0, mid: 0, high: 0 } },
      { id: 'drums', label: 'Drums & Perc', role: 'drums', color: '#f59e0b', gain: 0.96, reverb: 0.0, delay: 0.0, sidechain: 0.0, cutoff: 20000, resonance: 0.7, eq: { lowCut: 28, low: 0, mid: 0, high: 0 } },
      { id: 'bass', label: 'Sub & Bass', role: 'bass', color: '#38bdf8', gain: 0.95, reverb: 0.0, delay: 0.0, sidechain: 0.0, cutoff: 20000, resonance: 0.7, eq: { lowCut: 26, low: 0, mid: 0, high: 0 } },
      { id: 'synth', label: 'Orchestra / Synth & Space', role: 'synth', color: '#a78bfa', gain: 0.96, reverb: 0.0, delay: 0.0, sidechain: 0.0, cutoff: 20000, resonance: 0.7, eq: { lowCut: 35, low: 0, mid: 0, high: 0 } }
    ];

    const audioTracks = [];
    let probedMaxDur = 0;
    for (const sp of stemSpecs) {
      let chosen = null;
      for (const ext of ['flac', 'wav', 'mp3']) {
        const candidate = path.join(folderPath, `${sp.id}.${ext}`);
        try {
          await fs.access(candidate);
          chosen = `${sp.id}.${ext}`;
          const d = probeDurationSec(candidate, 0);
          if (d > probedMaxDur) probedMaxDur = d;
          break;
        } catch {}
      }
      if (!chosen) continue;
      audioTracks.push({
        id: sp.id,
        label: sp.label,
        role: sp.role,
        color: sp.color,
        src: `/stems/${meta.folder}/${chosen}`,
        gain: sp.gain,
        pan: 0,
        reverb: sp.reverb,
        delay: sp.delay,
        sidechain: sp.sidechain,
        sidechainCurve: 'pump',
        cutoff: sp.cutoff ?? 18000,
        resonance: sp.resonance ?? 0.7,
        offsetSec: 0,
        muted: false,
        solo: false,
        eq: sp.eq
      });
    }

    if (audioTracks.length === 0) continue;
    const realDur = probedMaxDur > 1 ? probedMaxDur : meta.duration;

    let lyrics = { offsetSec: 0 };
    try {
      await fs.access(path.join(folderPath, 'lyrics.lrc'));
      lyrics.src = `/stems/${meta.folder}/lyrics.lrc`;
    } catch {}

    const song = {
      title: meta.title,
      artist: 'OpenEdmStudio × ACE-Step 1.5',
      genre: meta.genre,
      key: meta.key,
      bpm: meta.bpm,
      swing: 0,
      audioDurationSec: realDur,
      master: {
        gain: 0.94,
        drive: 0.0,
        reverbDecay: 3.4,
        reverbReturn: 0.56,
        delayFeedback: 0.34,
        delayReturn: 0.36
      },
      audioTracks,
      lyrics,
      tracks: makeEmptySynthTracks(),
      arrangement: buildArrangementForDuration(meta.bpm, realDur),
      automation: []
    };

    const check = validateSong(song);
    if (!check.valid) {
      console.error(`Validation failed for ${meta.slug}:`, check.errors);
      process.exit(1);
    }

    const outPath = path.join(SONGS_DIR, `${sanitizeSlug(meta.slug)}.json`);
    await fs.writeFile(outPath, JSON.stringify(song, null, 2) + '\n', 'utf8');
    console.log(`IMPORTED ${path.basename(outPath)} | ${audioTracks.length} stems | ${realDur}s | lyrics: ${lyrics.src ? 'YES' : 'NO'}`);
    count++;
  }

  console.log(`\nTotal imported studio projects: ${count}`);
}

main();
