// `wavetable`: an oscillator that reads a table of frames, each one period of a wave, at a position that an envelope,
// an LFO, the note's strength or its timbre curve moves. Between two frames it crossfades, so the tone morphs.
//
// No harmonic folds. A frame is kept as its harmonics; each band of a third of an octave gets its own copy of every
// frame with the harmonics that stay under 0.45 of the sample rate there (the mip-map of `dsp/oscillator.ts`). A warp
// (hard sync, a bend of the phase, phase modulation by a sine at a whole ratio) is a function of the phase that
// repeats every period, so it is applied to each frame once, at 16 384 points, before the frame is band-limited: the
// warped wave cannot fold either. Its amount is the instrument's, not a note's.
//
// Built-in tables: `classic` (sine → triangle → saw → square), `harmonics` (the harmonic series, from dull to
// bright), `vowels` (a sung a, e, i, o, u: formants of an adult voice measured on a source at A3, which move with
// the pitch as every wavetable's formants do), `pwm` (a pulse from half the period to 4%). `src` reads a recorded
// table from the render's media: `cycle` samples a frame.
import type { InstrumentSpec, NoteEvent, Pcm } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { fft } from "../fft";
import { band, Envelope, harmonicTable, readTable, sine, TABLE_HARMONICS } from "../dsp/oscillator";
import { SoftClip } from "../dsp/softclip";
import { FilterSection, type SynthFilter } from "./filter";
import { noteRandom, number, polyphonic, strength, type Voice } from "./voices";

export type WavetableName = "classic" | "harmonics" | "vowels" | "pwm";
export type Warp = "none" | "sync" | "bend" | "fm";

export interface WavetableSpec extends InstrumentSpec {
  kind: "wavetable";
  /** A built-in table. Default "classic". */
  table?: WavetableName;
  /** A recorded table: a key of the render's media. Its first channel, `cycle` samples a frame (default: the whole
   *  recording is one frame). */
  src?: string;
  cycle?: number;
  /** 0..1, where in the table a note reads. Default 0. A note's `timbreCurve` is the position in its place. */
  position?: number;
  /** An envelope that moves the position by `amount` (−1..1) over its attack, decay, sustain and release. */
  positionEnvelope?: { amount?: number; attack?: number; decay?: number; sustain?: number; release?: number };
  /** A sine that moves the position by ±`lfoDepth`/2 at `lfoRate` hertz, from a seeded phase. Defaults 0.5 Hz, 0. */
  lfoRate?: number;
  lfoDepth?: number;
  /** −1..1: the position a full-strength note adds. Default 0. */
  positionVelocity?: number;
  /** Default "none". `warpAmount` 0..1 (default 0.5): sync to 1 + 7·amount times the period; a bend that squeezes
   *  the period's middle; a phase modulation of 4·amount radians by a sine at `fmRatio` (a whole number, default 2)
   *  times the note's frequency. */
  warp?: Warp;
  warpAmount?: number;
  fmRatio?: number;
  /** Copies of the oscillator, 1..16, detuned across `detune` cents and placed across `spread` (0..1) of the
   *  stereo width. Defaults 1, 20, 0.7. */
  unison?: number;
  detune?: number;
  spread?: number;
  /** 0..1, the phase every copy starts at. Default: a seeded phase of each copy's own (they run free). */
  phase?: number;
  /** The filter section of `subtractive`. None: no filter. */
  filter?: SynthFilter;
  /** The level's envelope, in seconds and 0..1. Defaults 0.005, 0.2, 0.8, 0.2. */
  attack?: number;
  decay?: number;
  sustain?: number;
  release?: number;
  /** Semitones the pitch starts above the note, falling with the time constant `pitchDecay` (default 0.05 s). */
  pitchEnvelope?: number;
  pitchDecay?: number;
  /** dB into a tanh saturation after the filter (0: none), by its antiderivative, so it folds little. Default 0. */
  drive?: number;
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

/** A table: each frame as the amplitudes of its sine and cosine harmonics, 1 to TABLE_HARMONICS. */
interface Frames {
  sines: Float64Array[];
  cosines: Float64Array[];
}

const H = TABLE_HARMONICS;
const frame = () => ({ sines: new Float64Array(H + 1), cosines: new Float64Array(H + 1) });

/** Formants of an adult male voice (Peterson & Barney 1952): hertz of F1, F2, F3. */
const VOWELS: readonly (readonly [number, number, number])[] = [
  [730, 1090, 2440], // a
  [530, 1840, 2480], // e
  [270, 2290, 3010], // i
  [570, 840, 2410], // o
  [300, 870, 2240], // u
];
/** The pitch of the source the vowels are made on, A3: there the formants are where the voice has them. */
const VOWEL_ROOT = 220;

function builtIn(name: WavetableName): Frames {
  const out: Frames = { sines: [], cosines: [] };
  const push = (sines: Float64Array, cosines: Float64Array) => {
    out.sines.push(sines);
    out.cosines.push(cosines);
  };
  if (name === "classic") {
    for (const shape of ["sine", "triangle", "saw", "square"]) {
      const { sines, cosines } = frame();
      for (let h = 1; h <= H; h++) {
        if (shape === "sine") sines[h] = h === 1 ? -1 : 0;
        else if (shape === "saw") sines[h] = -2 / (Math.PI * h);
        else if (shape === "square") sines[h] = h % 2 === 1 ? -4 / (Math.PI * h) : 0;
        else sines[h] = h % 2 === 1 ? ((h % 4 === 1 ? -1 : 1) * 8) / (Math.PI * Math.PI * h * h) : 0;
      }
      push(sines, cosines);
    }
  } else if (name === "harmonics") {
    for (let k = 0; k < 16; k++) {
      const { sines, cosines } = frame();
      const slope = 3 - (2.4 * k) / 15;
      for (let h = 1; h <= H; h++) sines[h] = -(h ** -slope);
      push(sines, cosines);
    }
  } else if (name === "pwm") {
    for (let k = 0; k < 16; k++) {
      const { sines, cosines } = frame();
      const width = 0.5 - (0.46 * k) / 15;
      // A pulse is a saw less the same saw `width` of a period later.
      for (let h = 1; h <= H; h++) {
        const a = -2 / (Math.PI * h), w = 2 * Math.PI * h * width;
        sines[h] = a * (1 - Math.cos(w));
        cosines[h] = -a * Math.sin(w);
      }
      push(sines, cosines);
    }
  } else {
    for (const formants of VOWELS) {
      const { sines, cosines } = frame();
      for (let h = 1; h <= H; h++) {
        const f = h * VOWEL_ROOT;
        let gain = 0;
        formants.forEach((hz, i) => {
          const q = hz / [80, 100, 120][i]!, r = f / hz;
          gain += (10 ** ([0, -6, -18][i]! / 20) * (1 / Math.hypot(1 - r * r, r / q))) / q;
        });
        // The voice's source falls 6 dB an octave (the glottal pulse's 12, and the lips' radiation gives 6 back).
        sines[h] = -gain / h;
      }
      push(sines, cosines);
    }
  }
  return out;
}

/** The harmonics of each `cycle`-sample frame of a recording. */
function recorded(pcm: Pcm, cycle: number | undefined): Frames {
  const x = pcm.channels[0]!;
  const length = Math.max(4, Math.round(cycle ?? x.length));
  const count = Math.max(1, Math.min(256, Math.floor(x.length / length)));
  const top = Math.min(H, Math.floor(length / 2) - 1);
  const out: Frames = { sines: [], cosines: [] };
  for (let f = 0; f < count; f++) {
    const { sines, cosines } = frame();
    if ((length & (length - 1)) === 0) {
      const re = new Float64Array(length), im = new Float64Array(length);
      for (let i = 0; i < length; i++) re[i] = x[f * length + i]!;
      fft(length).forward(re, im);
      for (let h = 1; h <= top; h++) {
        cosines[h] = (2 * re[h]!) / length;
        sines[h] = (-2 * im[h]!) / length;
      }
    } else {
      for (let h = 1; h <= top; h++) {
        let s = 0, c = 0;
        for (let i = 0; i < length; i++) {
          const v = x[f * length + i]!, w = (2 * Math.PI * h * i) / length;
          s += v * Math.sin(w);
          c += v * Math.cos(w);
        }
        sines[h] = (2 * s) / length;
        cosines[h] = (2 * c) / length;
      }
    }
    out.sines.push(sines);
    out.cosines.push(cosines);
  }
  return out;
}

const BAKE = 16384;

/** One period of a frame at BAKE points, every harmonic kept. */
function wave(sines: Float64Array, cosines: Float64Array): Float64Array {
  const re = new Float64Array(BAKE), im = new Float64Array(BAKE);
  for (let h = 1; h <= H; h++) {
    re[h] = (cosines[h]! * BAKE) / 2;
    im[h] = (-sines[h]! * BAKE) / 2;
    re[BAKE - h] = re[h]!;
    im[BAKE - h] = -im[h]!;
  }
  fft(BAKE).inverse(re, im);
  return re;
}

/** The phase a warp reads at the phase `u` of the period. */
function warpOf(warp: Warp, amount: number, ratio: number): (u: number) => number {
  if (warp === "sync") {
    const r = 1 + 7 * amount;
    return (u) => (u * r) % 1;
  }
  if (warp === "bend") {
    const e = 1 + 3 * amount;
    return (u) => (u < 0.5 ? 0.5 * (2 * u) ** e : 1 - 0.5 * (2 * (1 - u)) ** e);
  }
  const depth = (4 * amount) / (2 * Math.PI);
  return (u) => {
    const v = u + depth * Math.sin(2 * Math.PI * ratio * u);
    return v - Math.floor(v);
  };
}

/** Each frame read through the warp, then measured again as harmonics. */
function warped(frames: Frames, warp: Warp, amount: number, ratio: number): Frames {
  if (warp === "none") return frames;
  const read = warpOf(warp, amount, ratio);
  const out: Frames = { sines: [], cosines: [] };
  frames.sines.forEach((sines, f) => {
    const x = wave(sines, frames.cosines[f]!);
    const re = new Float64Array(BAKE), im = new Float64Array(BAKE);
    for (let i = 0; i < BAKE; i++) {
      // Cubic (Catmull-Rom) between the points: the wave holds at most a sixteenth of the points' rate.
      const p = read(i / BAKE) * BAKE;
      const k = Math.floor(p), t = p - k;
      const a = x[(k - 1 + BAKE) % BAKE]!, b = x[k % BAKE]!, c = x[(k + 1) % BAKE]!, d = x[(k + 2) % BAKE]!;
      re[i] = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    }
    fft(BAKE).forward(re, im);
    const made = frame();
    for (let h = 1; h <= H; h++) {
      made.cosines[h] = (2 * re[h]!) / BAKE;
      made.sines[h] = (-2 * im[h]!) / BAKE;
    }
    out.sines.push(made.sines);
    out.cosines.push(made.cosines);
  });
  return out;
}

/** Every frame at the same peak, so a sweep of the position does not jump in level. */
function normalized(frames: Frames): Frames {
  frames.sines.forEach((sines, f) => {
    const cosines = frames.cosines[f]!;
    const full = harmonicTable(sines, cosines, H);
    let peak = 0;
    for (const v of full) peak = Math.max(peak, Math.abs(v));
    if (peak > 1e-9) {
      for (let h = 1; h <= H; h++) {
        sines[h] = sines[h]! / peak;
        cosines[h] = cosines[h]! / peak;
      }
    }
  });
  return frames;
}

/** A table's frames, band by band, made when a note first needs a band. */
class Table {
  readonly count: number;
  private readonly bands = new Map<number, Float32Array[]>();
  constructor(private readonly frames: Frames, private readonly sampleRate: number) {
    this.count = frames.sines.length;
  }
  at(hz: number): Float32Array[] {
    const { index, harmonics } = band(hz, this.sampleRate);
    let tables = this.bands.get(index);
    if (!tables) {
      tables = this.frames.sines.map((sines, f) => harmonicTable(sines, this.frames.cosines[f]!, harmonics));
      this.bands.set(index, tables);
    }
    return tables;
  }
}

/** Built-in tables are the same in every render: kept by name, warp and rate. */
const kept = new Map<string, Table>();

function tableOf(spec: WavetableSpec, ctx: KernelContext): Table {
  const warp = (["sync", "bend", "fm"] as const).find((w) => w === spec.warp) ?? "none";
  const amount = Math.min(1, Math.max(0, number(spec.warpAmount, 0.5)));
  const ratio = Math.min(8, Math.max(1, Math.round(number(spec.fmRatio, 2))));
  if (typeof spec.src === "string") {
    const pcm = ctx.media[spec.src];
    if (!pcm) throw new Error(`a wavetable reads "${spec.src}", which the render's media does not have`);
    return new Table(normalized(warped(recorded(pcm, typeof spec.cycle === "number" ? spec.cycle : undefined), warp, amount, ratio)), ctx.sampleRate);
  }
  const name = (["harmonics", "vowels", "pwm"] as const).find((t) => t === spec.table) ?? "classic";
  const key = `${name}|${warp}|${warp === "none" ? 0 : amount}|${warp === "fm" ? ratio : 0}|${ctx.sampleRate}`;
  let table = kept.get(key);
  if (!table) kept.set(key, (table = new Table(normalized(warped(builtIn(name), warp, amount, ratio)), ctx.sampleRate)));
  return table;
}

const CONTROL = 32;

interface Shared {
  spec: WavetableSpec;
  ctx: KernelContext;
  table: Table;
  left: Float32Array;
  right: Float32Array;
}

interface Copy {
  ratio: number;
  level: number;
  left: number;
  right: number;
  phase: number;
}

class WavetableVoice implements Voice {
  private readonly copies: Copy[] = [];
  private readonly filter: FilterSection | null;
  private readonly level: Envelope;
  private readonly motion: Envelope | null;
  private readonly drives: [SoftClip, SoftClip] | null;
  private readonly lfoPhase: number;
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
  private lastPosition = -1;
  private strength: number;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx } = shared;
    const fs = ctx.sampleRate;
    const random = noteRandom(ctx);
    this.note = note;
    this.hz = pitchToHz(note.pitch, ctx.tuningHz);
    this.strength = strength(note);
    const unison = Math.min(16, Math.max(1, Math.round(number(spec.unison, 1))));
    const width = Math.min(1, Math.max(0, number(spec.spread, 0.7)));
    const detune = number(spec.detune, 20);
    for (let u = 0; u < unison; u++) {
      const place = unison === 1 ? 0 : (u / (unison - 1)) * 2 - 1;
      const angle = ((place * width + 1) * Math.PI) / 4;
      this.copies.push({
        ratio: 2 ** ((place * detune) / 2 / 1200),
        level: 1 / Math.sqrt(unison),
        left: Math.cos(angle),
        right: Math.sin(angle),
        phase: typeof spec.phase === "number" ? spec.phase - Math.floor(spec.phase) : random(),
      });
    }
    this.lfoPhase = random();
    const short = note.articulation === "staccato" ? 0.5 : 1;
    this.level = new Envelope(number(spec.attack, 0.005), number(spec.decay, 0.2) * short, number(spec.sustain, 0.8), number(spec.release, 0.2), fs);
    const m = spec.positionEnvelope;
    this.motion = m && number(m.amount, 0) !== 0 ? new Envelope(number(m.attack, 0.005), number(m.decay, 0.3) * short, number(m.sustain, 0), number(m.release, 0.3), fs) : null;
    this.filter = spec.filter ? new FilterSection(spec.filter, fs, short) : null;
    const drive = number(spec.drive, 0);
    this.drives = drive > 0 ? [new SoftClip(dbToGain(drive)), new SoftClip(dbToGain(drive))] : null;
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

  private position(t: number, n: number): number {
    const { spec } = this.shared;
    const fs = this.shared.ctx.sampleRate;
    const note = this.note;
    let p = note.timbreCurve ? curveAt(note.timbreCurve, t, 0) : number(spec.position, 0);
    if (this.motion) p += number(spec.positionEnvelope!.amount, 0) * this.motion.advance(n);
    const depth = number(spec.lfoDepth, 0);
    if (depth !== 0) p += 0.5 * depth * sine(this.lfoPhase + (number(spec.lfoRate, 0.5) * (this.age + n)) / fs);
    p += number(spec.positionVelocity, 0) * this.strength;
    return Math.min(1, Math.max(0, p));
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec, ctx, table } = this.shared;
    const fs = ctx.sampleRate;
    const note = this.note;
    const l = this.shared.left, r = this.shared.right;
    const glideTotal = Math.max(1, Math.round(number(spec.glide, 0.04) * fs));
    const vibrato = number(spec.vibratoCents, 0), vibratoRate = number(spec.vibratoRate, 5.5), vibratoDelay = number(spec.vibratoDelay, 0.2);
    const pitchDrop = number(spec.pitchEnvelope, 0), pitchTime = Math.max(1e-4, number(spec.pitchDecay, 0.05)) * fs;
    const post = 0.4 * dbToGain(number(spec.gainDb, 0));
    const last = table.count - 1;
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      if (!this.released && this.age >= this.hold) {
        this.released = true;
        this.level.release();
        this.motion?.release();
        this.filter?.release();
      }
      const t = (this.age - this.noteStart + n) / fs;
      let cents = note.pitchCurve ? curveAt(note.pitchCurve, t, 0) : 0;
      if (this.glideLeft > 0) {
        this.glideLeft = Math.max(0, this.glideLeft - n);
        cents += (this.glideCents * this.glideLeft) / glideTotal;
      }
      if (pitchDrop !== 0) cents += 100 * pitchDrop * Math.exp(-(this.age + n) / pitchTime);
      if (vibrato > 0) cents += vibrato * Math.min(1, Math.max(0, (t - vibratoDelay) / 0.2)) * Math.sin(2 * Math.PI * vibratoRate * t);
      const hz = this.hz * (cents === 0 ? 1 : 2 ** (cents / 1200));
      const to = this.position(t, n);
      const from = this.lastPosition < 0 ? to : this.lastPosition;
      this.lastPosition = to;
      for (let i = 0; i < n; i++) {
        l[i] = 0;
        r[i] = 0;
      }
      for (const copy of this.copies) {
        const own = hz * copy.ratio;
        if (own >= fs * 0.45) continue;
        const frames = table.at(own);
        const step = own / fs;
        let phase = copy.phase;
        const gl = copy.level * copy.left, gr = copy.level * copy.right;
        for (let i = 0; i < n; i++) {
          let v: number;
          if (last === 0) v = readTable(frames[0]!, phase);
          else {
            const at = (from + ((to - from) * (i + 1)) / n) * last;
            const k = Math.min(last - 1, at | 0);
            const a = readTable(frames[k]!, phase);
            v = a + (readTable(frames[k + 1]!, phase) - a) * (at - k);
          }
          phase += step;
          if (phase >= 1) phase -= 1;
          l[i] = l[i]! + v * gl;
          r[i] = r[i]! + v * gr;
        }
        copy.phase = phase - Math.floor(phase);
      }
      this.filter?.run(l, r, n, note.pitch + cents / 100, this.strength, 0);
      const amp = this.strength ** number(spec.velocityCurve, 1.3) * this.level.advance(n) * (note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1);
      let g = (this.lastAmp < 0 ? 0 : this.lastAmp) * this.gain;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
      }
      const gStep = (amp * this.gain - g) / n;
      this.lastAmp = amp;
      const drives = this.drives;
      for (let i = 0; i < n; i++) {
        g += gStep;
        let a = l[i]! * g, b = r[i]! * g;
        if (drives) {
          a = drives[0].run(a);
          b = drives[1].run(b);
        }
        left[offset + done + i] = left[offset + done + i]! + a * post;
        right[offset + done + i] = right[offset + done + i]! + b * post;
      }
      this.age += n;
      done += n;
      if (this.fade === 0 || this.level.done) return false;
    }
    return true;
  }
}

registerInstrument("wavetable", (raw, ctx) => {
  const spec = raw as WavetableSpec;
  const shared: Shared = { spec, ctx, table: tableOf(spec, ctx), left: new Float32Array(CONTROL), right: new Float32Array(CONTROL) };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new WavetableVoice(shared, note),
  });
});
