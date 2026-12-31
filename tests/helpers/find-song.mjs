import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Recursively locates `<slug>.json` inside `songsDir` regardless of subfolder depth.
 * Skips hidden entries (names starting with `.`) and symlinks.
 *
 * @param {string} songsDir Absolute path to the `songs/` directory
 * @param {string} slug Song slug without `.json` extension
 * @returns {Promise<{ slug: string, folder: string, filePath: string }>}
 */
export async function findSongEntry(songsDir, slug) {
  const targetName = `${slug}.json`;
  const matches = [];

  async function walk(dir, relFolder) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const nextFolder = relFolder ? `${relFolder}/${entry.name}` : entry.name;
        await walk(fullPath, nextFolder);
      } else if (entry.isFile() && entry.name === targetName) {
        matches.push({ slug, folder: relFolder, filePath: fullPath });
      }
    }
  }

  await walk(songsDir, '');

  if (matches.length === 0) {
    throw new Error(`Song "${slug}" (${targetName}) not found under ${songsDir}`);
  }
  return matches[0];
}

/**
 * Recursively locates and parses `<slug>.json` inside `songsDir`.
 *
 * @param {string} songsDir Absolute path to the `songs/` directory
 * @param {string} slug Song slug without `.json` extension
 * @returns {Promise<any>}
 */
export async function readSongJson(songsDir, slug) {
  const entry = await findSongEntry(songsDir, slug);
  const raw = await fs.readFile(entry.filePath, 'utf8');
  return JSON.parse(raw);
}

/**
 * Builds a self-contained stem-only song fixture from a base synth song config
 * (e.g. `neon-protocol`), so tests do not depend on gitignored local demo songs.
 *
 * @param {any} baseSong
 * @returns {any}
 */
export function makeStemSongFixture(baseSong) {
  const song = structuredClone(baseSong);
  const stemDefs = [
    { id: 'vocals', label: 'Lead Vocal (Dry)', role: 'vocal', color: '#2dd4bf' },
    { id: 'backing', label: 'Backing & Hall Air', role: 'backing', color: '#f472b6' },
    { id: 'drums', label: 'Drums & Perc', role: 'drums', color: '#f59e0b' },
    { id: 'bass', label: 'Sub & Bass', role: 'bass', color: '#60a5fa' },
    { id: 'synth', label: 'Orchestra / Synth', role: 'synth', color: '#a78bfa' }
  ];
  song.audioTracks = stemDefs.map((def) => ({
    id: def.id,
    label: def.label,
    role: def.role,
    color: def.color,
    src: `/stems/fixture/${def.id}.flac`,
    gain: 0.95,
    pan: 0,
    reverb: 0.05,
    delay: 0,
    sidechain: 0,
    sidechainCurve: 'pump',
    cutoff: 20000,
    resonance: 0.7,
    offsetSec: 0,
    muted: false,
    solo: false,
    eq: { lowCut: 80, low: 0, mid: 0, high: 0 }
  }));
  if (song.tracks && typeof song.tracks === 'object') {
    for (const tr of Object.values(song.tracks)) {
      if (tr && typeof tr === 'object') tr.muted = true;
    }
  }
  if (Array.isArray(song.arrangement)) {
    song.arrangement = song.arrangement.map((sec) => ({ ...sec, tracks: {} }));
  }
  return song;
}
