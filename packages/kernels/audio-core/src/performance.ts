// The performance: what the kernel renders. It is the one boundary between music (a song's code, its sections,
// harmony, motifs and phrasing, resolved by the music app) and sound (this kernel). Everything here is plain data
// with times in seconds, so a performance is also what a reconstruction of a recording writes.
//
// Rule: the same performance renders to the same samples, on every machine. Randomness comes only from `seed`.

/** Points `[seconds, value]` in time order: linear between points, held before the first and after the last. */
export type Curve = readonly (readonly [number, number])[];

export type Articulation =
  | "normal"
  | "legato" // joined to the note before it in the part: no new attack, the pitch glides
  | "staccato"
  | "tenuto"
  | "accent"
  | "marcato"
  | "pizzicato"
  | "tremolo"
  | "harmonic"
  | "muted"
  | "ghost";

/** One sounded note. Durations and loudness are already what the player does: microtiming, phrasing and the
 *  shortening of a staccato are applied by whoever wrote the performance. The articulation says the playing
 *  technique that remains (how the note is excited and joined). */
export interface NoteEvent {
  /** Onset, seconds from the start of the performance. */
  t: number;
  /** Seconds the note is held. Its release sounds after this. */
  dur: number;
  /** MIDI number, fractions allowed. 69 is A4, `tuningHz` of the performance. */
  pitch: number;
  /** 0..1, how hard it is played. An instrument maps it to loudness and to timbre. */
  vel: number;
  articulation?: Articulation;
  /** Cents from `pitch` over the note's own time (vibrato, a bend, a slide into the note). */
  pitchCurve?: Curve;
  /** A gain factor over the note's own time (a swell or a fade inside one note). */
  ampCurve?: Curve;
  /** 0..1 over the note's own time: bow pressure, breath, brightness. The instrument says what it drives. */
  timbreCurve?: Curve;
  /** Per-note values an instrument kind declares (a string number, a mallet's hardness). */
  params?: Readonly<Record<string, number>>;
}

/** A stretch of recorded sound placed in a part. `src` is a key of the render's `media`. */
export interface AudioClip {
  t: number;
  src: string;
  /** Seconds into the source where the clip starts. */
  offset?: number;
  /** Seconds played (of the stretched sound when `stretch` is given). Default: to the source's end. */
  dur?: number;
  gainDb?: number;
  /** Seconds of fade at each end. */
  fadeIn?: number;
  fadeOut?: number;
  /** The span of the source made this many times as long at the same pitch (0.25 to 4), before it is played:
   *  `dsp/stretch.ts`. Default 1. */
  stretch?: number;
  /** How: `vocoder` (a phase vocoder: held and polyphonic music) or `wsola` (pieces of the recording itself: a voice,
   *  drums). Default `vocoder`. */
  stretchMode?: "vocoder" | "wsola";
  /** The span played backward (a reverse swell). Default false. */
  reverse?: boolean;
}

/** `kind` names a registered instrument (`registry.ts`). The other fields are that kind's own. */
export interface InstrumentSpec {
  kind: string;
  [param: string]: unknown;
}

/** `kind` names a registered effect (`registry.ts`). The other fields are that kind's own. */
export interface EffectSpec {
  kind: string;
  bypass?: boolean;
  /** The id of a part or a bus whose sound this effect listens to (a pad's compressor keyed by the kick, a
   *  vocoder's voice). The renderer makes that sound first in every block; a cycle is refused by name. */
  sidechain?: string;
  [param: string]: unknown;
}

/** Where a source is in the room, as the listener hears it. */
export interface Placement {
  /** Degrees, 0 in front, positive to the right. */
  azimuth: number;
  /** Metres from the listener. */
  distance: number;
  /** Degrees the source spans (a section of players is wide, one player is narrow). */
  width?: number;
}

export interface Send {
  bus: string;
  gainDb: number;
}

export interface Part {
  id: string;
  name?: string;
  instrument?: InstrumentSpec;
  notes?: readonly NoteEvent[];
  clips?: readonly AudioClip[];
  /** Continuous controls over the performance's time, by the name the instrument declares
   *  (`expression`, `sustain`, `modulation`, …). */
  controls?: Readonly<Record<string, Curve>>;
  effects?: readonly EffectSpec[];
  gainDb?: number;
  /** -1 left .. 1 right. Ignored when `place` is given and the performance has a room. */
  pan?: number;
  place?: Placement;
  sends?: readonly Send[];
  /** The bus this part feeds. Default: the master. */
  out?: string;
  mute?: boolean;
}

export interface Bus {
  id: string;
  effects?: readonly EffectSpec[];
  gainDb?: number;
  pan?: number;
  sends?: readonly Send[];
  /** Default: the master. A bus never feeds itself, directly or through others. */
  out?: string;
}

/** The one acoustic space the placed parts share. */
export interface Room {
  /** Width, depth, height in metres. */
  size: readonly [number, number, number];
  /** Seconds for the reverberation to fall 60 dB, per band. */
  rt60: { low: number; mid: number; high: number };
  /** 0..1 how much of the room is heard against the direct sound at one metre. */
  level?: number;
}

export interface Master {
  effects?: readonly EffectSpec[];
  /** Integrated loudness the render is brought to (LUFS, BS.1770). None: the mix's own level. */
  targetLufs?: number;
  /** True-peak ceiling in dBTP. Default -1. */
  ceilingDb?: number;
}

export interface Performance {
  /** Hz of A4. Default 440. */
  tuningHz?: number;
  /** Seconds of music. The render adds the tails that sound after it. */
  duration: number;
  parts: readonly Part[];
  buses?: readonly Bus[];
  room?: Room;
  master?: Master;
  /** Every random choice (a bow's noise, a humanized detune) is drawn from this. Default 0. */
  seed?: number;
  /** Seconds of each beat, in order: the song's tempo map, for the effects that keep time in beats (a stutter, a
   *  reversed buffer). After the last, the beats go on at the last interval. None: 120 beats a minute from 0. */
  beats?: readonly number[];
}

/** Interleaving is never used: one Float32Array per channel. */
export interface Pcm {
  sampleRate: number;
  channels: Float32Array[];
}

export interface RenderOptions {
  /** Default 48000. */
  sampleRate?: number;
  /** Recorded sound by the key a clip's or a sampler's `src` names. */
  media?: Readonly<Record<string, Pcm>>;
  /** Render only this span of the performance, in seconds (the fit loop renders short spans). */
  from?: number;
  to?: number;
  /** Also return each part before the mix (after its own effects), by part id. */
  stems?: boolean;
  /** The voice separation model for `voiceRemove` and `voiceIsolate` (separation/model.ts). None: they are classical. */
  separator?: import("./separation/model").Separator;
}

export interface Rendered extends Pcm {
  stems?: Record<string, Pcm>;
  /** Integrated loudness (LUFS) and true peak (dBTP) of the result. −Infinity for silence. */
  lufs: number;
  truePeakDb: number;
  /** What the master chain says about how it reached the result (the limiter worked hard, the target was not
   *  reached). Only with a `master`. */
  notes?: string[];
}

export const DEFAULT_SAMPLE_RATE = 48000;
export const pitchToHz = (pitch: number, tuningHz = 440) => tuningHz * 2 ** ((pitch - 69) / 12);
export const hzToPitch = (hz: number, tuningHz = 440) => 69 + 12 * Math.log2(hz / tuningHz);
export const dbToGain = (db: number) => 10 ** (db / 20);
export const gainToDb = (gain: number) => 20 * Math.log10(Math.max(gain, 1e-12));

/** A curve's value at `t`. An empty or missing curve is `fallback`. */
export function curveAt(curve: Curve | undefined, t: number, fallback = 0): number {
  if (!curve || curve.length === 0) return fallback;
  const first = curve[0]!;
  if (t <= first[0]) return first[1];
  let lo = 0;
  let hi = curve.length - 1;
  if (t >= curve[hi]![0]) return curve[hi]![1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve[mid]![0] <= t) lo = mid;
    else hi = mid;
  }
  const a = curve[lo]!;
  const b = curve[hi]!;
  const span = b[0] - a[0];
  return span <= 0 ? b[1] : a[1] + ((b[1] - a[1]) * (t - a[0])) / span;
}
