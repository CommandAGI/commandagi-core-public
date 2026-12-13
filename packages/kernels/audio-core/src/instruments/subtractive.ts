// `subtractive`: oscillators rich in harmonics through a resonant filter that an envelope opens. The oscillators
// read band-limited tables (`dsp/oscillator.ts`), so no harmonic folds at any pitch. They run free, as an analog
// synthesizer's do: each note meets them at another phase, and each drifts a few cents, so no two notes are copies.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { Envelope, readTable, sine, wavetables, type Shape, type Wavetables } from "../dsp/oscillator";
import { noteRandom, number, polyphonic, strength, type Voice } from "./voices";
import { FilterSection, type SynthFilter } from "./filter";

export interface SubtractiveOscillator {
  /** Default "saw". A pulse is two saws, half a `width` apart. */
  shape?: "saw" | "square" | "pulse" | "triangle" | "sine" | "noise";
  /** 0..1. Default 1. */
  level?: number;
  semitones?: number;
  cents?: number;
  /** A pulse's share of the period that is high, 0..1. Default 0.5. */
  width?: number;
  /** Copies of the oscillator, 1..7, detuned across `spread` cents and placed across the stereo width. Default 1. */
  unison?: number;
  /** Default 20. */
  spread?: number;
}

export interface SubtractiveSpec extends InstrumentSpec {
  kind: "subtractive";
  /** Default: one saw. */
  oscillators?: readonly SubtractiveOscillator[];
  filter?: SynthFilter;
  /** The level's envelope, in seconds and 0..1. Defaults 0.005, 0.2, 0.8, 0.2. */
  attack?: number;
  decay?: number;
  sustain?: number;
  release?: number;
  /** Cents an oscillator wanders from its pitch. Default 3. */
  drift?: number;
  /** 0..1, the stereo width of the unison copies. Default 0.7. */
  width?: number;
  /** Seconds a legato note takes to reach its pitch. Default 0.04. */
  glide?: number;
  /** A vibrato: `vibratoCents` of half swing (default 0: none) at `vibratoRate` hertz (default 5.5), reached over
   *  0.2 s from `vibratoDelay` seconds into the note (default 0.2). */
  vibratoCents?: number;
  vibratoRate?: number;
  vibratoDelay?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.3. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

const CONTROL = 32;

interface Shared {
  spec: SubtractiveSpec;
  ctx: KernelContext;
  oscillators: readonly SubtractiveOscillator[];
  tables: Map<Shape, Wavetables>;
  left: Float32Array;
  right: Float32Array;
}

interface Copy {
  shape: NonNullable<SubtractiveOscillator["shape"]>;
  ratio: number;
  width: number;
  level: number;
  left: number;
  right: number;
  phase: number;
  driftRate: number;
  driftPhase: number;
}

class SubtractiveVoice implements Voice {
  private readonly copies: Copy[] = [];
  private readonly filter: FilterSection;
  private readonly level: Envelope;
  private age = 0;
  private noteStart = 0;
  private hold: number;
  private note: NoteEvent;
  private hz: number;
  private released = false;
  private fade = -1;
  private gain = 1;
  private glideCents = 0;
  private glideLeft = 0;
  private lastAmp = -1;
  private strength: number;
  private readonly random: () => number;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx, oscillators } = shared;
    const fs = ctx.sampleRate;
    const random = (this.random = noteRandom(ctx));
    this.note = note;
    this.hz = pitchToHz(note.pitch, ctx.tuningHz);
    this.strength = strength(note);
    const width = number(spec.width, 0.7);
    for (const osc of oscillators) {
      const unison = Math.min(7, Math.max(1, Math.round(number(osc.unison, 1))));
      for (let u = 0; u < unison; u++) {
        const place = unison === 1 ? 0 : (u / (unison - 1)) * 2 - 1;
        const cents = number(osc.cents, 0) + 100 * number(osc.semitones, 0) + (place * number(osc.spread, 20)) / 2;
        const angle = ((place * width + 1) * Math.PI) / 4;
        this.copies.push({
          shape: osc.shape ?? "saw",
          ratio: 2 ** (cents / 1200),
          width: Math.min(0.95, Math.max(0.05, number(osc.width, 0.5))),
          level: number(osc.level, 1) / Math.sqrt(unison),
          left: Math.cos(angle),
          right: Math.sin(angle),
          phase: random(),
          driftRate: 0.1 + 0.4 * random(),
          driftPhase: random(),
        });
      }
    }
    const short = note.articulation === "staccato" ? 0.5 : 1;
    this.level = new Envelope(number(spec.attack, 0.005), number(spec.decay, 0.2) * short, number(spec.sustain, 0.8), number(spec.release, 0.2), fs);
    this.filter = new FilterSection(spec.filter ?? {}, fs, short);
    this.hold = Math.max(1, Math.round(note.dur * fs));
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (this.fade >= 0 || this.released) return false;
    const { spec, ctx } = this.shared;
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    this.glideCents = 1200 * Math.log2(this.hz / hz);
    this.glideLeft = Math.max(1, Math.round(number(spec.glide, 0.04) * ctx.sampleRate));
    this.hz = hz;
    this.note = note;
    this.noteStart = this.age;
    this.strength = strength(note);
    this.hold = this.age + Math.max(1, Math.round(note.dur * ctx.sampleRate));
    return true;
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec, ctx, tables } = this.shared;
    const fs = ctx.sampleRate;
    const note = this.note;
    const l = this.shared.left, r = this.shared.right;
    const drift = number(spec.drift, 3);
    const glideTotal = Math.max(1, Math.round(number(spec.glide, 0.04) * fs));
    const vibrato = number(spec.vibratoCents, 0), vibratoRate = number(spec.vibratoRate, 5.5), vibratoDelay = number(spec.vibratoDelay, 0.2);
    const random = this.random;
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      if (!this.released && this.age >= this.hold) {
        this.released = true;
        this.level.release();
        this.filter.release();
      }
      const t = (this.age - this.noteStart + n) / fs;
      let cents = note.pitchCurve ? curveAt(note.pitchCurve, t, 0) : 0;
      if (this.glideLeft > 0) {
        this.glideLeft = Math.max(0, this.glideLeft - n);
        cents += (this.glideCents * this.glideLeft) / glideTotal;
      }
      if (vibrato > 0) cents += vibrato * Math.min(1, Math.max(0, (t - vibratoDelay) / 0.2)) * Math.sin(2 * Math.PI * vibratoRate * t);
      const hz = this.hz * (cents === 0 ? 1 : 2 ** (cents / 1200));
      for (let i = 0; i < n; i++) {
        l[i] = 0;
        r[i] = 0;
      }
      for (const copy of this.copies) {
        if (copy.shape === "noise") {
          for (let i = 0; i < n; i++) {
            const v = (random() * 2 - 1) * copy.level;
            l[i] = l[i]! + v * copy.left;
            r[i] = r[i]! + v * copy.right;
          }
          continue;
        }
        const wander = drift * sine(copy.driftPhase + (copy.driftRate * this.age) / fs);
        const own = hz * copy.ratio * 2 ** (wander / 1200);
        if (own >= fs * 0.49) continue;
        const step = own / fs;
        let phase = copy.phase;
        const gl = copy.level * copy.left, gr = copy.level * copy.right;
        if (copy.shape === "sine") {
          for (let i = 0; i < n; i++) {
            const v = sine(phase);
            phase += step;
            l[i] = l[i]! + v * gl;
            r[i] = r[i]! + v * gr;
          }
        } else if (copy.shape === "pulse") {
          const table = (tables.get("saw") ?? tables.set("saw", wavetables("saw", fs)).get("saw")!).at(own);
          const width = copy.width;
          for (let i = 0; i < n; i++) {
            const other = phase + width;
            const v = readTable(table, phase) - readTable(table, other >= 1 ? other - 1 : other);
            phase += step;
            if (phase >= 1) phase -= 1;
            l[i] = l[i]! + v * gl;
            r[i] = r[i]! + v * gr;
          }
        } else {
          const table = (tables.get(copy.shape) ?? tables.set(copy.shape, wavetables(copy.shape, fs)).get(copy.shape)!).at(own);
          for (let i = 0; i < n; i++) {
            const v = readTable(table, phase);
            phase += step;
            if (phase >= 1) phase -= 1;
            l[i] = l[i]! + v * gl;
            r[i] = r[i]! + v * gr;
          }
        }
        copy.phase = phase - Math.floor(phase);
      }
      this.filter.run(l, r, n, note.pitch + cents / 100, this.strength, note.timbreCurve ? 4 * (curveAt(note.timbreCurve, t, 0.5) - 0.5) : 0);
      const amp = 0.4 * dbToGain(number(spec.gainDb, 0)) * this.strength ** number(spec.velocityCurve, 1.3) * this.level.advance(n) * (note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1);
      let g = (this.lastAmp < 0 ? 0 : this.lastAmp) * this.gain;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
      }
      const gStep = (amp * this.gain - g) / n;
      this.lastAmp = amp;
      for (let i = 0; i < n; i++) {
        g += gStep;
        left[offset + done + i] = left[offset + done + i]! + l[i]! * g;
        right[offset + done + i] = right[offset + done + i]! + r[i]! * g;
      }
      this.age += n;
      done += n;
      if (this.fade === 0 || this.level.done) return false;
    }
    return true;
  }
}

registerInstrument("subtractive", (raw, ctx) => {
  const spec = raw as SubtractiveSpec;
  const shared: Shared = {
    spec,
    ctx,
    oscillators: spec.oscillators && spec.oscillators.length > 0 ? spec.oscillators : [{ shape: "saw" }],
    tables: new Map(),
    left: new Float32Array(CONTROL),
    right: new Float32Array(CONTROL),
  };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new SubtractiveVoice(shared, note),
  });
});
