// A feedback delay network: 16 delay lines whose outputs are mixed by a Hadamard matrix (it keeps the energy and
// sends every line into every line) and fed back. It is the late part of a room: a dense field with no direction
// that decays at a rate of its own in each band.
//
// Rules that make the decay the one asked:
// - each line's filter loses, on one pass, exactly what the line's length is of the decay time (so every mode of
//   the network decays at the same rate);
// - the lines' lengths are primes, so their echoes do not fall on one another;
// - half the lines move slowly in length, which spreads each mode and stops a held note from ringing.
import { DelayLine, delayResponse } from "./delay";
import { fitBandGains } from "./band-gains";

export interface FdnOptions {
  sampleRate: number;
  /** Seconds for the field to fall 60 dB, per band. */
  rt60: { low: number; mid: number; high: number };
  /** The corners between the bands. Defaults 250 and 4000 Hz. */
  lowHz?: number;
  highHz?: number;
  /** The shortest and the longest line, seconds. Defaults 0.021 and 0.089. */
  minDelay?: number;
  maxDelay?: number;
  /** 0..1: how much the input is smeared before the lines. Default 0.7. */
  diffusion?: number;
  /** Hz and samples of the lines' slow movement. Defaults 0.6 Hz and 6 samples; 0 samples stops it. */
  modRate?: number;
  modDepth?: number;
  /** Numbers in [0, 1) for the movement's starting phases. */
  random: () => number;
}

const LINES = 16;

/** The mean gain in dB at `hz` of a line read between its samples, over the positions between two samples. A line
 *  that moves loses this much on each pass. */
function movingReadDb(sampleRate: number, hz: number): number {
  const w = (2 * Math.PI * hz) / sampleRate;
  let sum = 0;
  for (let s = 0; s < 16; s++) sum += 20 * Math.log10(delayResponse(8 + (s + 0.5) / 16, w).gain);
  return sum / 16;
}

function isPrime(n: number) {
  if (n < 2) return false;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) return false;
  return true;
}

/** Row `row` of the 16-point Hadamard matrix, scaled to unit length. */
function hadamardRow(row: number): Float64Array {
  const out = new Float64Array(LINES);
  for (let i = 0; i < LINES; i++) {
    let bits = row & i;
    let sign = 1;
    while (bits) {
      sign = -sign;
      bits &= bits - 1;
    }
    out[i] = sign / 4;
  }
  return out;
}

class Allpass {
  private readonly line: DelayLine;
  constructor(
    private readonly length: number,
    private readonly g: number,
  ) {
    this.line = new DelayLine(length);
  }
  tick(x: number): number {
    const d = this.line.tap(this.length);
    const w = x + this.g * d;
    this.line.push(Math.abs(w) < 1e-30 ? 0 : w);
    return d - this.g * w;
  }
}

export class Fdn {
  outLeft = 0;
  outRight = 0;
  /** The factor that makes the response to one unit impulse on the left input hold one unit of energy in each
   *  output, in the middle band. Without it the energy grows with the decay time. */
  readonly unitEnergyGain: number;

  private readonly lines: DelayLine[] = [];
  private readonly lengths = new Float64Array(LINES);
  private readonly moves = new Uint8Array(LINES);
  private readonly phase = new Float64Array(LINES);
  private readonly phaseStep = new Float64Array(LINES);
  private readonly depth: number;
  // Per line: a gain and two shelves (transposed direct form II), kept in flat arrays for speed.
  private readonly gain = new Float64Array(LINES);
  private readonly coef = new Float64Array(LINES * 10);
  private readonly state = new Float64Array(LINES * 4);
  private readonly v = new Float64Array(LINES);
  private readonly inLeft = hadamardRow(5);
  private readonly inRight = hadamardRow(10);
  private readonly toLeft = hadamardRow(3);
  private readonly toRight = hadamardRow(12);
  private readonly diffuseLeft: Allpass[];
  private readonly diffuseRight: Allpass[];

  constructor(o: FdnOptions) {
    const fs = o.sampleRate;
    const lowHz = o.lowHz ?? 250;
    const highHz = o.highHz ?? 4000;
    const min = o.minDelay ?? 0.021;
    const max = Math.max(o.maxDelay ?? 0.089, min * 1.5);
    this.depth = Math.max(0, o.modDepth ?? 6);
    const rate = o.modRate ?? 0.6;
    const taken = new Set<number>();
    let kept = 0;
    for (let i = 0; i < LINES; i++) {
      // Spread evenly in ratio; the order is shuffled so neighbours in the matrix are not neighbours in length.
      const slot = (i * 7) % LINES;
      let length = Math.round(fs * min * (max / min) ** (slot / (LINES - 1)));
      length = Math.max(length, Math.ceil(this.depth) + 8);
      while (!isPrime(length) || taken.has(length)) length++;
      taken.add(length);
      this.lengths[i] = length;
      kept += 10 ** ((-6 * length) / (fs * Math.max(o.rt60.mid, 0.02)));
      this.moves[i] = this.depth > 0 && i % 2 === 1 ? 1 : 0;
      this.lines.push(new DelayLine(length + this.depth + 4));
      this.phase[i] = o.random() * 2 * Math.PI;
      this.phaseStep[i] = (2 * Math.PI * rate * (0.7 + (0.6 * i) / LINES)) / fs;
      const passDb = (seconds: number) => (-60 * length) / (fs * Math.max(seconds, 0.02));
      const bands = fitBandGains(
        fs,
        lowHz,
        highHz,
        passDb(o.rt60.low),
        passDb(o.rt60.mid),
        passDb(o.rt60.high),
        this.moves[i] ? (hz) => movingReadDb(fs, hz) : undefined,
      );
      this.gain[i] = bands.gain;
      const c = [bands.lowShelf, bands.highShelf];
      for (let s = 0; s < 2; s++) this.coef.set([c[s]!.b0, c[s]!.b1, c[s]!.b2, c[s]!.a1, c[s]!.a2], i * 10 + s * 5);
    }
    // Each pass, the energy in the lines is seen once at the outputs (a 16th of it in each channel) and then loses
    // what the lines' filters take: a geometric series.
    this.unitEnergyGain = Math.sqrt(LINES * (1 - kept / LINES));
    const g = 0.75 * Math.min(Math.max(o.diffusion ?? 0.7, 0), 1);
    const ms = [4.77, 3.6, 12.7, 9.3];
    this.diffuseLeft = ms.map((m) => new Allpass(Math.max(1, Math.round((m * fs) / 1000)), g));
    this.diffuseRight = ms.map((m) => new Allpass(Math.max(1, Math.round((m * 1.09 * fs) / 1000) + 1), g));
  }

  /** One frame in, one frame out in `outLeft` and `outRight`. The two outputs are not correlated. */
  tick(left: number, right: number) {
    const v = this.v;
    let outLeft = 0;
    let outRight = 0;
    for (let i = 0; i < LINES; i++) {
      let o: number;
      if (this.moves[i]) {
        const p = this.phase[i]! + this.phaseStep[i]!;
        this.phase[i] = p > 2 * Math.PI ? p - 2 * Math.PI : p;
        o = this.lines[i]!.readAt(this.lengths[i]! + this.depth * Math.sin(p));
      } else {
        o = this.lines[i]!.tap(this.lengths[i]!);
      }
      outLeft += this.toLeft[i]! * o;
      outRight += this.toRight[i]! * o;
      let x = o * this.gain[i]!;
      const c = this.coef;
      const z = this.state;
      for (let s = 0; s < 2; s++) {
        const k = i * 10 + s * 5;
        const j = i * 4 + s * 2;
        const y = c[k]! * x + z[j]!;
        z[j] = c[k + 1]! * x - c[k + 3]! * y + z[j + 1]!;
        z[j + 1] = c[k + 2]! * x - c[k + 4]! * y;
        x = y;
      }
      v[i] = x;
    }
    for (let half = 1; half < LINES; half <<= 1) {
      for (let start = 0; start < LINES; start += half << 1) {
        for (let j = start; j < start + half; j++) {
          const a = v[j]!;
          const b = v[j + half]!;
          v[j] = a + b;
          v[j + half] = a - b;
        }
      }
    }
    let l = left;
    let r = right;
    for (let k = 0; k < 4; k++) {
      l = this.diffuseLeft[k]!.tick(l);
      r = this.diffuseRight[k]!.tick(r);
    }
    for (let i = 0; i < LINES; i++) {
      const w = this.inLeft[i]! * l + this.inRight[i]! * r + 0.25 * v[i]!;
      this.lines[i]!.push(Math.abs(w) < 1e-30 ? 0 : w);
    }
    this.outLeft = outLeft;
    this.outRight = outRight;
  }

  /** Call once per block: a filter state that has decayed to a denormal number makes every later sample slow. */
  flush() {
    const z = this.state;
    for (let i = 0; i < z.length; i++) if (Math.abs(z[i]!) < 1e-30) z[i] = 0;
  }
}
