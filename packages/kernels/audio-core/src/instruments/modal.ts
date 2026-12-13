// `modal`: a struck solid. Its sound is the sum of its modes, each a resonator that rings at its own frequency and
// dies at its own rate. A mallet drives them all with one force pulse: a harder or faster mallet has a shorter
// contact, and a shorter pulse reaches higher modes. So a louder note is a brighter one, as on the instrument.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { contactPulse, ModalBank } from "../dsp/modal";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";

export type ModeSet = "bar" | "tunedBar" | "membrane" | "plate" | "tube" | "bell";

export interface ModalSpec extends InstrumentSpec {
  kind: "modal";
  /** The modes, as ratios to the note's pitch: a named formula, or a list of `[ratio, gain, decay factor]`
   *  (gain and decay factor default to 1). Default "bar".
   *  `bar` a free uniform bar (1, 2.76, 5.40, … a glockenspiel); `tunedBar` a bar cut under its middle (1, 4, 10, …
   *  a marimba, a vibraphone); `membrane` an ideal drum head; `plate` a supported rectangular plate; `tube` a
   *  tubular bell (the pitch is the one the ear makes of modes 4, 5 and 6); `bell` a church bell's hum, prime,
   *  tierce, quint and nominal. */
  modes?: ModeSet | readonly (readonly [number, number?, number?])[];
  /** How many modes a formula gives. Default 8. */
  count?: number;
  /** Seconds for the first mode to fall 60 dB at pitch 60. Default 1.5. */
  decay?: number;
  /** The factor on `decay` for each octave above pitch 60. Default 0.7. */
  decayTracking?: number;
  /** How much sooner high modes die: a mode at the ratio r lasts `decay · r^-damping`. Default 1. */
  damping?: number;
  /** 0..1, the mallet: 0 soft yarn (a long contact), 1 hard brass or plastic. Default 0.5. */
  hardness?: number;
  /** 0..1, where the mallet lands, from an end (0) to the middle (0.5). It sets which modes sound. Default 0.3. */
  position?: number;
  /** 0..1, the roughness of the contact. Default 0.1. */
  noise?: number;
  /** True: the note's end damps the bar (a vibraphone's pedal bar; the `sustain` control holds it off). Default false. */
  damped?: boolean;
  /** Seconds to fall 60 dB once damped. Default 0.15. */
  release?: number;
  /** A tube under the bar, tuned to it: 0..1, how much it raises the first mode. Default 0. */
  resonator?: number;
  /** A vibraphone's turning discs: the rate in hertz and the depth 0..1 of the level's swing. */
  tremolo?: { hz: number; depth: number };
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0. */
  spread?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.5. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

/** A named formula's modes: `[ratio to the pitch, gain]`. */
export function modeRatios(set: ModeSet, count: number): [number, number][] {
  const out: [number, number][] = [];
  const membrane = [1, 1.594, 2.136, 2.296, 2.653, 2.918, 3.156, 3.501, 3.6, 3.652, 4.06, 4.154, 4.48, 4.61, 4.83, 4.9];
  const bell = [0.5, 1, 1.2, 1.5, 2, 2.5, 2.67, 3, 4, 5.33, 6.67, 8];
  const bellGain = [0.5, 1, 0.7, 0.35, 0.8, 0.3, 0.3, 0.4, 0.3, 0.2, 0.15, 0.1];
  for (let n = 0; n < count; n++) {
    if (set === "bar") out.push([n === 0 ? 1 : ((2 * n + 3) / 3.0112) ** 2, 1 / (n + 1)]);
    else if (set === "tunedBar") out.push([n === 0 ? 1 : n === 1 ? 3.984 : n === 2 ? 10.668 : ((2 * n + 3) / 3.0112) ** 2 * 1.26, 1 / (n + 1) ** 1.3]);
    else if (set === "membrane") out.push([membrane[n] ?? 4.9 + 0.3 * (n - 15), 1 / (1 + 0.4 * n)]);
    else if (set === "plate") {
      // A supported plate 1.4 times as long as wide: its modes are m² + (n/1.4)², in rising order.
      const all: number[] = [];
      for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) all.push(a * a + (b / 1.4) ** 2);
      all.sort((x, y) => x - y);
      out.push([(all[n] ?? all[all.length - 1]! + n) / all[0]!, 1 / (1 + 0.3 * n)]);
    } else if (set === "tube") out.push([(2 * n + 3) ** 2 / 40.5, n < 3 ? 0.4 : n < 6 ? 1 : 0.6 / (n - 4)]);
    else out.push([bell[n] ?? 8 + 1.4 * (n - 11), bellGain[n] ?? 0.08]);
  }
  return out;
}

interface Shared {
  spec: ModalSpec;
  ctx: KernelContext;
  modes: [number, number, number][];
  /** The sum of the modes' gains: a strike's level does not grow with the number of modes. */
  sum: number;
  scratch: Float32Array;
}

const CONTROL = 64;

class ModalVoice implements Voice {
  private readonly bank: ModalBank;
  private excitation: Float32Array;
  private at = 0;
  private age = 0;
  private hold: number;
  private damped = false;
  private fade = -1;
  private gain = 1;
  private lastAmp: number;
  private readonly pan: [number, number];
  private readonly random: () => number;
  private nextStrike = Infinity;
  private readonly amplitude: number;
  private readonly contact: number;

  constructor(private readonly shared: Shared, private readonly note: NoteEvent) {
    const { spec, ctx, modes } = shared;
    const fs = ctx.sampleRate;
    const random = (this.random = noteRandom(ctx));
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    const s = strength(note);
    const dead = note.articulation === "muted" ? 0.08 : 1;
    const first = number(spec.decay, 1.5) * number(spec.decayTracking, 0.7) ** ((note.pitch - 60) / 12) * dead;
    const damping = number(spec.damping, 1);
    const position = Math.min(0.5, Math.max(0.02, number(spec.position, 0.3) * (0.93 + 0.14 * random())));
    const formula = typeof spec.modes === "string" || spec.modes === undefined;
    this.bank = new ModalBank(modes.length, fs);
    modes.forEach(([ratio, gain, factor], n) => {
      const reach = formula ? 0.25 + 0.75 * Math.abs(Math.sin(Math.PI * (n + 1) * position)) : 1 + 0.1 * (random() - 0.5);
      const lift = n === 0 ? 1 + 2 * number(spec.resonator, 0) : 1;
      this.bank.add(hz * ratio, first * factor * Math.max(ratio, 0.25) ** -damping, gain * reach * lift);
    });
    const hardness = Math.min(1, Math.max(0, number(spec.hardness, 0.5) + (note.timbreCurve ? curveAt(note.timbreCurve, 0, 0.5) - 0.5 : 0)));
    // The contact lasts from 4.5 ms (soft yarn, a light stroke) to a fifth of a millisecond, and a faster mallet leaves sooner.
    // A higher bar is stiffer and throws the mallet back sooner.
    this.contact = (0.0045 * (1 - hardness) ** 2 + 0.0002) * (2 * s + 0.2) ** -0.6 * 2 ** (-(note.pitch - 60) / 24) * fs;
    this.amplitude = (0.7 * dbToGain(number(spec.gainDb, 0)) * s ** number(spec.velocityCurve, 1.5)) / shared.sum;
    this.excitation = this.strike(1);
    this.hold = Math.max(1, Math.round(note.dur * fs));
    this.lastAmp = curveAt(note.ampCurve, 0, 1);
    this.pan = panGains(number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
    if (note.articulation === "tremolo") this.nextStrike = this.rollGap();
  }

  private strike(scale: number): Float32Array {
    const pulse = contactPulse(this.contact * (0.95 + 0.1 * this.random()), number(this.shared.spec.noise, 0.1), this.random);
    const amplitude = this.amplitude * scale;
    for (let i = 0; i < pulse.length; i++) pulse[i] = pulse[i]! * amplitude;
    return pulse;
  }

  /** A roll is two mallets in turn, about eleven strokes a second, never quite even. */
  private rollGap(): number {
    return Math.round((this.shared.ctx.sampleRate / 11) * (0.9 + 0.2 * this.random()));
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, frame: number, control: ControlReader): boolean {
    const { spec, ctx, scratch } = this.shared;
    const fs = ctx.sampleRate;
    const note = this.note;
    const [pl, pr] = this.pan;
    const tremolo = spec.tremolo;
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      if (!this.damped && spec.damped && this.age >= this.hold && control("sustain", frame + done, 0) < 0.5) {
        this.damped = true;
        this.bank.damp(number(spec.release, 0.15));
      }
      if (this.age >= this.nextStrike && this.age < this.hold) {
        this.excitation = this.strike(0.8 + 0.3 * this.random());
        this.at = 0;
        this.nextStrike = this.age + this.rollGap();
      }
      const t = (this.age + n) / fs;
      if (note.pitchCurve) this.bank.bend(2 ** (curveAt(note.pitchCurve, t, 0) / 1200));
      for (let i = 0; i < n; i++) scratch[i] = 0;
      const ringing = this.bank.run(scratch, 0, n, this.excitation, this.at);
      this.at += n;
      let amp = note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1;
      if (tremolo) amp *= 1 - tremolo.depth * (0.5 - 0.5 * Math.cos((2 * Math.PI * tremolo.hz * (frame + done + n)) / fs));
      let g = this.lastAmp * this.gain;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
      }
      const step = (amp * this.gain - g) / n;
      this.lastAmp = amp;
      for (let i = 0; i < n; i++) {
        g += step;
        const v = scratch[i]! * g;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      this.age += n;
      done += n;
      if (this.fade === 0) return false;
      if (!ringing && !(this.nextStrike < this.hold)) return false;
    }
    return true;
  }
}

registerInstrument("modal", (raw, ctx) => {
  const spec = raw as ModalSpec;
  const count = Math.max(1, Math.round(number(spec.count, 8)));
  const modes: [number, number, number][] =
    typeof spec.modes === "string" || spec.modes === undefined
      ? modeRatios(spec.modes ?? "bar", count).map(([ratio, gain]) => [ratio, gain, 1])
      : spec.modes.map(([ratio, gain, factor]) => [ratio, gain ?? 1, factor ?? 1]);
  const sum = modes.reduce((total, [, gain], n) => total + Math.abs(gain) * (n === 0 ? 1 + 2 * number(spec.resonator, 0) : 1), 0) || 1;
  const shared: Shared = { spec, ctx, modes, sum, scratch: new Float32Array(CONTROL) };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new ModalVoice(shared, note),
  });
});
