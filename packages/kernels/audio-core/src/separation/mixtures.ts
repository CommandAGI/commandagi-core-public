// Mixtures whose stems are known, for the separation's tests: a sung-like line rendered by the kernel over an
// accompaniment, each rendered alone in the same room, so the mixture is their sum and each is the truth of its
// stem. The kernel's voice is an `additive` part with a vowel's formants on each note,
// a scoop into the note, a vibrato that starts late, and a sibilant at each attack. A trained model does not hear
// it as a voice as it hears a person singing, so the mixtures also have a recorded voice (`voiceClip`: a solo
// chant in the public domain, fixtures/recordings/README.md).
import type { AdditiveTone } from "../instruments/additive";
import type { NoteEvent, Part, Pcm, Performance, Room } from "../performance";
import { pitchToHz } from "../performance";
import { render } from "../render";
import "../effects/index";
import "../instruments/index";

/** F1, F2, F3 in hertz (Peterson & Barney, 1952, the women's means rounded). */
const VOWELS: Record<string, readonly [number, number, number]> = {
  a: [850, 1220, 2810],
  e: [610, 1900, 2950],
  i: [310, 2790, 3310],
  o: [500, 920, 2820],
  u: [370, 950, 2670],
};

function vowelTone(pitch: number, vowel: string, consonant: boolean): AdditiveTone {
  const f0 = pitchToHz(pitch);
  const [f1, f2, f3] = VOWELS[vowel]!;
  const formant = (hz: number, centre: number, width: number) => 1 / Math.sqrt(1 + ((hz - centre) / (width / 2)) ** 2);
  const partials: [number, number][] = [];
  for (let h = 1; h * f0 < 11000 && h <= 40; h++) {
    const hz = h * f0;
    // A glottal source falls 12 dB an octave; the vocal tract's three resonances shape it.
    const envelope = 0.15 + formant(hz, f1, 90) + 0.7 * formant(hz, f2, 110) + 0.4 * formant(hz, f3, 160);
    partials.push([h, (0.12 * envelope) / h]);
  }
  return { partials, ...(consonant ? { transient: { seconds: 0.06, hz: 6000, level: 0.5 } } : {}) };
}

/** A sung phrase: [pitch, seconds] with a rest as pitch 0, one vowel a note in turn. */
export function sungLine(phrases: readonly (readonly [number, number])[], start = 0.3): { instrument: Part["instrument"]; notes: NoteEvent[] } {
  const tones: AdditiveTone[] = [];
  const notes: NoteEvent[] = [];
  const vowels = Object.keys(VOWELS);
  let t = start;
  phrases.forEach(([pitch, dur], i) => {
    if (pitch > 0) {
      tones.push(vowelTone(pitch, vowels[i % vowels.length]!, i % 3 === 0));
      const curve: [number, number][] = [];
      for (let s = 0; s <= dur; s += 0.02) {
        const scoop = s < 0.06 ? -60 * (1 - s / 0.06) : 0;
        const vibrato = s > 0.15 ? 40 * Math.min(1, (s - 0.15) / 0.2) * Math.sin(2 * Math.PI * 5.6 * s) : 0;
        curve.push([+s.toFixed(3), +(scoop + vibrato).toFixed(1)]);
      }
      notes.push({ t: +t.toFixed(3), dur: dur * 0.92, pitch, vel: 0.8, pitchCurve: curve, ampCurve: [[0, 0.3], [0.05, 1], [dur * 0.8, 0.85]], params: { tone: tones.length } });
    }
    t += dur;
  });
  return { instrument: { kind: "additive", partials: [], tones, release: 0.08, velocityCurve: 1 } as Part["instrument"], notes };
}

const C = (pitches: number[], t: number, dur: number, vel = 0.5): NoteEvent[] => pitches.map((pitch) => ({ t, dur, pitch, vel }));

/** A band at 120 bpm: piano chords left, a pad right, the bass and the kit in the middle, a two-bar loop. */
export function band(seconds: number): Part[] {
  const bars = Math.ceil(seconds / 2);
  const chords = [[48, 55, 60, 64], [45, 52, 57, 60]];
  const roots = [36, 33];
  const piano: NoteEvent[] = [], pad: NoteEvent[] = [], bass: NoteEvent[] = [], kit: NoteEvent[] = [];
  for (let b = 0; b < bars; b++) {
    const t = b * 2;
    const chord = chords[b % 2]!;
    for (let beat = 0; beat < 4; beat++) piano.push(...C(chord.map((p) => p + 12), t + beat * 0.5, 0.4, beat % 2 ? 0.35 : 0.45));
    pad.push(...C(chord, t, 1.95, 0.4));
    for (const [at, step] of [[0, 0], [0.75, 7], [1, 0], [1.5, 12]] as const) bass.push({ t: t + at, dur: 0.4, pitch: roots[b % 2]! + step, vel: 0.7 });
    for (let e = 0; e < 8; e++) kit.push({ t: t + e * 0.25, dur: 0.1, pitch: 42, vel: e % 2 ? 0.35 : 0.5 });
    for (const at of [0, 1, 1.25]) kit.push({ t: t + at, dur: 0.1, pitch: 36, vel: 0.85 });
    for (const at of [0.5, 1.5]) kit.push({ t: t + at, dur: 0.1, pitch: 38, vel: 0.75 });
  }
  return [
    { id: "piano", instrument: { kind: "measured", preset: "grandPiano" } as Part["instrument"], notes: piano, place: { azimuth: -35, distance: 3 }, gainDb: -4 },
    { id: "pad", instrument: { kind: "subtractive", preset: "synthPad" } as Part["instrument"], notes: pad, place: { azimuth: 40, distance: 4, width: 1 }, gainDb: -10 },
    { id: "bass", instrument: { kind: "measured", preset: "electricBass" } as Part["instrument"], notes: bass, place: { azimuth: 0, distance: 2.5 }, gainDb: -2 },
    { id: "drums", instrument: { kind: "drums", preset: "drumKit" } as Part["instrument"], notes: kit, place: { azimuth: 5, distance: 3 }, gainDb: -6 },
  ];
}

/** The line the tests sing: four phrases over ten seconds. */
export const MELODY: readonly (readonly [number, number])[] = [
  [67, 0.5], [69, 0.5], [72, 1], [71, 0.5], [69, 0.5], [67, 0.9], [0, 0.3],
  [64, 0.5], [67, 0.5], [69, 0.75], [67, 0.25], [64, 1], [0, 0.4],
  [72, 0.5], [74, 0.5], [76, 1], [74, 0.4], [72, 0.6], [0, 0.2],
];

export const ROOM: Room = { size: [9, 12, 4], rt60: { low: 0.6, mid: 0.5, high: 0.4 }, level: 0.5 };

export interface Mixture {
  name: string;
  mix: Pcm;
  voice: Pcm;
  rest: Pcm;
}

const sum = (a: Pcm, b: Pcm): Pcm => {
  const n = Math.max(a.channels[0]!.length, b.channels[0]!.length);
  const channels = [0, 1].map((c) => {
    const out = new Float32Array(n);
    const x = a.channels[c] ?? a.channels[0]!, y = b.channels[c] ?? b.channels[0]!;
    for (let i = 0; i < n; i++) out[i] = (x[i] ?? 0) + (y[i] ?? 0);
    return out;
  });
  return { sampleRate: a.sampleRate, channels };
};
const padTo = (a: Pcm, n: number): Pcm => ({ sampleRate: a.sampleRate, channels: [0, 1].map((c) => {
  const out = new Float32Array(n);
  out.set((a.channels[c] ?? a.channels[0]!).subarray(0, n));
  return out;
}) });

/** The voice and an accompaniment, each rendered alone in the same room; the mixture is their sum. The voice is the
 *  kernel's sung line, or a recording of singing (`voiceClip`: its key in `media`). */
export function mixture(name: string, accompaniment: Part[], options: { seconds: number; room?: Room | null; voiceGainDb?: number; media?: Record<string, Pcm>; place?: boolean; voiceClip?: string } ): Mixture {
  const line = sungLine(MELODY);
  const room = options.room === null ? undefined : (options.room ?? ROOM);
  const sung = options.voiceClip ? { clips: [{ t: 0, src: options.voiceClip }] } : { instrument: line.instrument, notes: line.notes };
  const voicePart: Part = { id: "voice", ...sung, gainDb: options.voiceGainDb ?? 0, ...(options.place === false ? {} : { place: { azimuth: 0, distance: 2 } }) } as Part;
  const performance = (parts: Part[]): Performance => ({ duration: options.seconds, seed: 5, parts, ...(room ? { room } : {}) });
  const voice = render(performance([voicePart]), { media: options.media ?? {} });
  const rest = render(performance(accompaniment), { media: options.media ?? {} });
  const n = Math.round(options.seconds * voice.sampleRate);
  const v = padTo(voice, n), r = padTo(rest, n);
  return { name, voice: v, rest: r, mix: sum(v, r) };
}
