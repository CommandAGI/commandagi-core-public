// `fx`: designed sounds for transitions and tension, each shaped by the note's duration, so a riser given eight
// bars lasts eight bars and peaks on the downbeat after them. The note's pitch is the sound's centre: the tone a
// riser starts from, a sub's pitch, a braam's root.
//
//   riser         noise and a tone sweep up: the filter opens, the pitch rises `semitones`, the pulse gets faster
//   downlifter    the same, falling: it starts at its peak and dies away at the note's end
//   impact        a sub thump with a falling pitch, a mid transient and a noise tail that dies at the note's end
//   subDrop       a sine that dives `semitones` to the note's pitch, through a soft clip, gone at the note's end
//   whoosh        band-passed noise whose centre rises and falls as a source passes, with its Doppler pitch and pan
//   reverseSwell  a tone and noise under a reversed decay: from −60 dB to full, ending exactly at the note's end
//   braam         a wide low cluster (root, octave below, fifth) of detuned saws through brass formants and drive
//   drone         detuned saws and a sub under a slow filter, fading in and out over the note
//   tick, pulse   one short high click, one low thump: a tension bed is a pattern of them
//
// Everything random is seeded from the note, so the same performance is the same samples.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { Biquad, biquadCoefficients, type BiquadType } from "../biquad";
import { readTable, sine, wavetables } from "../dsp/oscillator";
import { SoftClip } from "../dsp/softclip";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";

export const FX_SOUNDS = ["riser", "downlifter", "impact", "subDrop", "whoosh", "reverseSwell", "braam", "drone", "tick", "pulse"] as const;
export type FxSound = (typeof FX_SOUNDS)[number];

export interface FxSpec extends InstrumentSpec {
  kind: "fx";
  /** Default "riser". */
  sound?: FxSound;
  /** How far the pitch travels: a riser's rise, a downlifter's fall, a sub drop's dive, a whoosh's Doppler shift from
   *  its approach to its retreat. Defaults 12, 12, 24, 7. */
  semitones?: number;
  /** The exponent of a riser's and a downlifter's shape over the note: 1 is a straight line, 2 holds back and then
   *  rushes. Default 2. */
  curve?: number;
  /** 0..1, the share of tone against noise. Defaults: riser 0.5, downlifter 0.4, whoosh 0.3, reverseSwell 0.7. */
  tone?: number;
  /** 0..1, how far the filters open. Default 0.7. */
  brightness?: number;
  /** dB into a soft clip. Defaults: braam 12, subDrop 9, impact 6, pulse 4, the others 2. */
  drive?: number;
  /** 0..1, the stereo width. Default 0.8. */
  width?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.3. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

const DEFAULT_SEMITONES: Partial<Record<FxSound, number>> = { riser: 12, downlifter: 12, subDrop: 24, whoosh: 7 };
const DEFAULT_TONE: Partial<Record<FxSound, number>> = { riser: 0.5, downlifter: 0.4, whoosh: 0.3, reverseSwell: 0.7 };
const DEFAULT_DRIVE: Partial<Record<FxSound, number>> = { braam: 12, subDrop: 9, impact: 6, pulse: 4 };
/** Seconds a sound sounds after its note's end. */
const TAIL: Partial<Record<FxSound, number>> = { braam: 0.4 };
/** The longest a sound lasts, whatever its note: a tick and a pulse are short. */
const LONGEST: Partial<Record<FxSound, number>> = { tick: 0.12, pulse: 0.45 };

const CONTROL = 32;

/** A saw read from the band-limited tables, with its phase. */
class Saw {
  phase: number;
  constructor(random: () => number, private readonly sampleRate: number) {
    this.phase = random();
  }
  next(hz: number, table: Float32Array): number {
    const v = readTable(table, this.phase);
    this.phase += hz / this.sampleRate;
    if (this.phase >= 1) this.phase -= 1;
    return v;
  }
}

class FxVoice implements Voice {
  private readonly sound: FxSound;
  private readonly hz: number;
  private readonly fs: number;
  private length: number;
  private readonly end: number;
  private age = 0;
  private fade = -1;
  private gain = 1;
  private readonly amplitude: number;
  private readonly random: () => number;
  private readonly clips: [SoftClip, SoftClip];
  private readonly saws: { saw: Saw; ratio: number; left: number; right: number; level: number; table: Float32Array }[] = [];
  private readonly filters: Biquad[] = [];
  private readonly sines: number[] = [0, 0];
  private pulsePhase = 0;
  private lfoPhase: number;

  constructor(private readonly shared: Shared, private readonly note: NoteEvent) {
    const { spec, ctx } = shared;
    this.fs = ctx.sampleRate;
    this.sound = FX_SOUNDS.find((s) => s === spec.sound) ?? "riser";
    this.random = noteRandom(ctx);
    this.hz = pitchToHz(note.pitch, ctx.tuningHz);
    const longest = LONGEST[this.sound];
    this.length = Math.max(16, Math.round(Math.min(note.dur, longest ?? Infinity) * this.fs));
    this.end = this.length + Math.round((TAIL[this.sound] ?? 0) * this.fs);
    this.amplitude = 0.5 * dbToGain(number(spec.gainDb, 0)) * strength(note) ** number(spec.velocityCurve, 1.3);
    const drive = dbToGain(number(spec.drive, DEFAULT_DRIVE[this.sound] ?? 2));
    this.clips = [new SoftClip(drive, true), new SoftClip(drive, true)];
    this.lfoPhase = this.random();
    const width = Math.min(1, Math.max(0, number(spec.width, 0.8)));
    const spread = (copies: number, cents: number, ratio: number, level: number) => {
      for (let i = 0; i < copies; i++) {
        const place = copies === 1 ? 0 : (i / (copies - 1)) * 2 - 1;
        const [left, right] = panGains(place * width);
        const own = ratio * 2 ** ((place * cents) / 1200);
        this.saws.push({ saw: new Saw(this.random, this.fs), ratio: own, left, right, level: level / Math.sqrt(copies), table: wavetables("saw", this.fs).at(this.hz * own) });
      }
    };
    const filters = (count: number) => {
      for (let i = 0; i < count; i++) this.filters.push(new Biquad(biquadCoefficients("lowpass", this.fs, 1000, 0.7)));
    };
    switch (this.sound) {
      case "riser":
      case "downlifter":
        spread(3, 24, 1, 1);
        filters(6); // the noise's two low-passes a side (24 dB an octave); the tone's low-pass a side
        break;
      case "reverseSwell":
        spread(3, 14, 1, 1);
        filters(4);
        break;
      case "impact":
        filters(4); // the transient's band, left and right; the tail's low-pass, left and right
        break;
      case "whoosh":
        filters(6); // two band-passes in a row a side; the Doppler tone's narrow band, a side
        break;
      case "braam":
        spread(7, 40, 1, 1);
        spread(5, 30, 0.5, 0.9);
        spread(3, 25, 1.5, 0.45);
        filters(8); // a low-pass and three formants, a side
        break;
      case "drone":
        spread(4, 16, 1, 1);
        filters(4); // a low-pass a side, and the breath's band a side
        break;
      case "tick":
        filters(2);
        break;
      case "pulse":
        filters(2);
        break;
      default:
        break;
    }
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.fs);
  }

  /** A key let go before the note's end ends the sound there, in 10 ms. */
  release(): void {
    if (this.age < this.length && this.fade < 0) this.fade = Math.round(0.01 * this.fs);
  }

  private set(index: number, type: BiquadType, hz: number, q: number): void {
    this.filters[index]!.set(biquadCoefficients(type, this.fs, Math.min(this.fs * 0.45, Math.max(20, hz)), q));
  }

  private noise(): number {
    return this.random() * 2 - 1;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec } = this.shared;
    const fs = this.fs, sound = this.sound, f = this.hz;
    const bright = Math.min(1, Math.max(0, number(spec.brightness, 0.7)));
    const semitones = number(spec.semitones, DEFAULT_SEMITONES[sound] ?? 12);
    const tone = Math.min(1, Math.max(0, number(spec.tone, DEFAULT_TONE[sound] ?? 0.5)));
    const curve = Math.max(0.2, number(spec.curve, 2));
    const saw = wavetables("saw", fs);
    const L = this.length;
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      if (this.age >= this.end) return false;
      // The shape over the note, at the block's middle: 0 at its start, 1 at its end.
      const u = Math.min(1, (this.age + n / 2) / L);
      const t = (this.age + n / 2) / fs;
      const ampCurve = this.note.ampCurve ? curveAt(this.note.ampCurve, t, 1) : 1;
      const block = this.amplitude * ampCurve * this.gain;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
      }
      const out = this.shared.left, outR = this.shared.right;
      for (let i = 0; i < n; i++) {
        out[i] = 0;
        outR[i] = 0;
      }
      switch (sound) {
        case "riser":
        case "downlifter": {
          const e = (sound === "riser" ? u : 1 - u) ** curve;
          const centre = 250 * 2 ** (5.5 * bright * e);
          for (let k = 0; k < 4; k++) this.set(k, "lowpass", centre * (k < 2 ? 1 : 1.03), 0.8);
          this.set(4, "lowpass", centre * 2, 0.9);
          this.set(5, "lowpass", centre * 2, 0.9);
          const pitch = f * 2 ** ((semitones * e) / 12);
          const table = saw.at(pitch * 1.02);
          // The pulse gets faster as the sound grows: 2 to 16 a second.
          const rate = 2 + 14 * e;
          for (let i = 0; i < n; i++) {
            const gate = 1 - 0.35 * (0.5 + 0.5 * sine(this.pulsePhase));
            this.pulsePhase += rate / fs;
            let tl = 0, tr = 0;
            for (const s of this.saws) {
              const v = s.saw.next(pitch * s.ratio, table) * s.level;
              tl += v * s.left;
              tr += v * s.right;
            }
            const noiseLevel = (1 - tone) * e * 1.5, toneLevel = tone * e ** 1.5 * 0.6;
            const nl = this.filters[1]!.tick(this.filters[0]!.tick(this.noise())), nr = this.filters[3]!.tick(this.filters[2]!.tick(this.noise()));
            out[i] = (nl * noiseLevel + this.filters[4]!.tick(tl) * toneLevel) * gate;
            outR[i] = (nr * noiseLevel + this.filters[5]!.tick(tr) * toneLevel) * gate;
          }
          break;
        }
        case "impact": {
          const age = this.age;
          const subFall = 10 ** (-3 / (0.7 * L));
          this.set(0, "bandpass", 1800 + 1500 * bright, 0.7);
          this.set(1, "bandpass", 1900 + 1500 * bright, 0.7);
          const tailCut = 300 + 4000 * bright * (1 - u) ** 3;
          this.set(2, "lowpass", tailCut, 0.7);
          this.set(3, "lowpass", tailCut * 1.05, 0.7);
          const tailFall = 10 ** (-3 / L);
          for (let i = 0; i < n; i++) {
            const a = age + i;
            const bend = 1 + Math.exp(-a / (0.035 * fs));
            this.sines[0]! += (2 * Math.PI * f * bend) / fs;
            const sub = Math.sin(this.sines[0]!) * subFall ** a * Math.min(1, a / (0.002 * fs));
            const hit = 3 * Math.exp(-a / (0.008 * fs));
            const tail = 0.35 * tailFall ** a * Math.min(1, a / (0.01 * fs));
            out[i] = sub + this.filters[0]!.tick(this.noise()) * hit * 1.2 + this.filters[2]!.tick(this.noise()) * tail;
            outR[i] = sub + this.filters[1]!.tick(this.noise()) * hit * 1.2 + this.filters[3]!.tick(this.noise()) * tail;
          }
          break;
        }
        case "subDrop": {
          const start = f * 2 ** (semitones / 12);
          for (let i = 0; i < n; i++) {
            const a = this.age + i, x = Math.min(1, a / (0.6 * L));
            const hz = start * (f / start) ** (1 - (1 - x) ** 2);
            this.sines[0]! += (2 * Math.PI * hz) / fs;
            const v = Math.sin(this.sines[0]!) * Math.min(1, a / (0.003 * fs)) * 10 ** ((-3 * a) / L);
            out[i] = v;
            outR[i] = v;
          }
          break;
        }
        case "whoosh": {
          // The source passes at its nearest at 55% of the note: its band rises and falls, it is loudest there, its
          // pitch falls through it, and it crosses from one side to the other.
          const x = Math.min(1, u / 0.55) * 0.5 + Math.max(0, (u - 0.55) / 0.45) * 0.5;
          const near = Math.sin(Math.PI * x);
          const centre = 300 * 2 ** (4 * (0.5 + 0.5 * bright) * near);
          const ratio = 2 ** (semitones / 12), beta = (ratio - 1) / (ratio + 1);
          const doppler = f / (1 - beta * Math.cos(Math.PI * x));
          this.set(0, "bandpass", centre, 1.2);
          this.set(1, "bandpass", centre, 1.2);
          this.set(2, "bandpass", centre * 1.04, 1.2);
          this.set(3, "bandpass", centre * 1.04, 1.2);
          this.set(4, "bandpass", doppler, 25);
          this.set(5, "bandpass", doppler, 25);
          const [pl, pr] = panGains(-Math.cos(Math.PI * x) * number(spec.width, 0.8));
          const level = near ** 2;
          for (let i = 0; i < n; i++) {
            const wl = 3 * this.filters[1]!.tick(this.filters[0]!.tick(this.noise()));
            const wr = 3 * this.filters[3]!.tick(this.filters[2]!.tick(this.noise()));
            const tl = this.filters[4]!.tick(this.noise()) * 4, tr = this.filters[5]!.tick(this.noise()) * 4;
            out[i] = ((1 - tone) * wl + tone * tl) * level * pl * 1.6;
            outR[i] = ((1 - tone) * wr + tone * tr) * level * pr * 1.6;
          }
          break;
        }
        case "reverseSwell": {
          const cut = f * 2 * 2 ** (5 * bright * u);
          this.set(0, "lowpass", cut, 0.8);
          this.set(1, "lowpass", cut, 0.8);
          this.set(2, "highpass", 2000 + 6000 * bright * u, 0.7);
          this.set(3, "highpass", 2100 + 6000 * bright * u, 0.7);
          const table = saw.at(f * 1.02);
          for (let i = 0; i < n; i++) {
            const a = this.age + i;
            // A decay played backward: −60 dB at the start, full at the end, and a millisecond's fade to the end.
            const env = a >= L ? 0 : 10 ** (3 * (a / L - 1)) * Math.min(1, (L - a) / (0.001 * fs));
            let tl = 0, tr = 0;
            for (const s of this.saws) {
              const v = s.saw.next(f * s.ratio, table) * s.level;
              tl += v * s.left;
              tr += v * s.right;
            }
            out[i] = (tone * this.filters[0]!.tick(tl) + (1 - tone) * 0.8 * this.filters[2]!.tick(this.noise())) * env;
            outR[i] = (tone * this.filters[1]!.tick(tr) + (1 - tone) * 0.8 * this.filters[3]!.tick(this.noise())) * env;
          }
          break;
        }
        case "braam": {
          const a = this.age;
          const open = 1 - Math.exp(-a / (0.08 * fs));
          const settle = 1 - 0.4 * (1 - Math.exp(-a / (0.6 * fs)));
          const cut = 150 * 2 ** (4.5 * bright * open * settle);
          const formants: [number, number][] = [[550, 3], [1200, 4], [2600, 5]];
          this.set(0, "lowpass", cut, 1);
          this.set(1, "lowpass", cut, 1);
          formants.forEach(([hz, q], k) => {
            this.set(2 + 2 * k, "bandpass", hz * (0.6 + 0.4 * open), q);
            this.set(3 + 2 * k, "bandpass", hz * (0.62 + 0.4 * open), q);
          });
          const env = Math.min(1, a / (0.04 * fs)) * (a < L ? 1 : Math.exp(-(a - L) / (0.08 * fs)));
          for (let i = 0; i < n; i++) {
            let tl = 0, tr = 0;
            for (const s of this.saws) {
              const v = s.saw.next(f * s.ratio, s.table) * s.level;
              tl += v * s.left;
              tr += v * s.right;
            }
            let vl = this.filters[0]!.tick(tl), vr = this.filters[1]!.tick(tr);
            for (let k = 0; k < 3; k++) {
              vl += (0.7 * open) * this.filters[2 + 2 * k]!.tick(tl);
              vr += (0.7 * open) * this.filters[3 + 2 * k]!.tick(tr);
            }
            out[i] = vl * env * 0.8;
            outR[i] = vr * env * 0.8;
          }
          break;
        }
        case "drone": {
          const env = Math.min(1, u / 0.25, (1 - u) / 0.25);
          const lfo = sine(this.lfoPhase + (0.07 * this.age) / fs);
          const cut = 400 * 2 ** (2 * bright + lfo);
          this.set(0, "lowpass", cut, 1.1);
          this.set(1, "lowpass", cut * 1.02, 1.1);
          this.set(2, "bandpass", f * 3, 4);
          this.set(3, "bandpass", f * 3.02, 4);
          const table = saw.at(f * 1.01);
          for (let i = 0; i < n; i++) {
            let tl = 0, tr = 0;
            for (const s of this.saws) {
              const v = s.saw.next(f * s.ratio, table) * s.level;
              tl += v * s.left;
              tr += v * s.right;
            }
            this.sines[0]! += (Math.PI * f) / fs;
            const sub = 0.5 * Math.sin(this.sines[0]!);
            out[i] = (this.filters[0]!.tick(tl) + sub + 0.3 * this.filters[2]!.tick(this.noise())) * env;
            outR[i] = (this.filters[1]!.tick(tr) + sub + 0.3 * this.filters[3]!.tick(this.noise())) * env;
          }
          break;
        }
        case "tick": {
          this.set(0, "bandpass", f, 30);
          this.set(1, "highpass", 6000, 0.7);
          for (let i = 0; i < n; i++) {
            const a = this.age + i;
            const strike = a < 0.001 * fs ? this.noise() : 0;
            const v = this.filters[0]!.tick(strike) * 6 * Math.exp(-a / (0.012 * fs)) + this.filters[1]!.tick(a < 0.002 * fs ? this.noise() : 0) * 0.5;
            const end = Math.min(1, (L - a) / (0.003 * fs));
            out[i] = v * Math.max(0, end);
            outR[i] = v * Math.max(0, end);
          }
          break;
        }
        case "pulse": {
          this.set(0, "lowpass", 300 + 1500 * bright, 0.7);
          for (let i = 0; i < n; i++) {
            const a = this.age + i;
            const bend = 1 + 0.5 * Math.exp(-a / (0.03 * fs));
            this.sines[0]! += (2 * Math.PI * f * bend) / fs;
            const decay = 10 ** ((-3 * a) / L);
            const v = (Math.sin(this.sines[0]!) * Math.min(1, a / (0.002 * fs)) + 0.4 * this.filters[0]!.tick(this.noise()) * Math.exp(-a / (0.02 * fs))) * decay;
            out[i] = v;
            outR[i] = v;
          }
          break;
        }
      }
      for (const filter of this.filters) filter.flush();
      const [clipL, clipR] = this.clips;
      for (let i = 0; i < n; i++) {
        const a = this.age + i;
        // Nothing sounds after the end: a riser stops on its downbeat. It falls to zero over its last 3 ms.
        const last = a >= this.end ? 0 : Math.min(1, (this.end - a) / (0.003 * fs));
        left[offset + done + i] = left[offset + done + i]! + clipL.run(out[i]! * 0.8) * block * last;
        right[offset + done + i] = right[offset + done + i]! + clipR.run(outR[i]! * 0.8) * block * last;
      }
      this.age += n;
      done += n;
      if (this.fade === 0) return false;
    }
    return this.age < this.end;
  }
}

interface Shared {
  spec: FxSpec;
  ctx: KernelContext;
  left: Float32Array;
  right: Float32Array;
}

registerInstrument("fx", (raw, ctx) => {
  const spec = raw as FxSpec;
  const shared: Shared = { spec, ctx, left: new Float32Array(CONTROL), right: new Float32Array(CONTROL) };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start: (note) => new FxVoice(shared, note),
  });
});
