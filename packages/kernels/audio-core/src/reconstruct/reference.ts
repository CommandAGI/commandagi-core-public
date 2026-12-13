// Reference recordings for the reconstruction's tests: five performances rendered by this kernel, so the notes,
// the instruments, the tempo, the key and the chords of each are known. A test renders one, forgets the
// performance, and reconstructs the sound as a stranger's recording.
import type { InstrumentSpec, NoteEvent, Part, Pcm, Performance } from "../performance";
import { render } from "../render";
import { preset } from "../instruments/index";

// The pieces' played instruments are the physical kinds with fields of their own: the specs the presets of these
// names had when the cases' figures were measured (2026-11-11 and 2026-11-12). The presets of these names are
// measured tones since 2026-11-13; a piece that named them would be another recording, and the cases' figures
// would be another reading.
const guitarBox = { modes: [[100, 12, 0.6], [200, 15, 0.5], [280, 12, 0.25], [400, 10, 0.2], [540, 10, 0.12]], direct: 0.8 };
const model = {
  nylonGuitar: { kind: "string", excitation: "pluck", decay: 3.2, decayTracking: 0.8, decayHigh: 0.35, position: 0.16, brightness: 0.5, noise: 0.2, inharmonicity: 0.00003, body: guitarBox },
  steelGuitar: { kind: "string", excitation: "pluck", decay: 5, decayTracking: 0.8, decayHigh: 0.9, position: 0.1, brightness: 0.85, noise: 0.3, inharmonicity: 0.00006, body: guitarBox },
  electricBass: { kind: "string", excitation: "pluck", decay: 6, decayTracking: 0.85, decayHigh: 0.5, position: 0.2, pickup: 0.22, brightness: 0.45, noise: 0.1, inharmonicity: 0.0001 },
  flute: { kind: "wind", bore: "jet", noise: 0.14, brightness: 0.45, attack: 0.05 },
  marimba: { kind: "modal", modes: "tunedBar", count: 6, decay: 0.9, decayTracking: 0.65, damping: 1.3, hardness: 0.25, position: 0.35, resonator: 0.8, spread: 0.5 },
  electricPiano: {
    kind: "fm",
    operators: [
      { ratio: 1, level: 0.8, decay: 3, sustain: 0, release: 0.2 },
      { ratio: 1, level: 1.3, to: 0, decay: 1, sustain: 0.15, velocity: 0.9 },
      { ratio: 1, detune: 5, level: 0.4, decay: 2, sustain: 0, release: 0.2 },
      { ratio: 14, level: 0.9, to: 2, decay: 0.12, sustain: 0, velocity: 1, keyTracking: 0.6 },
    ],
    spread: 0.4,
  },
} satisfies Record<string, InstrumentSpec>;

export interface ReferenceCase {
  name: "solo" | "duo" | "chorale" | "band" | "dense" | "pad";
  performance: Performance;
  bpm: number;
  beatsPerBar: number;
  /** Am F C G is vi IV I V of C major: the cases on it are in C. */
  key: string;
  /** Seconds either way that a found onset may be from the true one. A flute speaks 65 ms after its note
   *  starts, so the duo allows 0.1 s. */
  tolerance: number;
  /** One chord name per bar, where the case has a harmony a chord reader can be held to. */
  chords?: string[];
  /** The pitched parts' ids (the instruments a clean reconstruction finds as parts). */
  pitched: string[];
  /** The part of drum strokes, when the case has one. */
  drums?: string;
  /** In `band` and `dense`: the chord tones under the top voice and over the bass (the inner voices). */
  inner?: NoteEvent[];
  /** Semitones from a part's written pitch to the pitch of its lowest partial, where they differ: `synthBass`
   *  has a square oscillator an octave under the note, so a written A2 sounds a 55 Hz fundamental, and a
   *  listener (and `truthOf`) reads A1. */
  sounds?: Record<string, number>;
}

/** The pitched notes of a case at the pitch they sound, each with its part's id. */
export function truthOf(c: ReferenceCase): (NoteEvent & { part: string })[] {
  return c.performance.parts.filter((p) => c.pitched.includes(p.id)).flatMap((p) => (p.notes ?? []).map((n) => ({ ...n, pitch: n.pitch + (c.sounds?.[p.id] ?? 0), part: p.id })));
}

const LEAD = 0.4;

/** Notes from `[beat, beats long, pitch, vel?]` rows. `gate` is the share of the length that is held. */
const line = (bpm: number, rows: readonly (readonly [number, number, number, number?])[], gate = 0.92): NoteEvent[] =>
  rows.map(([at, long, pitch, vel]) => ({ t: LEAD + (at * 60) / bpm, dur: (long * gate * 60) / bpm, pitch, vel: vel ?? 0.8 }));

function solo(): ReferenceCase {
  const bpm = 100;
  // An arpeggio, a bar a chord, each note damped before the next: one plucked string.
  const bars = [[45, 52, 57, 60, 64, 60, 57, 52], [41, 48, 53, 57, 60, 57, 53, 48], [48, 55, 60, 64, 67, 64, 60, 55], [43, 50, 55, 59, 62, 59, 55, 50]];
  const rows = bars.flatMap((bar, b) => bar.map((p, i) => [b * 4 + i / 2, 0.5, p, [0.9, 0.6, 0.7, 0.75, 0.85, 0.7, 0.65, 0.6][i]!] as const));
  return {
    name: "solo", tolerance: 0.07, bpm, beatsPerBar: 4, key: "C major", chords: ["Am", "F", "C", "G"], pitched: ["guitar"],
    performance: {
      duration: LEAD + (16 * 60) / bpm + 0.6,
      seed: 11,
      room: { size: [5, 6, 3], rt60: { low: 0.45, mid: 0.4, high: 0.3 }, level: 0.6 },
      parts: [{ id: "guitar", instrument: model.nylonGuitar, notes: line(bpm, rows), place: { azimuth: -10, distance: 1.5 }, gainDb: -3 }],
    },
  };
}

function duo(): ReferenceCase {
  const bpm = 90;
  const melody: [number, number, number, number?][] = [
    [0, 1, 74], [1, 0.5, 76], [1.5, 0.5, 78], [2, 1, 81], [3, 1, 78],
    [4, 1.5, 79], [5.5, 0.5, 78], [6, 1, 76], [7, 1, 74],
    [8, 1, 73], [9, 0.5, 74], [9.5, 0.5, 76], [10, 1, 78, 0.9], [11, 1, 76],
    [12, 1, 74], [13, 1, 73], [14, 2, 74, 0.7],
  ];
  const bass: [number, number, number][] = [[0, 2, 38], [2, 2, 42], [4, 2, 43], [6, 2, 45], [8, 2, 45], [10, 2, 42], [12, 2, 43], [14, 2, 38]];
  return {
    name: "duo", tolerance: 0.1, bpm, beatsPerBar: 4, key: "D major", pitched: ["flute", "bass"],
    performance: {
      duration: LEAD + (16 * 60) / bpm + 0.6,
      seed: 12,
      buses: [{ id: "hall", effects: [{ kind: "reverb", preset: "room", rt60: 0.7, mix: 1 }] }],
      parts: [
        { id: "flute", instrument: model.flute, notes: line(bpm, melody, 0.88), pan: 0.35, gainDb: -6, sends: [{ bus: "hall", gainDb: -14 }] },
        { id: "bass", instrument: model.electricBass, notes: line(bpm, bass, 0.9), pan: -0.3, gainDb: -4, sends: [{ bus: "hall", gainDb: -20 }] },
      ],
    },
  };
}

function chorale(): ReferenceCase {
  const bpm = 80;
  // Four voices on one instrument, two chords a bar.
  const chordRows = [[48, 55, 64, 72], [45, 57, 64, 72], [41, 57, 65, 72], [43, 59, 62, 74], [52, 60, 67, 72], [50, 57, 65, 74], [43, 59, 65, 74], [48, 60, 64, 72]];
  const rows = chordRows.flatMap((chord, i) => chord.map((p, v) => [i * 2, 2, p, v === 3 ? 0.85 : 0.7] as const));
  return {
    name: "chorale", tolerance: 0.07, bpm, beatsPerBar: 4, key: "C major", chords: ["C Am", "F G", "C/E Dm", "G7 C"], pitched: ["keys"],
    performance: {
      duration: LEAD + (16 * 60) / bpm + 0.8,
      seed: 13,
      room: { size: [8, 10, 4], rt60: { low: 0.8, mid: 0.7, high: 0.5 }, level: 0.5 },
      parts: [{ id: "keys", instrument: { ...model.electricPiano, spread: 0 }, notes: line(bpm, rows, 0.95), place: { azimuth: 0, distance: 2 }, gainDb: -6 }],
    },
  };
}

const CHORDS = { Am: [45, 57, 60, 64], F: [41, 57, 60, 65], C: [36, 55, 60, 64], G: [43, 55, 59, 62] } as const;

function drumNotes(bpm: number, bars: number, full: boolean): NoteEvent[] {
  const rows: [number, number, number, number][] = [];
  for (let b = 0; b < bars; b++) {
    for (let i = 0; i < 8; i++) rows.push([b * 4 + i / 2, 0.25, full && i === 7 ? 46 : 42, i % 2 ? 0.7 : 0.9]);
    rows.push([b * 4, 0.5, 36, 0.95], [b * 4 + 2, 0.5, 36, 0.85], [b * 4 + 1, 0.5, 38, 0.85], [b * 4 + 3, 0.5, 38, 0.9]);
    if (full && b % 4 === 0) rows.push([b * 4, 1, 49, 0.8]);
  }
  return line(bpm, rows.sort((a, b) => a[0] - b[0] || a[2] - b[2]), 1);
}

function band(): ReferenceCase {
  const bpm = 110;
  const order = ["Am", "F", "C", "G"] as const;
  const bass = order.flatMap((c, b) => [0, 1, 2, 3].map((i) => [b * 4 + i, 1, CHORDS[c][0], i === 0 ? 0.9 : 0.7] as const));
  const keys = order.flatMap((c, b) => CHORDS[c].slice(1).map((p) => [b * 4, 4, p, 0.7] as const));
  const tune = [76, 72, 69, 72, 77, 72, 69, 72, 76, 72, 67, 72, 74, 71, 67, 71];
  const melody = tune.map((p, i) => [i, 0.5, p + 12 - 12, 0.8] as const);
  const keyNotes = line(bpm, keys, 0.95);
  return {
    name: "band", tolerance: 0.07, bpm, beatsPerBar: 4, key: "C major", chords: ["Am", "F", "C", "G"], pitched: ["bass", "keys", "bars"], drums: "kit",
    inner: keyNotes,
    performance: {
      duration: LEAD + (16 * 60) / bpm + 0.6,
      seed: 14,
      buses: [{ id: "room", effects: [{ kind: "reverb", preset: "room", rt60: 0.5, mix: 1 }] }],
      master: { targetLufs: -16 },
      parts: [
        { id: "bass", instrument: model.electricBass, notes: line(bpm, bass, 0.9), gainDb: -3 },
        { id: "keys", instrument: { ...model.electricPiano, spread: 0 }, notes: keyNotes, pan: -0.4, gainDb: -8, sends: [{ bus: "room", gainDb: -16 }] },
        { id: "bars", instrument: { ...model.marimba, spread: 0 }, notes: line(bpm, melody, 0.9), pan: 0.4, gainDb: -4, sends: [{ bus: "room", gainDb: -14 }] },
        { id: "kit", instrument: preset("drumKit"), notes: drumNotes(bpm, 4, false), gainDb: -8, sends: [{ bus: "room", gainDb: -20 }] },
      ],
    },
  };
}

function dense(): ReferenceCase {
  const bpm = 120;
  const order = ["Am", "F", "C", "G", "Am", "F"] as const;
  const pad = order.flatMap((c, b) => CHORDS[c].slice(1).map((p) => [b * 4, 4, p, 0.7] as const));
  const bass = order.flatMap((c, b) => Array.from({ length: 8 }, (_, i) => [b * 4 + i / 2, 0.5, CHORDS[c][0] - (i % 4 === 3 ? 0 : 0), i % 2 ? 0.6 : 0.85] as const));
  const tune = [76, 79, 81, 79, 77, 76, 72, 74, 76, 79, 84, 79, 74, 79, 83, 79, 76, 79, 81, 84, 81, 77, 76, 72];
  const lead = tune.map((p, i) => ({ t: LEAD + (i * 60) / bpm, dur: (0.85 * 60) / bpm, pitch: p, vel: 0.8, pitchCurve: [[0, 0], [0.12, 0], [0.18, 18], [0.26, -18], [0.34, 18], [0.42, 0]] as [number, number][] }));
  const strum = order.flatMap((c, b) => [0, 1.5, 2.5].flatMap((at) => CHORDS[c].slice(1).map((p, i) => [b * 4 + at + i * 0.02, 1, p + 12, 0.7] as const)));
  const padNotes = line(bpm, pad, 0.98);
  const master: Performance["master"] = {
    effects: [
      { kind: "multiband", crossovers: [150, 2500], bands: [{ thresholdDb: -24, ratio: 3 }, { thresholdDb: -26, ratio: 2.5 }, { thresholdDb: -30, ratio: 2 }] },
      { kind: "saturate", curve: "tape", driveDb: 6 },
    ],
    targetLufs: -9,
  };
  const parts: Part[] = [
    { id: "pad", instrument: preset("synthPad"), notes: padNotes, gainDb: -10, effects: [{ kind: "chorus", mix: 0.4 }], sends: [{ bus: "hall", gainDb: -10 }] },
    { id: "bass", instrument: preset("synthBass"), notes: line(bpm, bass, 0.8), gainDb: -6, effects: [{ kind: "saturate", curve: "tube", driveDb: 9 }] },
    { id: "lead", instrument: preset("synthLead"), notes: lead, pan: 0.2, gainDb: -9, effects: [{ kind: "delay", time: 0.25, feedback: 0.3, mix: 0.25 }], sends: [{ bus: "hall", gainDb: -12 }] },
    { id: "guitar", instrument: model.steelGuitar, notes: line(bpm, strum, 0.9), pan: -0.5, gainDb: -8, sends: [{ bus: "hall", gainDb: -14 }] },
    { id: "kit", instrument: preset("drumKit"), notes: drumNotes(bpm, 6, true), gainDb: -5, effects: [{ kind: "compressor", thresholdDb: -20, ratio: 4 }], sends: [{ bus: "hall", gainDb: -18 }] },
  ];
  return {
    name: "dense", tolerance: 0.07, bpm, beatsPerBar: 4, key: "C major", chords: ["Am", "F", "C", "G", "Am", "F"], pitched: ["pad", "bass", "lead", "guitar"], drums: "kit",
    sounds: { bass: -12 },
    inner: padNotes,
    performance: {
      duration: LEAD + (24 * 60) / bpm + 0.6,
      seed: 15,
      buses: [{ id: "hall", effects: [{ kind: "reverb", preset: "hall", rt60: 1.6, mix: 1 }] }],
      master,
      parts,
    },
  };
}

/** Held chords with no onset of their own (a saw through a filter that opens in 0.6 s, a level that rises in
 *  0.4 s) over a plucked bass: what an onset reader cannot find. One oscillator and no chorus: the pad of
 *  `dense` has five detuned ones, a chorus and a hall on it. */
function pad(): ReferenceCase {
  const bpm = 100;
  const order = ["Am", "F", "C", "G"] as const;
  const chords = order.flatMap((c, b) => CHORDS[c].slice(1).map((p) => [b * 4, 4, p, 0.7] as const));
  const bass = order.flatMap((c, b) => [0, 2].map((i) => [b * 4 + i, 2, CHORDS[c][0], 0.85] as const));
  return {
    name: "pad", tolerance: 0.15, bpm, beatsPerBar: 4, key: "C major", chords: ["Am", "F", "C", "G"], pitched: ["bass", "pad"],
    performance: {
      duration: LEAD + (16 * 60) / bpm + 1.2,
      seed: 16,
      parts: [
        { id: "bass", instrument: model.electricBass, notes: line(bpm, bass, 0.9), gainDb: -4 },
        { id: "pad", instrument: { ...preset("synthPad"), oscillators: [{ shape: "saw" }] }, notes: line(bpm, chords, 0.95), gainDb: -8 },
      ],
    },
  };
}

export const referenceCases = (): ReferenceCase[] => [solo(), duo(), chorale(), band(), dense(), pad()];
export const referenceCase = (name: ReferenceCase["name"]): ReferenceCase => referenceCases().find((c) => c.name === name)!;

/** The case as a recording: 44.1 kHz stereo, the tail after the music's end cut at 1.5 s. */
export function record(c: ReferenceCase, sampleRate = 44100): Pcm {
  const out = render(c.performance, { sampleRate, to: c.performance.duration + 0.9 });
  return { sampleRate: out.sampleRate, channels: out.channels };
}

/** The share of `truth` found (an onset within `seconds`, a pitch within half a semitone, one match each) and
 *  the share of `found` that is true. */
export function matchNotes(found: readonly { t: number; pitch: number }[], truth: readonly { t: number; pitch: number }[], seconds = 0.07): { precision: number; recall: number; hits: number } {
  const used = new Set<number>();
  let hits = 0;
  for (const want of truth) {
    let best = -1;
    for (let i = 0; i < found.length; i++) {
      if (used.has(i) || Math.abs(found[i]!.t - want.t) > seconds || Math.abs(found[i]!.pitch - want.pitch) > 0.5) continue;
      if (best < 0 || Math.abs(found[i]!.t - want.t) < Math.abs(found[best]!.t - want.t)) best = i;
    }
    if (best >= 0) {
      used.add(best);
      hits++;
    }
  }
  return { precision: found.length ? hits / found.length : truth.length ? 0 : 1, recall: truth.length ? hits / truth.length : 1, hits };
}
