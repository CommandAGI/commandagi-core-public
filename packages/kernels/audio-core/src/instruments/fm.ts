// `fm`: sine operators that modulate each other's phase. A modulator's level is the depth of the modulation, and
// that depth is the brightness: a note's strength scales it, so a harder note has more partials, as a struck tine
// or a plucked reed has. The depth is held under what the sample rate can carry at the note's pitch.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { Envelope, sine } from "../dsp/oscillator";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";

export interface FmOperator {
  /** The operator's frequency as a ratio to the note's pitch. Default 1. */
  ratio?: number;
  /** A fixed frequency in hertz, in place of the ratio. */
  hz?: number;
  /** Cents from the ratio. */
  detune?: number;
  /** An operator that sounds: its amplitude, 0..1. A modulator: its depth in radians for the hardest note. */
  level: number;
  /** Seconds. Defaults 0.004, 0.4, and 0.25 for the release. */
  attack?: number;
  decay?: number;
  release?: number;
  /** 0..1, the level the decay ends at. Default 1. */
  sustain?: number;
  /** 0..1, how much a soft note lowers this operator's level. Default 0.8 for a modulator, 0 for one that sounds
   *  (the spec's `velocityCurve` sets its loudness). */
  velocity?: number;
  /** Radians of the operator's own output fed to its phase. */
  feedback?: number;
  /** The operators this one modulates, by index. Each index must be lower than this operator's. None: it sounds. */
  to?: number | readonly number[];
  /** The factor on the level for each octave above pitch 60 (below 1, high notes are plainer). Default 1. */
  keyTracking?: number;
}

export interface FmSpec extends InstrumentSpec {
  kind: "fm";
  operators: readonly FmOperator[];
  /** Seconds a legato note takes to reach its pitch. Default 0.03. */
  glide?: number;
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0. */
  spread?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.5. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

const CONTROL = 32;

interface Shared {
  spec: FmSpec;
  ctx: KernelContext;
  targets: number[][];
  scratch: Float32Array;
  bus: Float64Array;
}

class FmVoice implements Voice {
  private readonly count: number;
  private readonly envelopes: Envelope[];
  private readonly phase: Float64Array;
  private readonly step: Float64Array;
  private readonly level: Float64Array;
  private readonly last: Float64Array;
  private readonly feedback: Float64Array;
  private readonly fed: Float64Array;
  private age = 0;
  private noteStart = 0;
  private hold: number;
  private note: NoteEvent;
  private released = false;
  private fade = -1;
  private gain = 1;
  private glideCents = 0;
  private glideLeft = 0;
  private readonly pan: [number, number];
  private amplitude: number;
  private lastAmp = -1;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx, targets } = shared;
    const fs = ctx.sampleRate;
    const random = noteRandom(ctx);
    this.note = note;
    const operators = spec.operators;
    const n = (this.count = operators.length);
    const s = strength(note);
    this.phase = new Float64Array(n);
    this.step = new Float64Array(n);
    this.level = new Float64Array(n);
    this.last = new Float64Array(n).fill(-1);
    this.feedback = new Float64Array(n);
    this.fed = new Float64Array(2 * n);
    this.envelopes = [];
    const short = note.articulation === "staccato" || note.articulation === "muted" ? 0.5 : 1;
    this.retune(note, random);
    for (let i = 0; i < n; i++) {
      const op = operators[i]!;
      const sounds = targets[i]!.length === 0;
      const sensitivity = number(op.velocity, sounds ? 0 : 0.8);
      let level = op.level * (1 - sensitivity * (1 - s)) * number(op.keyTracking, 1) ** ((note.pitch - 60) / 12);
      if (!sounds) {
        // A modulator at f with the depth I gives its target partials every f, and they fall under -60 dB about
        // I + 3.5·∛I + 1 steps out (the Bessel functions' edge). The depth is cut so that this stays under the half
        // rate. A tiny seeded change keeps two notes apart.
        const own = this.step[i]! * fs;
        for (const target of targets[i]!) {
          const room = (0.46 * fs - this.step[target]! * fs) / Math.max(own, 1);
          let lo = 0, hi = level;
          if (hi + 3.5 * Math.cbrt(hi) + 1 > room) {
            for (let k = 0; k < 24; k++) {
              const mid = (lo + hi) / 2;
              if (mid + 3.5 * Math.cbrt(mid) + 1 > room) hi = mid;
              else lo = mid;
            }
            level = lo;
          }
        }
        level *= 1 + 0.04 * (random() - 0.5);
      }
      this.level[i] = level;
      this.feedback[i] = number(op.feedback, 0) / (2 * Math.PI);
      this.envelopes.push(new Envelope(number(op.attack, 0.004), number(op.decay, 0.4) * short, number(op.sustain, 1), number(op.release, 0.25), fs));
    }
    this.hold = Math.max(1, Math.round(note.dur * fs));
    this.amplitude = 0.6 * dbToGain(number(spec.gainDb, 0)) * s ** number(spec.velocityCurve, 1.5);
    this.pan = panGains(number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
  }

  private retune(note: NoteEvent, random: (() => number) | null): void {
    const { spec, ctx } = this.shared;
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    spec.operators.forEach((op, i) => {
      const drift = random ? 3 * (random() - 0.5) : 0;
      const own = op.hz !== undefined ? op.hz : hz * number(op.ratio, 1) * 2 ** ((number(op.detune, 0) + drift) / 1200);
      this.step[i] = own >= ctx.sampleRate * 0.49 ? 0 : own / ctx.sampleRate;
    });
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (this.fade >= 0 || this.released) return false;
    const { spec, ctx } = this.shared;
    this.glideCents = 1200 * Math.log2(pitchToHz(this.note.pitch, ctx.tuningHz) / pitchToHz(note.pitch, ctx.tuningHz));
    this.glideLeft = Math.max(1, Math.round(number(spec.glide, 0.03) * ctx.sampleRate));
    this.retune(note, null);
    this.note = note;
    this.noteStart = this.age;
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
    const { spec, ctx, targets, scratch, bus } = this.shared;
    const fs = ctx.sampleRate;
    const note = this.note;
    const n = this.count;
    const [pl, pr] = this.pan;
    const glideTotal = Math.max(1, Math.round(number(spec.glide, 0.03) * fs));
    let done = 0;
    while (done < count) {
      const frames = Math.min(CONTROL, count - done);
      if (!this.released && this.age >= this.hold) {
        this.released = true;
        for (const envelope of this.envelopes) envelope.release();
      }
      const t = (this.age - this.noteStart + frames) / fs;
      let cents = note.pitchCurve ? curveAt(note.pitchCurve, t, 0) : 0;
      if (this.glideLeft > 0) {
        this.glideLeft = Math.max(0, this.glideLeft - frames);
        cents += (this.glideCents * this.glideLeft) / glideTotal;
      }
      const bend = cents === 0 ? 1 : 2 ** (cents / 1200);
      const depth = note.timbreCurve ? 0.3 + 1.4 * curveAt(note.timbreCurve, t, 0.5) : 1;
      for (let i = 0; i < frames; i++) scratch[i] = 0;
      bus.fill(0, 0, n * CONTROL);
      let alive = false;
      // From the last operator to the first: a modulator has a higher index than what it modulates.
      for (let k = n - 1; k >= 0; k--) {
        const sounds = targets[k]!.length === 0;
        const envelope = this.envelopes[k]!;
        const start = this.last[k]! < 0 ? 0 : this.last[k]!;
        const end = envelope.advance(frames) * this.level[k]! * (sounds ? 1 : depth);
        this.last[k] = end;
        if (!envelope.done && sounds) alive = true;
        const step = this.step[k]! * (spec.operators[k]!.hz !== undefined ? 1 : bend);
        let phase = this.phase[k]!;
        if (step === 0 || (start === 0 && end === 0)) {
          this.phase[k] = phase + step * frames;
          continue;
        }
        const feedback = this.feedback[k]!;
        let f1 = this.fed[2 * k]!, f2 = this.fed[2 * k + 1]!;
        const input = k * CONTROL;
        const outputs = targets[k]!;
        let level = start;
        const levelStep = (end - start) / frames;
        for (let i = 0; i < frames; i++) {
          level += levelStep;
          const raw = sine(phase + bus[input + i]! + feedback * (f1 + f2) * 0.5);
          f2 = f1;
          f1 = raw;
          phase += step;
          const v = raw * level;
          if (sounds) scratch[i] = scratch[i]! + v;
          else for (let o = 0; o < outputs.length; o++) bus[outputs[o]! * CONTROL + i] = bus[outputs[o]! * CONTROL + i]! + v / (2 * Math.PI);
        }
        this.phase[k] = phase - Math.floor(phase);
        this.fed[2 * k] = f1;
        this.fed[2 * k + 1] = f2;
      }
      const amp = this.amplitude * (note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1);
      let g = (this.lastAmp < 0 ? amp : this.lastAmp) * this.gain;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - frames);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
      }
      const gStep = (amp * this.gain - g) / frames;
      this.lastAmp = amp;
      for (let i = 0; i < frames; i++) {
        g += gStep;
        const v = scratch[i]! * g;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      this.age += frames;
      done += frames;
      if (this.fade === 0 || !alive) return false;
    }
    return true;
  }
}

registerInstrument("fm", (raw, ctx) => {
  const spec = raw as FmSpec;
  if (!Array.isArray(spec.operators) || spec.operators.length === 0) throw new Error('an "fm" instrument needs operators');
  const targets = spec.operators.map((op, i) => {
    const list = op.to === undefined ? [] : typeof op.to === "number" ? [op.to] : [...op.to];
    for (const target of list) {
      if (!(target >= 0 && target < i)) throw new Error(`fm operator ${i} modulates operator ${target}: a modulator's index must be higher than its target's`);
    }
    return list;
  });
  const shared: Shared = { spec, ctx, targets, scratch: new Float32Array(CONTROL), bus: new Float64Array(spec.operators.length * CONTROL) };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new FmVoice(shared, note),
  });
});
