#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> [1/5] Validate valid song config"
node cli.mjs validate songs/demos/neon-protocol.json

echo "==> [2/5] Negative test: reject invalid song config"
BAD_JSON="/tmp/edm-studio-bad-$$.json"
cat > "$BAD_JSON" <<'EOF'
{"title": "Broken", "bpm": 999, "tracks": {}, "arrangement": []}
EOF
if node cli.mjs validate "$BAD_JSON" >/dev/null 2>&1; then
  echo "FAIL: invalid config unexpectedly passed validation"
  rm -f "$BAD_JSON"
  exit 1
fi
rm -f "$BAD_JSON"
echo "OK: invalid config properly rejected"

echo "==> [3/5] Export multi-track MIDI & verify SMF header"
node cli.mjs midi songs/demos/neon-protocol.json
node -e "
const fs = require('fs');
const b = fs.readFileSync('exports/neon-protocol.mid');
if (b.subarray(0,4).toString('ascii') !== 'MThd' || b.length < 1000) {
  throw new Error('Invalid MIDI output: ' + b.length);
}
console.log('OK: MIDI header valid (' + b.length + ' bytes)');
"

echo "==> [4/5] Server API positive + negative checks"
PORT=4399 node server.mjs >/tmp/edm-studio-verify-server.log 2>&1 &
SRV_PID=$!
trap 'kill $SRV_PID 2>/dev/null || true' EXIT

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS http://127.0.0.1:4399/api/songs >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

curl -fsS http://127.0.0.1:4399/api/songs | node -e "
const d = JSON.parse(require('fs').readFileSync(0,'utf8'));
if (!d.songs.some(s => s.slug === 'neon-protocol' && s.valid)) {
  throw new Error('neon-protocol missing or invalid in /api/songs');
}
console.log('OK: GET /api/songs verified');
"

BAD_STATUS=$(curl -s -o /tmp/edm-bad-resp.json -w "%{http_code}" \
  -X PUT -H "Content-Type: application/json" \
  --data '{"title":"Bad","bpm":500,"tracks":{},"arrangement":[]}' \
  http://127.0.0.1:4399/api/songs/should-not-write)

if [ "$BAD_STATUS" != "400" ]; then
  echo "FAIL: expected HTTP 400 for invalid PUT, got $BAD_STATUS"
  cat /tmp/edm-bad-resp.json
  exit 1
fi
if [ -f "songs/should-not-write.json" ]; then
  echo "FAIL: invalid song was written to disk!"
  exit 1
fi
rm -f /tmp/edm-bad-resp.json
echo "OK: PUT invalid song returned HTTP 400 and did not touch disk"

kill "$SRV_PID" 2>/dev/null || true
trap - EXIT

echo "==> [5/5] Full offline WAV + MP3 compilation & audio loudness check"
node cli.mjs compile songs/demos/neon-protocol.json

node -e "
const fs = require('fs');
const b = fs.readFileSync('exports/neon-protocol.wav');
if (b.subarray(0,4).toString('ascii') !== 'RIFF' || b.subarray(8,12).toString('ascii') !== 'WAVE') {
  throw new Error('Invalid WAV header');
}
const sr = b.readUInt32LE(24);
const ch = b.readUInt16LE(22);
const dataBytes = b.readUInt32LE(40);
const dur = dataBytes / (sr * ch * 2);
let peak = 0, sumSq = 0;
const samples = Math.min(dataBytes / 2, sr * ch * 40);
for (let i = 0; i < samples; i++) {
  const v = b.readInt16LE(44 + i * 2) / 32768;
  const a = Math.abs(v);
  if (a > peak) peak = a;
  sumSq += v * v;
}
const rms = Math.sqrt(sumSq / samples);
const rmsDb = 20 * Math.log10(Math.max(rms, 1e-6));
const peakDb = 20 * Math.log10(Math.max(peak, 1e-6));
if (sr !== 48000 || ch !== 2 || dur < 130) {
  throw new Error('Unexpected WAV params: sr=' + sr + ' ch=' + ch + ' dur=' + dur);
}
if (rmsDb < -30) {
  throw new Error('WAV appears nearly silent! rmsDb=' + rmsDb.toFixed(1));
}
console.log('OK: WAV verified — ' + sr + 'Hz ' + ch + 'ch ' + dur.toFixed(1) + 's | Peak ' + peakDb.toFixed(1) + ' dBFS | RMS ' + rmsDb.toFixed(1) + ' dBFS');
"

if [ -f "exports/neon-protocol.mp3" ]; then
  /opt/homebrew/bin/ffprobe -v error -show_entries format=duration,bit_rate -of default=noprint_wrappers=1 exports/neon-protocol.mp3
  echo "OK: MP3 verified"
fi

echo "ALL CHECKS PASSED"
