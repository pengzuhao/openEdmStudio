// Standard MIDI File (SMF Type 1) multi-track exporter.
// Exports Kick/Drums (GM ch 10), Bass, Arp, Pad, and Lead with exact BPM & arrangement.

import { noteToMidi } from './schema.mjs';

const PPQ = 480; // Ticks per quarter note
const STEP_TICKS = PPQ / 4; // 16th note = 120 ticks
const BAR_TICKS = PPQ * 4;  // 4/4 bar = 1920 ticks

const GM_DRUM_NOTES = {
  kick: 36,
  clap: 39,
  ch: 42,
  oh: 46,
  perc: 75
};

export function exportSongToMidi(song) {
  const tracks = [];

  // Track 0: Tempo & Time Signature meta track
  const tempoMicros = Math.round(60_000_000 / (song.bpm || 126));
  const metaEvents = [
    { tick: 0, bytes: metaText(0x03, song.title || 'EDM Track') },
    {
      tick: 0,
      bytes: [0xff, 0x51, 0x03, (tempoMicros >> 16) & 0xff, (tempoMicros >> 8) & 0xff, tempoMicros & 0xff]
    },
    { tick: 0, bytes: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] } // 4/4
  ];
  tracks.push(encodeTrack(metaEvents));

  // Track 1: Drums (Kick + Percussion on MIDI Channel 10 -> index 9)
  const drumEvents = [{ tick: 0, bytes: metaText(0x03, 'Drums & Kick') }];
  // Track 2..5: Melodic tracks
  const melodicSpecs = [
    { id: 'bass', name: 'Rolling Bass', ch: 0, program: 38 }, // Synth Bass 1
    { id: 'arp', name: 'Melodic Arp', ch: 1, program: 81 },   // Saw Lead
    { id: 'pad', name: 'Dark Pad', ch: 2, program: 89 },      // Warm Pad
    { id: 'lead', name: 'Cyber Lead', ch: 3, program: 80 }    // Square/Saw Lead
  ];

  const melodicEvents = {};
  for (const spec of melodicSpecs) {
    melodicEvents[spec.id] = [
      { tick: 0, bytes: metaText(0x03, spec.name) },
      { tick: 0, bytes: [0xc0 | spec.ch, spec.program] }
    ];
  }

  let currentBar = 0;
  for (const sec of song.arrangement || []) {
    const bars = sec.bars || 4;
    const secTracks = sec.tracks || {};

    for (let b = 0; b < bars; b++) {
      const barStartTick = (currentBar + b) * BAR_TICKS;

      // Kick
      const kickPatName = secTracks.kick;
      if (kickPatName && !song.tracks.kick?.muted) {
        const pat = song.tracks.kick.patterns[kickPatName] || [];
        for (let s = 0; s < 16; s++) {
          const vel = pat[s] || 0;
          if (vel > 0) {
            addNote(drumEvents, 9, GM_DRUM_NOTES.kick, barStartTick + s * STEP_TICKS, STEP_TICKS - 10, vel);
          }
        }
      }

      // Drums
      const drumPatName = secTracks.drums;
      if (drumPatName && !song.tracks.drums?.muted) {
        const pat = song.tracks.drums.patterns[drumPatName] || {};
        for (const lane of ['clap', 'ch', 'oh', 'perc']) {
          const arr = pat[lane] || [];
          for (let s = 0; s < 16; s++) {
            const vel = arr[s] || 0;
            if (vel > 0) {
              const dur = lane === 'oh' ? STEP_TICKS * 2 : STEP_TICKS - 15;
              addNote(drumEvents, 9, GM_DRUM_NOTES[lane], barStartTick + s * STEP_TICKS, dur, vel);
            }
          }
        }
      }

      // Bass, Arp, Lead (16 or 32 step patterns)
      for (const spec of melodicSpecs) {
        if (spec.id === 'pad') continue;
        const patName = secTracks[spec.id];
        if (!patName || song.tracks[spec.id]?.muted) continue;
        const pat = song.tracks[spec.id].patterns[patName];
        if (!Array.isArray(pat)) continue;

        const patBars = pat.length === 32 ? 2 : 1;
        const offsetStep = (b % patBars) * 16;
        for (let s = 0; s < 16; s++) {
          const cell = pat[offsetStep + s];
          if (!cell) continue;
          const noteStr = typeof cell === 'string' ? cell : cell.note;
          const midi = noteToMidi(noteStr);
          if (midi === null) continue;
          const vel = typeof cell === 'object' && cell.vel !== undefined ? cell.vel : 0.85;
          const lenSteps = typeof cell === 'object' && cell.len !== undefined ? cell.len : 0.85;
          const durTicks = Math.max(20, Math.round(lenSteps * STEP_TICKS));
          addNote(melodicEvents[spec.id], spec.ch, midi, barStartTick + s * STEP_TICKS, durTicks, vel);
        }
      }
    }

    // Pad chords loop every 4 bars (or pattern span) inside section
    const padPatName = secTracks.pad;
    if (padPatName && !song.tracks.pad?.muted) {
      const chords = song.tracks.pad.patterns[padPatName] || [];
      const cycleBars = Math.max(
        1,
        ...chords.map((c) => Math.ceil(((c.bar || 0) + (c.lenBars || 1))))
      );
      for (let cycleStart = 0; cycleStart < bars; cycleStart += cycleBars) {
        for (const ev of chords) {
          const evBar = cycleStart + (ev.bar || 0);
          if (evBar >= bars) continue;
          const clampedLen = Math.min(ev.lenBars || 1, bars - evBar);
          const startTick = (currentBar + evBar) * BAR_TICKS;
          const durTicks = Math.max(STEP_TICKS, Math.round(clampedLen * BAR_TICKS) - 20);
          const vel = ev.vel ?? 0.72;
          for (const n of ev.notes || []) {
            const midi = noteToMidi(n);
            if (midi !== null) {
              addNote(melodicEvents.pad, 2, midi, startTick, durTicks, vel);
            }
          }
        }
      }
    }

    currentBar += bars;
  }

  tracks.push(encodeTrack(drumEvents));
  for (const spec of melodicSpecs) {
    tracks.push(encodeTrack(melodicEvents[spec.id]));
  }

  // Assemble SMF header + tracks
  const header = new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // header length = 6
    0x00, 0x01,             // format 1 (multi-track)
    (tracks.length >> 8) & 0xff, tracks.length & 0xff,
    (PPQ >> 8) & 0xff, PPQ & 0xff
  ]);

  const totalLen = header.length + tracks.reduce((s, t) => s + t.length, 0);
  const out = new Uint8Array(totalLen);
  out.set(header, 0);
  let pos = header.length;
  for (const t of tracks) {
    out.set(t, pos);
    pos += t.length;
  }
  return out;
}

function addNote(list, ch, midi, startTick, durTicks, velNorm) {
  const vel = Math.max(1, Math.min(127, Math.round(velNorm * 127)));
  list.push({ tick: startTick, order: 1, bytes: [0x90 | ch, midi, vel] });
  list.push({ tick: startTick + durTicks, order: 0, bytes: [0x80 | ch, midi, 0] });
}

function encodeTrack(events) {
  const sorted = [...events].sort((a, b) => a.tick - b.tick || (a.order ?? 0) - (b.order ?? 0));
  const body = [];
  let prevTick = 0;

  for (const ev of sorted) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    pushVarLen(body, delta);
    body.push(...ev.bytes);
  }
  // End of Track meta event
  body.push(0x00, 0xff, 0x2f, 0x00);

  const len = body.length;
  const track = new Uint8Array(8 + len);
  track.set([0x4d, 0x54, 0x72, 0x6b], 0); // MTrk
  track[4] = (len >>> 24) & 0xff;
  track[5] = (len >>> 16) & 0xff;
  track[6] = (len >>> 8) & 0xff;
  track[7] = len & 0xff;
  track.set(body, 8);
  return track;
}

function metaText(typeByte, text) {
  const bytes = Array.from(new TextEncoder().encode(text));
  return [0xff, typeByte, ...encodeVarLen(bytes.length), ...bytes];
}

function encodeVarLen(val) {
  const out = [];
  pushVarLen(out, val);
  return out;
}

function pushVarLen(arr, value) {
  let v = value >>> 0;
  const stack = [v & 0x7f];
  while ((v >>= 7) > 0) {
    stack.push((v & 0x7f) | 0x80);
  }
  while (stack.length) arr.push(stack.pop());
}
