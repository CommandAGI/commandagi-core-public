// A bank of decaying two-pole resonators: the modes of a struck bar, plate, membrane, bell or cymbal. Each mode is
// one multiply-add pair per sample, and a mode that has died is skipped.

// A mode this small is 100 dB under a full stroke: it is dropped, so a long ring costs less as it fades.
const DEAD = 1e-5;

export class ModalBank {
  readonly count: number;
  private readonly c1: Float64Array;
  private readonly c2: Float64Array;
  private readonly y1: Float64Array;
  private readonly y2: Float64Array;
  private readonly drive: Float64Array;
  private readonly theta: Float64Array;
  private readonly radius: Float64Array;
  private readonly alive: Uint8Array;
  private used = 0;

  constructor(count: number, private readonly sampleRate: number) {
    this.count = count;
    this.c1 = new Float64Array(count);
    this.c2 = new Float64Array(count);
    this.y1 = new Float64Array(count);
    this.y2 = new Float64Array(count);
    this.drive = new Float64Array(count);
    this.theta = new Float64Array(count);
    this.radius = new Float64Array(count);
    this.alive = new Uint8Array(count);
  }

  /** Adds a mode at `hz` that falls 60 dB in `seconds`. A unit impulse rings it at the amplitude `gain`. A mode
   *  above 0.45 of the sample rate is left out: it would fold. */
  add(hz: number, seconds: number, gain: number): void {
    if (this.used >= this.count || hz >= this.sampleRate * 0.45 || hz <= 0 || gain === 0) return;
    const i = this.used++;
    const theta = (2 * Math.PI * hz) / this.sampleRate;
    const radius = 10 ** (-3 / (Math.max(seconds, 1e-3) * this.sampleRate));
    this.theta[i] = theta;
    this.radius[i] = radius;
    this.c1[i] = 2 * radius * Math.cos(theta);
    this.c2[i] = radius * radius;
    this.drive[i] = gain * Math.sin(theta);
    this.alive[i] = 1;
  }

  /** Every mode now falls 60 dB in at most `seconds` (a hand or a damper on the bar). */
  damp(seconds: number): void {
    const radius = 10 ** (-3 / (Math.max(seconds, 1e-3) * this.sampleRate));
    for (let i = 0; i < this.used; i++) {
      if (this.radius[i]! <= radius) continue;
      this.radius[i] = radius;
      this.c1[i] = 2 * radius * Math.cos(this.theta[i]!);
      this.c2[i] = radius * radius;
    }
  }

  /** Moves every mode's frequency by the factor `ratio` from where it was added (a drum head tightened). */
  bend(ratio: number): void {
    for (let i = 0; i < this.used; i++) this.c1[i] = 2 * this.radius[i]! * Math.cos(Math.min(3, this.theta[i]! * ratio));
  }

  /** Adds `count` samples to `out` at `offset`. The modes are driven by `excitation` from its index `at`.
   *  True while any mode still rings or the excitation has not ended. */
  run(out: Float32Array, offset: number, count: number, excitation: Float32Array, at: number): boolean {
    const driven = Math.max(0, Math.min(count, excitation.length - at));
    let ringing = driven > 0 || at < excitation.length;
    for (let m = 0; m < this.used; m++) {
      if (!this.alive[m] && driven === 0) continue;
      const c1 = this.c1[m]!, c2 = this.c2[m]!, drive = this.drive[m]!;
      let y1 = this.y1[m]!, y2 = this.y2[m]!;
      for (let n = 0; n < driven; n++) {
        const y = c1 * y1 - c2 * y2 + drive * excitation[at + n]!;
        y2 = y1;
        y1 = y;
        out[offset + n] = out[offset + n]! + y;
      }
      for (let n = driven; n < count; n++) {
        const y = c1 * y1 - c2 * y2;
        y2 = y1;
        y1 = y;
        out[offset + n] = out[offset + n]! + y;
      }
      const live = Math.abs(y1) + Math.abs(y2) > DEAD;
      this.alive[m] = live ? 1 : 0;
      if (live) ringing = true;
      else {
        y1 = 0;
        y2 = 0;
      }
      this.y1[m] = y1;
      this.y2[m] = y2;
    }
    return ringing;
  }
}

/** A mallet's force over its contact: a smooth pulse of unit area, `samples` long, made rough by `noise`. A
 *  shorter contact is a wider spectrum: it reaches higher modes. */
export function contactPulse(samples: number, noise: number, random: () => number): Float32Array {
  const n = Math.max(2, Math.round(samples));
  const pulse = new Float32Array(n);
  let area = 0;
  for (let i = 0; i < n; i++) {
    const v = (0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n)) * (1 + noise * (random() * 2 - 1));
    pulse[i] = v;
    area += v;
  }
  for (let i = 0; i < n; i++) pulse[i] = pulse[i]! / area;
  return pulse;
}
