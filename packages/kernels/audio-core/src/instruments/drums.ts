// `drums`: a kit, by the note numbers General MIDI gives its pieces. Each piece is a physical sketch of the real
// one: a head is a few modes whose pitch falls as the head relaxes after the blow (more for a harder blow), with
// the beater's click; a snare adds the wires, noise that the head shakes; a cymbal is many inharmonic modes and a
// wash of noise. The stick is a short force pulse, shorter for a harder stroke, so loud strokes are brighter.
// Every stroke lands at a slightly different place, so no two strokes are the same samples.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { dbToGain } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { prng, registerInstrument } from "../registry";
import { Biquad, biquadCoefficients } from "../biquad";
import { contactPulse, ModalBank } from "../dsp/modal";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";
import { MAX_BLOCK, machineNotes, machinePiece, MachineSound, type MachineName, type MachinePiece } from "./drum-machine";

export interface DrumsSpec extends InstrumentSpec {
  kind: "drums";
  /** "acoustic" (default): heads, wires and cymbals. "808", "909": the analog drum machines' circuits, on the same
   *  note numbers (`drum-machine.ts`), so a pattern plays on any kit. */
  kit?: "acoustic" | MachineName;
  /** Semitones the whole kit is tuned up. Default 0. */
  tune?: number;
  /** A factor on every piece's ring time (below 1: a damped, dry kit). Default 1. */
  decay?: number;
  /** 0..1, how wide the kit is laid out from left to right. Default 0.6. */
  width?: number;
  /** Changes to single pieces, by note number: semitones, a factor on the ring time, dB, and a place -1..1. */
  pieces?: Readonly<Record<number, { tune?: number; decay?: number; gainDb?: number; pan?: number }>>;
  /** The exponent from a stroke's strength to its amplitude. Default 1.6. */
  velocityCurve?: number;
  gainDb?: number;
}

interface Head {
  /** Hertz of the first mode, the ratios and gains of the others. */
  hz: number;
  modes: readonly (readonly [number, number])[];
  /** How far a full stroke raises the pitch at first (0.5 = half as high again), and the seconds it takes to fall. */
  drop: number;
  fall: number;
  seconds: number;
}

interface Metal {
  /** The band the modes fill, how many, and the seconds the lowest and the highest ring. */
  low: number;
  high: number;
  count: number;
  slow: number;
  fast: number;
  /** Named modes that stand out (a ride's ping, a bell): `[hertz, gain]`. */
  clear?: readonly (readonly [number, number])[];
}

interface Noise {
  type: "bandpass" | "highpass";
  hz: number;
  q: number;
  seconds: number;
  gain: number;
  /** Seconds the noise takes to rise (a crash blooms; a snare's wires answer at once). */
  rise?: number;
  /** Repeats of the burst, seconds apart (hands that do not meet at once). */
  repeats?: readonly number[];
}

interface Piece {
  head?: Head;
  metal?: Metal;
  noise?: Noise;
  /** The stick or beater: milliseconds of contact for a middle stroke, and the level of its click. */
  contact: number;
  click?: number;
  pan: number;
  gain: number;
  /** A piece silences the ringing pieces of its group that are in `chokes`. */
  group?: string;
  chokes?: boolean;
}

const tom = (hz: number, pan: number): Piece => ({
  head: { hz, modes: [[1, 1], [1.59, 0.45], [2.14, 0.25], [2.3, 0.2], [2.65, 0.12]], drop: 0.35, fall: 0.06, seconds: 0.2 + 26 / hz },
  noise: { type: "bandpass", hz: hz * 9, q: 0.7, seconds: 0.05, gain: 0.12 },
  contact: 1.1,
  click: 0.25,
  pan,
  gain: 0.9,
});

const cymbal = (low: number, high: number, count: number, slow: number, fast: number, wash: number, pan: number, more: Partial<Piece> = {}): Piece => ({
  metal: { low, high, count, slow, fast },
  noise: { type: "highpass", hz: Math.min(9000, low * 12), q: 0.7, seconds: fast * 1.5, gain: wash, rise: slow > 1 ? 0.02 : 0 },
  contact: 0.35,
  pan,
  gain: 0.3,
  ...more,
});

/** The kit: General MIDI's percussion map, 35 to 59 and a few above. */
const KIT: Record<number, Piece> = {
  35: { head: { hz: 46, modes: [[1, 1], [1.6, 0.25], [2.3, 0.1]], drop: 1.6, fall: 0.03, seconds: 0.55 }, noise: { type: "bandpass", hz: 2800, q: 0.9, seconds: 0.012, gain: 0.25 }, contact: 2.2, click: 0.5, pan: 0, gain: 1.5 },
  36: { head: { hz: 43.2, modes: [[1, 0.8], [1.6, 0.422], [2.3, 0.12]], drop: 2.38, fall: 0.022, seconds: 0.32 }, noise: { type: "bandpass", hz: 3500, q: 0.9, seconds: 0.01, gain: 0.3 }, contact: 1.6, click: 0.384, pan: 0, gain: 1.5 },
  37: { head: { hz: 430, modes: [[1, 1], [2.55, 0.7], [3.9, 0.5], [5.6, 0.25]], drop: 0, fall: 0.01, seconds: 0.07 }, contact: 0.25, click: 0.8, pan: -0.15, gain: 0.6 },
  38: { head: { hz: 233, modes: [[1, 1.25], [1.78, 0.6], [2.14, 0.375], [2.65, 0.25], [3.16, 0.15], [3.5, 0.1]], drop: 0.188, fall: 0.0422, seconds: 0.381 }, noise: { type: "bandpass", hz: 2470, q: 0.563, seconds: 0.421, gain: 0.8 }, contact: 0.563, click: 0.4, pan: -0.15, gain: 0.9 },
  39: { noise: { type: "bandpass", hz: 1300, q: 1.3, seconds: 0.2, gain: 1.2, repeats: [0.011, 0.021, 0.034] }, contact: 0.5, pan: 0.2, gain: 0.8 },
  40: { head: { hz: 215, modes: [[1, 1], [1.78, 0.5], [2.14, 0.3], [2.65, 0.2], [3.5, 0.1]], drop: 0.1, fall: 0.025, seconds: 0.12 }, noise: { type: "bandpass", hz: 6200, q: 0.5, seconds: 0.16, gain: 1 }, contact: 0.4, click: 0.45, pan: -0.15, gain: 0.9 },
  41: tom(82, 0.6),
  43: { head: { hz: 123, modes: [[1, 1.25], [1.59, 0.256], [2.14, 0.25], [2.3, 0.2], [2.65, 0.12]], drop: 0.438, fall: 0.0567, seconds: 0.87 }, noise: { type: "bandpass", hz: 882, q: 0.7, seconds: 0.05, gain: 0.12 }, contact: 1.1, click: 0.25, pan: 0.45, gain: 0.9 },
  45: tom(123, 0.25),
  47: tom(147, 0),
  48: { head: { hz: 219, modes: [[1, 1.41], [1.59, 0.36], [2.14, 0.25], [2.3, 0.2], [2.65, 0.12]], drop: 0.35, fall: 0.054, seconds: 0.732 }, noise: { type: "bandpass", hz: 1575, q: 0.7, seconds: 0.05, gain: 0.12 }, contact: 1.1, click: 0.25, pan: -0.25, gain: 0.9 },
  50: tom(196, -0.45),
  42: { metal: { low: 280, high: 15900, count: 44, slow: 0.201, fast: 0.0616 }, noise: { type: "highpass", hz: 4460, q: 1.56, seconds: 0.117, gain: 1.05, rise: 0 }, contact: 0.438, pan: -0.4, gain: 0.3, group: "hat", chokes: true },
  44: cymbal(350, 13000, 44, 0.06, 0.025, 0.3, -0.4, { group: "hat", chokes: true, gain: 0.35, contact: 0.8 }),
  46: { metal: { low: 350, high: 15000, count: 44, slow: 2.02, fast: 0.693 }, noise: { type: "highpass", hz: 3360, q: 1.23, seconds: 1.17, gain: 1.12, rise: 0 }, contact: 0.28, pan: -0.4, gain: 0.3, group: "hat" },
  49: { metal: { low: 260, high: 11300, count: 64, slow: 4.58, fast: 0.7 }, noise: { type: "highpass", hz: 3120, q: 1.09, seconds: 1.31, gain: 1.09, rise: 0.0128 }, contact: 0.28, pan: -0.55, gain: 0.2 },
  57: cymbal(300, 15000, 64, 2.3, 0.6, 0.55, 0.55, { gain: 0.2 }),
  51: cymbal(330, 13000, 48, 3.2, 0.9, 0.12, 0.45, { metal: { low: 330, high: 13000, count: 48, slow: 3.2, fast: 0.9, clear: [[512, 0.5], [1284, 0.6], [2390, 0.5], [3620, 0.4]] }, gain: 0.22 }),
  59: cymbal(360, 13000, 48, 3, 0.9, 0.12, -0.5, { metal: { low: 360, high: 13000, count: 48, slow: 3, fast: 0.9, clear: [[560, 0.5], [1390, 0.6], [2610, 0.5], [3900, 0.4]] }, gain: 0.22 }),
  53: cymbal(500, 12000, 36, 2.6, 1, 0.03, 0.45, { metal: { low: 500, high: 12000, count: 36, slow: 2.6, fast: 1, clear: [[640, 1], [1540, 0.9], [2770, 0.8], [4210, 0.6], [5900, 0.4]] }, gain: 0.25, contact: 0.3 }),
  55: cymbal(420, 16000, 60, 0.7, 0.25, 0.6, -0.2, { gain: 0.22 }),
  52: cymbal(210, 14000, 64, 1.5, 0.5, 0.8, 0.6, { gain: 0.2 }),
  54: cymbal(4500, 15000, 40, 0.18, 0.09, 0.5, 0.3, { noise: { type: "highpass", hz: 7000, q: 0.7, seconds: 0.12, gain: 0.5, repeats: [0.018] } }),
  56: { head: { hz: 562, modes: [[1, 1], [1.504, 0.9], [2.9, 0.25], [4.1, 0.2], [5.4, 0.12]], drop: 0, fall: 0.01, seconds: 0.28 }, contact: 0.25, click: 0.3, pan: 0.3, gain: 0.5 },
  75: { head: { hz: 2480, modes: [[1, 1], [2.71, 0.2]], drop: 0, fall: 0.01, seconds: 0.09 }, contact: 0.15, pan: -0.3, gain: 0.5 },
  70: { noise: { type: "bandpass", hz: 7000, q: 1.1, seconds: 0.07, gain: 0.7, rise: 0.012 }, contact: 0.5, pan: 0.35, gain: 0.5 },
};

/** The acoustic kit's pieces by note: the table `scripts/music/tones.mts hits` fits to recorded hits. */
export const ACOUSTIC_PIECES: Readonly<Record<number, Piece>> = KIT;

/** The note numbers a kit sounds. */
export const drumNotes = (kit: DrumsSpec["kit"] = "acoustic"): number[] => (kit === "808" || kit === "909" ? machineNotes(kit) : Object.keys(KIT).map(Number));

const CONTROL = 64;

interface Shared {
  spec: DrumsSpec;
  ctx: KernelContext;
  scratch: Float32Array;
  /** A cymbal's modes are the piece's own: the same metal every stroke, whatever the performance's seed. */
  metals: Map<number, Float64Array>;
  ringing: Map<string, Set<{ choke(): void }>>;
}

class DrumVoice implements Voice {
  private readonly piece: Piece;
  private readonly bank: ModalBank | null = null;
  private readonly pulse: Float32Array;
  private readonly sines: { phase: number; hz: number; gain: number; level: number; fall: number }[] = [];
  private bend = 0;
  private readonly bendFall: number = 1;
  private readonly noise: { filters: Biquad[]; level: number; fall: number; rise: number; starts: number[]; gain: number } | null = null;
  private click = 0;
  private readonly clickFilter: Biquad | null = null;
  private age = 0;
  private fade = -1;
  private gain = 1;
  private choked = false;
  private readonly pan: [number, number];
  private readonly random: () => number;
  private readonly amplitude: number;

  constructor(private readonly shared: Shared, note: NoteEvent, piece: Piece, key: number) {
    const { spec, ctx } = shared;
    const fs = ctx.sampleRate;
    this.piece = piece;
    const random = (this.random = noteRandom(ctx));
    const own = spec.pieces?.[key] ?? {};
    const s = strength(note);
    const tune = 2 ** ((number(spec.tune, 0) + number(own.tune, 0)) / 12);
    const ring = number(spec.decay, 1) * number(own.decay, 1) * (note.articulation === "muted" ? 0.3 : 1);
    this.amplitude = 0.5 * piece.gain * dbToGain(number(spec.gainDb, 0) + number(own.gainDb, 0)) * s ** number(spec.velocityCurve, 1.6);
    this.pan = panGains(own.pan ?? piece.pan * number(spec.width, 0.6));
    // The stick leaves sooner on a harder stroke: the pulse is shorter and reaches higher modes.
    this.pulse = contactPulse(piece.contact * 0.001 * fs * (2 * s + 0.2) ** -0.6 * (0.9 + 0.2 * random()), 0.15, random);
    const head = piece.head;
    if (head) {
      this.bend = head.drop * s * s * (0.9 + 0.2 * random());
      this.bendFall = Math.exp(-1 / (head.fall * fs));
      for (const [ratio, gain] of head.modes) {
        const hz = head.hz * tune * ratio;
        const seconds = (head.seconds * ring) / Math.sqrt(ratio);
        // The stroke's place on the head changes how much each mode gets.
        this.sines.push({ phase: 0, hz, gain: gain * (ratio === 1 ? 1 : 0.7 + 0.6 * random()) * Math.min(1, 1 / (hz * piece.contact * 0.0007 * (2 * s + 0.2) ** -0.6)), level: 1, fall: 10 ** (-3 / (seconds * fs)) });
      }
    }
    const metal = piece.metal;
    if (metal) {
      let places = shared.metals.get(key);
      if (!places) {
        const fixed = prng(0x9e3779b9 ^ (key * 2654435761));
        places = Float64Array.from({ length: metal.count }, () => fixed());
        places.sort();
        shared.metals.set(key, places);
      }
      this.bank = new ModalBank(metal.count + (metal.clear?.length ?? 0), fs);
      const span = Math.log(metal.high / metal.low);
      for (let i = 0; i < metal.count; i++) {
        const u = places[i]!;
        const hz = metal.low * tune * Math.exp(span * u);
        // More of a cymbal's sound is in its upper half, and every stroke excites the modes a little differently.
        this.bank.add(hz, ring * (metal.slow * (1 - u) + metal.fast * u), (0.25 + u) * (0.6 + 0.8 * random()) * 0.35);
      }
      for (const [hz, gain] of metal.clear ?? []) this.bank.add(hz * tune, ring * metal.slow, gain * (0.9 + 0.2 * random()));
    }
    const noise = piece.noise;
    if (noise) {
      const bright = noise.hz * (0.6 + 0.6 * s);
      const filters = [new Biquad(biquadCoefficients(noise.type, fs, Math.min(bright, fs * 0.45), noise.q))];
      if (noise.type === "highpass") filters.push(new Biquad(biquadCoefficients("highpass", fs, Math.min(bright, fs * 0.45), noise.q)));
      const seconds = noise.seconds * ring * (0.6 + 0.6 * s);
      this.noise = { filters, level: noise.rise ? 0 : 1, fall: 10 ** (-3 / (seconds * fs)), rise: noise.rise ? 1 / (noise.rise * fs) : 0, starts: (noise.repeats ?? []).map((t) => Math.round(t * fs * (0.85 + 0.3 * random()))), gain: noise.gain * (0.5 + 0.5 * s) };
    }
    if (piece.click) {
      this.click = piece.click * s;
      this.clickFilter = new Biquad(biquadCoefficients("bandpass", fs, Math.min(fs * 0.4, 1800 + 5000 * s), 0.7));
    }
    if (piece.group) {
      const set = shared.ringing.get(piece.group) ?? new Set();
      shared.ringing.set(piece.group, set);
      if (piece.chokes) for (const other of set) other.choke();
      set.add(this);
    }
  }

  /** A closing hi-hat stops the open one in a few hundredths of a second. */
  choke(): void {
    if (this.choked) return;
    this.choked = true;
    this.bank?.damp(0.04);
    if (this.noise) this.noise.fall = 10 ** (-3 / (0.03 * this.shared.ctx.sampleRate));
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  /** A drum rings on when the stick has left it: letting go of its key changes nothing. */
  release(): void {}

  private end(): false {
    if (this.piece.group) this.shared.ringing.get(this.piece.group)?.delete(this);
    return false;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const fs = this.shared.ctx.sampleRate;
    const scratch = this.shared.scratch;
    const random = this.random;
    const [pl, pr] = this.pan;
    const turn = (2 * Math.PI) / fs;
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      for (let i = 0; i < n; i++) scratch[i] = 0;
      let ringing = false;
      if (this.bank) ringing = this.bank.run(scratch, 0, n, this.pulse, this.age);
      if (this.sines.length > 0) {
        let bend = this.bend;
        const bendFall = this.bendFall;
        for (let k = 0; k < this.sines.length; k++) {
          const mode = this.sines[k]!;
          if (mode.level < 1e-5) continue;
          ringing = true;
          bend = this.bend;
          let phase = mode.phase, level = mode.level;
          const w = mode.hz * turn, fall = mode.fall, gain = mode.gain;
          for (let i = 0; i < n; i++) {
            phase += w * (1 + bend);
            bend *= bendFall;
            level *= fall;
            scratch[i] = scratch[i]! + Math.sin(phase) * level * gain;
          }
          mode.phase = phase % (2 * Math.PI);
          mode.level = level;
        }
        this.bend = bend;
      }
      const noise = this.noise;
      if (noise && (noise.level > 1e-5 || noise.rise > 0 || noise.starts.length > 0)) {
        ringing = true;
        for (let i = 0; i < n; i++) {
          if (noise.rise > 0) {
            noise.level += noise.rise;
            if (noise.level >= 1) noise.rise = 0;
          } else noise.level *= noise.fall;
          if (noise.starts.length > 0 && this.age + i >= noise.starts[0]!) {
            noise.starts.shift();
            noise.level = 1;
          }
          let v = (random() * 2 - 1) * noise.level;
          for (let f = 0; f < noise.filters.length; f++) v = noise.filters[f]!.tick(v);
          scratch[i] = scratch[i]! + v * noise.gain;
        }
      }
      if (this.clickFilter && this.age < 0.006 * fs) {
        ringing = true;
        const length = 0.006 * fs;
        for (let i = 0; i < n; i++) scratch[i] = scratch[i]! + this.clickFilter.tick(random() * 2 - 1) * this.click * Math.max(0, 1 - (this.age + i) / length) ** 2;
      }
      let g = this.amplitude * this.gain;
      let gStep = 0;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
        gStep = (this.amplitude * this.gain - g) / n;
      }
      for (let i = 0; i < n; i++) {
        const v = scratch[i]! * g;
        g += gStep;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      this.age += n;
      done += n;
      if (this.fade === 0 || !ringing) return this.end();
    }
    return true;
  }
}

/** One stroke of a drum machine's piece, placed and at its strength. */
class MachineVoice implements Voice {
  private readonly sound: MachineSound;
  private readonly pan: [number, number];
  private readonly amplitude: number;
  private fade = -1;
  private gain = 1;

  constructor(private readonly shared: Shared, note: NoteEvent, private readonly piece: MachinePiece, key: number) {
    const { spec, ctx } = shared;
    const own = spec.pieces?.[key] ?? {};
    const s = strength(note);
    const ring = number(spec.decay, 1) * number(own.decay, 1) * (note.articulation === "muted" ? 0.3 : 1);
    this.sound = new MachineSound(piece, { tune: number(spec.tune, 0) + number(own.tune, 0), ring, strength: s }, ctx.sampleRate, noteRandom(ctx));
    this.amplitude = 0.5 * piece.gain * dbToGain(number(spec.gainDb, 0) + number(own.gainDb, 0)) * s ** number(spec.velocityCurve, 1.6);
    this.pan = panGains(own.pan ?? piece.pan * number(spec.width, 0.6));
    if (piece.group) {
      const set = shared.ringing.get(piece.group) ?? new Set();
      shared.ringing.set(piece.group, set);
      if (piece.chokes) for (const other of set) other.choke();
      set.add(this);
    }
  }

  choke(): void {
    this.sound.choke();
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  /** A drum machine's voice rings on when its trigger has passed. */
  release(): void {}

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const scratch = this.shared.scratch;
    const [pl, pr] = this.pan;
    let done = 0;
    while (done < count) {
      const n = Math.min(MAX_BLOCK, count - done);
      const ringing = this.sound.run(scratch, n);
      let g = this.amplitude * this.gain, gStep = 0;
      if (this.fade >= 0) {
        const end = Math.max(0, this.fade - n);
        this.gain *= this.fade > 0 ? end / this.fade : 0;
        this.fade = end;
        gStep = (this.amplitude * this.gain - g) / n;
      }
      for (let i = 0; i < n; i++) {
        const v = scratch[i]! * g;
        g += gStep;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      done += n;
      if (this.fade === 0 || !ringing) {
        if (this.piece.group) this.shared.ringing.get(this.piece.group)?.delete(this);
        return false;
      }
    }
    return true;
  }
}

registerInstrument("drums", (raw, ctx) => {
  const spec = raw as DrumsSpec;
  const shared: Shared = { spec, ctx, scratch: new Float32Array(Math.max(CONTROL, MAX_BLOCK)), metals: new Map(), ringing: new Map() };
  return polyphonic({
    sampleRate: ctx.sampleRate,
    start(note) {
      const key = Math.round(note.pitch);
      if (spec.kit === "808" || spec.kit === "909") {
        const made = machinePiece(spec.kit, key);
        return made ? new MachineVoice(shared, note, made, key) : null;
      }
      const piece = KIT[key];
      return piece ? new DrumVoice(shared, note, piece, key) : null;
    },
  });
});
