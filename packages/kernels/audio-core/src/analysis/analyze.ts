// One call that runs the analyses and answers what an agent reads first: a summary of one screen. The long
// arrays (beats, onsets, notes, chords, curves, the partials model) come only when asked.
import type { Pcm } from "../performance";
import { measureLoudness } from "../effects/loudness";
import { bandPowers, durationOf, octaveBands, percentile, pitchName, round, sizeFor, spectrogram } from "./common";
import { beats as findBeats, swing as findSwing, type Beats } from "./beats";
import { stereoImage } from "./compare";
import { chords as findChords, key as findKey, type Chord, type Key } from "./harmony";
import { percussiveShare } from "./hpss";
import { onsets as findOnsets, type Onset } from "./onsets";
import { groupByTimbre, partials as findPartials, type PartialsModel } from "./partials";
import { notes as findNotes, type AnalyzedNote } from "./pitch";
import { chroma } from "./spectra";
import { structure, type Section } from "./structure";

export type AnalysisArray = "beats" | "onsets" | "notes" | "chords" | "key" | "loudness" | "partials";

export interface AnalyzeOptions {
  /** The full arrays to return under `full`. Default none. */
  include?: readonly AnalysisArray[];
  /** Leave out the notes and their timbre groups (the slowest part). Default false. */
  noNotes?: boolean;
}

export interface Analysis {
  duration: number;
  sampleRate: number;
  channels: number;
  /** Cents from A4 = 440 Hz, and the A4 the recording is tuned to. */
  tuning: { cents: number; hz: number };
  tempo: { bpm: number; confidence: number; curve?: [number, number][] };
  meter: { beatsPerBar: number; confidence: number; bars: number };
  /** Long over short of the beat's two halves (1 straight, 2 triplet swing), and the off-beat's place. */
  swing: { ratio: number; offbeat: number };
  key: { name: string; confidence: number; changes?: { at: number; name: string }[] };
  sections: Section[];
  /** The chords of each bar, in order: entry 0 is bar 1. Without beats: the chords with their start times. */
  chords: string[];
  notes?: {
    count: number;
    range: [string, string];
    /** Notes that sound alike (one instrument, as far as timbre says), largest group first. */
    groups: { count: number; range: [string, string]; attack: number; decayDbPerSecond: number; brightness: number; harmonicsDb: number[] }[];
  };
  onsets: { count: number; perSecond: number; percussive: number };
  /** The share of the energy in hits (0..1); the rest is in held tones. */
  percussiveShare: number;
  loudness: { lufs: number; truePeakDb: number; rangeLu: number; momentaryMaxLufs: number; dynamicsLu: number };
  /** dB of each octave band (named by its centre in Hz) against the whole sound. */
  balance: Record<string, number>;
  /** Per octave band: the correlation of left and right (1 mono, 0 wide, under 0 out of phase) and the side
   *  signal's level against the mid's, dB. None for a mono file. */
  stereo?: Record<string, { corr: number; sideDb: number }>;
  /** The arrays `include` can ask for. */
  more: AnalysisArray[];
  full?: {
    beats?: Beats;
    onsets?: Onset[];
    notes?: AnalyzedNote[];
    chords?: Chord[];
    key?: Key;
    /** LUFS every 100 ms: 400 ms windows and 3 s windows. */
    loudness?: { step: number; momentary: number[]; shortTerm: number[] };
    partials?: PartialsModel;
  };
}

const finite = (v: number, floor = -120) => (Number.isFinite(v) ? v : floor);

export interface LoudnessCurve {
  /** Integrated loudness, LUFS (-70 for silence). */
  lufs: number;
  truePeakDb: number;
  /** Loudness range, LU. */
  rangeLu: number;
  /** Seconds between the curves' values. */
  step: number;
  /** LUFS of every 400 ms window and of every 3 s window. */
  momentary: Float32Array;
  shortTerm: Float32Array;
}

/** Loudness over time, by the kernel's one BS.1770 meter (`effects/loudness.ts`). */
export function loudness(pcm: Pcm): LoudnessCurve {
  const l = measureLoudness(pcm);
  return { lufs: finite(l.lufs, -70), truePeakDb: finite(l.truePeakDb), rangeLu: l.lra, step: 0.1, momentary: l.momentary, shortTerm: l.shortTerm };
}

export function analyze(pcm: Pcm, options: AnalyzeOptions = {}): Analysis {
  const duration = durationOf(pcm);
  const include = new Set(options.include ?? []);
  const c = chroma(pcm);
  const grid = findBeats(pcm);
  const on = findOnsets(pcm);
  const k = findKey(pcm, { chroma: c });
  const hasBeats = grid.beats.length >= 4;
  const ch = findChords(pcm, { chroma: c, beats: hasBeats ? grid.beats : undefined });
  const form = structure(pcm, { beats: grid, chroma: c });
  const loud = measureLoudness(pcm);

  let chordLine: string[];
  if (grid.downbeats.length >= 2) {
    const beat = 60 / grid.tempo.bpm;
    chordLine = grid.downbeats.map((from, i) => {
      const to = grid.downbeats[i + 1] ?? from + grid.meter.beatsPerBar * beat;
      // A chord is in a bar when it holds half a beat of it.
      return ch.filter((x) => Math.min(x.to, to) - Math.max(x.from, from) > 0.5 * beat).map((x) => x.name).join(" ") || "N";
    });
  } else chordLine = ch.filter((x) => x.name !== "N").map((x) => `${x.from}: ${x.name}`);

  const analysis: Analysis = {
    duration: round(duration, 3),
    sampleRate: pcm.sampleRate,
    channels: pcm.channels.length,
    tuning: { cents: round(c.tuning.cents, 1), hz: round(c.tuning.hz, 2) },
    tempo: grid.tempo,
    meter: { ...grid.meter, bars: grid.downbeats.length },
    swing: (({ ratio, offbeat }) => ({ ratio, offbeat }))(findSwing(on, grid.beats)),
    key: { name: k.name, confidence: k.confidence, ...(k.spans.length > 1 ? { changes: k.spans.slice(1).map((s) => ({ at: s.from, name: s.name })) } : {}) },
    sections: form.sections,
    chords: chordLine,
    onsets: { count: on.length, perSecond: round(on.length / Math.max(duration, 1e-9), 2), percussive: on.filter((o) => o.kind === "percussive").length },
    percussiveShare: round(percussiveShare(pcm), 3),
    loudness: {
      lufs: round(finite(loud.lufs, -70), 2),
      truePeakDb: round(finite(loud.truePeakDb), 2),
      rangeLu: round(loud.lra, 2),
      momentaryMaxLufs: round(finite(loud.momentary.reduce((m, v) => Math.max(m, v), -Infinity), -70), 2),
      dynamicsLu: (() => {
        const active = Array.from(loud.momentary).filter((v) => v > -70);
        return active.length > 1 ? round(percentile(active, 0.95) - percentile(active, 0.1), 2) : 0;
      })(),
    },
    balance: {},
    more: ["beats", "onsets", "notes", "chords", "key", "loudness", "partials"],
  };

  const bands = octaveBands(pcm.sampleRate);
  const size = sizeFor(pcm.sampleRate, 0.046);
  const powers = bandPowers(spectrogram(pcm, size, size >> 2), bands);
  const sums = new Float64Array(bands.length);
  for (const row of powers) for (let b = 0; b < bands.length; b++) sums[b] = sums[b]! + row[b]!;
  const total = sums.reduce((s, v) => s + v, 0);
  bands.forEach((band, b) => (analysis.balance[band.name] = round(10 * Math.log10(Math.max(sums[b]! / Math.max(total, 1e-20), 1e-9)), 1)));
  if (pcm.channels.length >= 2) {
    analysis.stereo = {};
    stereoImage(pcm, bands).forEach((image, b) => (analysis.stereo![bands[b]!.name] = { corr: round(image.corr, 2), sideDb: round(image.sideDb, 1) }));
  }

  let found: AnalyzedNote[] | undefined;
  let model: PartialsModel | undefined;
  if (!(options.noNotes ?? false)) {
    found = findNotes(pcm, { onsets: on });
    model = findPartials(pcm, { onsets: on });
    const pitches = found.map((n) => n.pitch);
    analysis.notes = {
      count: found.length,
      range: found.length ? [pitchName(Math.min(...pitches)), pitchName(Math.max(...pitches))] : ["", ""],
      groups: groupByTimbre(found, model, { tuningHz: c.tuning.hz }).map((g) => ({
        count: g.notes.length,
        range: [pitchName(g.range[0]), pitchName(g.range[1])],
        attack: g.timbre.attack,
        decayDbPerSecond: g.timbre.decayDbPerSecond,
        brightness: g.timbre.centroid,
        harmonicsDb: g.timbre.harmonicsDb.slice(0, 8),
      })),
    };
  }
  if (include.size) {
    analysis.full = {};
    if (include.has("beats")) analysis.full.beats = grid;
    if (include.has("onsets")) analysis.full.onsets = on.map((o) => ({ ...o, t: round(o.t, 4), strength: round(o.strength, 3), noisiness: round(o.noisiness, 3) }));
    if (include.has("notes")) analysis.full.notes = found ?? findNotes(pcm, { onsets: on });
    if (include.has("chords")) analysis.full.chords = ch;
    if (include.has("key")) analysis.full.key = k;
    if (include.has("loudness")) analysis.full.loudness = { step: 0.1, momentary: Array.from(loud.momentary, (v) => round(finite(v, -70), 1)), shortTerm: Array.from(loud.shortTerm, (v) => round(finite(v, -70), 1)) };
    if (include.has("partials")) analysis.full.partials = model ?? findPartials(pcm, { onsets: on });
  }
  return analysis;
}
