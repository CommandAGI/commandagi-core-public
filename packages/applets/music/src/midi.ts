// A minimal Standard MIDI File (SMF, format 1) encoder. Turns the decoded music model into
// real, portable `.mid` bytes: a header chunk + a meta track (tempo / time-signature) + one MTrk per music
// track (track-name meta, then note-on/note-off events whose delta-times come straight from the beat
// model). A "beat" in the model is a quarter note, so ticks = beat * PPQ. No dependency — a compact,
// spec-correct writer so the output opens in any DAW / MIDI tool.

import type { MusicModel } from "./song-model";
import type { MidiExportOptions } from "./project";


/** Variable-length quantity (MIDI delta-time encoding). */
function vlq(value: number): number[] {
  let v = Math.max(0, Math.round(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function be16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}
function be32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

/** Wrap event bytes in an MTrk chunk (adding the mandatory end-of-track meta). */
function chunk(id: string, body: number[]): number[] {
  return [...[...id].map((c) => c.charCodeAt(0)), ...be32(body.length), ...body];
}

function textMeta(type: number, text: string): number[] {
  const bytes = [...text].map((c) => c.charCodeAt(0) & 0xff);
  return [0x00, 0xff, type, ...vlq(bytes.length), ...bytes];
}

/**
 * The tempo map as MIDI set-tempo meta events with their delta times. `master.tempo` is a `TempoMap`: every tempo in
 * force from the beat it takes effect, so every change is written at its own beat, not only the first.
 */
function tempoEvents(map: MusicModel["master"]["tempo"], PPQ: number): number[] {
  const changes = [...map].sort((a, b) => a.atBeat - b.atBeat);
  const out: number[] = [];
  let prevBeat = 0;
  for (const change of changes) {
    const usPerQuarter = Math.round(60_000_000 / change.bpm);
    const deltaTicks = Math.max(0, Math.round((change.atBeat - prevBeat) * PPQ));
    out.push(
      ...vlq(deltaTicks),
      0xff,
      0x51,
      0x03,
      (usPerQuarter >> 16) & 0xff,
      (usPerQuarter >> 8) & 0xff,
      usPerQuarter & 0xff,
    );
    prevBeat = Math.max(prevBeat, change.atBeat);
  }
  return out;
}

/** Encode the music model to Standard MIDI File bytes (format 1), at `resolution` ticks per quarter note (a beat). */
export function encodeMidi(model: MusicModel, { resolution: PPQ }: MidiExportOptions = { resolution: 480 }): Uint8Array {
  const num = model.master.timeSig?.num ?? 4;
  const den = model.master.timeSig?.den ?? 4;
  const denPow = Math.max(0, Math.round(Math.log2(den))); // MIDI stores denominator as a power of two

  // ── meta track (tempo + time signature) ──────────────────────────────────────────────────────────────
  const meta: number[] = [];
  meta.push(...textMeta(0x03, model.name || "Untitled")); // sequence/track name
  meta.push(...tempoEvents(model.master.tempo, PPQ)); // every set-tempo in the map, at its own beat
  meta.push(0x00, 0xff, 0x58, 0x04, num, denPow, 24, 8); // time signature
  meta.push(0x00, 0xff, 0x2f, 0x00); // end of track

  const tracks: number[][] = [chunk("MTrk", meta)];

  // ── one MTrk per music track ────────────────────────────────────────────────────────────────────────
  model.tracks.forEach((t, ti) => {
    const channel = ti % 16;
    // Absolute-tick events, then converted to delta-times.
    const events: { tick: number; data: number[] }[] = [];
    for (const n of t.notes) {
      const onTick = Math.round(n.at * PPQ);
      const offTick = Math.round((n.at + Math.max(0.01, n.dur)) * PPQ);
      const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)));
      const vel = Math.max(1, Math.min(127, Math.round((n.vel ?? 0.8) * 127)));
      events.push({ tick: onTick, data: [0x90 | channel, pitch, vel] });
      events.push({ tick: offTick, data: [0x80 | channel, pitch, 0] });
    }
    // Stable sort: at equal tick, note-offs (0x80) before note-ons (0x90) so zero-length gaps don't hang.
    events.sort((a, b) => a.tick - b.tick || (a.data[0]! & 0xf0) - (b.data[0]! & 0xf0));

    const body: number[] = [];
    body.push(...textMeta(0x03, t.name || `Track ${ti + 1}`));
    let last = 0;
    for (const ev of events) {
      body.push(...vlq(ev.tick - last), ...ev.data);
      last = ev.tick;
    }
    body.push(0x00, 0xff, 0x2f, 0x00); // end of track
    tracks.push(chunk("MTrk", body));
  });

  // ── header ────────────────────────────────────────────────────────────────────────────────────────────
  const header = chunk("MThd", [...be16(1), ...be16(tracks.length), ...be16(PPQ)]);
  const all = [...header, ...tracks.flat()];
  return Uint8Array.from(all);
}
