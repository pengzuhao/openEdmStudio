import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizeFolderPath,
  isValidFolderPath,
  isValidSongSlug,
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_LENGTH
} from '../lib/schema.mjs';
import { encodeWavFromChannels } from '../lib/wav.mjs';
import { createStudioServer } from '../server.mjs';
import { findSongEntry, readSongJson } from './helpers/find-song.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function loadBundledSong() {
  return readSongJson(path.join(ROOT, 'songs'), 'neon-protocol');
}

function makeTestWav(durationSec = 0.15, sampleRate = 48000) {
  const frames = Math.max(480, Math.round(durationSec * sampleRate));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const v = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    left[i] = v;
    right[i] = v;
  }
  return Buffer.from(encodeWavFromChannels(left, right, sampleRate));
}

async function createIsolatedServer() {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'openedm-folders-'));
  const songsDir = path.join(tmpRoot, 'songs');
  const stemsDir = path.join(tmpRoot, 'stems');
  const exportsDir = path.join(tmpRoot, 'exports');
  const outsideDir = path.join(tmpRoot, 'outside');
  await Promise.all([
    fs.mkdir(songsDir, { recursive: true }),
    fs.mkdir(stemsDir, { recursive: true }),
    fs.mkdir(exportsDir, { recursive: true }),
    fs.mkdir(outsideDir, { recursive: true })
  ]);

  const server = createStudioServer({ songsDir, stemsDir, exportsDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const close = async () => {
    await server.importer?.shutdown();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true });
  };

  return { server, baseUrl, tmpRoot, songsDir, stemsDir, exportsDir, outsideDir, close };
}

async function pollJob(baseUrl, jobId, { timeoutMs = 15000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/api/import/jobs/${jobId}`);
    assert.equal(res.status, 200);
    const data = await res.json();
    if (['done', 'failed', 'cancelled'].includes(data.status)) {
      return data;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Job ${jobId} did not finish within ${timeoutMs}ms`);
}

test('normalizeFolderPath and isValidFolderPath enforce depth, length, and safety rules while preserving isValidSongSlug', () => {
  assert.equal(normalizeFolderPath(''), '');
  assert.equal(isValidFolderPath(''), true);
  assert.equal(normalizeFolderPath('人声流行/华语/周杰伦'), '人声流行/华语/周杰伦');
  assert.equal(normalizeFolderPath(' pop / 华语 '), 'pop/华语');

  const eightLayers = Array.from({ length: MAX_FOLDER_DEPTH }, (_, i) => `l${i + 1}`).join('/');
  assert.equal(isValidFolderPath(eightLayers), true);
  assert.equal(normalizeFolderPath(eightLayers), eightLayers);

  const exactMaxLen = 'a'.repeat(MAX_FOLDER_LENGTH);
  assert.equal(isValidFolderPath(exactMaxLen), true);

  const invalidCases = [
    null,
    undefined,
    123,
    {},
    '.',
    '..',
    '../evil',
    'a/../b',
    'a/./b',
    '.hidden',
    'a/.git',
    'a/.secret/b',
    'a\\b',
    'a\0b',
    'a\nb',
    'a:b',
    'a*b',
    'a?b',
    'a"b',
    'a<b',
    'a>b',
    'a|b',
    'song.json',
    'a/song.json',
    'a/song.JSON',
    'a//b',
    'a/ /b',
    '/leading',
    'trailing/',
    `${eightLayers}/l9`,
    'a'.repeat(MAX_FOLDER_LENGTH + 1)
  ];

  for (const bad of invalidCases) {
    assert.equal(isValidFolderPath(bad), false, `Expected invalid folder: ${JSON.stringify(bad)}`);
    assert.equal(normalizeFolderPath(bad), null);
  }

  // Slug rules remain strictly unchanged
  assert.equal(isValidSongSlug('neon-protocol'), true);
  assert.equal(isValidSongSlug('bad/slug'), false);
  assert.equal(isValidSongSlug('a/b'), false);
});

test('POST /api/folders creates nested dirs and GET /api/songs scans recursively, skips hidden/tmp/escaping symlinks', async () => {
  const ctx = await createIsolatedServer();
  try {
    const song = await loadBundledSong();

    // Create nested empty directories
    const mkRes = await fetch(`${ctx.baseUrl}/api/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '人声流行/华语/周杰伦' })
    });
    assert.equal(mkRes.status, 200);
    const mkData = await mkRes.json();
    assert.equal(mkData.ok, true);
    assert.equal(mkData.path, '人声流行/华语/周杰伦');
    assert.deepEqual(mkData.folders, ['人声流行', '人声流行/华语', '人声流行/华语/周杰伦']);

    // Add another sibling dir for lexicographic check
    const mk2 = await fetch(`${ctx.baseUrl}/api/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'EDM/Techno' })
    });
    assert.equal(mk2.status, 200);

    // Put a song in root and a song in nested folder
    const putRoot = await fetch(`${ctx.baseUrl}/api/songs/root-track`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Root Track' })
    });
    assert.equal(putRoot.status, 200);
    const putRootData = await putRoot.json();
    assert.equal(putRootData.folder, '');
    assert.equal(putRootData.id, 'root-track');

    const nestedFolder = '人声流行/华语/周杰伦';
    const putNested = await fetch(`${ctx.baseUrl}/api/songs/jay-track?folder=${encodeURIComponent(nestedFolder)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Jay Track' })
    });
    assert.equal(putNested.status, 200);
    const putNestedData = await putNested.json();
    assert.equal(putNestedData.folder, nestedFolder);
    assert.equal(putNestedData.id, `${nestedFolder}/jay-track`);

    // Plant hidden dir, .tmp file, and escaping symlink inside songsDir
    await fs.mkdir(path.join(ctx.songsDir, '.hidden'), { recursive: true });
    await fs.writeFile(path.join(ctx.songsDir, '.hidden', 'ghost.json'), JSON.stringify(song));
    await fs.writeFile(path.join(ctx.songsDir, 'wip.json.tmp-123'), JSON.stringify(song));
    await fs.writeFile(path.join(ctx.songsDir, 'wip2.tmp.json'), JSON.stringify(song));
    await fs.writeFile(path.join(ctx.outsideDir, 'secret.json'), JSON.stringify(song));
    await fs.symlink(ctx.outsideDir, path.join(ctx.songsDir, 'escape-link'));

    // GET /api/songs returns sorted folders (including empty EDM/Techno) and skips hidden/tmp/escaping entries
    const listRes = await fetch(`${ctx.baseUrl}/api/songs`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.deepEqual(listData.folders, [
      'EDM',
      'EDM/Techno',
      '人声流行',
      '人声流行/华语',
      '人声流行/华语/周杰伦'
    ]);
    assert.equal(listData.songs.length, 2);
    const byId = new Map(listData.songs.map((s) => [s.id, s]));
    assert.equal(byId.get('root-track')?.folder, '');
    assert.equal(byId.get(`${nestedFolder}/jay-track`)?.folder, nestedFolder);
    assert.equal(byId.get(`${nestedFolder}/jay-track`)?.title, 'Jay Track');
    assert.equal(byId.get(`${nestedFolder}/jay-track`)?.valid, true);

    // GET /api/songs/:slug?folder=...
    const getNested = await fetch(`${ctx.baseUrl}/api/songs/jay-track?folder=${encodeURIComponent(nestedFolder)}`);
    assert.equal(getNested.status, 200);
    const getNestedData = await getNested.json();
    assert.equal(getNestedData.slug, 'jay-track');
    assert.equal(getNestedData.folder, nestedFolder);
    assert.equal(getNestedData.id, `${nestedFolder}/jay-track`);
    assert.equal(getNestedData.song.title, 'Jay Track');
    assert.equal(getNestedData.validation.valid, true);

    // Missing song returns 404, invalid folder returns 400
    const getMissing = await fetch(`${ctx.baseUrl}/api/songs/nope?folder=${encodeURIComponent('EDM/Techno')}`);
    assert.equal(getMissing.status, 404);
    const getBadFolder = await fetch(`${ctx.baseUrl}/api/songs/jay-track?folder=${encodeURIComponent('../outside')}`);
    assert.equal(getBadFolder.status, 400);
    const putBadSlug = await fetch(`${ctx.baseUrl}/api/songs/bad%2Fslug?folder=${encodeURIComponent('EDM')}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(song)
    });
    assert.equal(putBadSlug.status, 400);
    const putEscape = await fetch(`${ctx.baseUrl}/api/songs/pwn?folder=${encodeURIComponent('escape-link')}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(song)
    });
    assert.equal(putEscape.status, 403);
    const getEscape = await fetch(`${ctx.baseUrl}/api/songs/secret?folder=${encodeURIComponent('escape-link')}`);
    assert.equal(getEscape.status, 403);
  } finally {
    await ctx.close();
  }
});

test('PUT /api/lyrics and POST /api/export/wav respect ?folder= query parameter', async () => {
  const ctx = await createIsolatedServer();
  try {
    const song = await loadBundledSong();
    const folder = 'Pop/Mandarin';
    const slug = 'sub-lrc-song';
    const customLrcDir = path.join(ctx.stemsDir, 'custom-sub-lrc');
    await fs.mkdir(customLrcDir, { recursive: true });
    await fs.writeFile(path.join(customLrcDir, 'lyrics.lrc'), '[00:00.00]Old\n', 'utf8');

    const putRes = await fetch(`${ctx.baseUrl}/api/songs/${slug}?folder=${encodeURIComponent(folder)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...song,
        title: 'Sub LRC Song',
        lyrics: { src: '/stems/custom-sub-lrc/lyrics.lrc', offsetSec: 0 }
      })
    });
    assert.equal(putRes.status, 200);

    // PUT /api/lyrics/:slug?folder=... overwrites configured in-place LRC
    const newLrc = '[00:00.00]Updated in subfolder\n';
    const lyrRes = await fetch(`${ctx.baseUrl}/api/lyrics/${slug}?folder=${encodeURIComponent(folder)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: newLrc
    });
    assert.equal(lyrRes.status, 200);
    const lyrData = await lyrRes.json();
    assert.equal(lyrData.src, '/stems/custom-sub-lrc/lyrics.lrc');
    const diskLrc = await fs.readFile(path.join(customLrcDir, 'lyrics.lrc'), 'utf8');
    assert.equal(diskLrc, newLrc);

    // Reject invalid folder on lyrics and export
    const badLyr = await fetch(`${ctx.baseUrl}/api/lyrics/${slug}?folder=${encodeURIComponent('../bad')}`, {
      method: 'PUT',
      body: '[00:00.00]No\n'
    });
    assert.equal(badLyr.status, 400);

    const wav = makeTestWav(0.15, 48000);
    const badExp = await fetch(`${ctx.baseUrl}/api/export/wav?slug=${slug}&folder=${encodeURIComponent('../bad')}&mp3=0&quality=standard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: wav
    });
    assert.equal(badExp.status, 400);

    // Export picks up subfolder song's LRC alongside WAV
    const expRes = await fetch(`${ctx.baseUrl}/api/export/wav?slug=${slug}&folder=${encodeURIComponent(folder)}&mp3=0&quality=standard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: wav
    });
    assert.equal(expRes.status, 200);
    const expData = await expRes.json();
    assert.equal(expData.lrcFile, `${slug}.lrc`);
    const exportedLrc = await fs.readFile(path.join(ctx.exportsDir, `${slug}.lrc`), 'utf8');
    assert.equal(exportedLrc, newLrc);
  } finally {
    await ctx.close();
  }
});

test('POST /api/folders/move-song and /api/folders/rename handle normal moves, conflicts (409), self-nesting (400), and missing sources (404)', async () => {
  const ctx = await createIsolatedServer();
  try {
    const song = await loadBundledSong();

    // Seed stems/<slug>/sentinel.txt to prove move-song never touches stems/
    await fs.mkdir(path.join(ctx.stemsDir, 'alpha'), { recursive: true });
    await fs.writeFile(path.join(ctx.stemsDir, 'alpha', 'sentinel.txt'), 'keep-me', 'utf8');

    // Save alpha in root, and seed another alpha in dup-dir on disk to test move-song 409 SLUG_EXISTS
    const putAlphaRoot = await fetch(`${ctx.baseUrl}/api/songs/alpha`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Alpha Root' })
    });
    assert.equal(putAlphaRoot.status, 200);
    await fs.mkdir(path.join(ctx.songsDir, 'dup-dir'), { recursive: true });
    await fs.writeFile(
      path.join(ctx.songsDir, 'dup-dir', 'alpha.json'),
      JSON.stringify({ ...song, title: 'Alpha Dup' }),
      'utf8'
    );

    // Move conflict -> 409 SLUG_EXISTS
    const conflictRes = await fetch(`${ctx.baseUrl}/api/folders/move-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'alpha', fromFolder: '', toFolder: 'dup-dir' })
    });
    assert.equal(conflictRes.status, 409);
    const conflictData = await conflictRes.json();
    assert.equal(conflictData.code, 'SLUG_EXISTS');
    assert.equal(conflictData.slug, 'alpha');

    // Move missing -> 404
    const missingMove = await fetch(`${ctx.baseUrl}/api/folders/move-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'ghost', fromFolder: '', toFolder: 'pop' })
    });
    assert.equal(missingMove.status, 404);

    // Move alpha from root to pop/classic (auto-creates target dir)
    const moveOk = await fetch(`${ctx.baseUrl}/api/folders/move-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'alpha', fromFolder: '', toFolder: 'pop/classic' })
    });
    assert.equal(moveOk.status, 200);
    const moveData = await moveOk.json();
    assert.equal(moveData.ok, true);
    assert.equal(moveData.id, 'pop/classic/alpha');
    assert.ok(moveData.folders.includes('pop/classic'));
    assert.ok(moveData.songs.some((s) => s.id === 'pop/classic/alpha'));
    assert.equal(await fs.readFile(path.join(ctx.stemsDir, 'alpha', 'sentinel.txt'), 'utf8'), 'keep-me');
    await assert.rejects(() => fs.access(path.join(ctx.songsDir, 'alpha.json')));

    // Rename into itself or equal -> 400
    const renameSame = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'pop', to: 'pop' })
    });
    assert.equal(renameSame.status, 400);

    const renameIntoChild = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'pop', to: 'pop/sub' })
    });
    assert.equal(renameIntoChild.status, 400);

    // Rename missing -> 404
    const renameMissing = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'does-not-exist', to: 'new-dir' })
    });
    assert.equal(renameMissing.status, 404);

    // Rename target exists -> 409
    const renameConflict = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'pop', to: 'dup-dir' })
    });
    assert.equal(renameConflict.status, 409);

    // Sibling prefix rename pop -> pop2 succeeds and updates nested songs list
    const renameOk = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'pop', to: 'pop2' })
    });
    assert.equal(renameOk.status, 200);
    const renameData = await renameOk.json();
    assert.equal(renameData.ok, true);
    assert.equal(renameData.from, 'pop');
    assert.equal(renameData.to, 'pop2');
    assert.ok(renameData.folders.includes('pop2'));
    assert.ok(renameData.folders.includes('pop2/classic'));
    assert.ok(!renameData.folders.includes('pop'));
    assert.ok(renameData.songs.some((s) => s.id === 'pop2/classic/alpha' && s.folder === 'pop2/classic'));
  } finally {
    await ctx.close();
  }
});

test('POST /api/import/jobs imports into nested folder and deduplicates slugs globally across folders', async () => {
  const ctx = await createIsolatedServer();
  const prevDisableFfmpeg = process.env.OPENEDM_DISABLE_FFMPEG;
  process.env.OPENEDM_DISABLE_FFMPEG = '1';
  try {
    const wav = makeTestWav(0.15, 48000);
    const up1 = await fetch(`${ctx.baseUrl}/api/import/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent('My Hit.wav')
      },
      body: wav
    });
    assert.equal(up1.status, 200);
    const { uploadId: uploadId1 } = await up1.json();

    // Reject invalid folder on import
    const badFolderJob = await fetch(`${ctx.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'single',
        uploadIds: [uploadId1],
        title: 'Bad Folder',
        folder: '../escape'
      })
    });
    assert.equal(badFolderJob.status, 400);

    // Import into nested folder with explicit slug
    const targetFolder = '人声流行/华语/周杰伦';
    const jobRes = await fetch(`${ctx.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'single',
        uploadIds: [uploadId1],
        title: 'Jay Import',
        slug: 'jay-import',
        folder: targetFolder,
        format: 'wav'
      })
    });
    assert.equal(jobRes.status, 202);
    const created = await jobRes.json();
    assert.equal(created.folder, targetFolder);
    assert.equal(created.id, `${targetFolder}/jay-import`);

    const finalJob = await pollJob(ctx.baseUrl, created.jobId);
    assert.equal(finalJob.status, 'done', `Import failed: ${finalJob.error}`);
    assert.equal(finalJob.result.slug, 'jay-import');
    assert.equal(finalJob.result.folder, targetFolder);
    assert.equal(finalJob.result.id, `${targetFolder}/jay-import`);

    // Song JSON lives in nested folder while stems/<slug>/ stays flat
    await fs.access(path.join(ctx.songsDir, '人声流行', '华语', '周杰伦', 'jay-import.json'));
    await fs.access(path.join(ctx.stemsDir, 'jay-import', 'full.wav'));

    // Cross-folder explicit slug collision -> 409 SLUG_EXISTS
    const up2 = await fetch(`${ctx.baseUrl}/api/import/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent('Another.wav')
      },
      body: wav
    });
    assert.equal(up2.status, 200);
    const { uploadId: uploadId2 } = await up2.json();

    const dupJobRes = await fetch(`${ctx.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'single',
        uploadIds: [uploadId2],
        title: 'Jay Import',
        slug: 'jay-import',
        folder: 'OtherFolder',
        format: 'wav'
      })
    });
    assert.equal(dupJobRes.status, 409);
    const dupData = await dupJobRes.json();
    assert.equal(dupData.code, 'SLUG_EXISTS');

    // Auto-slug deduplicates globally across folders
    const autoJobRes = await fetch(`${ctx.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'single',
        uploadIds: [uploadId2],
        title: 'jay-import',
        folder: 'OtherFolder',
        format: 'wav'
      })
    });
    assert.equal(autoJobRes.status, 202);
    const autoCreated = await autoJobRes.json();
    assert.equal(autoCreated.slug, 'jay-import-2');
    const autoFinal = await pollJob(ctx.baseUrl, autoCreated.jobId);
    assert.equal(autoFinal.status, 'done');
    assert.equal(autoFinal.result.id, 'OtherFolder/jay-import-2');
  } finally {
    if (prevDisableFfmpeg === undefined) delete process.env.OPENEDM_DISABLE_FFMPEG;
    else process.env.OPENEDM_DISABLE_FFMPEG = prevDisableFfmpeg;
    await ctx.close();
  }
});

test('folder endpoints enforce loopback Origin (403) and reject ../ traversal (400)', async () => {
  const ctx = await createIsolatedServer();
  try {
    const endpoints = [
      ['/api/folders', { path: 'evil' }],
      ['/api/folders/rename', { from: 'a', to: 'b' }],
      ['/api/folders/move-song', { slug: 'demo', fromFolder: '', toFolder: 'a' }]
    ];

    for (const [ep, body] of endpoints) {
      const res = await fetch(`${ctx.baseUrl}${ep}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example'
        },
        body: JSON.stringify(body)
      });
      assert.equal(res.status, 403, `Expected 403 on ${ep} with cross-site Origin`);
    }

    const travChecks = [
      ['/api/folders', { path: '../outside' }],
      ['/api/folders', { path: 'a/../../outside' }],
      ['/api/folders/rename', { from: '../a', to: 'b' }],
      ['/api/folders/rename', { from: 'a', to: '../b' }],
      ['/api/folders/move-song', { slug: 'demo', fromFolder: '../a', toFolder: '' }],
      ['/api/folders/move-song', { slug: 'demo', fromFolder: '', toFolder: 'a/../b' }],
      ['/api/folders/move-song', { slug: '../demo', fromFolder: '', toFolder: '' }]
    ];

    for (const [ep, body] of travChecks) {
      const res = await fetch(`${ctx.baseUrl}${ep}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal(res.status, 400, `Expected 400 on ${ep} for ${JSON.stringify(body)}`);
    }
  } finally {
    await ctx.close();
  }
});

test('default server GET /api/songs includes folders array and neon-protocol matching its folder', async () => {
  const neonEntry = await findSongEntry(path.join(ROOT, 'songs'), 'neon-protocol');
  const expectedId = neonEntry.folder ? `${neonEntry.folder}/neon-protocol` : 'neon-protocol';
  const server = createStudioServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/songs`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.folders));
    const neon = data.songs.find((s) => s.slug === 'neon-protocol');
    assert.ok(neon);
    assert.equal(neon.folder, neonEntry.folder);
    assert.equal(neon.id, expectedId);
  } finally {
    await server.importer?.shutdown();
    await new Promise((resolve) => server.close(resolve));
  }
});

function makeMinimalSong(title = 'Fixture Track') {
  const empty16 = Array(16).fill(0);
  const null16 = Array(16).fill(null);
  return {
    title,
    bpm: 120,
    key: 'F minor',
    master: { gain: 0.9 },
    tracks: {
      kick: { gain: 0.8, patterns: { A: empty16 } },
      drums: { gain: 0.8, patterns: { A: { clap: empty16, ch: empty16, oh: empty16, perc: empty16 } } },
      bass: { gain: 0.8, patterns: { A: null16 } },
      arp: { gain: 0.8, patterns: { A: null16 } },
      pad: { gain: 0.8, patterns: { A: [{ notes: ['F3'] }] } },
      lead: { gain: 0.8, patterns: { A: null16 } }
    },
    arrangement: [{ name: 'Intro', bars: 4, tracks: { kick: 'A' } }]
  };
}

test('PUT /api/songs/:slug enforces global slug uniqueness across folders (409 SLUG_EXISTS) while allowing same-folder overwrite', async () => {
  const ctx = await createIsolatedServer();
  try {
    const song = makeMinimalSong('Original In A');

    // Create dup-slug in folder "a"
    const createRes = await fetch(`${ctx.baseUrl}/api/songs/dup-slug?folder=a`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(song)
    });
    assert.equal(createRes.status, 200);

    // Updating same folder "a" still succeeds (200)
    const updateRes = await fetch(`${ctx.baseUrl}/api/songs/dup-slug?folder=a`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Updated In A' })
    });
    assert.equal(updateRes.status, 200);

    // Cross-folder PUT into "b" returns 409 and must NOT write b/dup-slug.json
    const dupBRes = await fetch(`${ctx.baseUrl}/api/songs/dup-slug?folder=b`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Conflict In B' })
    });
    assert.equal(dupBRes.status, 409);
    const dupBData = await dupBRes.json();
    assert.equal(dupBData.code, 'SLUG_EXISTS');
    assert.equal(dupBData.slug, 'dup-slug');
    assert.equal(dupBData.existingFolder, 'a');
    assert.ok(dupBData.error.includes('dup-slug'));
    assert.ok(dupBData.error.includes('a'));
    await assert.rejects(() => fs.access(path.join(ctx.songsDir, 'b', 'dup-slug.json')));

    // Cross-folder PUT into root also returns 409 and must NOT write root dup-slug.json
    const dupRootRes = await fetch(`${ctx.baseUrl}/api/songs/dup-slug`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Conflict In Root' })
    });
    assert.equal(dupRootRes.status, 409);
    const dupRootData = await dupRootRes.json();
    assert.equal(dupRootData.code, 'SLUG_EXISTS');
    assert.equal(dupRootData.existingFolder, 'a');
    await assert.rejects(() => fs.access(path.join(ctx.songsDir, 'dup-slug.json')));

    // Root song -> subfolder conflict reports existingFolder: '' and "根目录"
    const rootCreate = await fetch(`${ctx.baseUrl}/api/songs/root-only`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Root Only' })
    });
    assert.equal(rootCreate.status, 200);
    const rootConflict = await fetch(`${ctx.baseUrl}/api/songs/root-only?folder=sub`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...song, title: 'Sub Conflict' })
    });
    assert.equal(rootConflict.status, 409);
    const rootConflictData = await rootConflict.json();
    assert.equal(rootConflictData.code, 'SLUG_EXISTS');
    assert.equal(rootConflictData.existingFolder, '');
    assert.ok(rootConflictData.error.includes('根目录'));
    await assert.rejects(() => fs.access(path.join(ctx.songsDir, 'sub', 'root-only.json')));
  } finally {
    await ctx.close();
  }
});

test('POST /api/folders/rename prevents symlink self-nesting (400) and regular-file parent/target errors without 500', async () => {
  const ctx = await createIsolatedServer();
  try {
    const dirA = path.join(ctx.songsDir, 'a');
    await fs.mkdir(dirA, { recursive: true });
    await fs.symlink(dirA, path.join(ctx.songsDir, 'link-to-a'));
    await fs.writeFile(path.join(ctx.songsDir, 'plain-file'), 'not-a-dir', 'utf8');

    // Internal symlink self-nesting into child -> 400 (never 500)
    const nestChild = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'a', to: 'link-to-a/sub' })
    });
    assert.equal(nestChild.status, 400);
    const nestChildData = await nestChild.json();
    assert.equal(nestChildData.error, '不能将目录移动到其自身或子目录内');

    // Internal symlink pointing to self -> 400 (never 500)
    const nestSelf = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'a', to: 'link-to-a' })
    });
    assert.equal(nestSelf.status, 400);

    // Target parent path is a regular file -> 400 (never 500)
    const fileParent = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'a', to: 'plain-file/sub' })
    });
    assert.equal(fileParent.status, 400);
    assert.ok((await fileParent.json()).error);

    // Target itself is an existing regular file -> 409 (never 500)
    const fileTarget = await fetch(`${ctx.baseUrl}/api/folders/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'a', to: 'plain-file' })
    });
    assert.equal(fileTarget.status, 409);
    assert.ok((await fileTarget.json()).error);

    // Original directory "a" remains intact
    const statA = await fs.stat(dirA);
    assert.equal(statA.isDirectory(), true);
  } finally {
    await ctx.close();
  }
});

test('write endpoints enforce loopback Origin (403) and POST /api/export/midi validates ?folder= (400)', async () => {
  const ctx = await createIsolatedServer();
  try {
    const song = makeMinimalSong('CSRF Check');
    const wav = makeTestWav(0.15, 48000);
    const crossSiteHeaders = { Origin: 'https://evil.example' };

    const putSongRes = await fetch(`${ctx.baseUrl}/api/songs/csrf-song`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...crossSiteHeaders },
      body: JSON.stringify(song)
    });
    assert.equal(putSongRes.status, 403);

    const putLyricsRes = await fetch(`${ctx.baseUrl}/api/lyrics/csrf-song`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8', ...crossSiteHeaders },
      body: '[00:00.00]Blocked\n'
    });
    assert.equal(putLyricsRes.status, 403);

    const exportWavRes = await fetch(`${ctx.baseUrl}/api/export/wav?slug=csrf-song&mp3=0&quality=standard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', ...crossSiteHeaders },
      body: wav
    });
    assert.equal(exportWavRes.status, 403);

    const exportMidiRes = await fetch(`${ctx.baseUrl}/api/export/midi?slug=csrf-song`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...crossSiteHeaders },
      body: JSON.stringify(song)
    });
    assert.equal(exportMidiRes.status, 403);

    // Invalid ?folder= on POST /api/export/midi returns 400
    const badFolderMidi = await fetch(`${ctx.baseUrl}/api/export/midi?slug=csrf-song&folder=${encodeURIComponent('../bad')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(song)
    });
    assert.equal(badFolderMidi.status, 400);
    assert.ok((await badFolderMidi.json()).error);
  } finally {
    await ctx.close();
  }
});
