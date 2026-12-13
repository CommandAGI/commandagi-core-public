// `measured`: an instrument as the tones measured on a real one. A tone is one note read for its shape
// (analysis/tone.ts): each partial's top level, its rise, its decay in two stages or its held level and how far the
// attack stands over it, the stretch of the partials, the noise beside them at the attack and while the note is
// held, the release, the vibrato, the jitter. The spec holds tones across the instrument's range and at two or
// three strengths; a note between them sounds their interpolation. Beside the tones a held instrument has a
// body: a fixed curve of dB over frequency that every partial passes through, so a vibrato moves each partial's
// level as a real body does.
//
// The partials are an oscillator bank as `additive`'s (a two-term recurrence set from its exact phase), run at a
// control step of 32 samples. The noise is read from tables of band-limited noise made once per sample rate.
//
// Rule: a tone's numbers come from a recording (scripts/music/tones.mts writes them). The fields a song changes
// (`brightness`, `attack`, `decay`, `release`, `noise`, `vibrato`) scale them. The kernel's own tables are named
// (`table: "violin"`, measured/index.ts): a spec does not carry them.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { prng, registerInstrument } from "../registry";
import { Biquad, biquadCoefficients } from "../biquad";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";
import { MEASURED_TABLE_NAMES, measuredTable, type MeasuredTable } from "./measured/index";

/** The centres of the noise bands: octaves from 62.5 Hz to 16 kHz. */
export const MEASURED_NOISE_HZ = [62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
const BANDS = MEASURED_NOISE_HZ.length;

export interface MeasuredTone {
  /** The note it was measured on, and how hard it was played (0..1). */
  pitch: number;
  vel: number;
  /** B of f_k = k·f₁·√(1 + B·(k² − 1)). Default 0. */
  stretch?: number;
  /** dB of each partial's top, against the tone's own top level (RMS). */
  level: readonly number[];
  /** Milliseconds each partial takes to reach nine tenths of its top. Default 2. */
  rise?: readonly number[];
  /** A tone that dies by itself: seconds each partial takes to fall 60 dB in its first stage, in its second, and
   *  the dB under its top at which the second stage starts (a piano's two-stage decay). No `slow`: one stage. */
  fast?: readonly number[];
  slow?: readonly number[];
  knee?: readonly number[];
  /** Partials that beat: `[partial (from 1), hertz, depth 0..1]` (two strings of a unison). */
  beats?: readonly (readonly [number, number, number])[];
  /** A held tone: dB each partial's attack stands over its held level, and the seconds it takes to settle. */
  over?: readonly number[];
  settle?: number;
  /** dB of the noise in each band of `MEASURED_NOISE_HZ` against the tone's top: while the note is held (breath,
   *  bow), and at the attack (a hammer's thump, a pick, a chiff), where each band dies in its `burstDecay` seconds
   *  (60 dB; default 0.05). */
  noise?: readonly number[];
  burst?: readonly number[];
  burstDecay?: readonly number[];
  /** Seconds to fall 60 dB after the let-go, at 100 Hz and at 5 kHz. Default [0.15, 0.08]. */
  release?: readonly [number, number];
  /** `[hertz, cents (half the swing), seconds before it starts]`. */
  vibrato?: readonly [number, number, number];
  /** Cents of slow random pitch motion, and dB of slow random motion of each partial's level. */
  jitter?: number;
  shimmer?: number;
  /** `[cents the pitch starts from, seconds it takes to arrive]`. */
  glide?: readonly [number, number];
}

export interface MeasuredSet {
  /** True: the note sounds until it is let go (bowed, blown, sung). False: it dies by itself (struck, plucked). */
  held: boolean;
  tones: readonly MeasuredTone[];
  /** The body: dB at every twelfth of an octave from `hz` up. */
  body?: { hz: number; db: readonly number[] };
  /** A tone that dies by itself is stopped at the let-go (a damper, a hand). Default true. */
  damped?: boolean;
  /** Seconds a damped tone takes to fall 60 dB after the let-go. Default 0.15. */
  damper?: number;
  /** The lowest pitch that has no damper (a piano's top strings). */
  undampedFrom?: number;
}

export interface MeasuredSpec extends InstrumentSpec, Partial<MeasuredSet> {
  kind: "measured";
  /** One of the kernel's tables of measured tones, by name (measured/index.ts): "violin", "grandPiano" … A spec
   *  names a table or holds its own `held` and `tones`. */
  table?: string;
  /** The tones of other ways of playing, by the articulation's name (a bowed string's `pizzicato`). A table has its own. */
  articulations?: Readonly<Record<string, MeasuredSet>>;
  /** dB an octave added to each partial above the first. Default 0. */
  brightness?: number;
  /** Factors on the measured rise times, decay times, release times, noise level and vibrato depth. Default 1. */
  attack?: number;
  decay?: number;
  release?: number;
  noise?: number;
  vibrato?: number;
  /** Seconds a legato note takes to reach its pitch. Default 0.04. */
  glide?: number;
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0. */
  spread?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.6. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

const CONTROL = 32;
/** The RMS a tone's top has at full strength and 0 dB of gain. */
const REFERENCE = 0.2;
const NONE = -200;

// A prepared tone is one array: FIELDS values per partial, then the bands, then the scalars.
const LEVEL = 0, RISE = 1, FAST = 2, SLOW = 3, KNEE = 4, OVER = 5, BEAT_HZ = 6, BEAT_DEPTH = 7, FIELDS = 8;
const STRETCH = 0, SETTLE = 1, RELEASE_LOW = 2, RELEASE_HIGH = 3, VIBRATO_HZ = 4, VIBRATO_CENTS = 5, VIBRATO_DELAY = 6, JITTER = 7, SHIMMER = 8, GLIDE_CENTS = 9, GLIDE_SECONDS = 10, SCALARS = 11;

interface Prepared {
  held: boolean;
  count: number;
  /** Layers by strength, each its tones by pitch. */
  layers: { vel: number; tones: { pitch: number; data: Float64Array }[] }[];
  body: { hz: number; gain: Float64Array } | null;
  damped: boolean;
  damper: number;
  undampedFrom: number;
}

function prepare(set: MeasuredSet, who: string): Prepared {
  if (!Array.isArray(set.tones) || set.tones.length === 0) throw new Error(`${who}: a measured instrument has tones`);
  const count = Math.max(...set.tones.map((t) => t.level.length));
  const size = FIELDS * count + 3 * BANDS + SCALARS;
  const byVel = new Map<number, { pitch: number; data: Float64Array }[]>();
  for (const tone of set.tones) {
    const data = new Float64Array(size);
    for (let k = 0; k < count; k++) {
      const at = FIELDS * k;
      const has = k < tone.level.length;
      data[at + LEVEL] = has ? tone.level[k]! : NONE;
      data[at + RISE] = (tone.rise?.[k] ?? tone.rise?.at(-1) ?? 2) / 1000;
      const fast = tone.fast?.[k] ?? tone.fast?.at(-1) ?? 1;
      data[at + FAST] = fast;
      // A partial with one stage is two stages of one time, so a note between it and a partial with two is between them.
      data[at + SLOW] = tone.slow?.[k] || fast;
      data[at + KNEE] = tone.knee?.[k] ?? 0;
      data[at + OVER] = tone.over?.[k] ?? 0;
    }
    for (const [partial, hz, depth] of tone.beats ?? []) {
      if (partial < 1 || partial > count) continue;
      data[FIELDS * (partial - 1) + BEAT_HZ] = hz;
      data[FIELDS * (partial - 1) + BEAT_DEPTH] = depth;
    }
    const bands = FIELDS * count;
    for (let b = 0; b < BANDS; b++) {
      data[bands + b] = tone.noise?.[b] ?? NONE;
      data[bands + BANDS + b] = tone.burst?.[b] ?? NONE;
      data[bands + 2 * BANDS + b] = tone.burstDecay?.[b] ?? 0.05;
    }
    const s = bands + 3 * BANDS;
    data[s + STRETCH] = tone.stretch ?? 0;
    data[s + SETTLE] = tone.settle ?? 0.12;
    data[s + RELEASE_LOW] = tone.release?.[0] ?? 0.15;
    data[s + RELEASE_HIGH] = tone.release?.[1] ?? 0.08;
    data[s + VIBRATO_HZ] = tone.vibrato?.[0] ?? 5.5;
    data[s + VIBRATO_CENTS] = tone.vibrato?.[1] ?? 0;
    data[s + VIBRATO_DELAY] = tone.vibrato?.[2] ?? 0.2;
    data[s + JITTER] = tone.jitter ?? 0;
    data[s + SHIMMER] = tone.shimmer ?? 0;
    data[s + GLIDE_CENTS] = tone.glide?.[0] ?? 0;
    data[s + GLIDE_SECONDS] = tone.glide?.[1] ?? 0.03;
    const layer = byVel.get(tone.vel) ?? [];
    layer.push({ pitch: tone.pitch, data });
    byVel.set(tone.vel, layer);
  }
  const layers = [...byVel.entries()].sort((a, b) => a[0] - b[0]).map(([vel, tones]) => ({ vel, tones: tones.sort((a, b) => a.pitch - b.pitch) }));
  const body = set.body ? { hz: set.body.hz, gain: Float64Array.from(set.body.db, (db) => 10 ** (db / 20)) } : null;
  return { held: set.held, count, layers, body, damped: set.damped !== false, damper: number(set.damper, 0.15), undampedFrom: number(set.undampedFrom, 128) };
}

/** A layer's tone at a pitch: the two measured tones around it, interpolated. */
function atPitch(layer: Prepared["layers"][number], pitch: number, out: Float64Array): void {
  const tones = layer.tones;
  let hi = 0;
  while (hi < tones.length && tones[hi]!.pitch < pitch) hi++;
  const a = tones[Math.max(0, hi - 1)]!, b = tones[Math.min(tones.length - 1, hi)]!;
  const w = a === b || b.pitch === a.pitch ? 0 : Math.min(1, Math.max(0, (pitch - a.pitch) / (b.pitch - a.pitch)));
  for (let i = 0; i < out.length; i++) out[i] = a.data[i]! + (b.data[i]! - a.data[i]!) * w;
}

// Band-limited noise, made once per sample rate: each band is white noise an octave wide, at an RMS of 1. A voice reads each band from a place of its own.
const TABLE = 1 << 17;
const tables = new Map<number, Float32Array[]>();
function noiseTables(sampleRate: number): Float32Array[] {
  let made = tables.get(sampleRate);
  if (made) return made;
  made = MEASURED_NOISE_HZ.map((hz, b) => {
    const random = prng(0x6e6f6973 + b);
    const centre = Math.min(hz, sampleRate * 0.4);
    // An octave wide, falling 24 dB an octave on each side: a fourth-order high-pass and low-pass (Butterworth).
    const low = Math.min(centre * Math.SQRT2, sampleRate * 0.45), high = centre / Math.SQRT2;
    const sections = [0.5412, 1.3066].flatMap((q) => [new Biquad(biquadCoefficients("lowpass", sampleRate, low, q)), new Biquad(biquadCoefficients("highpass", sampleRate, high, q))]);
    const through = (v: number) => {
      for (const section of sections) v = section.tick(v);
      return v;
    };
    const out = new Float32Array(TABLE);
    // The table is read as a loop: the filters run once round before the samples are kept, so its end meets its start.
    const white = new Float32Array(TABLE);
    for (let i = 0; i < TABLE; i++) white[i] = random() * 2 - 1;
    for (let i = 0; i < TABLE; i++) through(white[i]!);
    let sum = 0;
    for (let i = 0; i < TABLE; i++) {
      out[i] = through(white[i]!);
      sum += out[i]! * out[i]!;
    }
    const scale = 1 / Math.sqrt(sum / TABLE);
    for (let i = 0; i < TABLE; i++) out[i] = out[i]! * scale;
    return out;
  });
  tables.set(sampleRate, made);
  return made;
}

interface Shared {
  spec: MeasuredSpec;
  ctx: KernelContext;
  main: Prepared;
  ways: Map<string, Prepared>;
  scratch: Float64Array;
  noise: Float32Array[];
}

class MeasuredVoice implements Voice {
  private readonly set: Prepared;
  private readonly count: number;
  private readonly base: Float64Array;
  /** Each partial's top amplitude: at the note's strength, and (with a timbre curve) at the softest and hardest layers. */
  private readonly top: Float64Array;
  private readonly soft: Float64Array | null = null;
  private readonly hard: Float64Array | null = null;
  private readonly rise: Float64Array;
  private readonly rate1: Float64Array;
  private readonly rate2: Float64Array;
  private readonly e1: Float64Array;
  private readonly e2: Float64Array;
  private readonly over: Float64Array;
  private readonly beatStep: Float64Array;
  private readonly beatDepth: Float64Array;
  private readonly releaseRate: Float64Array;
  private readonly rel: Float64Array;
  private readonly wobble: Float64Array;
  private readonly wobbleTo: Float64Array;
  private readonly phase: Float64Array;
  private readonly last: Float64Array;
  private readonly s1: Float64Array;
  private readonly s2: Float64Array;
  /** Each partial's radians a sample at its own pitch, their sine and cosine, and the sine and cosine of the step
   *  its oscillator last ran at (0, 0: the oscillator is to be set from its phase). */
  private readonly step: Float64Array;
  private readonly stepSin: Float64Array;
  private readonly stepCos: Float64Array;
  private readonly ranSin: Float64Array;
  private readonly ranCos: Float64Array;
  /** Each partial's place on the body's curve at its own pitch, in twelfths of an octave. */
  private readonly place: Float64Array;
  /** What one whole control step multiplies each stage of a partial's decay and its release by. */
  private readonly fall1: Float64Array;
  private readonly fall2: Float64Array;
  private readonly fallRelease: Float64Array;
  private readonly bandHeld = new Float64Array(BANDS);
  private readonly bandBurst = new Float64Array(BANDS);
  private readonly bandAt = new Int32Array(BANDS);
  private readonly bandLast = new Float64Array(BANDS).fill(-1);
  private readonly noisy: boolean;
  private readonly random: () => number;
  private readonly pan: [number, number];
  private readonly settle: number;
  private readonly burstRate = new Float64Array(BANDS);
  private readonly vibrato: { hz: number; cents: number; delay: number };
  private readonly jitter: number;
  private readonly shimmer: number;
  private readonly glide: { cents: number; seconds: number };
  private readonly level: number;
  private readonly tremolo: boolean;
  private note: NoteEvent;
  private age = 0;
  private hold: number;
  private released = false;
  private letGo = false;
  private joinCents = 0;
  private joinLeft = 0;
  private drift = 0;
  private driftTo = 0;
  private vibratoPhase = 0;
  private fade = -1;
  private lastLevel = -1;
  private burstLeft = 1;
  private ended = false;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx } = shared;
    const fs = ctx.sampleRate;
    const random = (this.random = noteRandom(ctx));
    this.note = note;
    const way = note.articulation ? shared.ways.get(note.articulation) : undefined;
    const set = (this.set = way ?? shared.main);
    const s = strength(note);
    const size = FIELDS * set.count + 3 * BANDS + SCALARS;
    const layers = set.layers;
    // The two layers around the note's strength.
    let hi = 0;
    while (hi < layers.length && layers[hi]!.vel < s) hi++;
    const lo = layers[Math.max(0, hi - 1)]!, up = layers[Math.min(layers.length - 1, hi)]!;
    const mix = lo === up ? 0 : (s - lo.vel) / (up.vel - lo.vel);
    const a = new Float64Array(size), b = new Float64Array(size);
    atPitch(lo, note.pitch, a);
    if (up !== lo) {
      atPitch(up, note.pitch, b);
      for (let i = 0; i < size; i++) a[i] = a[i]! + (b[i]! - a[i]!) * mix;
    }
    const scalars = FIELDS * set.count + 3 * BANDS;
    const hz = pitchToHz(note.pitch, ctx.tuningHz);
    const B = a[scalars + STRETCH]!;
    const nyquist = fs * 0.47;
    let n = 0;
    for (let k = 0; k < set.count; k++) {
      const f = hz * (k + 1) * Math.sqrt(1 + B * ((k + 1) ** 2 - 1));
      if (f < nyquist && a[FIELDS * k + LEVEL]! > -110) n = k + 1;
    }
    this.count = n;
    const make = () => new Float64Array(n);
    this.base = make();
    this.top = make();
    this.rise = make();
    this.rate1 = make();
    this.rate2 = make();
    this.e1 = make().fill(1);
    this.e2 = make();
    this.over = make();
    this.beatStep = make();
    this.beatDepth = make();
    this.releaseRate = make();
    this.rel = make().fill(1);
    this.wobble = make().fill(1);
    this.wobbleTo = make().fill(1);
    this.phase = make();
    this.last = make();
    this.s1 = make();
    this.s2 = make();
    this.step = make();
    this.stepSin = make();
    this.stepCos = make();
    this.ranSin = make();
    this.ranCos = make();
    this.place = make();
    this.fall1 = make().fill(1);
    this.fall2 = make().fill(1);
    this.fallRelease = make().fill(1);
    const bright = number(spec.brightness, 0) + (note.articulation === "muted" ? -3 : 0);
    const attack = Math.max(0.05, number(spec.attack, 1));
    const decay = Math.max(0.05, number(spec.decay, 1));
    const release = Math.max(0.05, number(spec.release, 1));
    const relLow = a[scalars + RELEASE_LOW]!, relHigh = a[scalars + RELEASE_HIGH]!;
    const damped = set.damped && note.pitch < set.undampedFrom;
    for (let k = 0; k < n; k++) {
      const at = FIELDS * k;
      const ratio = (k + 1) * Math.sqrt(1 + B * ((k + 1) ** 2 - 1));
      const f = (this.base[k] = hz * ratio);
      const tilt = 10 ** ((bright * Math.log2(k + 1)) / 20);
      const vary = 1 + 0.06 * (random() * 2 - 1);
      this.top[k] = Math.SQRT2 * 10 ** (a[at + LEVEL]! / 20) * tilt * vary;
      this.rise[k] = Math.max(0.0005, a[at + RISE]! * attack);
      if (set.held) {
        this.over[k] = 10 ** (a[at + OVER]! / 20);
        // 60 dB in T seconds: e^(−6.908·t/T).
        const position = Math.min(1, Math.max(0, Math.log(f / 100) / Math.log(50)));
        this.releaseRate[k] = 6.908 / (Math.max(0.01, relLow * (relHigh / relLow) ** position) * release);
      } else {
        const fast = Math.max(0.01, a[at + FAST]! * decay), slow = a[at + SLOW]! * decay;
        this.rate1[k] = 6.908 / fast;
        if (slow > fast) {
          // The two stages add up to the top at the start.
          const second = 10 ** (-Math.abs(a[at + KNEE]!) / 20);
          this.rate2[k] = 6.908 / slow;
          this.e1[k] = 1 / (1 + second);
          this.e2[k] = second / (1 + second);
        }
        this.beatStep[k] = (2 * Math.PI * a[at + BEAT_HZ]! * CONTROL) / fs;
        this.beatDepth[k] = Math.min(0.9, Math.max(0, a[at + BEAT_DEPTH]!));
        // A damper stops the low strings more slowly than the high ones.
        this.releaseRate[k] = damped ? 6.908 / (set.damper * release * Math.min(2.5, Math.max(0.5, (250 / hz) ** 0.3))) : 0;
      }
    }
    this.pitched();
    for (let k = 0; k < n; k++) {
      this.fall1[k] = Math.exp((-this.rate1[k]! * CONTROL) / fs);
      this.fall2[k] = Math.exp((-this.rate2[k]! * CONTROL) / fs);
      this.fallRelease[k] = Math.exp((-this.releaseRate[k]! * CONTROL) / fs);
    }
    if (note.timbreCurve && layers.length > 1) {
      // The curve takes the strength's place in the tone's colour: the softest and the hardest layers are kept.
      const softest = new Float64Array(size), hardest = new Float64Array(size);
      atPitch(layers[0]!, note.pitch, softest);
      atPitch(layers.at(-1)!, note.pitch, hardest);
      this.soft = make();
      this.hard = make();
      for (let k = 0; k < n; k++) {
        const tilt = 10 ** ((bright * Math.log2(k + 1)) / 20);
        this.soft[k] = Math.SQRT2 * 10 ** (softest[FIELDS * k + LEVEL]! / 20) * tilt;
        this.hard[k] = Math.SQRT2 * 10 ** (hardest[FIELDS * k + LEVEL]! / 20) * tilt;
      }
    }
    const noise = Math.max(0, number(spec.noise, 1));
    let noisy = false;
    for (let band = 0; band < BANDS; band++) {
      const held = a[FIELDS * set.count + band]!, burst = a[FIELDS * set.count + BANDS + band]!;
      this.bandHeld[band] = set.held && held > -100 ? 10 ** (held / 20) * noise : 0;
      this.bandBurst[band] = burst > -100 && note.articulation !== "legato" ? 10 ** (burst / 20) * noise : 0;
      this.burstRate[band] = 6.908 / Math.max(0.003, a[FIELDS * set.count + 2 * BANDS + band]!);
      this.bandAt[band] = Math.floor(random() * TABLE);
      if (this.bandHeld[band]! > 0 || this.bandBurst[band]! > 0) noisy = true;
    }
    this.noisy = noisy;
    this.settle = Math.max(0.005, a[scalars + SETTLE]! * attack);
    this.vibrato = { hz: a[scalars + VIBRATO_HZ]! * (1 + 0.04 * (random() * 2 - 1)), cents: a[scalars + VIBRATO_CENTS]! * Math.max(0, number(spec.vibrato, 1)), delay: a[scalars + VIBRATO_DELAY]! };
    this.jitter = a[scalars + JITTER]!;
    this.shimmer = set.held ? a[scalars + SHIMMER]! : 0;
    this.glide = { cents: note.articulation === "legato" ? 0 : a[scalars + GLIDE_CENTS]!, seconds: Math.max(0.005, a[scalars + GLIDE_SECONDS]!) };
    this.tremolo = note.articulation === "tremolo" && set.held;
    this.level = REFERENCE * dbToGain(number(spec.gainDb, 0)) * s ** number(spec.velocityCurve, 1.6) * (note.articulation === "muted" ? 0.7 : 1);
    this.hold = Math.max(1, Math.round(note.dur * fs));
    this.pan = panGains(number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
  }

  /** What follows from each partial's own frequency: its step, and its place on the body's curve. */
  private pitched(): void {
    const fs = this.shared.ctx.sampleRate;
    const body = this.set.body;
    for (let k = 0; k < this.count; k++) {
      const w = (2 * Math.PI * this.base[k]!) / fs;
      this.step[k] = w;
      this.stepSin[k] = Math.sin(w);
      this.stepCos[k] = Math.cos(w);
      this.ranSin[k] = 0;
      this.ranCos[k] = 0;
      this.place[k] = body ? 12 * Math.log2(this.base[k]! / body.hz) : 0;
    }
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (!this.set.held || this.fade >= 0 || this.released || this.age > this.hold) return false;
    const { spec, ctx } = this.shared;
    const hz = pitchToHz(note.pitch, ctx.tuningHz), before = pitchToHz(this.note.pitch, ctx.tuningHz);
    for (let k = 0; k < this.count; k++) this.base[k] = (this.base[k]! * hz) / before;
    this.pitched();
    this.joinCents = 1200 * Math.log2(before / hz);
    this.joinLeft = Math.max(1, Math.round(number(spec.glide, 0.04) * ctx.sampleRate));
    this.note = { ...note, pitchCurve: undefined, ampCurve: undefined, timbreCurve: this.note.timbreCurve ? note.timbreCurve : undefined };
    this.hold = this.age + Math.max(1, Math.round(note.dur * ctx.sampleRate));
    return true;
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, frame: number, control: ControlReader): boolean {
    const { spec, ctx, scratch, noise } = this.shared;
    const fs = ctx.sampleRate;
    const set = this.set;
    const note = this.note;
    const n0 = this.count;
    const glideTotal = Math.max(1, Math.round(number(spec.glide, 0.04) * fs));
    const mask = TABLE - 1;
    // A voice that wrote its last samples in the call before this one ends here, having written nothing: so the
    // block that holds its last samples is a block in which its instrument still sounded.
    if (this.ended) return false;
    let done = 0;
    while (done < count) {
      // Blocks are counted from the note's start, so a voice renders the same samples wherever a block of the render falls.
      const n = Math.min(CONTROL - (this.age % CONTROL), count - done);
      const first = this.age % CONTROL === 0;
      const share = n / CONTROL;
      const t0 = this.age / fs, t1 = (this.age + n) / fs;
      // The let-go: at the note's end, or when the pedal that holds a damper off comes up.
      if (!this.released && this.age >= this.hold && (set.held || control("sustain", frame + done, 0) < 0.5)) {
        this.released = true;
        this.letGo = true;
      }
      // The pitch's motion.
      let cents = note.pitchCurve ? curveAt(note.pitchCurve, (t0 + t1) / 2, 0) : 0;
      if (this.joinLeft > 0) {
        cents += (this.joinCents * (this.joinLeft - n / 2)) / glideTotal;
        this.joinLeft = Math.max(0, this.joinLeft - n);
      }
      if (this.glide.cents !== 0 && t0 < this.glide.seconds * 4) cents += this.glide.cents * Math.exp((-3 * t0) / this.glide.seconds);
      if (set.held && this.vibrato.cents > 0 && t1 > this.vibrato.delay) {
        const grown = Math.min(1, (t1 - this.vibrato.delay) / 0.25);
        this.vibratoPhase += (2 * Math.PI * this.vibrato.hz * n) / fs;
        cents += this.vibrato.cents * grown * Math.sin(this.vibratoPhase);
      }
      if (this.jitter > 0) {
        if (first && (this.age / CONTROL) % 16 === 0) this.driftTo = this.jitter * 1.7 * (this.random() * 2 - 1);
        this.drift += (this.driftTo - this.drift) * 0.08 * share;
        cents += this.drift;
      }
      // A bend of the pitch turns every partial's step by a small angle: its sine and cosine are a short series.
      const bend = cents === 0 ? 0 : 2 ** (cents / 1200) - 1;
      const settle = set.held ? Math.exp(-t1 / this.settle) : 0;
      const bright = this.soft && note.timbreCurve ? Math.min(1, Math.max(0, curveAt(note.timbreCurve, t1, 1))) : -1;
      const tremolo = this.tremolo ? 0.3 + 0.7 * Math.abs(Math.sin(Math.PI * 12.5 * t1)) ** 0.6 : 1;
      const shimmerStep = this.shimmer > 0 && first && (this.age / CONTROL) % 12 === 0;
      const whole = n === CONTROL;
      // The oscillators are set from their exact phases every 64 control steps, so no error grows.
      const exact = first && this.age % (CONTROL * 64) === 0;
      for (let i = 0; i < n; i++) scratch[i] = 0;
      let loudest = 0;
      const body = set.body;
      for (let k = 0; k < n0; k++) {
        const turn = this.step[k]! * bend;
        let stepCos = this.stepCos[k]!, stepSin = this.stepSin[k]!;
        if (turn !== 0) {
          const t2 = turn * turn;
          const c = 1 - t2 / 2 + (t2 * t2) / 24, d = turn * (1 - t2 / 6);
          const cos = stepCos * c - stepSin * d;
          stepSin = stepSin * c + stepCos * d;
          stepCos = cos;
        }
        const w = this.step[k]! + turn;
        const phase = this.phase[k]!;
        this.phase[k] = (phase + w * n) % (2 * Math.PI);
        // The envelope.
        let a1 = bright >= 0 ? this.soft![k]! + (this.hard![k]! - this.soft![k]!) * bright : this.top[k]!;
        // A partial comes in at once and nears its top ever more slowly: nine tenths after its rise time.
        if (t1 < 4 * this.rise[k]!) a1 *= 1 - Math.exp((-2.3 * t1) / this.rise[k]!);
        if (set.held) {
          a1 *= 1 + (this.over[k]! - 1) * settle;
          if (this.shimmer > 0) {
            if (shimmerStep) this.wobbleTo[k] = 10 ** ((this.shimmer * 1.7 * (this.random() * 2 - 1)) / 20);
            this.wobble[k] = this.wobble[k]! + (this.wobbleTo[k]! - this.wobble[k]!) * 0.1 * share;
            a1 *= this.wobble[k]!;
          }
          if (body) {
            const at = this.place[k]! + cents / 100;
            if (at > 0) {
              const i = Math.min(body.gain.length - 2, Math.floor(at));
              const frac = Math.min(1, at - i);
              a1 *= body.gain[i]! + (body.gain[i + 1]! - body.gain[i]!) * frac;
            } else a1 *= body.gain[0]!;
          }
        } else {
          this.e1[k] = this.e1[k]! * (whole ? this.fall1[k]! : Math.exp(-this.rate1[k]! * (n / fs)));
          if (this.e2[k]! > 0) this.e2[k] = this.e2[k]! * (whole ? this.fall2[k]! : Math.exp(-this.rate2[k]! * (n / fs)));
          a1 *= this.e1[k]! + this.e2[k]!;
          if (this.beatDepth[k]! > 0) a1 *= 1 - this.beatDepth[k]! * (0.5 - 0.5 * Math.cos(this.beatStep[k]! * ((this.age + n) / CONTROL)));
        }
        if (this.letGo && this.releaseRate[k]! > 0) {
          this.rel[k] = this.rel[k]! * (whole ? this.fallRelease[k]! : Math.exp(-this.releaseRate[k]! * (n / fs)));
          a1 *= this.rel[k]!;
        }
        a1 *= tremolo;
        const a0 = this.last[k]!;
        this.last[k] = a1;
        if (a1 > loudest) loudest = a1;
        if (a0 < 1e-7 && a1 < 1e-7) {
          this.ranSin[k] = 0;
          this.ranCos[k] = 0;
          continue;
        }
        // The oscillator: s[i] = 2·cos(w)·s[i−1] − s[i−2]. Its last two samples are kept. When its step changes,
        // the two samples it would have had at the new step are worked out from them (the sine and the cosine of
        // its phase now), with no sine taken.
        let s1: number, s2: number;
        const ranSin = this.ranSin[k]!, ranCos = this.ranCos[k]!;
        if (exact || (ranSin === 0 && ranCos === 0)) {
          s1 = Math.sin(phase - w);
          s2 = Math.sin(phase - 2 * w);
        } else if (ranCos === stepCos && ranSin === stepSin) {
          s1 = this.s1[k]!;
          s2 = this.s2[k]!;
        } else {
          const before1 = this.s1[k]!, before2 = this.s2[k]!;
          const sin = 2 * ranCos * before1 - before2;
          const cos = ((sin - before2) / (2 * ranSin)) * ranCos - before1 * ranSin;
          s1 = sin * stepCos - cos * stepSin;
          s2 = sin * (2 * stepCos * stepCos - 1) - cos * (2 * stepSin * stepCos);
        }
        const c = 2 * stepCos;
        let a = a0;
        const step = (a1 - a0) / n;
        for (let i = 0; i < n; i++) {
          const s = c * s1 - s2;
          s2 = s1;
          s1 = s;
          scratch[i] = scratch[i]! + a * s;
          a += step;
        }
        this.ranSin[k] = stepSin;
        this.ranCos[k] = stepCos;
        this.s1[k] = s1;
        this.s2[k] = s2;
      }
      // The noise: the attack's burst dying, and the held noise while the note is held.
      let noiseLoud = 0;
      if (this.noisy) {
        const rise = t1 < 0.004 ? t1 / 0.004 : 1;
        const heldGain = set.held ? (this.letGo ? this.rel[0] ?? 0 : Math.min(1, t1 / Math.max(0.004, this.rise[0] ?? 0.004))) * tremolo : 0;
        // A damper stops what still rings of a struck tone's burst too (the other strings, the board), three times as slowly as the string.
        if (!set.held && this.letGo && this.releaseRate[0]! > 0) this.burstLeft *= Math.exp((-this.releaseRate[0]! / 3) * (n / fs));
        for (let band = 0; band < BANDS; band++) {
          const g1 = (this.bandBurst[band]! > 0 ? this.bandBurst[band]! * Math.exp(-this.burstRate[band]! * t1) * rise * this.burstLeft : 0) + this.bandHeld[band]! * heldGain;
          const g0 = this.bandLast[band]! < 0 ? 0 : this.bandLast[band]!;
          this.bandLast[band] = g1;
          if (g1 > noiseLoud) noiseLoud = g1;
          if (g0 < 1e-7 && g1 < 1e-7) continue;
          const table = noise[band]!;
          const at = this.bandAt[band]! + this.age;
          let g = g0;
          const step = (g1 - g0) / n;
          for (let i = 0; i < n; i++) {
            scratch[i] = scratch[i]! + g * table[(at + i) & mask]!;
            g += step;
          }
        }
      }
      let level = this.level * (note.ampCurve ? curveAt(note.ampCurve, t1, 1) : 1);
      if (this.fade >= 0) {
        // Another note took this voice: 5 ms down to nothing.
        const total = Math.round(0.005 * fs);
        this.fade = Math.max(0, this.fade - n);
        level *= this.fade / total;
      }
      let g = this.lastLevel < 0 ? this.level * (note.ampCurve ? curveAt(note.ampCurve, t0, 1) : 1) : this.lastLevel;
      const gStep = (level - g) / n;
      this.lastLevel = level;
      const pl = this.pan[0] * Math.SQRT2, pr = this.pan[1] * Math.SQRT2;
      for (let i = 0; i < n; i++) {
        const v = scratch[i]! * g;
        g += gStep;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      if (this.fade === 0) {
        this.age += n;
        this.ended = true;
        return true;
      }
      this.age += n;
      done += n;
      // The voice ends when nothing of it is left: after the let-go, or when a struck tone has died.
      if (t1 > 0.05 && loudest < 2e-5 && noiseLoud < 2e-5) {
        this.ended = true;
        return true;
      }
    }
    return true;
  }
}

// A table is prepared once, whatever number of instruments play it.
const preparedTables = new Map<string, { main: Prepared; ways: Map<string, Prepared> }>();

function tonesOf(spec: MeasuredSpec): { main: Prepared; ways: Map<string, Prepared> } {
  const waysOf = (sets: Readonly<Record<string, MeasuredSet>> | undefined, who: string) => new Map(Object.entries(sets ?? {}).map(([name, set]) => [name, prepare(set, `${who}'s ${name}`)] as const));
  if (spec.table === undefined) {
    if (spec.held === undefined || !spec.tones) throw new Error(`a measured instrument names a table (${MEASURED_TABLE_NAMES.join(", ")}) or holds its own held and tones`);
    return { main: prepare(spec as MeasuredSet, "a measured instrument"), ways: waysOf(spec.articulations, "a measured instrument") };
  }
  const known = preparedTables.get(spec.table);
  if (known) return known;
  const table: MeasuredTable | undefined = measuredTable(spec.table);
  if (!table) throw new Error(`a measured instrument's table "${spec.table}" is not one of the kernel's (${MEASURED_TABLE_NAMES.join(", ")})`);
  const made = { main: prepare(table, `the table ${spec.table}`), ways: waysOf(table.articulations, `the table ${spec.table}`) };
  preparedTables.set(spec.table, made);
  return made;
}

/** Where a strength lies between an instrument's softest and hardest measured tones, 0..1: what a note's
 *  `timbreCurve` says in the strength's place. None for an instrument measured at one strength. */
export function measuredColour(spec: MeasuredSpec, vel: number): number | null {
  const layers = tonesOf(spec).main.layers;
  if (layers.length < 2) return null;
  const soft = layers[0]!.vel, hard = layers.at(-1)!.vel;
  return hard > soft ? Math.max(0, Math.min(1, (Math.min(1, Math.max(0, vel)) - soft) / (hard - soft))) : null;
}

registerInstrument("measured", (raw, ctx) => {
  const spec = raw as MeasuredSpec;
  const shared: Shared = { spec, ctx, ...tonesOf(spec), scratch: new Float64Array(CONTROL), noise: noiseTables(ctx.sampleRate) };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new MeasuredVoice(shared, note),
  });
});
