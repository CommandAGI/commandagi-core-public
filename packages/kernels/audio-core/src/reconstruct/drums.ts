// The hits of a recording as drum voices. The percussive part (median filtering, Fitzgerald 2010) is cut at
// its onsets; each hit is described by its level in nine octave bands and its length; the hits are sorted into
// voices by k-means (Lloyd, 1982). The part is played by one of the kits (the acoustic kit, the 808 and the 909),
// each voice on the piece of its class whose stroke is nearest to its hits; the kit is the one whose strokes are
// nearest to the voices' hits on the shape of a hit (analysis/hit.ts). With `instruments: "nearest"` the voices'
// own sounds (each its median hit, a recorded transient of the `additive` instrument) play it where the comparison
// finds them nearer than that kit.
// @geo-substrate-ok: the angle of a sound between two loudspeakers (the equal-power pan law), not a distance on the Earth
import type { InstrumentSpec, NoteEvent, Part, Pcm } from "../performance";
import { resolveInstrument } from "../instruments/presets";
import { drumNotes } from "../instruments/drums";
import { sampleKey, sampleSets } from "../instruments/sampled";
import type { AdditiveSpec, AdditiveTone } from "../instruments/additive";
import { compare } from "../analysis/compare";
import { hpss } from "../analysis/hpss";
import { onsets } from "../analysis/onsets";
import { render } from "../render";
import type { Heard } from "./hear";
import { hitDistance, hitShape } from "../analysis/hit";

export interface Hit {
  t: number;
  /** Seconds until the hit has fallen 30 dB or the next hit starts. */
  length: number;
  /** RMS over the hit. */
  level: number;
  /** dB per octave band from 31 Hz, against the hit's loudest band. */
  bands: number[];
  /** Hz: the spectrum's centre of mass. */
  centroid: number;
  voice: number;
}

export interface DrumVoices {
  /** The percussive part of the recording, channel by channel: its drum stem whole, where it was separated. */
  percussive: Pcm;
  /** How the drums were taken from the recording: by median filtering ("hpss"), or as a trained model's drum stem
   *  ("stem"). A kit's strokes are heard the same way when the kit is recognised. */
  from: "hpss" | "stem";
  hits: Hit[];
  voices: number;
}

const BANDS = 9;

function describe(x: Float32Array, sr: number, from: number, to: number): Pick<Hit, "level" | "bands" | "centroid" | "length"> {
  // The spectrum of the hit's first 60 ms by a plain transform of that stretch: nine octave bands need no
  // finer resolution.
  const n = Math.min(to - from, Math.round(0.06 * sr));
  const power = new Float64Array(BANDS);
  let weighted = 0, all = 0;
  const bins = 96;
  for (let b = 0; b < bins; b++) {
    const hz = 31.25 * 2 ** ((b + 0.5) / (bins / BANDS));
    const w = (2 * Math.PI * hz) / sr;
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const v = x[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n));
      re += v * Math.cos(w * i);
      im += v * Math.sin(w * i);
    }
    // Bins are spaced by ratio, so each stands for a width that grows with its frequency.
    const p = (re * re + im * im) * hz;
    power[Math.floor((b * BANDS) / bins)] = power[Math.floor((b * BANDS) / bins)]! + p;
    weighted += p * hz;
    all += p;
  }
  const most = Math.max(...power, 1e-30);
  let sum = 0, peak = 0;
  for (let i = from; i < to; i++) {
    sum += x[i]! * x[i]!;
    peak = Math.max(peak, Math.abs(x[i]!));
  }
  let end = from;
  const block = Math.max(1, Math.round(0.005 * sr));
  for (let i = from; i + block <= to; i += block) {
    let m = 0;
    for (let j = 0; j < block; j++) m = Math.max(m, Math.abs(x[i + j]!));
    if (m > peak * 0.03) end = i + block;
  }
  return { level: Math.sqrt(sum / Math.max(1, to - from)), bands: Array.from(power, (p) => Math.max(-60, 10 * Math.log10(p / most + 1e-12))), centroid: all > 0 ? weighted / all : 0, length: Math.max(0.02, (end - from) / sr) };
}

/** The hits and their voices. None when the recording has under four hits or they hold under 1% of its energy.
 *  `stem`: `heard` is a drum stem, every onset of it a hit. The median filter and the onset reader's percussive
 *  kind are for a mix: a drum machine's kick is a sine, which they hear as a tone (the owner's song 1's drum stem,
 *  4.8 dB under the song: 104 onsets, none of them percussive). */
export function findDrums(heard: Heard, maxVoices = 5, stem = false): DrumVoices | null {
  const parts = stem ? { percussive: heard.pcm, percussiveShare: 1 } : hpss(heard.pcm);
  if (parts.percussiveShare < 0.01) return null;
  const sr = heard.sampleRate;
  const mono: Pcm = { sampleRate: sr, channels: [Float32Array.from(parts.percussive.channels[0]!, (v, i) => parts.percussive.channels.reduce((s, c) => s + c[i]!, 0) / parts.percussive.channels.length)] };
  const x = mono.channels[0]!;
  const found = onsets(mono, { sensitivity: 0.06 }).filter((o) => stem || o.kind === "percussive" || o.noisiness > 0.1);
  if (found.length < 4) return null;
  const hits: Hit[] = found.map((o, i) => {
    const from = Math.max(0, Math.round((o.t - 0.004) * sr));
    const to = Math.min(x.length, Math.round(Math.min(o.t + 0.6, (found[i + 1]?.t ?? Infinity) - 0.004) * sr));
    return { t: o.t, voice: 0, ...describe(x, sr, from, Math.max(from + 64, to)) };
  });
  const top = Math.max(...hits.map((h) => h.level));
  const loud = hits.filter((h) => h.level > top * 0.03);
  if (loud.length < 4) return null;
  const features = loud.map((h) => [...h.bands.map((b) => b / 40), Math.log2(Math.max(50, h.centroid) / 1000) / 2]);
  const dist = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]!) ** 2, 0));
  // Farthest-first seeds, then Lloyd's steps. A new voice is opened while the farthest hit is far from every
  // centre: the hits of one drum differ less than that.
  const centres = [features[0]!.slice()];
  while (centres.length < maxVoices) {
    let far = 0, farD = -1;
    features.forEach((f, i) => {
      const d = Math.min(...centres.map((c) => dist(f, c)));
      if (d > farD) {
        farD = d;
        far = i;
      }
    });
    if (farD < 0.9) break;
    centres.push(features[far]!.slice());
  }
  let assign = features.map(() => 0);
  for (let round = 0; round < 20; round++) {
    assign = features.map((f) => centres.reduce((best, c, i) => (dist(f, c) < dist(f, centres[best]!) ? i : best), 0));
    centres.forEach((_, c) => {
      const members = features.filter((_, i) => assign[i] === c);
      if (members.length) centres[c] = members[0]!.map((_, d) => members.reduce((s, m) => s + m[d]!, 0) / members.length);
    });
  }
  // Voices in order of pitch: the lowest drum is voice 0.
  const order = centres.map((_, c) => c).filter((c) => assign.includes(c)).sort((a, b) => {
    const centroid = (c: number) => loud.filter((_, i) => assign[i] === c).reduce((s, h) => s + Math.log(Math.max(1, h.centroid)), 0) / assign.filter((v) => v === c).length;
    return centroid(a) - centroid(b);
  });
  loud.forEach((h, i) => (h.voice = order.indexOf(assign[i]!)));
  return { percussive: parts.percussive, hits: loud, voices: order.length, from: stem ? "stem" : "hpss" };
}

/** A voice's own sound: its hit of median level (a mean of several hits would cancel what is noise in each),
 *  cut from the percussive part's mean of channels, with the levels of that hit and of the voice's loudest. */
export function soundOf(found: DrumVoices, voice: number): { sound: Float32Array; level: number; strongest: number; from: number } {
  const sr = found.percussive.sampleRate;
  const channels = found.percussive.channels;
  const hits = found.hits.filter((h) => h.voice === voice);
  const levels = hits.map((h) => h.level).sort((a, b) => a - b);
  const model = hits.reduce((best, h) => (Math.abs(h.level - levels[levels.length >> 1]!) < Math.abs(best.level - levels[levels.length >> 1]!) ? h : best));
  const from = Math.max(0, Math.round((model.t - 0.004) * sr));
  const frames = Math.min(channels[0]!.length - from, Math.round((model.length + 0.01) * sr));
  const sound = Float32Array.from({ length: frames }, (_, i) => channels.reduce((s, c) => s + c[from + i]!, 0) / channels.length);
  const fade = Math.min(frames, Math.round(0.008 * sr));
  for (let i = 0; i < fade; i++) sound[frames - 1 - i] = sound[frames - 1 - i]! * (i / fade);
  return { sound, level: model.level, strongest: levels.at(-1)!, from };
}

/** The class of a voice by its centre of mass and its length (a kick, a tom, a snare, a hat, a cymbal), as its
 *  General MIDI piece. */
function pieceOf(centroid: number, length: number): number {
  if (centroid < 180) return 36;
  if (centroid < 500) return length > 0.25 ? 45 : 41;
  if (centroid < 3500) return 38;
  return length > 0.4 ? 49 : length > 0.15 ? 46 : 42;
}

/** The pieces of a kit a voice of a class may be played by: the class's own first. */
const PIECES: Record<number, number[]> = {
  36: [36, 35],
  41: [41, 43, 45, 47],
  45: [45, 47, 48, 50, 43],
  38: [38, 40, 39, 37],
  42: [42, 44, 46],
  46: [46, 42, 44],
  49: [49, 57, 51],
};

/** What a drum machine's reading of the hits is multiplied by before it is held to the acoustic kit's: a machine
 *  plays the part when it is nearer by a twentieth. Where the kit was plain the readings were 7% apart (an
 *  acoustic kit: 8.72 against 9.03 and 9.39) and 16% (a machine: 7.65 and 7.84 against 9.10); on a ballad's
 *  recorded kit they were 3% apart (10.32 against 9.97 and 10.04), which is what one voice's cut moves, and the
 *  808 played it. The same side as match.ts `SYNTH_DB`: a played instrument unless the sound says otherwise. */
export const MACHINE_KIT = 1.05;

/** The kits a drum part may be played by: the acoustic kit and the two drum machines. */
export const KITS = ["drumKit", "808kit", "909kit"] as const;
const MACHINES: readonly string[] = ["808kit", "909kit"];
type Media = Readonly<Record<string, Pcm>>;

/** A sampled kit among the kits: `sampled:<set>` (as match.ts names a sampled instrument). */
const SAMPLED = "sampled:";
/** The kits to try: the presets, and each sampled kit whose recordings `samples` hold. */
const kitsFor = (samples: Media | undefined): string[] => {
  const sampled = samples ? sampleSets().filter((set) => set.role === "kit" && set.zones.some((z) => samples[sampleKey(set.name, z.file)])).map((set) => `${SAMPLED}${set.name}`) : [];
  // A sampled kit stands for the preset of its name (match.ts `candidatesWith`).
  return [...KITS.filter((name) => !sampled.includes(`${SAMPLED}${name}`)), ...sampled];
};
/** A kit as the instrument the drum part plays, with its fields. */
const kitSpec = (name: string, fields: Record<string, unknown> = {}): InstrumentSpec => (name.startsWith(SAMPLED) ? { kind: "sampled", set: name.slice(SAMPLED.length), ...fields } : resolveInstrument({ preset: name, ...fields } as never));
const kitWritten = (name: string, fields: Record<string, unknown> = {}): InstrumentSpec => (name.startsWith(SAMPLED) ? kitSpec(name, fields) : ({ preset: name, ...fields } as unknown as InstrumentSpec));
/** The pieces a kit has. */
const piecesOf = (name: string, spec: InstrumentSpec): number[] => (name.startsWith(SAMPLED) ? [...new Set(sampleSets().find((set) => set.name === name.slice(SAMPLED.length))!.zones.map((z) => z.root))] : drumNotes((spec as { kit?: "808" | "909" }).kit ?? "acoustic"));

export interface DrumPart {
  part: Part;
  media: Record<string, Pcm>;
  /** "additive": the voices' own recorded hits. Else the kit preset that plays them. */
  kind: string;
  family: string;
  /** The distance of each form from the percussive part: the recorded hits, and each kit with its pieces
   *  chosen and tuned. */
  tried: Record<string, number>;
  /** Each kit's recognition: the mean distance (dB, analysis/hit.ts) of the voices' hits from the strokes of the
   *  pieces that play them, weighed by their hits. The kit is the one nearest here. */
  recognised: Record<string, number>;
  voices: { piece: number; hits: number; centroid: number }[];
  /** The kit's pieces as tuned to the drums as they play (semitones, a factor on the ring time), and the
   *  distance from the percussive part before and after. */
  pieces?: { tuned: Record<number, { tune?: number; decay?: number }>; before: number; after: number };
}

const FEATURES = (h: Pick<Hit, "bands" | "centroid" | "length">) => [...h.bands.map((b) => b / 40), Math.log2(Math.max(50, h.centroid) / 1000) / 2, Math.log2(Math.max(0.02, h.length) / 0.2) / 3];
const apart = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]!) ** 2, 0));

/** One stroke of a kit's piece at full strength, described as a hit is. */
function strokeOf(spec: InstrumentSpec, piece: number, sr: number, media?: Media): Pick<Hit, "bands" | "centroid" | "length" | "level"> {
  const out = render({ duration: 1, parts: [{ id: "k", instrument: { ...spec, width: 0 }, notes: [{ t: 0.004, dur: 0.6, pitch: piece, vel: 1 }] }] }, { sampleRate: sr, to: 1, media });
  const x = Float32Array.from(out.channels[0]!, (v, i) => (v + out.channels[1]![i]!) / 2);
  return describe(x, sr, 0, x.length);
}

/** Strokes a voice may be heard as: each piece alone, and a kick or a snare with a hat or a cymbal on it (a voice
 *  of the recording is often two pieces struck at once). */
const COMBINATIONS: readonly (readonly number[])[] = [[36, 42], [38, 42], [36, 46], [38, 46], [36, 49], [38, 49], [36, 38]];

/** The bands under 125 Hz are left out of the recognition: a bass under the drums fills them (measured on a beat
 *  under an electric bass, kits.test.ts: with them the acoustic kit was heard as the 808). */
const FROM_BAND = 4;

/** How near a kit is to the voices' hits: per voice, the stroke of the kit (a piece, or two at once) nearest to its
 *  hit on the shape of a hit (analysis/hit.ts), the strokes heard as the recording's hits were (the same
 *  percussive separation, which gives a long boom to the harmonic part in both, and the same cut); the mean over
 *  the voices, weighed by their hits. */
function recogniseKit(name: string, own: readonly { hits: Hit[]; shape: ReturnType<typeof hitShape>; frames: number }[], sr: number, from: DrumVoices["from"], media?: Media): number {
  const spec = kitSpec(name);
  const singles = piecesOf(name, spec).map((p) => [p]);
  const lead = Math.round(0.004 * sr);
  const strokes = [...singles, ...COMBINATIONS].map((pieces) => {
    const out = render({ duration: 1.2, parts: [{ id: "k", instrument: { ...spec, width: 0 }, notes: pieces.map((pitch, i) => ({ t: 0.008, dur: 0.6, pitch, vel: i === 0 ? 1 : 0.7 })) }] }, { sampleRate: sr, to: 1.2, media });
    const mono = Float32Array.from(out.channels[0]!, (v, i) => (v + out.channels[1]![i]!) / 2);
    return (from === "hpss" ? hpss({ sampleRate: sr, channels: [mono] }).percussive.channels[0]! : mono).subarray(lead);
  });
  let heard = 0, count = 0;
  for (const v of own) {
    const nearest = Math.min(...strokes.map((x) => hitDistance(v.shape, hitShape(cutLike(x, v.frames, sr), sr), FROM_BAND)));
    heard += v.hits.length * nearest;
    count += v.hits.length;
  }
  return +(heard / Math.max(1, count)).toFixed(2);
}

/** A kit's hit cut as a voice's hit is cut (its length, the last 8 ms faded). */
function cutLike(x: Float32Array, frames: number, sr: number): Float32Array {
  const y = x.slice(0, Math.min(x.length, frames));
  const fade = Math.min(y.length, Math.round(0.008 * sr));
  for (let i = 0; i < fade; i++) y[y.length - 1 - i] = y[y.length - 1 - i]! * (i / fade);
  return y;
}

/** The drum part in the form that the comparison finds nearest to the percussive part: the voices' own hits, or a
 *  kit. Each kit plays every voice on the piece of the voice's class whose stroke is nearest to the voice's hits
 *  (its octave bands, its centre of mass, its length), at the level of the voice's loudest hit; then the kit's
 *  tune and ring time are moved while the part comes nearer. `presets`: a kit always. */
export function fitDrums(heard: Heard, found: DrumVoices, id = "drums", instruments: "nearest" | "presets" = "presets", samples?: Media): DrumPart {
  const sr = heard.sampleRate;
  const channels = found.percussive.channels;
  const mono = Float32Array.from(channels[0]!, (_, i) => channels.reduce((s, c) => s + c[i]!, 0) / channels.length);
  const media: Record<string, Pcm> = {};
  const tones: AdditiveTone[] = [];
  const notes: NoteEvent[] = [];
  const voices: DrumPart["voices"] = [];
  const own: { voice: number; hits: Hit[]; strongest: number; target: number[]; piece: number; shape: ReturnType<typeof hitShape>; from: number; frames: number }[] = [];
  let left = 0, right = 0;
  for (let v = 0; v < found.voices; v++) {
    const hits = found.hits.filter((h) => h.voice === v);
    if (hits.length === 0) continue;
    const { sound, level, strongest, from } = soundOf(found, v);
    media[`${id}:${v}`] = { sampleRate: sr, channels: [sound] };
    tones.push({ partials: [], transient: { src: `${id}:${v}`, gainDb: +(20 * Math.log10(strongest / level)).toFixed(2) } });
    const centroid = Math.exp(hits.reduce((s, h) => s + Math.log(Math.max(1, h.centroid)), 0) / hits.length);
    const piece = pieceOf(centroid, median(hits.map((h) => h.length)));
    voices.push({ piece, hits: hits.length, centroid: Math.round(centroid) });
    const mean = FEATURES(hits[0]!).map((_, d) => hits.reduce((s, h) => s + FEATURES(h)[d]!, 0) / hits.length);
    own.push({ voice: v, hits, strongest, target: mean, piece, shape: hitShape(sound, sr), from, frames: sound.length });
    for (const h of hits) {
      const vel = +Math.max(0.05, Math.min(1, Math.sqrt(h.level / strongest))).toFixed(3);
      notes.push({ t: +Math.max(0, h.t - 0.004).toFixed(4), dur: +h.length.toFixed(3), pitch: piece, vel, params: { tone: tones.length } });
      if (channels.length > 1) {
        const a = Math.round(h.t * sr), b = Math.min(mono.length, a + Math.round(0.05 * sr));
        for (let i = a; i < b; i++) {
          left += channels[0]![i]! ** 2;
          right += channels[1]![i]! ** 2;
        }
      }
    }
  }
  notes.sort((a, b) => a.t - b.t);
  const pan = left + right > 0 ? +((Math.atan2(Math.sqrt(right), Math.sqrt(left)) * 4) / Math.PI - 1).toFixed(2) : 0;
  const recorded: Part = { id, name: "drums", instrument: { kind: "additive", partials: [], tones, velocityCurve: 2 } satisfies AdditiveSpec, notes, ...(Math.abs(pan) > 0.05 ? { pan } : {}) };
  const target: Pcm = { sampleRate: sr, channels: [mono] };
  const energy = (x: Float32Array) => x.reduce((s, v) => s + v * v, 0);
  const play = (part: Part): Pcm => {
    const out = render({ duration: heard.duration, parts: [{ ...part, pan: 0 }] }, { sampleRate: sr, media: samples ? { ...samples, ...media } : media, to: heard.duration });
    return { sampleRate: sr, channels: [Float32Array.from(out.channels[0]!, (v, i) => (v + out.channels[1]![i]!) / 2)] };
  };
  const quick = { maxOffset: 0, warp: false, noPitch: true } as const;
  const distance = (part: Part) => compare(target, play(part), quick).distance;
  const tried: Record<string, number> = { additive: +distance(recorded).toFixed(4) };

  // A kit with its pieces: per voice the nearest piece of its class (one voice a piece), at its loudest hit's
  // level; one gain for the whole that gives its render the percussive part's energy.
  const kits = kitsFor(samples);
  const recognition: Record<string, number> = Object.fromEntries(kits.map((name) => [name, recogniseKit(name, own, sr, found.from, samples)]));
  const kitPart = (name: string, fields: { tune?: number; decay?: number }): Part => {
    const spec = kitWritten(name, fields);
    const resolved = kitSpec(name, fields);
    const used = new Set<number>();
    const pieces: Record<number, { gainDb: number }> = {};
    const kitNotes: NoteEvent[] = [];
    for (const v of own) {
      const choices = (PIECES[v.piece] ?? [v.piece]).filter((p) => !used.has(p));
      const strokes = choices.map((p) => ({ p, stroke: strokeOf(resolved, p, sr, samples) })).filter((c) => c.stroke.level > 0);
      if (strokes.length === 0) continue;
      const best = strokes.reduce((a, b) => (apart(FEATURES(b.stroke), v.target) < apart(FEATURES(a.stroke), v.target) ? b : a));
      used.add(best.p);
      pieces[best.p] = { gainDb: +(20 * Math.log10(v.strongest / best.stroke.level)).toFixed(2) };
      for (const h of v.hits) kitNotes.push({ t: +h.t.toFixed(4), dur: +h.length.toFixed(3), pitch: best.p, vel: +Math.max(0.05, Math.min(1, (h.level / v.strongest) ** (1 / 1.6))).toFixed(3) });
    }
    kitNotes.sort((a, b) => a.t - b.t);
    const part: Part = { id, name: "drums", instrument: { ...spec, width: 0, pieces } as InstrumentSpec, notes: kitNotes, ...(Math.abs(pan) > 0.05 ? { pan } : {}) };
    const first = play(part);

    return { ...part, gainDb: +(10 * Math.log10(energy(mono) / Math.max(1e-12, energy(first.channels[0]!)))).toFixed(2) };
  };
  let best: { name: string; part: Part; distance: number; recognised: number } | null = null;
  for (const name of kits) {
    let fields: { tune?: number; decay?: number } = {};
    let part = kitPart(name, fields);
    let d = distance(part);
    // The kit's tune and ring time, a step at a time while the part comes nearer.
    for (const [field, steps] of [["tune", [2, -2]], ["decay", [1.5, 1 / 1.5]]] as const) {
      for (const step of steps) {
        const value = +(field === "tune" ? (fields.tune ?? 0) + step : (fields.decay ?? 1) * step).toFixed(3);
        const next = { ...fields, [field]: value };
        const p = kitPart(name, next);
        const nd = distance(p);
        if (nd < d) {
          fields = next;
          part = p;
          d = nd;
          break;
        }
      }
    }
    tried[name] = +d.toFixed(4);
    // The kit is recognised by its hits (each voice against the stroke that plays it), not by the mix: the mix's
    // distance held an acoustic kit on a song a drum machine plays (2026-11-13, the owner's song 4). A drum
    // machine is held back by `MACHINE_KIT`.
    const recognised = recognition[name]! * (MACHINES.includes(name) ? MACHINE_KIT : 1);
    if (!best || recognised < best.recognised) best = { name, part, distance: d, recognised };
  }
  const recognised = { ...recognition };
  if (best && (instruments === "presets" || best.distance < tried.additive!)) {
    const fitted = tunePieces(best.part, best.distance, distance);
    return { part: fitted.part, media: {}, kind: best.name, family: MACHINES.includes(best.name) ? "drum machine" : "drums", tried, recognised, voices, ...(Object.keys(fitted.tuned).length ? { pieces: { tuned: fitted.tuned, before: +best.distance.toFixed(4), after: +fitted.distance.toFixed(4) } } : {}) };
  }
  return { part: recorded, media, kind: "additive", family: "recorded hits", tried, recognised, voices };
}

/** Each piece of the kit tuned to the drums as they play: its pitch a semitone at a time and its ring time by a
 *  factor of 1.3, three steps at most each way, a step kept only when the part comes nearer to the percussive part
 *  (the drum stem's, where the recording was separated). Its level is the voice's already. */
function tunePieces(part: Part, at: number, distance: (part: Part) => number): { part: Part; distance: number; tuned: Record<number, { tune?: number; decay?: number }> } {
  const spec = part.instrument as InstrumentSpec & { pieces?: Record<number, { gainDb?: number; tune?: number; decay?: number }> };
  let pieces = { ...(spec.pieces ?? {}) };
  let best = part, d = at;
  const tuned: Record<number, { tune?: number; decay?: number }> = {};
  for (const key of Object.keys(pieces).map(Number)) {
    for (const [field, steps] of [["tune", [1, -1]], ["decay", [1.3, 1 / 1.3]]] as const) {
      for (const step of steps) {
        let moved = false;
        for (let n = 0; n < 3; n++) {
          const own = pieces[key]!;
          const value = +(field === "tune" ? (own.tune ?? 0) + step : (own.decay ?? 1) * step).toFixed(3);
          const next = { ...pieces, [key]: { ...own, [field]: value } };
          const p: Part = { ...best, instrument: { ...spec, pieces: next } as InstrumentSpec };
          const nd = distance(p);
          if (nd >= d - 1e-4) break;
          pieces = next;
          best = p;
          d = nd;
          tuned[key] = { ...tuned[key], [field]: value };
          moved = true;
        }
        if (moved) break;
      }
    }
  }
  return { part: best, distance: d, tuned };
}

const median = (values: number[]) => values.slice().sort((a, b) => a - b)[values.length >> 1] ?? 0;
