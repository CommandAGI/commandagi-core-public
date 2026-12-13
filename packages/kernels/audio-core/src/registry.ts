// The kinds of instrument and effect, each registered once by its `kind`. The renderer knows no kind by name.
import type { EffectSpec, InstrumentSpec, NoteEvent, Pcm } from "./performance";
import type { Separator } from "./separation/model";

export interface KernelContext {
  sampleRate: number;
  tuningHz: number;
  media: Readonly<Record<string, Pcm>>;
  /** A stream of numbers in [0, 1) of this instrument's or effect's own, made from the performance's seed. */
  random: () => number;
  /** Seconds of each beat of the song (`Performance.beats`). None: 120 beats a minute from 0. */
  beats?: readonly number[];
  /** How many instruments this one is inside (a stack's layer, a granular source). A preset that holds itself is
   *  refused at a depth of four. */
  depth?: number;
  /** The voice separation model (`voiceRemove`, `voiceIsolate` with `method: "model"`): given by whoever runs the
   *  kernel where the model is (separation/model.ts). None: those effects use the classical method. */
  separator?: Separator;
}

/** Reads a part's control at a frame of the performance. A control the part does not give is `fallback`. */
export type ControlReader = (name: string, frame: number, fallback: number) => number;

/** One part's sound source. The renderer calls `noteOn` for every note that starts in the next block, then
 *  `process`. A note starts at its exact frame, not at the block's edge. */
export interface Instrument {
  /** `frame` is the onset's sample index in the performance. The note's `dur` is known here. */
  noteOn(note: NoteEvent, frame: number): void;
  /** The player lets go, at `frame`, of a note whose end was not known at its `noteOn` (a key held in the studio:
   *  it was given a long `dur`). `note` is the object `noteOn` took. An instrument without this plays the `dur`. */
  noteOff?(note: NoteEvent, frame: number): void;
  /** Adds `frames` samples from `startFrame` into the two buffers (index 0 is `startFrame`). */
  process(left: Float32Array, right: Float32Array, startFrame: number, frames: number, control: ControlReader): void;
  /** True while a voice still sounds, so the render does not cut a tail. */
  active(): boolean;
}

/** The performance's frame of sample `i` of the block an effect is given. */
export type FrameReader = (i: number) => number;

/** The sound an effect listens to beside the sound it changes: the same frames of the part or bus its spec's
 *  `sidechain` names, after that one's own effects and before its fader. */
export type SidechainKey = readonly [Float32Array, Float32Array];

/** Changes a block in place. State (a delay line, an envelope) lives in the effect between blocks. */
export interface Effect {
  /** `at` gives the performance's time: an effect reads a curve of its spec there, because the blocks it is given
   *  are not the performance's time (a part sleeps, a cycle turns, a position moves). An effect that is run alone
   *  (the master chain) gets none, and counts the frames it is given from 0.
   *
   *  `key` is given when the spec names a `sidechain`. An effect that listens and is given no key listens to its
   *  own input. */
  process(left: Float32Array, right: Float32Array, frames: number, at?: FrameReader, key?: SidechainKey): void;
  /** Seconds the effect still sounds after its input stops. */
  tail?: number;
  /** Frames the output is late. The renderer delays the other paths by the same amount. */
  latency?: number;
}

export type InstrumentFactory = (spec: InstrumentSpec, ctx: KernelContext) => Instrument;
export type EffectFactory = (spec: EffectSpec, ctx: KernelContext) => Effect;

const instruments = new Map<string, InstrumentFactory>();
const effects = new Map<string, EffectFactory>();

function register<F>(map: Map<string, F>, what: string, kind: string, factory: F) {
  if (map.has(kind)) throw new Error(`${what} kind "${kind}" is registered twice`);
  map.set(kind, factory);
}

export const registerInstrument = (kind: string, factory: InstrumentFactory) => register(instruments, "instrument", kind, factory);
export const registerEffect = (kind: string, factory: EffectFactory) => register(effects, "effect", kind, factory);
export const instrumentKinds = () => [...instruments.keys()].sort();
export const effectKinds = () => [...effects.keys()].sort();

export function makeInstrument(spec: InstrumentSpec, ctx: KernelContext): Instrument {
  const factory = instruments.get(spec.kind);
  if (!factory) throw new Error(`no instrument kind "${spec.kind}" (kinds: ${instrumentKinds().join(", ")})`);
  return factory(spec, ctx);
}

export function makeEffect(spec: EffectSpec, ctx: KernelContext): Effect {
  const factory = effects.get(spec.kind);
  if (!factory) throw new Error(`no effect kind "${spec.kind}" (kinds: ${effectKinds().join(", ")})`);
  return factory(spec, ctx);
}

/** mulberry32: small, fast, and the same on every machine. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed of one named thing's own (a part's id, an effect's place), from the performance's seed. */
export function seedOf(seed: number, name: string): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}
