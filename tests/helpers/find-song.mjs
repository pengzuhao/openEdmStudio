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
