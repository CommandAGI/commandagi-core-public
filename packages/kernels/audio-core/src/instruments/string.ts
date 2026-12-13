// `string`: a digital waveguide string. A delay loop holds one period of the wave. In the loop are a loss filter
// (fitted to the decay time the spec gives at two frequencies), a chain of allpass filters (the stiffness that makes
// a real string's partials sharp of a harmonic series) and a fractional delay (the tuning). The string is plucked
// (a filtered pulse and noise, combed by the pluck point), struck (the force pulse of a felt hammer, found by
// integrating the hammer against the string) or bowed (a bow-string friction junction between two delay lines).
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { allpassLag, DelayLine, delayResponse, fitLoss, onePoleResponse } from "../dsp/delay";
import { Body, type BodySpec } from "../dsp/body";
import { Halver } from "../dsp/halfband";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";

export interface StringSpec extends InstrumentSpec {
  kind: "string";
  /** How the string is set in motion. Default "pluck". A `pizzicato` note of a bowed string is plucked. */
  excitation?: "pluck" | "strike" | "bow";
  /** Seconds for the fundamental to fall 60 dB, at pitch 60. Default 4. */
  decay?: number;
  /** The factor on `decay` for each octave above pitch 60 (below 1: high strings die sooner). Default 0.75. */
  decayTracking?: number;
  /** Seconds for the sound near 6 kHz to fall 60 dB. Default 0.5. */
  decayHigh?: number;
  /** Seconds to fall 60 dB after the note's end, when a damper or a finger stops the string. Default 0.12. */
  release?: number;
  /** False: nothing stops the string at the note's end (a harp, an open string). Default true. */
  damped?: boolean;
  /** The stiffness coefficient B at pitch 60: partial n is at n·f₀·√(1 + B·n²). Default 0. */
  inharmonicity?: number;
  /** The factor on B for each octave above pitch 60. Default 1. A piano's is near 2.7. */
  inharmonicityTracking?: number;
  /** Where the string is plucked, struck or bowed, as a share of its length from the bridge. Default 0.13. */
  position?: number;
  /** Where a magnetic pickup reads the string, as a share of its length. None: the sound is the bridge's. */
  pickup?: number;
  /** 0..1, how bright the hardest pluck is. A softer pluck is duller. Default 0.6. */
  brightness?: number;
  /** 0..1, how much a note's strength changes a pluck. 1 (default): a finger or a pick, where a softer note is
   *  quieter and duller. 0: a jack's quill (a harpsichord), which plucks every note alike, as a pluck of middle
   *  strength (0.7). */
  touch?: number;
  /** 0..1, the share of noise in a pluck (the roughness of a nail or a pick). Default 0.25. */
  noise?: number;
  /** Strings sounded by one note, 1..3, or "piano" (1 in the bass, 2, then 3 from the tenor up). Default 1. */
  strings?: number | "piano";
  /** Cents between a note's strings. Default 1.5. */
  detune?: number;
  /** A struck string's hammer. `hardness` 0..1 shortens the contact; `exponent` is the felt's force law
   *  (force = stiffness·compression^exponent; above 1 a harder blow is a shorter, brighter pulse). */
  hammer?: { hardness?: number; exponent?: number };
  /** A bowed string's bow. `force` 0..1 is the bow's pressure at a middle loudness, default 0.55 (a note's `timbreCurve`
   *  replaces it), `noise` 0..1 the rosin's roughness, `attack` the seconds a normal stroke takes to speak. */
  bow?: { force?: number; noise?: number; attack?: number };
  body?: BodySpec;
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0. */
  spread?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.6. */
  velocityCurve?: number;
  gainDb?: number;
  /** The most voices at once. None: every note sounds to its end. */
  voices?: number;
}

const CONTROL = 32;
const QUIET = 1e-5;
// The strength of a pluck that no touch changes (`touch: 0`).
const QUILL = 0.7;
// The bowed string runs at twice the render's rate: its friction makes partials above the half rate.
const OVER = 2;
// The bow's speed inside the junction. At this speed the string holds the one-slip-per-period motion for every
// force the voice uses (0.3 to 0.85), from pitch 57 up, on rendered notes.
const BOW_SPEED = 0.09;

interface Tuning {
  lossB: number;
  lossA: number;
  sections: number;
  allpass: number;
}

/** One string: the delay loop with its filters. */
class Loop {
  readonly line: DelayLine;
  private lp = 0;
  private readonly z: Float64Array;
  lossB: number;
  readonly lossA: number;
  readonly sections: number;
  readonly allpass: number;
  delay = 2;

  constructor(private readonly sampleRate: number, lowestHz: number, tuning: Tuning) {
    this.line = new DelayLine(Math.ceil(sampleRate / lowestHz) + 8);
    this.lossB = tuning.lossB;
    this.lossA = tuning.lossA;
    this.sections = tuning.sections;
    this.allpass = tuning.allpass;
    this.z = new Float64Array(Math.max(1, tuning.sections));
  }

  /** The delay that puts the loop's first partial at `hz`, with the filters it has now. */
  delayFor(hz: number): number {
    const w = (2 * Math.PI * hz) / this.sampleRate;
    const rest = onePoleResponse(this.lossB, this.lossA, w).lag + this.sections * allpassLag(this.allpass, w);
    let delay = (2 * Math.PI - rest) / w;
    for (let i = 0; i < 4; i++) delay += (2 * Math.PI - rest - delayResponse(Math.max(2, delay), w).lag) / w;
    return delay;
  }

  /** Adds `count` samples of the string to `out` at `offset`, moving the delay to `delayEnd` over them. The
   *  excitation is read from `excitation` at `at` (times `drive`). The pickup, when given, is a second tap at
   *  that share of the period. */
  run(out: Float32Array, offset: number, count: number, delayEnd: number, excitation: Float32Array, at: number, drive: number, gain: number, pickup: number): void {
    const line = this.line;
    const z = this.z;
    const sections = this.sections;
    const ap = this.allpass;
    const lossB = this.lossB, lossA = this.lossA;
    const length = excitation.length;
    let lp = this.lp;
    const step = (delayEnd - this.delay) / count;
    const moving = Math.abs(step) > 1e-12;
    let delay = this.delay;
    if (!moving) line.setDelay(delay);
    for (let n = 0; n < count; n++) {
      if (moving) {
        delay += step;
        line.setDelay(delay);
      }
      let y = line.read();
      lp = lossB * y - lossA * lp;
      y = lp;
      for (let k = 0; k < sections; k++) {
        const v = ap * y + z[k]!;
        z[k] = y - ap * v;
        y = v;
      }
      const e = at + n;
      if (e < length) y += excitation[e]! * drive;
      line.push(y);
      out[offset + n] = out[offset + n]! + (pickup > 0 ? y - line.tap(1 + Math.round(pickup * delay)) : y) * gain;
    }
    this.delay = moving ? delayEnd : delay;
    this.lp = Math.abs(lp) < 1e-30 ? 0 : lp;
  }
}

/** The allpass chain that bends a harmonic loop to the stiff-string law for `B`: its one coefficient is found by a
 *  search that puts the loop's first partials (to about a third of the sample rate, at most 14) where the law says. */
function fitStiffness(w1: number, B: number, loss: { b: number; a: number }): { sections: number; allpass: number } {
  if (B <= 1e-7) return { sections: 0, allpass: 0 };
  const f0 = w1 / Math.sqrt(1 + B);
  let top = 1;
  while (top < 10 && (top + 1) * f0 * Math.sqrt(1 + B * (top + 1) ** 2) < 2.1) top++;
  if (top < 2) return { sections: 0, allpass: 0 };
  const error = (sections: number, a: number): number => {
    const lag = (w: number) => onePoleResponse(loss.b, loss.a, w).lag + sections * allpassLag(a, w);
    const delay = (2 * Math.PI - lag(w1)) / w1;
    if (delay < 2.5) return Infinity;
    let sum = 0;
    for (let n = 2; n <= top; n++) {
      const w = n * f0 * Math.sqrt(1 + B * n * n);
      sum += ((w * delay + lag(w) - 2 * Math.PI * n) / n) ** 2;
    }
    return sum / (top - 1);
  };
  let best = { sections: 0, allpass: 0, error: error(0, 0) };
  for (const sections of [2, 4, 8, 16, 32]) {
    let lo = -0.98, hi = 0;
    const golden = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - golden * (hi - lo), x2 = lo + golden * (hi - lo);
    let e1 = error(sections, x1), e2 = error(sections, x2);
    for (let i = 0; i < 36; i++) {
      if (e1 < e2) {
        hi = x2; x2 = x1; e2 = e1;
        x1 = hi - golden * (hi - lo);
        e1 = error(sections, x1);
      } else {
        lo = x1; x1 = x2; e1 = e2;
        x2 = lo + golden * (hi - lo);
        e2 = error(sections, x2);
      }
    }
    const found = e1 < e2 ? { sections, allpass: x1, error: e1 } : { sections, allpass: x2, error: e2 };
    if (found.error < best.error) best = found;
    // A radian of loop phase is 1/2π of a partial's spacing: this bound is under 2 cents at every fitted partial.
    if (best.error < 5e-5) break;
  }
  return { sections: best.sections, allpass: best.allpass };
}

const hammerShapes = new Map<number, Float32Array>();
const HAMMER_STEP = 0.01;

/** The force of a felt hammer against a string over the contact, in units where the hammer's mass and the felt's
 *  stiffness are 1. The felt is a spring that stiffens as it is pressed (force = compression^exponent), and the
 *  string gives way as a resistance. A faster hammer has a shorter and sharper pulse. */
function hammerPulse(speed: number, exponent: number): Float32Array {
  const key = Math.round(speed * 400) + 100000 * Math.round(exponent * 100);
  const kept = hammerShapes.get(key);
  if (kept) return kept;
  const force: number[] = [];
  let hammer = 0, velocity = speed, string = 0;
  for (let i = 0; i < 6000; i++) {
    const x = hammer - string;
    const f = x > 0 ? x ** exponent : 0;
    if (f === 0 && i > 0) break;
    force.push(f);
    velocity -= f * HAMMER_STEP;
    hammer += velocity * HAMMER_STEP;
    string += (f / 3) * HAMMER_STEP;
  }
  const made = Float32Array.from(force);
  if (hammerShapes.size > 4096) hammerShapes.clear();
  hammerShapes.set(key, made);
  return made;
}

interface Shared {
  spec: StringSpec;
  ctx: KernelContext;
  tunings: Map<number, Tuning>;
  scratch: Float32Array;
  inner: Float64Array;
  level: number;
}

function decayAt(spec: StringSpec, pitch: number, scale: number): number {
  return Math.max(0.02, number(spec.decay, 4) * number(spec.decayTracking, 0.75) ** ((pitch - 60) / 12) * scale);
}

function tuningFor(shared: Shared, pitch: number, hz: number, short: number): Tuning {
  const key = Math.round(pitch * 100) * 8 + (short < 1 ? 1 : 0);
  const kept = shared.tunings.get(key);
  if (kept) return kept;
  const { spec, ctx } = shared;
  const w1 = (2 * Math.PI * hz) / ctx.sampleRate;
  const t1 = decayAt(spec, pitch, short);
  const tHigh = Math.min(t1, number(spec.decayHigh, 0.5) * (short < 1 ? short * 0.6 : 1));
  const wHigh = (2 * Math.PI * Math.min(Math.max(6000, 2 * hz), ctx.sampleRate * 0.4)) / ctx.sampleRate;
  const perTrip = (seconds: number) => 10 ** (-3 / (seconds * hz));
  let loss = fitLoss(w1, perTrip(t1), wHigh, perTrip(tHigh));
  const B = number(spec.inharmonicity, 0) * number(spec.inharmonicityTracking, 1) ** ((pitch - 60) / 12);
  const stiff = fitStiffness(w1, B, loss);
  // The interpolated read loses a little at the fundamental: the loss filter gives it back, so the decay is the spec's.
  const rest = onePoleResponse(loss.b, loss.a, w1).lag + stiff.sections * allpassLag(stiff.allpass, w1);
  const read = delayResponse(Math.max(2, (2 * Math.PI - rest) / w1), w1).gain;
  loss = fitLoss(w1, Math.min(0.999995, perTrip(t1) / read), wHigh, perTrip(tHigh));
  const tuning = { lossB: loss.b, lossA: loss.a, sections: stiff.sections, allpass: stiff.allpass };
  shared.tunings.set(key, tuning);
  return tuning;
}

/** A plucked or struck note: one to three strings and what set them moving. */
class StruckVoice implements Voice {
  private readonly loops: Loop[] = [];
  private readonly offsets: number[] = [];
  private readonly drives: number[] = [];
  private excitation: Float32Array;
  private at = 0;
  private drive = 1;
  private age = 0;
  private hold: number;
  private released = false;
  private releasedFor = 0;
  private quiet = 0;
  private fade = -1;
  private note: NoteEvent;
  private noteStart = 0;
  private hz: number;
  private period: number;
  private baseDelay: number[] = [];
  private glideCents = 0;
  private glideLeft = 0;
  private readonly pan: [number, number];
  private gain: number;
  private lastAmp: number;
  private nextPluck = Infinity;
  private readonly random: () => number;
  private readonly releaseFactor: number;

  constructor(private readonly shared: Shared, note: NoteEvent, excitation: "pluck" | "strike") {
    const { spec, ctx } = shared;
    this.note = note;
    this.random = noteRandom(ctx);
    const random = this.random;
    const fs = ctx.sampleRate;
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    this.hz = hz;
    this.period = fs / hz;
    const muted = note.articulation === "muted" || note.articulation === "pizzicato";
    const short = note.articulation === "muted" ? 0.1 : note.articulation === "pizzicato" && spec.excitation === "bow" ? 0.35 : 1;
    const tuning = tuningFor(shared, note.pitch, hz, short);
    const count =
      spec.strings === "piano" ? (note.pitch < 34 ? 1 : note.pitch < 47 ? 2 : 3) : Math.min(3, Math.max(1, Math.round(number(spec.strings, 1))));
    const detune = number(spec.detune, 1.5);
    for (let i = 0; i < count; i++) {
      const cents = count === 1 ? 0 : detune * (i - (count - 1) / 2) * (0.85 + 0.3 * random());
      const loop = new Loop(fs, hz * 0.45, tuning);
      loop.delay = loop.delayFor(hz * 2 ** (cents / 1200));
      this.loops.push(loop);
      this.offsets.push(cents);
      this.baseDelay.push(loop.delay);
      this.drives.push((1 + 0.2 * (random() - 0.5)) / count);
    }
    this.hold = Math.max(1, Math.round(note.dur * fs));
    this.releaseFactor = 10 ** (-3 / (Math.max(0.01, number(spec.release, 0.12)) * hz));
    this.pan = panGains(number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
    this.gain = 1;
    this.lastAmp = curveAt(note.ampCurve, 0, 1);
    this.excitation = excitation === "strike" ? this.strike(note) : this.pluck(note, muted);
    if (note.articulation === "tremolo") this.nextPluck = this.tremoloGap();
  }

  private tremoloGap(): number {
    return Math.round((this.shared.ctx.sampleRate / 13) * (0.93 + 0.14 * this.random()));
  }

  private pluck(note: NoteEvent, muted: boolean): Float32Array {
    const { spec, ctx } = this.shared;
    const random = this.random;
    const fs = ctx.sampleRate;
    const period = this.period;
    const touch = Math.min(1, Math.max(0, number(spec.touch, 1)));
    const s = touch === 1 ? strength(note) : QUILL + touch * (strength(note) - QUILL);
    const position = Math.min(0.5, Math.max(0.02, number(spec.position, 0.13) * (0.92 + 0.16 * random())));
    const shift = position * period;
    const timbre = note.timbreCurve ? curveAt(note.timbreCurve, 0, 1) : 1;
    const brightness = Math.min(1, Math.max(0, number(spec.brightness, 0.6))) * timbre * (muted ? 0.5 : 1);
    const cutoff = Math.min(fs * 0.45, (350 + 11000 * brightness * s ** 1.3) * 2 ** ((note.pitch - 60) / 24));
    const pole = Math.exp((-2 * Math.PI * cutoff) / fs);
    const noise = Math.min(1, Math.max(0, number(spec.noise, 0.25)));
    const burst = Math.ceil(period);
    const length = burst + Math.ceil(shift) + Math.ceil(period / 2) + Math.min(2048, Math.ceil(8 / (1 - pole)));
    const raw = new Float32Array(length);
    raw[0] = 1 - noise;
    const each = noise / Math.sqrt(burst / 2.6);
    for (let n = 0; n < burst; n++) raw[n] = raw[n]! + each * (random() * 2 - 1) * (0.5 - 0.5 * Math.cos((2 * Math.PI * (n + 0.5)) / burst)) * 2;
    let a = 0, b = 0;
    for (let n = 0; n < length; n++) {
      a = (1 - pole) * raw[n]! + pole * a;
      b = (1 - pole) * a + pole * b;
      raw[n] = b;
    }
    const harmonic = note.articulation === "harmonic";
    const out = new Float32Array(length);
    const whole = Math.floor(shift), part = shift - whole;
    for (let n = 0; n < length; n++) {
      const late = n - whole;
      out[n] = raw[n]! - (late >= 1 ? raw[late]! * (1 - part) + raw[late - 1]! * part : late === 0 ? raw[0]! * (1 - part) : 0);
    }
    if (harmonic) {
      // A finger that touches the middle of the string stops every odd partial.
      const half = Math.round(period / 2);
      for (let n = length - 1; n >= half; n--) out[n] = out[n]! + out[n - half]!;
    }
    const partials = Math.max(1, cutoff / this.hz);
    this.drive = (0.5 * this.shared.level * s ** number(spec.velocityCurve, 1.6) * (period / 2)) / Math.sqrt(partials / 2) / (harmonic ? 2 : 1);
    return out;
  }

  private strike(note: NoteEvent): Float32Array {
    const { spec, ctx } = this.shared;
    const fs = ctx.sampleRate;
    const s = strength(note);
    const exponent = Math.max(1, number(spec.hammer?.exponent, 2.5));
    const hardness = Math.min(1, Math.max(0, number(spec.hammer?.hardness, 0.5))) * (note.timbreCurve ? curveAt(note.timbreCurve, 0, 1) : 1);
    const speed = (0.25 + 2.75 * s ** 1.5) * (0.97 + 0.06 * this.random());
    const shape = hammerPulse(speed, exponent);
    // The felt's contact at a middle blow, in seconds: long in the bass, short in the treble, shorter for a hard hammer.
    const middle = (1 - 0.75 * hardness) * 0.004 * 2 ** (-(note.pitch - 60) / 20);
    const reference = hammerPulse(1.25, exponent).length;
    const perSample = reference / (middle * fs);
    const contact = Math.max(2, Math.ceil(shape.length / perSample));
    const position = Math.min(0.5, Math.max(0.02, number(spec.position, 0.13)));
    const shift = position * this.period;
    const whole = Math.floor(shift), part = shift - whole;
    const pulse = new Float32Array(contact + 1);
    for (let n = 0; n < contact; n++) {
      const x = n * perSample;
      const i = Math.floor(x);
      const v = i + 1 < shape.length ? shape[i]! + (shape[i + 1]! - shape[i]!) * (x - i) : 0;
      pulse[n] = v;
    }
    const out = new Float32Array(contact + whole + 3);
    for (let n = 0; n < out.length; n++) {
      const late = n - whole;
      const now = n <= contact ? pulse[n]! : 0;
      const then = late >= 1 && late - 1 <= contact ? (late <= contact ? pulse[late]! : 0) * (1 - part) + pulse[late - 1]! * part : late === 0 ? pulse[0]! * (1 - part) : 0;
      out[n] = now - then;
    }
    // The fundamental's level is the note's strength alone. The pulse's shape then sets the level of every other partial.
    const w = (2 * Math.PI * this.hz) / fs;
    let re = 0, im = 0;
    for (let n = 0; n < out.length; n++) {
      re += out[n]! * Math.cos(w * n);
      im += out[n]! * Math.sin(w * n);
    }
    // A bass string's sound is mostly above its fundamental and a treble string's is mostly in it: the fundamental
    // is set lower in the bass, so the keyboard is even.
    const even = 0.7 * 2 ** ((note.pitch - 60) / 24);
    this.drive = (even * this.shared.level * s ** number(spec.velocityCurve, 1.6) * (this.period / 2)) / Math.max(Math.hypot(re, im), 1e-9);
    return out;
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (this.fade >= 0 || this.released) return false;
    const { ctx } = this.shared;
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    for (let i = 0; i < this.loops.length; i++) this.baseDelay[i] = this.loops[i]!.delayFor(hz * 2 ** (this.offsets[i]! / 1200));
    // The finger lands in a few milliseconds: the length moves, and the string is not plucked again.
    this.glideCents = 1200 * Math.log2(this.hz / hz);
    this.glideLeft = Math.round(0.012 * ctx.sampleRate);
    this.hz = hz;
    this.period = ctx.sampleRate / hz;
    this.note = note;
    this.noteStart = this.age;
    this.hold = this.age + Math.max(1, Math.round(note.dur * ctx.sampleRate));
    this.lastAmp = curveAt(note.ampCurve, 0, 1);
    return true;
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, frame: number, control: ControlReader): boolean {
    const { spec, ctx } = this.shared;
    const fs = ctx.sampleRate;
    const scratch = this.shared.scratch;
    const pickup = number(spec.pickup, 0);
    const glideFrames = Math.round(0.012 * fs);
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      if (!this.released && this.age >= this.hold && spec.damped !== false && control("sustain", frame + done, 0) < 0.5) {
        this.released = true;
        for (const loop of this.loops) loop.lossB *= this.releaseFactor;
      }
      if (this.age >= this.nextPluck && !this.released) {
        this.at = 0;
        this.drive *= 0.85 + 0.25 * this.random();
        this.nextPluck = this.age + this.tremoloGap();
      }
      const t = (this.age - this.noteStart + n) / fs;
      let cents = this.note.pitchCurve ? curveAt(this.note.pitchCurve, t, 0) : 0;
      if (this.glideLeft > 0) {
        this.glideLeft = Math.max(0, this.glideLeft - n);
        cents += (this.glideCents * this.glideLeft) / glideFrames;
      }
      const stretch = cents === 0 ? 1 : 2 ** (-cents / 1200);
      for (let i = 0; i < n; i++) scratch[i] = 0;
      for (let i = 0; i < this.loops.length; i++) {
        const loop = this.loops[i]!;
        const target = this.baseDelay[i]! + this.period * (stretch - 1);
        loop.run(scratch, 0, n, target, this.excitation, this.at, this.drive * this.drives[i]!, 1, pickup);
      }
      this.at += n;
      const amp = this.note.ampCurve ? curveAt(this.note.ampCurve, t, 1) : 1;
      let g = this.lastAmp * this.gain;
      let gStep = (amp * this.gain - g) / n;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        const total = Math.max(1, Math.round(0.005 * fs));
        gStep = ((amp * this.gain * end) / total - g) / n;
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
      }
      this.lastAmp = amp;
      const [pl, pr] = this.pan;
      let peak = 0;
      for (let i = 0; i < n; i++) {
        const v = scratch[i]!;
        g += gStep;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        left[offset + done + i] = left[offset + done + i]! + v * g * pl;
        right[offset + done + i] = right[offset + done + i]! + v * g * pr;
      }
      this.age += n;
      done += n;
      if (this.released) this.releasedFor += n;
      this.quiet = peak < QUIET && this.at >= this.excitation.length ? this.quiet + n : 0;
      if (this.fade === 0) return false;
      if (this.quiet > this.period + 0.02 * fs) return false;
    }
    return true;
  }
}

/** A bowed note. Two delay lines meet at the bow: one to the bridge and back, one to the finger and back. At the
 *  bow the string either sticks to the hair or slips, by a friction curve that the bow's force makes wider. The
 *  bridge rounds the corner that travels the string, and a heavier bow sharpens it: more force is a brighter tone. */
class BowedVoice implements Voice {
  private readonly neck: DelayLine;
  private readonly bridge: DelayLine;
  private readonly halver = new Halver();
  private lp = 0;
  private total = 0;
  private period: number;
  private targetPeriod: number;
  private readonly share: number;
  private age = 0;
  private noteStart = 0;
  private hold: number;
  private note: NoteEvent;
  private strength: number;
  private bow = 0;
  private loud = -1;
  private contact = 1;
  private released = false;
  private quiet = 0;
  private fade = -1;
  private gain = 1;
  private readonly pan: [number, number];
  private readonly random: () => number;
  private attack: number;
  private readonly sway: number;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx } = shared;
    this.note = note;
    this.random = noteRandom(ctx);
    const fs = ctx.sampleRate;
    const longest = Math.ceil((OVER * fs) / pitchToHz(Math.min(note.pitch, 24) - 14, ctx.tuningHz));
    this.neck = new DelayLine(longest);
    this.bridge = new DelayLine(longest);
    this.share = number(spec.position, 0.13);
    this.hold = Math.max(1, Math.round(note.dur * fs));
    this.strength = strength(note);
    this.attack = this.attackOf(note);
    this.sway = 0.95 + 0.1 * this.random();
    this.pan = panGains(number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
    this.targetPeriod = (OVER * fs) / pitchToHz(note.pitch, ctx.tuningHz);
    this.period = this.targetPeriod;
  }

  private attackOf(note: NoteEvent): number {
    const base = number(this.shared.spec.bow?.attack, 0.05);
    const a = note.articulation;
    return a === "accent" || a === "marcato" || a === "staccato" ? base * 0.3 : a === "tremolo" ? base * 0.4 : base;
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (this.fade >= 0 || this.released) return false;
    const { ctx } = this.shared;
    this.targetPeriod = (OVER * ctx.sampleRate) / pitchToHz(note.pitch, ctx.tuningHz);
    this.note = note;
    this.noteStart = this.age;
    this.hold = this.age + Math.max(1, Math.round(note.dur * ctx.sampleRate));
    this.strength = strength(note);
    return true;
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec, ctx } = this.shared;
    const fs = ctx.sampleRate;
    const rate = OVER * fs;
    const inner = this.shared.inner, mono = this.shared.scratch;
    const neck = this.neck, bridge = this.bridge;
    const random = this.random;
    const noise = number(spec.bow?.noise, 0.08);
    const level = (this.shared.level * 2) / BOW_SPEED;
    const [pl, pr] = this.pan;
    const note = this.note;
    const tremolo = note.articulation === "tremolo";
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      const t = (this.age - this.noteStart + n) / fs;
      if (!this.released && this.age >= this.hold) this.released = true;
      const s = this.strength;
      const amp = note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1;
      // A tremolo is the bow's direction turning about twelve times a second.
      const direction = tremolo && Math.floor(t * 12.5 * this.sway) % 2 === 1 ? -1 : 1;
      // The junction runs at one bow speed, and the note's loudness scales what leaves it: the shape of the
      // stick-slip wave then depends on the bow's force alone, as it does on a real string at a fixed ratio of
      // force to speed. A louder stroke is a heavier one, so it is brighter.
      const speed = this.released ? 0 : BOW_SPEED * this.sway * direction;
      const loud = (0.03 + 0.2 * s ** 1.2) * amp;
      const force = Math.min(0.85, Math.max(0.3, note.timbreCurve ? 0.3 + 0.55 * curveAt(note.timbreCurve, t, 0.5) : number(spec.bow?.force, 0.55) + 0.5 * (s - 0.5) + 0.25 * (amp - 1)));
      const slope = (5 - 4 * force) * (note.articulation === "harmonic" ? 1.6 : 1);
      const ease = 1 - Math.exp(-1 / ((this.released ? 0.03 : tremolo ? 0.006 : this.attack) * rate));

      // The pitch glides to a joined note the way a finger slides or lands: a short exponential approach.
      this.period += (this.targetPeriod - this.period) * (1 - Math.exp(-n / (0.018 * fs)));
      const cents = note.pitchCurve ? curveAt(note.pitchCurve, t, 0) : 0;
      const period = this.period * (cents === 0 ? 1 : 2 ** (-cents / 1200));
      const hz = rate / period;
      const cutoff = Math.min(10000, Math.max(800, hz * (3 + 30 * force * force))) * (note.articulation === "muted" ? 0.35 : 1);
      const pole = Math.exp((-2 * Math.PI * cutoff) / rate);
      const lossA = -pole;
      const lossB = Math.min(0.985, Math.max(0.95, 10 ** (-3 / (decayAt(spec, note.pitch, 0.25) * hz)))) * (1 - pole);
      const w = (2 * Math.PI) / period;
      // The stick-slip junction shortens the period by a part of a sample: measured on rendered notes.
      const totalEnd = period - onePoleResponse(lossB, lossA, w).lag / w + 0.2 * Math.min(1, Math.max(0, (period - 16) / 24));
      if (this.total === 0) this.total = totalEnd;
      const share = Math.min(0.5, Math.max(this.share, 2.2 / totalEnd));
      let total = this.total;
      const totalStep = (totalEnd - total) / (OVER * n);
      const moving = Math.abs(totalStep) > 1e-12;
      if (!moving) {
        bridge.setDelay(total * share);
        neck.setDelay(total * (1 - share));
      }
      let bow = this.bow, lp = this.lp, contact = this.contact;
      const lift = this.released && Math.abs(bow) < 0.004 ? 1 / (0.02 * rate) : 0;
      let g = this.gain;
      const gStep = this.fade >= 0 ? -g / Math.max(1, OVER * this.fade) : 0;
      if (this.loud < 0) this.loud = loud;
      let out = this.loud;
      this.loud += (loud - out) * (1 - Math.exp(-n / (0.015 * fs)));
      const outStep = (this.loud - out) / (OVER * n);
      for (let i = 0; i < OVER * n; i++) {
        out += outStep;
        if (moving) {
          total += totalStep;
          bridge.setDelay(total * share);
          neck.setDelay(total * (1 - share));
        }
        bow += (speed - bow) * ease;
        const fromBridge = bridge.read();
        lp = lossB * fromBridge - lossA * lp;
        const bridgeBack = -lp;
        const nutBack = -neck.read();
        const delta = bow * (1 + noise * (random() * 2 - 1)) - (bridgeBack + nutBack);
        let friction = (delta < 0 ? -delta : delta) * slope + 0.75;
        friction *= friction;
        friction = 1 / (friction * friction);
        if (friction > 1) friction = 1;
        if (lift > 0 && contact > 0) contact = contact > lift ? contact - lift : 0;
        const added = delta * friction * contact;
        neck.push(bridgeBack + added);
        bridge.push(nutBack + added);
        g += gStep;
        inner[i] = fromBridge * level * out * (g < 0 ? 0 : g);
      }
      for (let i = 0; i < n; i++) mono[i] = 0;
      this.halver.process(inner, mono, 0, n);
      let peak = 0;
      for (let i = 0; i < n; i++) {
        const v = mono[i]!;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      this.total = totalEnd;
      this.bow = bow;
      this.lp = Math.abs(lp) < 1e-30 ? 0 : lp;
      this.contact = contact;
      if (this.fade >= 0) {
        this.fade = Math.max(0, this.fade - n);
        this.gain = Math.max(0, g);
        if (this.fade === 0) return false;
      }
      this.age += n;
      done += n;
      this.quiet = this.released && peak < QUIET ? this.quiet + n : 0;
      if (this.quiet > 0.03 * fs + this.total) return false;
    }
    return true;
  }
}

registerInstrument("string", (raw, ctx) => {
  const spec = raw as StringSpec;
  const shared: Shared = { spec, ctx, tunings: new Map(), scratch: new Float32Array(CONTROL), inner: new Float64Array(OVER * CONTROL), level: 0.25 * dbToGain(number(spec.gainDb, 0)) };
  const body = spec.body ? new Body(spec.body, ctx.sampleRate) : null;
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    after: body ? (left, right, frames) => body.process(left, right, frames) : undefined,
    tail: 0.5,
    start(note) {
      const excitation = spec.excitation ?? "pluck";
      if (excitation === "bow" && note.articulation !== "pizzicato") return new BowedVoice(shared, note);
      return new StruckVoice(shared, note, excitation === "strike" ? "strike" : "pluck");
    },
  });
});
