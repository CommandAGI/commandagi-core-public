// `additive`: a tone as its partials. Each partial has a frequency (a ratio to the note's pitch, or hertz), an
// amplitude over the note's time and, when given, a deviation in cents over the note's time. Beside them are a band
// of filtered noise and an attack transient. This is the model that a reconstruction fits to a recording and plays
// back, so it follows the tracks it is given: between two points of a curve the amplitude is linear, and a
// partial's phase is the integral of its frequency.
//
// The partials are an oscillator bank. Each is a two-term recurrence (one multiply a sample) that is set again from
// its exact phase every CONTROL samples, so it never drifts and a frequency curve costs three sines a block.
import type { Curve, InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { Biquad, biquadCoefficients, biquadMagnitude } from "../biquad";
import { readSinc } from "../dsp/resample";
import { noteRandom, number, polyphonic, strength, type Voice } from "./voices";

/** A value that is constant, or a curve over the note's own time in seconds. */
export type Level = number | Curve;

/** `[frequency, amplitude, cents?, phase?]`. The frequency is a ratio to the note's pitch (or hertz, when the spec
 *  says `frequencies: "hz"`). The amplitude is linear, 1 = full scale. `cents` moves the frequency over the note's
 *  time. `phase` is the partial's phase in radians at the note's start (a sine: 0 starts at zero, rising). */
export type AdditivePartial = readonly [frequency: number, amplitude: Level, cents?: Curve | null, phase?: number];

export interface AdditiveTone {
  partials: readonly AdditivePartial[];
  /** A band of noise: its centre (a ratio or hertz, as the partials), its Q (default 1) and its level over the
   *  note's time (the level of the noise before the filter, 1 = full scale white noise). */
  noise?: { frequency: number; q?: number; level: Level };
  /** The attack. `src` plays a recorded transient from the render's media at its own pitch. Without it, the
   *  transient is a burst of noise `seconds` long (default 0.012) through a band at `hz` (default 2500), at `level`
   *  (default 0.3) for the hardest note. */
  transient?: { src?: string; gainDb?: number; seconds?: number; hz?: number; level?: number };
}

export interface AdditiveSpec extends InstrumentSpec, AdditiveTone {
  kind: "additive";
  /** What a partial's frequency number means. Default "ratio". */
  frequencies?: "ratio" | "hz";
  /** More tones. A note picks one by `params.tone` (1 is the first of this list; 0 or none is the spec's own). A
   *  reconstruction gives each note the tracks measured for it this way. A note's `params.p<k>` is dB on the
   *  k-th partial of its tone (from 1) for that note alone: what one stroke has more or less of than the tone. */
  tones?: readonly AdditiveTone[];
  /** Seconds to fall 60 dB after the note's end. Default 0.08. */
  release?: number;
  /** The exponent from a note's strength to its amplitude. Default 1 (the amplitudes are exact at strength 1). */
  velocityCurve?: number;
  /** dB taken from a partial for each octave it is above the first, at strength 0 (none at strength 1): a soft
   *  note is duller. A note's `timbreCurve` takes the strength's place here. Default 0. */
  velocityTilt?: number;
  /** A fixed spectral envelope, as peaks `[hertz, dB, Q]`: each partial takes the gain of the envelope at its own
   *  frequency, so the tone's colour changes with pitch as a real body's does. */
  formants?: readonly (readonly [number, number, number])[];
  /** Stretches the ratios as a stiff string does: a partial at the ratio r sounds at r·√(1 + B·r²). Default 0. */
  inharmonicity?: number;
  /** 0..1, how much each partial's level differs from note to note (seeded). Default 0. */
  variation?: number;
  /** Seconds a legato note takes to reach its pitch. Default 0.03. */
  glide?: number;
  gainDb?: number;
  voices?: number;
}

const CONTROL = 32;

interface Tone {
  frequency: Float64Array;
  amplitude: (number | Curve)[];
  cents: (Curve | null)[];
  phase: Float64Array;
  noise: AdditiveTone["noise"];
  transient: AdditiveTone["transient"];
  /** Seconds after which every amplitude is zero for good, or Infinity. */
  ends: number;
}

function prepare(tone: AdditiveTone): Tone {
  const n = tone.partials.length;
  const made: Tone = { frequency: new Float64Array(n), amplitude: [], cents: [], phase: new Float64Array(n), noise: tone.noise, transient: tone.transient, ends: 0 };
  const endOf = (level: Level) => (typeof level === "number" ? (level === 0 ? 0 : Infinity) : level.length === 0 ? 0 : level[level.length - 1]![1] === 0 ? level[level.length - 1]![0] : Infinity);
  tone.partials.forEach(([frequency, amplitude, cents, phase], i) => {
    made.frequency[i] = frequency;
    made.amplitude.push(amplitude);
    made.cents.push(cents && cents.length > 0 ? cents : null);
    made.phase[i] = phase ?? 0;
    made.ends = Math.max(made.ends, endOf(amplitude));
  });
  if (tone.noise) made.ends = Math.max(made.ends, endOf(tone.noise.level));
  return made;
}

/** A curve's value at `t`, for a `t` that only grows: `cursor[slot]` remembers the segment. */
function follow(curve: Curve, t: number, cursor: Int32Array, slot: number): number {
  let i = cursor[slot]!;
  const last = curve.length - 1;
  while (i < last && curve[i + 1]![0] <= t) i++;
  cursor[slot] = i;
  const a = curve[i]!;
  if (t <= a[0] || i === last) return a[1];
  const b = curve[i + 1]!;
  return a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
}

interface Shared {
  spec: AdditiveSpec;
  ctx: KernelContext;
  tones: Tone[];
  scratch: Float64Array;
}

class AdditiveVoice implements Voice {
  private readonly tone: Tone;
  private readonly count: number;
  private readonly base: Float64Array;
  private readonly gain: Float64Array;
  private readonly tilt: Float64Array;
  private readonly phase: Float64Array;
  private readonly last: Float64Array;
  private readonly s1: Float64Array;
  private readonly s2: Float64Array;
  private readonly w: Float64Array;
  private readonly cursor: Int32Array;
  private readonly moving: boolean;
  private age = 0;
  private hold: number;
  private note: NoteEvent;
  private glideCents = 0;
  private glideLeft = 0;
  private level: number;
  private lastLevel = -1;
  private fade = -1;
  private readonly noise: { filter: Biquad; random: () => number; last: number; correction: number } | null = null;
  private readonly burst: { filter: Biquad | null; random: () => number; frames: number; level: number; source: Float32Array | null; step: number } | null = null;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx, tones } = shared;
    const fs = ctx.sampleRate;
    const random = noteRandom(ctx);
    this.note = note;
    const pick = Math.round(number(note.params?.tone, 0));
    const tone = (this.tone = tones[Math.min(tones.length - 1, Math.max(0, pick))]!);
    const n = (this.count = tone.frequency.length);
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    const absolute = spec.frequencies === "hz";
    const s = strength(note);
    const B = number(spec.inharmonicity, 0);
    const variation = number(spec.variation, 0);
    this.base = new Float64Array(n);
    this.gain = new Float64Array(n);
    this.tilt = new Float64Array(n);
    this.phase = Float64Array.from(tone.phase);
    this.last = new Float64Array(n).fill(-1);
    this.s1 = new Float64Array(n);
    this.s2 = new Float64Array(n);
    this.w = new Float64Array(n).fill(-1);
    this.cursor = new Int32Array(2 * n + 2);
    const tilt = number(spec.velocityTilt, 0);
    for (let k = 0; k < n; k++) {
      const ratio = absolute ? tone.frequency[k]! / hz : tone.frequency[k]!;
      const stretched = ratio * Math.sqrt(1 + B * ratio * ratio);
      this.base[k] = absolute ? tone.frequency[k]! : hz * stretched;
      this.tilt[k] = tilt * Math.log2(Math.max(1, ratio));
      let gain = 1;
      for (const [at, db, q] of spec.formants ?? []) gain *= biquadMagnitude(biquadCoefficients("peaking", fs, at, q, db), fs, Math.min(this.base[k]!, fs * 0.49));
      if (variation > 0) gain *= 1 + variation * (random() * 2 - 1);
      if (!note.timbreCurve) gain *= 10 ** ((-this.tilt[k]! * (1 - s)) / 20);
      const own = note.params?.[`p${k + 1}`];
      if (own !== undefined) gain *= dbToGain(number(own, 0));
      this.gain[k] = gain;
    }
    this.moving = !!note.pitchCurve || tone.cents.some((c) => c !== null);
    this.level = dbToGain(number(spec.gainDb, 0)) * s ** number(spec.velocityCurve, 1);
    this.hold = Math.max(1, Math.round(note.dur * fs));
    if (tone.noise) {
      const centre = absolute ? tone.noise.frequency : tone.noise.frequency * hz;
      const c = biquadCoefficients("bandpass", fs, centre, tone.noise.q ?? 1);
      this.noise = { filter: new Biquad(c), random, last: -1, correction: Math.sqrt(3) };
    }
    const transient = tone.transient;
    if (transient && note.articulation !== "legato") {
      const source = transient.src ? ctx.media[transient.src] : undefined;
      if (transient.src && !source) throw new Error(`an additive tone plays the transient "${transient.src}", which the render's media does not have`);
      if (source) {
        this.burst = { filter: null, random, frames: Math.floor((source.channels[0]!.length * fs) / source.sampleRate), level: dbToGain(transient.gainDb ?? 0) * this.level, source: source.channels[0]!, step: source.sampleRate / fs };
      } else {
        const frames = Math.max(8, Math.round(number(transient.seconds, 0.012) * fs));
        this.burst = { filter: new Biquad(biquadCoefficients("bandpass", fs, number(transient.hz, 2500), 0.8)), random, frames, level: number(transient.level, 0.3) * this.level * s, source: null, step: 1 };
      }
    }
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (this.fade >= 0 || this.age > this.hold) return false;
    const { spec, ctx } = this.shared;
    if (spec.frequencies === "hz") return false;
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    const before = pitchToHz(this.note.pitch, ctx.tuningHz);
    for (let k = 0; k < this.count; k++) this.base[k] = (this.base[k]! * hz) / before;
    this.glideCents = 1200 * Math.log2(before / hz);
    this.glideLeft = Math.max(1, Math.round(number(spec.glide, 0.03) * ctx.sampleRate));
    // The partials' own curves run on: the note before it made the attack. Only the pitch and the length change.
    this.note = { ...note, pitchCurve: undefined, ampCurve: undefined, timbreCurve: undefined };
    this.hold = this.age + Math.max(1, Math.round(note.dur * ctx.sampleRate));
    this.w.fill(-1);
    return true;
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec, ctx, scratch } = this.shared;
    const fs = ctx.sampleRate;
    const tone = this.tone;
    const note = this.note;
    const nyquist = fs * 0.49;
    const release = Math.max(0.001, number(spec.release, 0.08));
    const glideTotal = Math.max(1, Math.round(number(spec.glide, 0.03) * fs));
    let done = 0;
    while (done < count) {
      // Blocks are counted from the note's start, so a voice renders the same samples wherever a block of the render falls.
      const n = Math.min(CONTROL - (this.age % CONTROL), count - done);
      const whole = this.age % CONTROL === 0 && n === CONTROL;
      const t0 = this.age / fs, t1 = (this.age + n) / fs;
      let noteCents = note.pitchCurve ? curveAt(note.pitchCurve, (t0 + t1) / 2, 0) : 0;
      if (this.glideLeft > 0) {
        noteCents += (this.glideCents * (this.glideLeft - n / 2)) / glideTotal;
        this.glideLeft = Math.max(0, this.glideLeft - n);
        if (this.glideLeft === 0) this.w.fill(-1);
      }
      const bright = note.timbreCurve ? 1 - curveAt(note.timbreCurve, t1, 1) : -1;
      for (let i = 0; i < n; i++) scratch[i] = 0;
      for (let k = 0; k < this.count; k++) {
        const level = tone.amplitude[k]!;
        let a1 = (typeof level === "number" ? level : follow(level, t1, this.cursor, 2 * k)) * this.gain[k]!;
        if (bright >= 0) a1 *= 10 ** ((-this.tilt[k]! * bright) / 20);
        let a0 = this.last[k]!;
        if (a0 < 0) a0 = (typeof level === "number" ? level : curveAt(level, t0, 0)) * this.gain[k]! * (bright >= 0 ? 10 ** ((-this.tilt[k]! * (1 - curveAt(note.timbreCurve, t0, 1))) / 20) : 1);
        this.last[k] = a1;
        const curve = tone.cents[k]!;
        const cents = noteCents + (curve ? follow(curve, (t0 + t1) / 2, this.cursor, 2 * k + 1) : 0);
        const hz = cents === 0 ? this.base[k]! : this.base[k]! * 2 ** (cents / 1200);
        const w = (2 * Math.PI * hz) / fs;
        const phase = this.phase[k]!;
        this.phase[k] = (phase + w * n) % (2 * Math.PI);
        if ((a0 === 0 && a1 === 0) || hz >= nyquist) {
          this.w[k] = -1;
          continue;
        }
        // A steady partial keeps its recurrence across whole blocks. Any change of frequency sets it from the phase.
        let s1: number, s2: number;
        if (this.w[k] === w && whole && !this.moving && this.age % (CONTROL * 64) !== 0) {
          s1 = this.s1[k]!;
          s2 = this.s2[k]!;
        } else {
          s1 = Math.sin(phase - w);
          s2 = Math.sin(phase - 2 * w);
        }
        const c = 2 * Math.cos(w);
        let a = a0;
        const step = (a1 - a0) / n;
        for (let i = 0; i < n; i++) {
          const s = c * s1 - s2;
          s2 = s1;
          s1 = s;
          scratch[i] = scratch[i]! + a * s;
          a += step;
        }
        this.w[k] = whole ? w : -1;
        this.s1[k] = s1;
        this.s2[k] = s2;
      }
      if (this.noise && tone.noise) {
        const state = this.noise;
        const level = tone.noise.level;
        const a1 = typeof level === "number" ? level : follow(level, t1, this.cursor, 2 * this.count);
        let a = state.last < 0 ? (typeof level === "number" ? level : curveAt(level, t0, 0)) : state.last;
        state.last = a1;
        const step = (a1 - a) / n;
        if (a !== 0 || a1 !== 0) {
          for (let i = 0; i < n; i++) {
            scratch[i] = scratch[i]! + state.filter.tick((state.random() * 2 - 1) * state.correction * a);
            a += step;
          }
        }
      }
      if (this.burst && this.age < this.burst.frames) {
        const burst = this.burst;
        for (let i = 0; i < n && this.age + i < burst.frames; i++) {
          const at = this.age + i;
          if (burst.source) scratch[i] = scratch[i]! + readSinc(burst.source, at * burst.step, Math.min(1, 1 / burst.step), 8) * burst.level;
          else scratch[i] = scratch[i]! + burst.filter!.tick(burst.random() * 2 - 1) * burst.level * (1 - at / burst.frames) ** 2;
        }
      }
      const past = this.age + n - this.hold;
      let level = this.level * (note.ampCurve ? curveAt(note.ampCurve, t1, 1) : 1) * (past > 0 ? 10 ** ((-3 * past) / (release * fs)) : 1);
      if (this.fade >= 0) {
        const before = this.fade;
        this.fade = Math.max(0, before - n);
        level = before > 0 && this.lastLevel > 0 ? (this.lastLevel * this.fade) / before : 0;
      }
      let g = this.lastLevel < 0 ? this.level * (note.ampCurve ? curveAt(note.ampCurve, t0, 1) : 1) : this.lastLevel;
      const gStep = (level - g) / n;
      this.lastLevel = level;
      for (let i = 0; i < n; i++) {
        const v = scratch[i]! * g;
        g += gStep;
        left[offset + done + i] = left[offset + done + i]! + v;
        right[offset + done + i] = right[offset + done + i]! + v;
      }
      this.age += n;
      done += n;
      if (this.fade === 0) return false;
      if (past > 0 && level < 1e-5 * Math.max(this.level, 1e-9)) return false;
      if (t1 > tone.ends && !(this.burst && this.age < this.burst.frames)) return false;
    }
    return true;
  }
}

registerInstrument("additive", (raw, ctx) => {
  const spec = raw as AdditiveSpec;
  const shared: Shared = { spec, ctx, tones: [prepare(spec), ...(spec.tones ?? []).map(prepare)], scratch: new Float64Array(CONTROL) };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new AdditiveVoice(shared, note),
  });
});
