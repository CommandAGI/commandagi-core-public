// `granular`: a sound made of many short grains read from a source: a recording in the render's media, or a note of
// another instrument rendered once when the instrument is made. Each grain starts near a position in the source,
// lasts `size` seconds under a window, sounds at the note's pitch (the source's `root` is its own pitch) with a
// seeded spread of pitch and of place, and the grains start `density` times a second at seeded times, so they never
// line up into a buzz. The position scans through the source while the note is held, or stays (`freeze`): a pad or
// a texture from any sound. The same performance gives the same grains.
import type { InstrumentSpec, NoteEvent, Pcm } from "../performance";
import { curveAt, dbToGain } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { makeInstrument, prng, registerInstrument } from "../registry";
import { Envelope } from "../dsp/oscillator";
import { readSinc } from "../dsp/resample";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";
import { resolveInstrument, type WrittenInstrument } from "./presets";

export type GrainShape = "hann" | "triangle" | "tukey" | "decay" | "rise";

export interface GranularInstrumentSpec extends InstrumentSpec {
  kind: "granular";
  /** A recording: a key of the render's media. */
  src?: string;
  /** Or an instrument (a kind with its fields, or a preset) whose note is the source: played at `pitch` (default 60)
   *  and strength `vel` (default 0.8), held `seconds` (default 2) and rendered with its ring. */
  source?: WrittenInstrument & { pitch?: number; vel?: number; seconds?: number };
  /** The pitch the source sounds. Default: the source instrument's `pitch`, or 60. */
  root?: number;
  /** 0..1, where in the source the grains start when the note starts. Default 0.3. */
  position?: number;
  /** Seconds of source the position moves for each second the note is held (0: it stays; negative: backward).
   *  At the ends it turns back. Default 0.2. */
  scan?: number;
  /** True: the position stays where the note started, whatever `scan` says. Default false. */
  freeze?: boolean;
  /** Seconds a grain lasts. Default 0.09. */
  size?: number;
  /** Grains a second. Default 40. */
  density?: number;
  /** Seconds around the position a grain may start (seeded). Default 0.03. */
  jitter?: number;
  /** Cents of seeded spread of each grain's pitch. Default 8. */
  pitchSpread?: number;
  /** 0..1, how far the grains spread across the stereo width. Default 0.6. */
  panSpread?: number;
  /** A grain's window. Default "hann". */
  shape?: GrainShape;
  /** 0..1, the share of grains read backward. Default 0. */
  reverse?: number;
  /** The level's envelope, in seconds and 0..1. Defaults 0.3, 0.5, 0.9, 1. */
  attack?: number;
  decay?: number;
  sustain?: number;
  release?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.3. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

/** A grain's window at `x` in [0, 1]. */
function windowAt(shape: GrainShape, x: number): number {
  switch (shape) {
    case "triangle":
      return 1 - Math.abs(2 * x - 1);
    case "tukey":
      return x < 0.25 ? 0.5 - 0.5 * Math.cos(4 * Math.PI * x) : x > 0.75 ? 0.5 - 0.5 * Math.cos(4 * Math.PI * (1 - x)) : 1;
    case "decay":
      return Math.min(1, 50 * x) * Math.exp(-5 * x) * (1 - x);
    case "rise":
      return Math.min(1, 50 * (1 - x)) * Math.exp(-5 * (1 - x)) * x;
    default:
      return 0.5 - 0.5 * Math.cos(2 * Math.PI * x);
  }
}

/** A note of another instrument, rendered once, with its ring (at most 20 s). */
function renderedSource(source: NonNullable<GranularInstrumentSpec["source"]>, ctx: KernelContext, depth: number): Pcm {
  if (depth >= 4) throw new Error("a granular instrument's source is inside four other instruments: is a preset its own source?");
  const { pitch, vel, seconds, ...written } = source;
  const spec = resolveInstrument(written, "a granular instrument's source");
  const instrument = makeInstrument(spec, { ...ctx, random: prng(Math.floor(ctx.random() * 4294967296)), depth: depth + 1 });
  const fs = ctx.sampleRate;
  const held = Math.max(0.05, number(seconds, 2));
  instrument.noteOn({ t: 0, dur: held, pitch: number(pitch, 60), vel: number(vel, 0.8) }, 0);
  const block = 128;
  const left: number[] = [], right: number[] = [];
  const l = new Float32Array(block), r = new Float32Array(block);
  for (let frame = 0; frame < 20 * fs; frame += block) {
    l.fill(0);
    r.fill(0);
    instrument.process(l, r, frame, block, (_name, _at, fallback) => fallback);
    for (let i = 0; i < block; i++) {
      left.push(l[i]!);
      right.push(r[i]!);
    }
    if (frame >= held * fs && !instrument.active()) break;
  }
  return { sampleRate: fs, channels: [Float32Array.from(left), Float32Array.from(right)] };
}

const CONTROL = 32;

interface Grain {
  /** Source frames: where the grain reads now, and how far it moves a frame. */
  at: number;
  step: number;
  scale: number;
  /** Output frames done of `length`, and frames of the next block it waits before it starts. */
  done: number;
  wait: number;
  length: number;
  left: number;
  right: number;
}

interface Shared {
  spec: GranularInstrumentSpec;
  ctx: KernelContext;
  source: Pcm;
  root: number;
  shape: GrainShape;
  /** The window as a table: grains read it by their age. */
  window: Float32Array;
  /** The gain that brings the source's peak to 1. */
  lift: number;
}

const WINDOW = 1024;

class GranularVoice implements Voice {
  private readonly grains: Grain[] = [];
  private readonly level: Envelope;
  private readonly random: () => number;
  private readonly amplitude: number;
  private age = 0;
  private hold: number;
  private released = false;
  private fade = -1;
  private gain = 1;
  private next = 0;
  /** The position in source seconds, and the way it moves. */
  private position: number;
  private direction = 1;

  constructor(private readonly shared: Shared, private readonly note: NoteEvent) {
    const { spec, ctx, source } = shared;
    const fs = ctx.sampleRate;
    this.random = noteRandom(ctx);
    const seconds = source.channels[0]!.length / source.sampleRate;
    this.position = Math.min(1, Math.max(0, number(spec.position, 0.3))) * seconds;
    this.level = new Envelope(number(spec.attack, 0.3), number(spec.decay, 0.5), number(spec.sustain, 0.9), number(spec.release, 1), fs);
    this.hold = Math.max(1, Math.round(note.dur * fs));
    const overlap = Math.max(1, number(spec.density, 40) * number(spec.size, 0.09));
    // Grains at random phases add as power: the level holds whatever the density.
    this.amplitude = (0.7 * shared.lift * dbToGain(number(spec.gainDb, 0)) * strength(note) ** number(spec.velocityCurve, 1.3)) / Math.sqrt(overlap);
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  private start(wait: number): void {
    const { spec, ctx, source, root } = this.shared;
    const fs = ctx.sampleRate, random = this.random;
    const length = source.channels[0]!.length;
    const cents = (this.note.pitch - root) * 100 + number(spec.pitchSpread, 8) * (random() * 2 - 1);
    const rate = (source.sampleRate / fs) * 2 ** (cents / 1200);
    const size = Math.max(16, Math.round(Math.max(0.002, number(spec.size, 0.09)) * fs));
    const backward = random() < number(spec.reverse, 0);
    const around = this.position + number(spec.jitter, 0.03) * (random() * 2 - 1);
    // The grain's middle is at the position, and it stays inside the source.
    const span = size * rate;
    let at = around * source.sampleRate - span / 2;
    at = Math.min(Math.max(0, length - 1 - span), Math.max(0, at));
    const [left, right] = panGains(Math.min(1, Math.max(0, number(spec.panSpread, 0.6))) * (random() * 2 - 1));
    this.grains.push({ at: backward ? at + span : at, step: backward ? -rate : rate, scale: rate > 1 ? 1 / rate : 1, done: 0, wait, length: size, left, right });
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec, ctx, source, window } = this.shared;
    const fs = ctx.sampleRate;
    const random = this.random;
    const cl = source.channels[0]!, cr = source.channels[1] ?? cl;
    const stereo = cr !== cl;
    const seconds = cl.length / source.sampleRate;
    const density = Math.max(0.5, number(spec.density, 40));
    const scan = spec.freeze === true ? 0 : number(spec.scan, 0.2);
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      if (!this.released && this.age >= this.hold) {
        this.released = true;
        this.level.release();
      }
      const t = (this.age + n) / fs;
      const amp = this.amplitude * this.level.advance(n) * (this.note.ampCurve ? curveAt(this.note.ampCurve, t, 1) : 1);
      let g = amp * this.gain;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
        g = amp * this.gain;
      }
      for (let i = 0; i < n; i++) {
        if (this.age + i >= this.next && !(this.released && this.level.value < 1e-4)) {
          this.start(i);
          // Times between grains are seeded, from half to one and a half of the mean.
          this.next = this.age + i + Math.max(1, Math.round((fs / density) * (0.5 + random())));
        }
      }
      for (let k = 0; k < this.grains.length; ) {
        const grain = this.grains[k]!;
        const from = grain.wait;
        grain.wait = 0;
        const m = Math.min(n - from, grain.length - grain.done);
        for (let j = 0; j < m; j++) {
          const i = from + j;
          const w = window[Math.min(WINDOW, Math.floor(((grain.done + j) / grain.length) * WINDOW))]! * g;
          const a = readSinc(cl, grain.at, grain.scale, 8);
          const b = stereo ? readSinc(cr, grain.at, grain.scale, 8) : a;
          grain.at += grain.step;
          left[offset + done + i] = left[offset + done + i]! + a * w * grain.left;
          right[offset + done + i] = right[offset + done + i]! + b * w * grain.right;
        }
        grain.done += m;
        if (grain.done >= grain.length) this.grains.splice(k, 1);
        else k++;
      }
      // The position moves through the source and turns back at its ends.
      this.position += (this.direction * scan * n) / fs;
      if (this.position > seconds) {
        this.position = 2 * seconds - this.position;
        this.direction = -this.direction;
      } else if (this.position < 0) {
        this.position = -this.position;
        this.direction = -this.direction;
      }
      this.age += n;
      done += n;
      if (this.fade === 0) return false;
      if (this.released && this.level.value < 1e-4 && this.grains.length === 0) return false;
    }
    return true;
  }
}

registerInstrument("granular", (raw, ctx) => {
  const spec = raw as GranularInstrumentSpec;
  const depth = ctx.depth ?? 0;
  let source: Pcm;
  if (typeof spec.src === "string") {
    const pcm = ctx.media[spec.src];
    if (!pcm) throw new Error(`a granular instrument reads "${spec.src}", which the render's media does not have`);
    source = pcm;
  } else if (spec.source && typeof spec.source === "object") source = renderedSource(spec.source, ctx, depth);
  else throw new Error('a "granular" instrument needs a source: src (a recording) or source (an instrument)');
  // The source's own level says nothing about the texture: it is read as if its peak were 1.
  let peak = 0;
  for (const channel of source.channels) for (const v of channel) peak = Math.max(peak, Math.abs(v));
  const lift = peak > 1e-9 ? 1 / peak : 1;
  const shape = (["triangle", "tukey", "decay", "rise"] as const).find((s) => s === spec.shape) ?? "hann";
  const window = Float32Array.from({ length: WINDOW + 1 }, (_, i) => windowAt(shape, i / WINDOW));
  const root = number(spec.root, spec.src === undefined ? number(spec.source?.pitch, 60) : 60);
  const shared: Shared = { spec, ctx, source, root, shape, window, lift };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new GranularVoice(shared, note),
  });
});
