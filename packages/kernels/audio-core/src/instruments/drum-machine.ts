// The analog drum machines, as the `drums` kind's `kit: "808"` and `kit: "909"`: the same General MIDI notes as the
// acoustic kit, so a pattern written for one kit plays on another. Each voice is a sketch of its circuit:
//
// - a kick or a tom is a bridged-T resonator rung by the trigger: a sine that dies away, whose pitch starts high and
//   falls as the trigger's charge leaves it, through a soft clip (the 909's kick is driven harder);
// - a snare is two such resonators, the head's two modes, beside noise through a filter (the "snappy" wires);
// - a clap is noise through a band-pass, hit three times 10 ms apart and then left to ring, as hands that do not meet
//   at once; then a tail;
// - a hi-hat or a cymbal is the 808's six square-wave oscillators at their inharmonic pitches, summed through two
//   band-passes and a high-pass; the 909 recorded its metal on 6-bit samples, so its hats here are the same six squares
//   tuned brighter, with more noise in them;
// - a cowbell is two of the squares (540 and 800 Hz) through a band-pass; a rimshot and claves are short resonators.
//
// The square waves read the band-limited tables of `dsp/oscillator.ts`, so the metal does not fold.
import { Biquad, biquadCoefficients } from "../biquad";
import { readTable, wavetables, type Wavetables } from "../dsp/oscillator";
import { SoftClip } from "../dsp/softclip";

/** The most samples `run` is asked for at once. */
export const MAX_BLOCK = 64;

export type MachineName = "808" | "909";

interface Tone {
  hz: number;
  /** Seconds to fall 60 dB, and the gain. */
  seconds: number;
  gain: number;
  /** The pitch at the stroke, as a ratio to `hz`, and the seconds it takes to fall by 63% of the way. */
  bend: number;
  bendTime: number;
}

interface Noise {
  type: "bandpass" | "highpass" | "lowpass";
  hz: number;
  q: number;
  seconds: number;
  gain: number;
  /** Seconds at which the noise is struck again (a clap's hands). */
  bursts?: readonly number[];
}

interface Metal {
  hz: readonly number[];
  /** The band-pass's centre and Q, and the high-pass after it. */
  band: number;
  q: number;
  highpass: number;
  seconds: number;
  gain: number;
}

export interface MachinePiece {
  tones?: readonly Tone[];
  noise?: Noise;
  metal?: Metal;
  /** The trigger's click: its level. */
  click?: number;
  /** dB into a soft clip. */
  drive?: number;
  pan: number;
  gain: number;
  group?: string;
  chokes?: boolean;
}

/** The 808's six square oscillators (the hi-hat and cymbal circuit's), in hertz. */
const SIX = [205.3, 304.4, 369.6, 522.7, 540, 800] as const;
const tom = (hz: number, pan: number, bend: number, seconds: number): MachinePiece => ({ tones: [{ hz, seconds, gain: 1, bend, bendTime: 0.04 }], noise: { type: "lowpass", hz: 4000, q: 0.7, seconds: 0.04, gain: 0.08 }, pan, gain: 0.8 });

const KITS: Record<MachineName, Record<number, MachinePiece>> = {
  "808": {
    35: { tones: [{ hz: 45, seconds: 1.6, gain: 1, bend: 1.4, bendTime: 0.015 }], click: 0.25, drive: 3, pan: 0, gain: 1.5 },
    36: { tones: [{ hz: 48.9, seconds: 1.3, gain: 1, bend: 1.59, bendTime: 0.00853 }], click: 0.3, drive: 4, pan: 0, gain: 1.5 },
    37: { tones: [{ hz: 1700, seconds: 0.025, gain: 0.75, bend: 1, bendTime: 0.01 }, { hz: 455, seconds: 0.032, gain: 0.64, bend: 1.25, bendTime: 0.008 }], noise: { type: "highpass", hz: 3000, q: 1.23, seconds: 0.0169, gain: 0.422 }, pan: -0.1, gain: 0.6 },
    38: { tones: [{ hz: 298, seconds: 0.144, gain: 0.64, bend: 1.38, bendTime: 0.01 }, { hz: 271, seconds: 0.096, gain: 0.36, bend: 1.38, bendTime: 0.01 }], noise: { type: "highpass", hz: 1620, q: 1.09, seconds: 0.196, gain: 0.619 }, pan: -0.1, gain: 0.9 },
    40: { tones: [{ hz: 250, seconds: 0.15, gain: 0.7, bend: 1.1, bendTime: 0.01 }, { hz: 500, seconds: 0.1, gain: 0.4, bend: 1.1, bendTime: 0.01 }], noise: { type: "highpass", hz: 2200, q: 0.7, seconds: 0.25, gain: 0.7 }, pan: -0.1, gain: 0.9 },
    39: { noise: { type: "bandpass", hz: 1100, q: 1.6, seconds: 0.25, gain: 1.6, bursts: [0.01, 0.02, 0.03] }, pan: 0.15, gain: 0.9 },
    41: { tones: [{ hz: 94.1, seconds: 0.6, gain: 1, bend: 1.25, bendTime: 0.045 }], noise: { type: "lowpass", hz: 4000, q: 0.7, seconds: 0.04, gain: 0.08 }, pan: 0.5, gain: 0.8 },
    43: tom(95, 0.35, 1.25, 0.55),
    45: { tones: [{ hz: 150, seconds: 0.703, gain: 1, bend: 1.08, bendTime: 0.0356 }], noise: { type: "lowpass", hz: 4000, q: 0.7, seconds: 0.04, gain: 0.08 }, pan: 0.2, gain: 0.8 },
    47: tom(140, 0, 1.2, 0.45),
    48: { tones: [{ hz: 206, seconds: 0.563, gain: 1, bend: 1.2, bendTime: 0.032 }], noise: { type: "lowpass", hz: 4000, q: 0.7, seconds: 0.04, gain: 0.08 }, pan: -0.2, gain: 0.8 },
    50: tom(195, -0.35, 1.18, 0.35),
    42: { metal: { hz: [321, 476, 578, 816, 844, 1250], band: 10200, q: 0.571, highpass: 5950, seconds: 0.126, gain: 1 }, pan: -0.3, gain: 0.55, group: "hat", chokes: true },
    44: { metal: { hz: SIX, band: 8000, q: 1.2, highpass: 7000, seconds: 0.04, gain: 1 }, pan: -0.3, gain: 0.4, group: "hat", chokes: true },
    46: { metal: { hz: [272, 404, 489, 692, 714, 1060], band: 7650, q: 0.643, highpass: 8270, seconds: 1.12, gain: 1 }, pan: -0.3, gain: 0.5, group: "hat" },
    49: { metal: { hz: [215, 319, 387, 546, 565, 837], band: 5780, q: 0.569, highpass: 4500, seconds: 2.5, gain: 1 }, noise: { type: "highpass", hz: 6670, q: 0.56, seconds: 1.2, gain: 0.25 }, pan: -0.4, gain: 0.45 },
    57: { metal: { hz: SIX.map((f) => f * 1.06), band: 6500, q: 0.8, highpass: 4500, seconds: 1.4, gain: 1 }, noise: { type: "highpass", hz: 6000, q: 0.7, seconds: 1, gain: 0.25 }, pan: 0.4, gain: 0.45 },
    51: { metal: { hz: SIX, band: 5000, q: 1.5, highpass: 3000, seconds: 1.2, gain: 1 }, pan: 0.35, gain: 0.35 },
    56: { metal: { hz: [508, 753], band: 1570, q: 0.972, highpass: 425, seconds: 0.267, gain: 2.5 }, pan: 0.25, gain: 0.5 },
    75: { tones: [{ hz: 2500, seconds: 0.06, gain: 1, bend: 1.13, bendTime: 0.00837 }], pan: -0.25, gain: 0.5 },
    70: { noise: { type: "highpass", hz: 4440, q: 0.778, seconds: 0.112, gain: 0.8 }, pan: 0.3, gain: 0.5 },
  },
  "909": {
    35: { tones: [{ hz: 50, seconds: 0.55, gain: 1, bend: 2.6, bendTime: 0.02 }], noise: { type: "lowpass", hz: 5000, q: 0.7, seconds: 0.012, gain: 0.35 }, click: 0.45, drive: 10, pan: 0, gain: 1.4 },
    36: { tones: [{ hz: 70, seconds: 0.45, gain: 1.25, bend: 4.43, bendTime: 0.0191 }], noise: { type: "lowpass", hz: 6000, q: 0.7, seconds: 0.01, gain: 0.4 }, click: 0.5, drive: 12, pan: 0, gain: 1.4 },
    37: { tones: [{ hz: 1440, seconds: 0.025, gain: 0.48, bend: 1, bendTime: 0.01 }, { hz: 329, seconds: 0.0783, gain: 1, bend: 1, bendTime: 0.01 }], noise: { type: "highpass", hz: 3500, q: 0.7, seconds: 0.015, gain: 0.32 }, pan: -0.1, gain: 0.6 },
    38: { tones: [{ hz: 185, seconds: 0.294, gain: 1, bend: 1.69, bendTime: 0.015 }, { hz: 439, seconds: 0.1, gain: 0.625, bend: 1.4, bendTime: 0.012 }], noise: { type: "bandpass", hz: 4000, q: 0.5, seconds: 0.292, gain: 0.72 }, pan: -0.1, gain: 0.9 },
    40: { tones: [{ hz: 200, seconds: 0.12, gain: 0.8, bend: 1.5, bendTime: 0.01 }, { hz: 350, seconds: 0.09, gain: 0.5, bend: 1.4, bendTime: 0.01 }], noise: { type: "bandpass", hz: 6000, q: 0.5, seconds: 0.3, gain: 1.1 }, pan: -0.1, gain: 0.9 },
    39: { noise: { type: "bandpass", hz: 1300, q: 1.4, seconds: 0.3, gain: 1.6, bursts: [0.008, 0.017, 0.027] }, pan: 0.15, gain: 0.9 },
    41: tom(90, 0.5, 1.6, 0.5),
    43: tom(110, 0.35, 1.6, 0.45),
    45: tom(135, 0.2, 1.55, 0.4),
    47: tom(160, 0, 1.5, 0.38),
    48: tom(190, -0.2, 1.5, 0.35),
    50: tom(220, -0.35, 1.45, 0.3),
    42: { metal: { hz: [385, 571, 693, 980, 1010, 1500], band: 6690, q: 0.711, highpass: 5690, seconds: 0.156, gain: 0.888 }, noise: { type: "highpass", hz: 15200, q: 0.669, seconds: 0.112, gain: 0.471 }, pan: -0.3, gain: 0.55, group: "hat", chokes: true },
    44: { metal: { hz: SIX.map((f) => f * 1.5), band: 10000, q: 1, highpass: 8000, seconds: 0.045, gain: 1 }, noise: { type: "highpass", hz: 9000, q: 0.7, seconds: 0.03, gain: 0.3 }, pan: -0.3, gain: 0.4, group: "hat", chokes: true },
    46: { metal: { hz: [246, 365, 444, 628, 648, 960], band: 5950, q: 0.476, highpass: 5360, seconds: 0.946, gain: 1.04 }, noise: { type: "highpass", hz: 10700, q: 0.375, seconds: 0.438, gain: 0.419 }, pan: -0.3, gain: 0.5, group: "hat" },
    49: { metal: { hz: [297, 440, 534, 755, 780, 1160], band: 5020, q: 0.333, highpass: 2380, seconds: 1.6, gain: 1.41 }, noise: { type: "highpass", hz: 10500, q: 0.469, seconds: 1.2, gain: 0.356 }, pan: -0.4, gain: 0.45 },
    57: { metal: { hz: SIX.map((f) => f * 1.37), band: 7500, q: 0.7, highpass: 5000, seconds: 1.6, gain: 1 }, noise: { type: "highpass", hz: 7000, q: 0.7, seconds: 1.3, gain: 0.4 }, pan: 0.4, gain: 0.45 },
    51: { metal: { hz: SIX.map((f) => f * 1.2), band: 6000, q: 1.4, highpass: 3500, seconds: 1.4, gain: 1 }, noise: { type: "highpass", hz: 8000, q: 0.7, seconds: 0.6, gain: 0.1 }, pan: 0.35, gain: 0.35 },
    56: { metal: { hz: [587, 845], band: 2800, q: 1.2, highpass: 400, seconds: 0.28, gain: 2.5 }, pan: 0.25, gain: 0.5 },
    75: { tones: [{ hz: 2600, seconds: 0.05, gain: 1, bend: 1, bendTime: 0.01 }], pan: -0.25, gain: 0.5 },
    70: { noise: { type: "highpass", hz: 6000, q: 0.7, seconds: 0.05, gain: 0.8 }, pan: 0.3, gain: 0.5 },
  },
};

/** The machines' pieces by note: the tables `scripts/music/tones.mts hits` fits to recorded hits. */
export const MACHINE_PIECES: Readonly<Record<MachineName, Readonly<Record<number, MachinePiece>>>> = KITS;

export const machinePiece = (kit: MachineName, key: number): MachinePiece | undefined => KITS[kit][key];
export const machineNotes = (kit: MachineName): number[] => Object.keys(KITS[kit]).map(Number);

/** What a stroke changes: semitones, a factor on the ring time, its strength 0..1. */
export interface Stroke {
  tune: number;
  ring: number;
  strength: number;
}

/** One stroke of a machine's voice, rendered into a mono buffer. */
export class MachineSound {
  private readonly tones: { phase: number; hz: number; bend: number; bendFall: number; level: number; fall: number; gain: number }[] = [];
  private readonly noise: { filters: Biquad[]; level: number; fall: number; gain: number; bursts: number[] } | null = null;
  private readonly metal: { tables: Wavetables; phases: Float64Array; hz: readonly number[]; filters: Biquad[]; level: number; fall: number; gain: number } | null = null;
  private click = 0;
  private readonly clickFilter: Biquad | null = null;
  private readonly drive: SoftClip | null;
  private readonly scratch = new Float32Array(MAX_BLOCK);
  private age = 0;

  constructor(piece: MachinePiece, stroke: Stroke, private readonly sampleRate: number, private readonly random: () => number) {
    const fs = sampleRate;
    const tune = 2 ** (stroke.tune / 12);
    const s = stroke.strength;
    for (const tone of piece.tones ?? []) {
      // An accent charges the trigger more: the pitch starts higher.
      const bend = 1 + (tone.bend - 1) * (0.6 + 0.4 * s);
      this.tones.push({ phase: 0, hz: tone.hz * tune, bend: bend - 1, bendFall: Math.exp(-1 / (tone.bendTime * fs)), level: 1, fall: 10 ** (-3 / (tone.seconds * stroke.ring * fs)), gain: tone.gain });
    }
    if (piece.noise) {
      const n = piece.noise;
      const hz = Math.min(fs * 0.45, n.hz * tune);
      const filters = [new Biquad(biquadCoefficients(n.type, fs, hz, n.q))];
      if (n.type !== "bandpass") filters.push(new Biquad(biquadCoefficients(n.type, fs, hz, n.q)));
      this.noise = { filters, level: 1, fall: 10 ** (-3 / (n.seconds * stroke.ring * fs)), gain: n.gain * (0.6 + 0.4 * s), bursts: (n.bursts ?? []).map((t) => Math.round(t * fs)) };
    }
    if (piece.metal) {
      const m = piece.metal;
      const phases = Float64Array.from(m.hz, () => random());
      const filters = [new Biquad(biquadCoefficients("bandpass", fs, Math.min(fs * 0.45, m.band * tune), m.q)), new Biquad(biquadCoefficients("bandpass", fs, Math.min(fs * 0.45, m.band * tune), m.q)), new Biquad(biquadCoefficients("highpass", fs, Math.min(fs * 0.45, m.highpass * tune), 0.7))];
      this.metal = { tables: wavetables("square", fs), phases, hz: m.hz.map((f) => f * tune), filters, level: 1, fall: 10 ** (-3 / (m.seconds * stroke.ring * fs)), gain: m.gain };
    }
    if (piece.click) {
      this.click = piece.click * s;
      this.clickFilter = new Biquad(biquadCoefficients("lowpass", fs, Math.min(fs * 0.45, 3000 + 4000 * s), 0.7));
    }
    this.drive = piece.drive ? new SoftClip(10 ** (piece.drive / 20), true) : null;
  }

  /** Closes the voice in a few hundredths of a second (a closed hi-hat stops the open one). */
  choke(): void {
    const fast = 10 ** (-3 / (0.02 * this.sampleRate));
    if (this.metal) this.metal.fall = Math.min(this.metal.fall, fast);
    if (this.noise) this.noise.fall = Math.min(this.noise.fall, fast);
  }

  /** Writes `n` samples into `out` (it does not add). False when the stroke has died away. */
  run(out: Float32Array, n: number): boolean {
    const fs = this.sampleRate, random = this.random;
    for (let i = 0; i < n; i++) out[i] = 0;
    let ringing = false;
    const turn = (2 * Math.PI) / fs;
    for (const tone of this.tones) {
      if (tone.level < 1e-5) continue;
      ringing = true;
      let { phase, bend, level } = tone;
      const w = tone.hz * turn;
      for (let i = 0; i < n; i++) {
        phase += w * (1 + bend);
        bend *= tone.bendFall;
        level *= tone.fall;
        out[i] = out[i]! + Math.sin(phase) * level * tone.gain;
      }
      tone.phase = phase % (2 * Math.PI);
      tone.bend = bend;
      tone.level = level;
    }
    const metal = this.metal;
    if (metal && metal.level > 1e-5) {
      ringing = true;
      const sum = this.scratch;
      for (let i = 0; i < n; i++) sum[i] = 0;
      for (let k = 0; k < metal.hz.length; k++) {
        const table = metal.tables.at(metal.hz[k]!);
        const step = metal.hz[k]! / fs;
        let phase = metal.phases[k]!;
        for (let i = 0; i < n; i++) {
          sum[i] = sum[i]! + readTable(table, phase) / 6;
          phase += step;
          if (phase >= 1) phase -= 1;
        }
        metal.phases[k] = phase;
      }
      for (let i = 0; i < n; i++) {
        let v = sum[i]!;
        for (const filter of metal.filters) v = filter.tick(v);
        metal.level *= metal.fall;
        out[i] = out[i]! + v * metal.level * metal.gain;
      }
      for (const filter of metal.filters) filter.flush();
    }
    const noise = this.noise;
    if (noise && (noise.level > 1e-5 || noise.bursts.length > 0)) {
      ringing = true;
      for (let i = 0; i < n; i++) {
        if (noise.bursts.length > 0 && this.age + i >= noise.bursts[0]!) {
          noise.bursts.shift();
          noise.level = 1;
        }
        noise.level *= noise.fall;
        let v = (random() * 2 - 1) * noise.level;
        for (const filter of noise.filters) v = filter.tick(v);
        out[i] = out[i]! + v * noise.gain;
      }
      for (const filter of noise.filters) filter.flush();
    }
    if (this.clickFilter && this.age < 0.004 * fs) {
      ringing = true;
      const length = 0.004 * fs;
      for (let i = 0; i < n; i++) out[i] = out[i]! + this.clickFilter.tick(this.age + i < 2 ? 1 : 0) * this.click * Math.max(0, 1 - (this.age + i) / length);
    }
    if (this.drive) for (let i = 0; i < n; i++) out[i] = this.drive.run(out[i]!);
    this.age += n;
    return ringing;
  }
}
