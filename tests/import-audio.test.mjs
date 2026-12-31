import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateSong,
  isValidSongSlug,
  makeImportSlug,
  buildImportedSong,
  computeTotalBars
} from '../lib/schema.mjs';
import { encodeWavFromChannels } from '../lib/wav.mjs';
import { DEMUCS_INSTALL_HINT } from '../lib/importer.mjs';
import { createStudioServer } from '../server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SONGS_DIR = path.join(ROOT, 'songs');
const STEMS_DIR = path.join(ROOT, 'stems');

function makeTestWav(durationSec = 0.25, sampleRate = 48000) {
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

function makeMalformedLongWavHeader(durationSec = 901, sampleRate = 48000, channels = 2, bitsPerSample = 16) {
  const buf = Buffer.alloc(44);
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = durationSec * byteRate;
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

async function startTestServer() {
  const server = createStudioServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    baseUrl,
    close: async () => {
      await server.importer?.shutdown();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

async function uploadAudio(baseUrl, filename, buf, extraHeaders = {}) {
  const res = await fetch(`${baseUrl}/api/import/upload`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(filename),
      ...extraHeaders
    },
    body: buf
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function pollJob(baseUrl, jobId, { timeoutMs = 15000, intervalMs = 60 } = {}) {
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

function saveEnv(keys) {
  const snap = {};
  for (const k of keys) snap[k] = process.env[k];
  return () => {
    for (const k of keys) {
      if (snap[k] === undefined) delete process.env[k];
      else process.env[k] = snap[k];
    }
  };
}

async function cleanupSlugs(slugs) {
  for (const slug of slugs) {
    if (!slug) continue;
    await fs.rm(path.join(SONGS_DIR, `${slug}.json`), { force: true }).catch(() => {});
    await fs.rm(path.join(STEMS_DIR, slug), { recursive: true, force: true }).catch(() => {});
  }
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

test('makeImportSlug handles Chinese names, extensions, and conflict suffixes', () => {
  const cnSlug = makeImportSlug('烟雨江南.mp3');
  assert.match(cnSlug, /^import-\d{8}-[a-z0-9]{4}$/);
  assert.equal(isValidSongSlug(cnSlug), true);

  const untitledSlug = makeImportSlug('untitled.wav');
  assert.match(untitledSlug, /^import-\d{8}-[a-z0-9]{4}$/);
  assert.equal(isValidSongSlug(untitledSlug), true);

  const existing = new Set(['Midnight Drive', 'midnight-drive', 'midnight-drive-2']);
  const deduped = makeImportSlug('Midnight Drive.flac', existing);
  assert.equal(deduped, 'midnight-drive-3');
  assert.equal(isValidSongSlug(deduped), true);
});

test('buildImportedSong produces valid schema with zero sidechain and vocal id mapping', () => {
  const song = buildImportedSong({
    title: '测试歌曲',
    bpm: 120,
    durationSec: 480, // 240 bars at 120bpm
    tracks: [
      { role: 'vocal', label: 'Lead Vocal', src: '/stems/x/vocals.wav' },
      { role: 'drums', label: 'Drums', src: '/stems/x/drums.wav' },
      { role: 'bass', label: 'Bass', src: '/stems/x/bass.wav' },
      { role: 'other', label: 'Other', src: '/stems/x/other.wav' },
      { role: 'vocal', label: 'Harmony', src: '/stems/x/vocals-2.wav' }
    ]
  });

  const check = validateSong(song);
  assert.equal(check.valid, true, check.errors.join('; '));
  assert.equal(song.audioTracks.length, 5);
  assert.equal(song.audioTracks[0].id, 'vocals');
  assert.equal(song.audioTracks[0].color, '#2dd4bf');
  assert.equal(song.audioTracks[1].color, '#f59e0b');
  assert.equal(song.audioTracks[2].color, '#38bdf8');
  assert.equal(song.audioTracks[3].color, '#a78bfa');
  assert.equal(song.audioTracks[3].role, 'backing');
  assert.equal(song.audioTracks[4].id, 'vocals-2');
  for (const at of song.audioTracks) {
    assert.equal(at.sidechain, 0);
  }
  assert.ok(computeTotalBars(song) >= 240 && computeTotalBars(song) <= 512);

  // Empty tracks still produce a valid song
  const emptySong = buildImportedSong({ title: 'Empty', bpm: 128, durationSec: 1200, tracks: [] });
  assert.equal(validateSong(emptySong).valid, true);
  assert.ok(computeTotalBars(emptySong) <= 512);
});

test('import API rejects bad magic bytes (400) and cross-site origin (403)', async () => {
  const srv = await startTestServer();
  try {
    // Fake mp3 magic bytes -> 400
    const bad = await uploadAudio(srv.baseUrl, 'fake.mp3', Buffer.from('not an mp3 file at all'));
    assert.equal(bad.status, 400);

    // Cross-site Origin on upload -> 403
    const crossUpload = await uploadAudio(srv.baseUrl, 'ok.wav', makeTestWav(0.1), {
      Origin: 'https://evil.example.com'
    });
    assert.equal(crossUpload.status, 403);

    // Sec-Fetch-Site: cross-site on upload -> 403
    const sfsUpload = await uploadAudio(srv.baseUrl, 'ok.wav', makeTestWav(0.1), {
      'Sec-Fetch-Site': 'cross-site'
    });
    assert.equal(sfsUpload.status, 403);

    // Cross-site Origin on jobs -> 403
    const crossJob = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com'
      },
      body: JSON.stringify({ mode: 'single', uploadIds: ['x'] })
    });
    assert.equal(crossJob.status, 403);

    // Cross-site Origin on cancel -> 403
    const crossCancel = await fetch(`${srv.baseUrl}/api/import/jobs/abc/cancel`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(crossCancel.status, 403);
  } finally {
    await srv.close();
  }
});

test('single-track import works without demucs/ffmpeg, enforces 409 SLUG_EXISTS, and rejects demucs4', async () => {
  const restoreEnv = saveEnv(['OPENEDM_DISABLE_DEMUCS', 'OPENEDM_DISABLE_FFMPEG']);
  process.env.OPENEDM_DISABLE_DEMUCS = '1';
  process.env.OPENEDM_DISABLE_FFMPEG = '1';

  const srv = await startTestServer();
  const createdSlugs = [];
  const fixedSlug = '__test_import_single_cn__';
  createdSlugs.push(fixedSlug);

  try {
    const capRes = await fetch(`${srv.baseUrl}/api/import/capabilities?refresh=1`);
    assert.equal(capRes.status, 200);
    const caps = await capRes.json();
    assert.equal(caps.ok, true);
    assert.equal(caps.demucs.available, false);
    assert.equal(caps.demucs.disabled, true);
    assert.equal(typeof caps.demucs.reason, 'string');
    assert.equal(caps.demucs.reason.includes('OPENEDM_DISABLE_DEMUCS'), false);
    assert.equal(caps.ffmpeg.available, false);
    assert.equal(caps.ffprobe.available, false);
    assert.equal(DEMUCS_INSTALL_HINT, 'pipx install demucs');
    assert.doesNotMatch(DEMUCS_INSTALL_HINT, /#/);
    assert.doesNotMatch(DEMUCS_INSTALL_HINT, /[\u4e00-\u9fff]/);
    assert.equal(caps.demucs.installHint, DEMUCS_INSTALL_HINT);
    assert.doesNotMatch(caps.demucs.installHint, /#/);
    assert.doesNotMatch(caps.demucs.installHint, /[\u4e00-\u9fff]/);
    assert.equal(caps.limits.maxFileBytes, 209715200);
    assert.equal(caps.limits.maxDurationSec, 900);
    assert.equal(caps.limits.maxStems, 6);

    const wavBuf = makeTestWav(0.3, 48000);
    const up = await uploadAudio(srv.baseUrl, '夜风吹过海岸.wav', wavBuf);
    assert.equal(up.status, 200);
    assert.equal(up.data.ok, true);
    assert.equal(up.data.sampleRate, 48000);
    assert.ok(up.data.durationSec > 0.2 && up.data.durationSec < 0.5);

    // demucs4 rejected with 400 when disabled
    const demucsReject = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'demucs4', uploadIds: [up.data.uploadId] })
    });
    assert.equal(demucsReject.status, 400);

    // Single import with Chinese title & explicit slug
    const jobRes = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'single',
        uploadIds: [up.data.uploadId],
        title: '夜风吹过海岸',
        slug: fixedSlug,
        bpm: 118,
        format: 'flac'
      })
    });
    assert.equal(jobRes.status, 202);
    const jobCreated = await jobRes.json();
    assert.equal(jobCreated.slug, fixedSlug);

    const done = await pollJob(srv.baseUrl, jobCreated.jobId);
    assert.equal(done.status, 'done', done.error || '');
    assert.equal(done.result.stemCount, 1);
    assert.equal(done.result.format, 'wav'); // Fell back because ffmpeg is disabled
    assert.ok(done.warnings.length > 0);

    const songJson = JSON.parse(await fs.readFile(path.join(SONGS_DIR, `${fixedSlug}.json`), 'utf8'));
    assert.equal(validateSong(songJson).valid, true);
    assert.equal(songJson.title, '夜风吹过海岸');
    assert.equal(songJson.audioTracks[0].sidechain, 0);

    // Attempting same slug without overwrite -> 409 SLUG_EXISTS
    const up2 = await uploadAudio(srv.baseUrl, '夜风吹过海岸.wav', wavBuf);
    assert.equal(up2.status, 200);
    const conflictRes = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'single',
        uploadIds: [up2.data.uploadId],
        slug: fixedSlug
      })
    });
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.code, 'SLUG_EXISTS');
    assert.equal(conflictBody.slug, fixedSlug);
  } finally {
    await srv.close();
    await cleanupSlugs(createdSlugs);
    restoreEnv();
  }
});

test('4-track stems batch import maps roles and preserves vocals id', async () => {
  const restoreEnv = saveEnv(['OPENEDM_DISABLE_FFMPEG']);
  process.env.OPENEDM_DISABLE_FFMPEG = '1';

  const srv = await startTestServer();
  const slug = '__test_import_stems4__';

  try {
    const wav = makeTestWav(0.25, 48000);
    const files = [
      { name: 'lead_vocal.wav', role: 'vocal' },
      { name: 'drums_kit.wav', role: 'drums' },
      { name: 'sub_bass.wav', role: 'bass' },
      { name: 'synth_pad.wav', role: 'backing' }
    ];
    const uploadIds = [];
    const stemRoles = [];
    for (const f of files) {
      const up = await uploadAudio(srv.baseUrl, f.name, wav);
      assert.equal(up.status, 200);
      uploadIds.push(up.data.uploadId);
      stemRoles.push({ uploadId: up.data.uploadId, role: f.role });
    }

    const res = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'stems',
        uploadIds,
        stemRoles,
        title: 'Four Stem Batch',
        slug,
        format: 'wav'
      })
    });
    assert.equal(res.status, 202);
    const created = await res.json();
    const done = await pollJob(srv.baseUrl, created.jobId);
    assert.equal(done.status, 'done', done.error || '');
    assert.equal(done.result.stemCount, 4);

    const song = JSON.parse(await fs.readFile(path.join(SONGS_DIR, `${slug}.json`), 'utf8'));
    assert.equal(validateSong(song).valid, true);
    assert.equal(song.audioTracks[0].id, 'vocals');
    assert.equal(song.audioTracks[0].role, 'vocal');
    assert.equal(song.audioTracks[1].id, 'drums');
    assert.equal(song.audioTracks[2].id, 'bass');
    assert.equal(song.audioTracks[3].id, 'backing');
    assert.ok(song.audioTracks.every((t) => t.sidechain === 0));
  } finally {
    await srv.close();
    await cleanupSlugs([slug]);
    restoreEnv();
  }
});

test('mocked OPENEDM_DEMUCS_BIN exports 4 stems cleanly', async () => {
  const restoreEnv = saveEnv(['OPENEDM_DEMUCS_BIN', 'OPENEDM_DISABLE_DEMUCS', 'OPENEDM_DISABLE_FFMPEG']);
  delete process.env.OPENEDM_DISABLE_DEMUCS;
  process.env.OPENEDM_DISABLE_FFMPEG = '1';

  const mockDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openedm-mock-demucs-'));
  const mockBin = path.join(mockDir, 'mock-demucs.sh');
  const script = `#!/bin/sh
if [ "$1" = "--help" ]; then
  echo "usage: demucs [-n MODEL] [-d DEVICE] [--out OUT] track"
  exit 0
fi
OUT=""
SRC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    -n|-d) shift 2 ;;
    *) SRC="$1"; shift ;;
  esac
done
printf "Separating track\\r 50%%|#####     |\\r100%%|##########|\\n" >&2
TARGET="$OUT/htdemucs/clip"
mkdir -p "$TARGET"
cp "$SRC" "$TARGET/vocals.wav"
cp "$SRC" "$TARGET/drums.wav"
cp "$SRC" "$TARGET/bass.wav"
cp "$SRC" "$TARGET/other.wav"
exit 0
`;
  await fs.writeFile(mockBin, script, { mode: 0o755 });
  process.env.OPENEDM_DEMUCS_BIN = mockBin;

  const srv = await startTestServer();
  const slug = '__test_import_demucs_mock__';

  try {
    const capRes = await fetch(`${srv.baseUrl}/api/import/capabilities?refresh=1`);
    const caps = await capRes.json();
    assert.equal(caps.demucs.available, true);
    assert.equal(caps.demucs.disabled, false);
    assert.equal(caps.demucs.bin, mockBin);

    const up = await uploadAudio(srv.baseUrl, 'demo.wav', makeTestWav(0.25, 48000));
    assert.equal(up.status, 200);

    const res = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'demucs4',
        uploadIds: [up.data.uploadId],
        title: 'Mock Demucs Song',
        slug,
        format: 'wav'
      })
    });
    assert.equal(res.status, 202);
    const created = await res.json();
    const done = await pollJob(srv.baseUrl, created.jobId);
    assert.equal(done.status, 'done', done.error || '');
    assert.equal(done.result.stemCount, 4);

    const song = JSON.parse(await fs.readFile(path.join(SONGS_DIR, `${slug}.json`), 'utf8'));
    assert.equal(validateSong(song).valid, true);
    const ids = song.audioTracks.map((t) => t.id).sort();
    assert.deepEqual(ids, ['bass', 'drums', 'other', 'vocals']);
  } finally {
    await srv.close();
    await cleanupSlugs([slug]);
    await fs.rm(mockDir, { recursive: true, force: true }).catch(() => {});
    restoreEnv();
  }
});

test('cancelling an in-flight demucs job terminates child process and leaves no residue', async () => {
  const restoreEnv = saveEnv(['OPENEDM_DEMUCS_BIN', 'OPENEDM_DISABLE_DEMUCS', 'OPENEDM_DISABLE_FFMPEG']);
  delete process.env.OPENEDM_DISABLE_DEMUCS;
  process.env.OPENEDM_DISABLE_FFMPEG = '1';

  const mockDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openedm-cancel-demucs-'));
  const pidFile = path.join(mockDir, 'child.pid');
  const mockBin = path.join(mockDir, 'slow-demucs.sh');
  const script = `#!/bin/sh
if [ "$1" = "--help" ]; then
  echo "usage: demucs"
  exit 0
fi
sleep 30 &
CHILD_PID=$!
echo "$CHILD_PID" > "${pidFile}"
echo "Separating track 10%" >&2
wait "$CHILD_PID"
exit 0
`;
  await fs.writeFile(mockBin, script, { mode: 0o755 });
  process.env.OPENEDM_DEMUCS_BIN = mockBin;

  const srv = await startTestServer();
  const slug = '__test_import_cancel__';

  try {
    const up = await uploadAudio(srv.baseUrl, 'long.wav', makeTestWav(0.25, 48000));
    assert.equal(up.status, 200);

    const res = await fetch(`${srv.baseUrl}/api/import/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'demucs4',
        uploadIds: [up.data.uploadId],
        title: 'Cancel Me',
        slug,
        format: 'wav'
      })
    });
    assert.equal(res.status, 202);
    const created = await res.json();

    // Wait until child pid file appears
    let childPid = 0;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        const raw = await fs.readFile(pidFile, 'utf8');
        const parsed = parseInt(raw.trim(), 10);
        if (parsed > 0) {
          childPid = parsed;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(childPid > 0, 'Mock child process should have started');
    assert.equal(isPidAlive(childPid), true);

    const cancelRes = await fetch(`${srv.baseUrl}/api/import/jobs/${created.jobId}/cancel`, {
      method: 'POST'
    });
    assert.equal(cancelRes.status, 200);
    const cancelData = await cancelRes.json();
    assert.equal(cancelData.status, 'cancelled');

    const statusRes = await fetch(`${srv.baseUrl}/api/import/jobs/${created.jobId}`);
    const statusData = await statusRes.json();
    assert.equal(statusData.status, 'cancelled');

    // Allow OS a brief moment to reap the terminated child
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(isPidAlive(childPid), false, `Child PID ${childPid} should be terminated`);

    // Ensure no song or staging dir residue remains
    const songExists = await fs.stat(path.join(SONGS_DIR, `${slug}.json`)).then(() => true).catch(() => false);
    assert.equal(songExists, false);
    const stemEntries = await fs.readdir(STEMS_DIR);
    assert.equal(stemEntries.some((e) => e.startsWith(slug)), false);
  } finally {
    await srv.close();
    await cleanupSlugs([slug]);
    await fs.rm(mockDir, { recursive: true, force: true }).catch(() => {});
    restoreEnv();
  }
});

test('44-byte malformed WAV declaring 901s duration is rejected with HTTP 400', async () => {
  const srv = await startTestServer();
  try {
    const res = await uploadAudio(srv.baseUrl, 'malformed-901s.wav', makeMalformedLongWavHeader(901));
    assert.equal(res.status, 400);
    assert.match(String(res.data?.error || ''), /901|时长|超过上限/);
  } finally {
    await srv.close();
  }
});
