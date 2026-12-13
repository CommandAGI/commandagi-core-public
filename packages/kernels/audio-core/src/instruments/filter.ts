// The filter section of the synthesizer kinds (`subtractive`, `wavetable`): a state-variable filter of 2 or 4 poles
// with its own envelope, key tracking and velocity. One voice has one section, for its two channels.
import { Envelope } from "../dsp/oscillator";
import { number } from "./voices";

export interface SynthFilter {
  /** Default "lowpass". */
  type?: "lowpass" | "bandpass" | "highpass";
  /** Hertz, with the envelope closed, for pitch 60 and the hardest note. Default 1200. */
  cutoff?: number;
  /** 0..1 (1 is the edge of self-oscillation). Default 0.2. */
  resonance?: number;
  /** Octaves the envelope opens the filter. Default 2. */
  envelope?: number;
  /** 0..1, how far the cut-off follows the pitch (1: an octave for an octave). Default 0.5. */
  keyTracking?: number;
  /** Octaves a soft note closes the filter. Default 1.5. */
  velocity?: number;
  /** 2 or 4: the slope is 12 or 24 dB an octave. Default 4. */
  poles?: 2 | 4;
  /** The filter's own envelope, in seconds and 0..1. Defaults 0.005, 0.3, 0.4, 0.3. */
  attack?: number;
  decay?: number;
  sustain?: number;
  release?: number;
}

/** A state-variable filter by the trapezoidal rule (Zavalishin): stable while its cut-off moves, to the half rate. */
class Svf {
  private ic1 = 0;
  private ic2 = 0;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private k = 1;

  set(hz: number, resonance: number, sampleRate: number): void {
    const g = Math.tan((Math.PI * Math.min(hz, sampleRate * 0.45)) / sampleRate);
    this.k = 2 - 1.96 * resonance;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  process(buffer: Float32Array, frames: number, type: 0 | 1 | 2): void {
    let ic1 = this.ic1, ic2 = this.ic2;
    const { a1, a2, a3, k } = this;
    for (let i = 0; i < frames; i++) {
      const x = buffer[i]!;
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      buffer[i] = type === 0 ? v2 : type === 1 ? v1 : x - k * v1 - v2;
    }
    this.ic1 = Math.abs(ic1) < 1e-30 ? 0 : ic1;
    this.ic2 = Math.abs(ic2) < 1e-30 ? 0 : ic2;
  }
}

export class FilterSection {
  private readonly filters: Svf[] = [];
  private readonly envelope: Envelope;
  private readonly type: 0 | 1 | 2;

  /** `short` scales the envelope's decay (a staccato note's is half). */
  constructor(private readonly spec: SynthFilter, private readonly sampleRate: number, short: number) {
    const sections = number(spec.poles, 4) === 2 ? 1 : 2;
    for (let i = 0; i < 2 * sections; i++) this.filters.push(new Svf());
    this.envelope = new Envelope(number(spec.attack, 0.005), number(spec.decay, 0.3) * short, number(spec.sustain, 0.4), number(spec.release, 0.3), sampleRate);
    this.type = spec.type === "bandpass" ? 1 : spec.type === "highpass" ? 2 : 0;
  }

  release(): void {
    this.envelope.release();
  }

  /** Filters `n` samples of both channels in place. `pitch` is the note's pitch now (with its bend), `strength` how
   *  hard it is played, `opened` octaves more from elsewhere (a note's timbre curve). */
  run(l: Float32Array, r: Float32Array, n: number, pitch: number, strength: number, opened: number): void {
    const spec = this.spec, fs = this.sampleRate;
    const octaves =
      number(spec.envelope, 2) * this.envelope.advance(n) + (number(spec.keyTracking, 0.5) * (pitch - 60)) / 12 - number(spec.velocity, 1.5) * (1 - strength) + opened;
    const cut = Math.min(fs * 0.45, Math.max(20, number(spec.cutoff, 1200) * 2 ** octaves));
    const resonance = Math.min(1, Math.max(0, number(spec.resonance, 0.2)));
    for (let i = 0; i < this.filters.length; i += 2) {
      this.filters[i]!.set(cut, resonance, fs);
      this.filters[i + 1]!.set(cut, resonance, fs);
      this.filters[i]!.process(l, n, this.type);
      this.filters[i + 1]!.process(r, n, this.type);
    }
  }
}
