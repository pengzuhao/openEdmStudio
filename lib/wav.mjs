// PCM 16-bit Stereo WAV encoder + Peak/RMS meter utilities.
// Pure ES module compatible with both Browser and Node.js.

export function encodeWavFromChannels(left, right, sampleRate = 48000) {
  const numFrames = left.length;
  const numChannels = 2;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');

  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    offset += 2;
    view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function encodeWav24FromChannels(left, right, sampleRate = 48000) {
  const numFrames = left.length;
  const numChannels = 2;
  const bitsPerSample = 24;
  const bytesPerSample = 3;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');

  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);

  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    const li = l < 0 ? Math.round(l * 0x800000) : Math.round(l * 0x7fffff);
    const ri = r < 0 ? Math.round(r * 0x800000) : Math.round(r * 0x7fffff);
    view.setUint8(offset, li & 0xff);
    view.setUint8(offset + 1, (li >> 8) & 0xff);
    view.setUint8(offset + 2, (li >> 16) & 0xff);
    offset += 3;
    view.setUint8(offset, ri & 0xff);
    view.setUint8(offset + 1, (ri >> 8) & 0xff);
    view.setUint8(offset + 2, (ri >> 16) & 0xff);
    offset += 3;
  }

  return new Uint8Array(buffer);
}

export function analyzeAudioStats(left, right) {
  let peak = 0;
  let sumSq = 0;
  const n = left.length;
  for (let i = 0; i < n; i++) {
    const al = Math.abs(left[i]);
    const ar = Math.abs(right[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    sumSq += left[i] * left[i] + right[i] * right[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n * 2));
  const peakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
  const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
  return {
    peak: Number(peak.toFixed(4)),
    peakDb: Number(peakDb.toFixed(1)),
    rmsDb: Number(rmsDb.toFixed(1))
  };
}

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}
