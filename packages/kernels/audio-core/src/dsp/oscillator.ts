// Oscillators that hold nothing above half the sample rate: a sine table, and saw, square and triangle waves as
// tables built from their harmonics, one table for every third of an octave. A note reads the table whose highest
// harmonic is still under the half rate at the note's frequency, so no harmonic folds.
import { fft } from "../fft";

const SINE_BITS = 12;
const SINE_SIZE = 1 << SINE_BITS;
const sineTable = new Float32Array(SINE_SIZE + 1);
for (let i = 0; i <= SINE_SIZE; i++) sineTable[i] = Math.sin((2 * Math.PI * i) / SINE_SIZE);

/** The sine of `turns` whole turns (1 = 2π), by a table read between its points: the error is under -120 dB. */
export function sine(turns: number): number {
  const x = (turns - Math.floor(turns)) * SINE_SIZE;
  const i = x | 0;
  const a = sineTable[i]!;
  return a + (sineTable[i + 1]! - a) * (x - i);
}

export type Shape = "saw" | "square" | "triangle";

const TABLE = 2048;
const LOWEST = 16;
const PER_OCTAVE = 3;

export interface Wavetables {
  /** The table for a tone at `hz`: TABLE + 1 points of one period (the last repeats the first). */
  at(hz: number): Float32Array;
  size: number;
}

const made = new Map<string, Wavetables>();

export function wavetables(shape: Shape, sampleRate: number): Wavetables {
  const key = `${shape}@${sampleRate}`;
  const kept = made.get(key);
  if (kept) return kept;
  const tables: Float32Array[] = [];
  const count = Math.ceil(PER_OCTAVE * Math.log2((sampleRate * 0.5) / LOWEST)) + 1;
  const build = (index: number): Float32Array => {
    // The table serves tones up to this frequency: its harmonics stop under 0.45 of the sample rate there.
    const top = LOWEST * 2 ** (index / PER_OCTAVE);
    const harmonics = Math.max(1, Math.min(TABLE / 2 - 1, Math.floor((sampleRate * 0.45) / top)));
    const re = new Float64Array(TABLE), im = new Float64Array(TABLE);
    for (let h = 1; h <= harmonics; h++) {
      let amp = 0;
      if (shape === "saw") amp = -2 / (Math.PI * h);
      else if (shape === "square") amp = h % 2 === 1 ? -4 / (Math.PI * h) : 0;
      else amp = h % 2 === 1 ? ((h % 4 === 1 ? -1 : 1) * 8) / (Math.PI * Math.PI * h * h) : 0;
      // A sine of amplitude `amp`: -amp/2·j at bin h, and its mirror.
      im[h] = (-amp * TABLE) / 2;
      im[TABLE - h] = (amp * TABLE) / 2;
    }
    fft(TABLE).inverse(re, im);
    const table = new Float32Array(TABLE + 1);
    for (let i = 0; i < TABLE; i++) table[i] = re[i]!;
    table[TABLE] = table[0]!;
    return table;
  };
  const tablesOf: Wavetables = {
    size: TABLE,
    at(hz) {
      const index = Math.min(count - 1, Math.max(0, Math.ceil(PER_OCTAVE * Math.log2(Math.max(hz, LOWEST) / LOWEST))));
      return (tables[index] ??= build(index));
    },
  };
  made.set(key, tablesOf);
  return tablesOf;
}

/** The points of one period of a table (it holds one more: the last repeats the first), and its highest harmonic. */
export const TABLE_SIZE = TABLE;
export const TABLE_HARMONICS = TABLE / 2 - 1;

/** The band of tables a tone at `hz` reads (one band for every third of an octave), and the highest harmonic that
 *  band holds: every harmonic stops under 0.45 of the sample rate at the band's top. */
export function band(hz: number, sampleRate: number): { index: number; harmonics: number } {
  const count = Math.ceil(PER_OCTAVE * Math.log2((sampleRate * 0.5) / LOWEST)) + 1;
  const index = Math.min(count - 1, Math.max(0, Math.ceil(PER_OCTAVE * Math.log2(Math.max(hz, LOWEST) / LOWEST))));
  const top = LOWEST * 2 ** (index / PER_OCTAVE);
  return { index, harmonics: Math.max(1, Math.min(TABLE_HARMONICS, Math.floor((sampleRate * 0.45) / top))) };
}

/** One period from its harmonics 1 to `count`: `sines[h]` and `cosines[h]` are the amplitudes of harmonic h. */
export function harmonicTable(sines: Float64Array, cosines: Float64Array, count: number): Float32Array {
  const re = new Float64Array(TABLE), im = new Float64Array(TABLE);
  for (let h = 1; h <= Math.min(count, TABLE_HARMONICS); h++) {
    // a·sin + b·cos at bin h: (b − a·j)·N/2, and its mirror.
    re[h] = ((cosines[h] ?? 0) * TABLE) / 2;
    im[h] = (-(sines[h] ?? 0) * TABLE) / 2;
    re[TABLE - h] = re[h]!;
    im[TABLE - h] = -im[h]!;
  }
  fft(TABLE).inverse(re, im);
  const table = new Float32Array(TABLE + 1);
  for (let i = 0; i < TABLE; i++) table[i] = re[i]!;
  table[TABLE] = table[0]!;
  return table;
}

/** The value of a table at a phase in turns [0, 1). */
export function readTable(table: Float32Array, turns: number): number {
  const x = turns * TABLE;
  const i = x | 0;
  const a = table[i]!;
  return a + (table[i + 1]! - a) * (x - i);
}

/** Attack, decay, sustain, release. The attack is a line; the decay and the release approach their ends as a
 *  charge leaves a capacitor, which is how struck and blown sounds fall. Times are seconds to cover 99.9%. */
export class Envelope {
  value = 0;
  private stage: 0 | 1 | 3 = 0;
  private readonly attackStep: number;
  private readonly decayRate: number;
  private readonly releaseRate: number;

  constructor(attack: number, decay: number, private readonly sustain: number, release: number, sampleRate: number) {
    this.attackStep = 1 / Math.max(1, attack * sampleRate);
    this.decayRate = 1 - Math.exp(-6.9 / Math.max(1, decay * sampleRate));
    this.releaseRate = 1 - Math.exp(-6.9 / Math.max(1, release * sampleRate));
  }

  release(): void {
    this.stage = 3;
  }

  get done(): boolean {
    return this.stage === 3 && this.value < 1e-5;
  }

  /** Advances `samples` and answers the value there. */
  advance(samples: number): number {
    if (this.stage === 0) {
      this.value += this.attackStep * samples;
      if (this.value >= 1) {
        this.value = 1;
        this.stage = 1;
      }
    } else if (this.stage === 1) {
      this.value += (this.sustain - this.value) * (1 - (1 - this.decayRate) ** samples);
    } else if (this.stage === 3) {
      this.value *= (1 - this.releaseRate) ** samples;
    }
    return this.value;
  }
}
