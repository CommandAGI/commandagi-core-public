// Freezing: a part that costs too much to play live is rendered once, off the audio thread, and played from that
// recording. The recording is the part after its own effects (its stem), so its fader, its place, its sends and its
// bus stay live. Pure: the worker renders with `StemJob`, the audio thread plays `withFrozen(...)`.
//
// Rule: a frozen part is the same samples as the live part. For that the frozen part must be the live part to the
// renderer in three things, beside its sound: it is as late (its effects' latency), it wakes and sleeps at the same
// blocks (the room's late field and the buses keep time by the blocks they are given), and it rings as long. The
// recording is kept with its latency in it, played only over the blocks where the part sounded, and followed by one
// effect, `frozen`, that changes nothing and states the latency and the tail. `freeze.test.ts` holds the rule, and
// says where it does not hold to the sample.
import { BLOCK, measuredTable, createRenderer, makeEffect, registerEffect, type AudioClip, type Part, type Pcm, type Performance, type Renderer } from "@commandagi/audio-core";

/** A frozen part's recording: its key in the media, the spans of frames where the part sounded, and the latency and
 *  ring (in frames) of the effects it holds. */
export interface FrozenPart {
  src: string;
  spans: readonly (readonly [number, number])[];
  latency: number;
  ring: number;
}
export type Frozen = Readonly<Record<string, FrozenPart>>;

/** The effect that stands where a frozen part's effects stood: it changes nothing, and says how late the recording
 *  is and how long the part rings, so the renderer treats the part as it treated it live. */
export const FROZEN = "frozen";
registerEffect(FROZEN, (spec) => ({ latency: spec.latency as number, tail: spec.tail as number, process() {} }));

/** The performance the audio thread plays: each frozen part is its recording, with the part's own mix. */
export function withFrozen(performance: Performance, frozen: Frozen, sampleRate: number): Performance {
  if (Object.keys(frozen).length === 0) return performance;
  return {
    ...performance,
    parts: performance.parts.map((part): Part => {
      const held = frozen[part.id];
      if (held === undefined) return part;
      // The live part is awake for its ring after it last sounded, and its effects' tails sound then. The recording
      // plays over the blocks that hold those tails, and the `frozen` effect's tail makes up the count (under zero
      // when the last block is not whole), so the part sleeps at the block where the live part sleeps.
      const whole = Math.floor((held.ring - held.latency) / BLOCK);
      const rest = held.ring - held.latency - whole * BLOCK;
      const blocks = rest > 0 ? whole + 1 : whole;
      const clips: AudioClip[] = [];
      let from = -1, to = -1;
      for (const [a, b] of held.spans) {
        if (a > to) {
          if (to > from) clips.push({ t: from / sampleRate, src: held.src, offset: from / sampleRate, dur: (to - from) / sampleRate });
          from = a;
        }
        to = Math.max(to, b + blocks * BLOCK);
      }
      if (to > from) clips.push({ t: from / sampleRate, src: held.src, offset: from / sampleRate, dur: (to - from) / sampleRate });
      // Half a frame under the count: the renderer takes the ceiling of seconds × rate.
      const effects = [{ kind: FROZEN, latency: held.latency, tail: rest > 0 ? (rest - BLOCK - 0.5) / sampleRate : 0 }];
      return { id: part.id, name: part.name, clips, effects, gainDb: part.gainDb, pan: part.pan, place: part.place, sends: part.sends, out: part.out, mute: part.mute };
    }),
  };
}

/** What a part's recording depends on: when this text changes, the part is frozen again. */
export function stemKey(performance: Performance, part: Part): string {
  return JSON.stringify([performance.tuningHz ?? 440, performance.seed ?? 0, performance.beats ?? null, performance.duration, part.id, part.instrument ?? null, part.notes ?? [], part.clips ?? [], part.controls ?? null, part.effects ?? []]);
}

/** The part alone, with nothing after its effects: no fader, no place, no bus, no room. `awake` frames are added
 *  to its ring, so that it sleeps when it sleeps in the song (an effect that moves by itself keeps its time). */
function alone(performance: Performance, part: Part, awake: number, sampleRate: number): Performance {
  const effects = [...(part.effects ?? []), { kind: FROZEN, latency: 0, tail: awake > 0 ? (awake - 0.5) / sampleRate : 0 }];
  return {
    tuningHz: performance.tuningHz,
    seed: performance.seed,
    ...(performance.beats ? { beats: performance.beats } : {}),
    duration: performance.duration,
    parts: [{ id: part.id, instrument: part.instrument, notes: part.notes, clips: part.clips, controls: part.controls, effects }],
  };
}

/** Seconds a stem may ring after the music's end before it is cut. */
const RING = 30;

/** One part's stem, made a step at a time so that a worker can stop between steps. */
export class StemJob {
  private readonly renderer: Renderer;
  private readonly id: string;
  private left: Float32Array;
  private right: Float32Array;
  private done = 0;
  private readonly music: number;
  private readonly limit: number;
  private ended = false;
  private readonly spans: [number, number][] = [];
  private readonly ring: number;

  constructor(performance: Performance, partId: string, options: { sampleRate: number; media: Readonly<Record<string, Pcm>> }) {
    const part = performance.parts.find((p) => p.id === partId);
    if (!part) throw new Error(`the performance has no part "${partId}"`);
    this.id = partId;
    // The ring of the part's effects as the renderer counts it: their tails, then their latency.
    const effects = (part.effects ?? []).filter((spec) => !spec.bypass).map((spec) => makeEffect(spec, { sampleRate: options.sampleRate, tuningHz: performance.tuningHz ?? 440, media: options.media, random: () => 0 }));
    this.ring = Math.ceil(effects.reduce((sum, effect) => sum + (effect.tail ?? 0), 0) * options.sampleRate) + effects.reduce((sum, effect) => sum + (effect.latency ?? 0), 0);
    // In the song the part is awake longer than its effects ring: for its place's ring and its wait.
    let awake = 0;
    try {
      awake = Math.max(0, createRenderer(performance, options).ringing(partId) - this.ring);
    } catch {
      // A song that cannot be made is the audio thread's to say; the stem is the part alone.
    }
    this.renderer = createRenderer(alone(performance, part, awake, options.sampleRate), options);
    this.music = Math.round(performance.duration * options.sampleRate) + this.renderer.latency;
    this.limit = this.music + RING * options.sampleRate;
    this.left = new Float32Array(this.music + BLOCK * 64);
    this.right = new Float32Array(this.left.length);
  }

  /** 0..1 of the music's length. */
  get progress(): number {
    return this.music <= 0 ? 1 : Math.min(1, this.done / this.music);
  }

  /** Renders up to `frames` more frames. True: the stem is whole. */
  step(frames: number): boolean {
    const mixLeft = new Float32Array(BLOCK), mixRight = new Float32Array(BLOCK);
    for (let made = 0; made < frames && !this.ended; made += BLOCK) {
      if (this.done >= this.music && (!this.renderer.active() || this.done >= this.limit)) {
        this.ended = true;
        break;
      }
      if (this.done + BLOCK > this.left.length) {
        const grow = (buffer: Float32Array) => {
          const bigger = new Float32Array(buffer.length * 2);
          bigger.set(buffer);
          return bigger;
        };
        this.left = grow(this.left);
        this.right = grow(this.right);
      }
      this.renderer.process(mixLeft, mixRight, BLOCK, { [this.id]: [this.left.subarray(this.done, this.done + BLOCK), this.right.subarray(this.done, this.done + BLOCK)] });
      if (this.renderer.sounding(this.id)) {
        const last = this.spans[this.spans.length - 1];
        if (last && last[1] === this.done) last[1] = this.done + BLOCK;
        else this.spans.push([this.done, this.done + BLOCK]);
      }
      this.done += BLOCK;
    }
    return this.ended;
  }

  /** The stem by the renderer's frames (its effects' latency is in it), and what `withFrozen` needs beside it. */
  result(): { pcm: Pcm; part: Omit<FrozenPart, "src"> } {
    return {
      pcm: { sampleRate: this.renderer.sampleRate, channels: [this.left.slice(0, this.done), this.right.slice(0, this.done)] },
      part: { spans: this.spans.map(([a, b]) => [a, b] as const), latency: this.renderer.latency, ring: this.ring },
    };
  }
}

/** A whole stem at once (a test, or a caller with nothing to wait for). */
export function renderStem(performance: Performance, partId: string, options: { sampleRate: number; media: Readonly<Record<string, Pcm>> }) {
  const job = new StemJob(performance, partId, options);
  while (!job.step(1 << 16));
  return job.result();
}

/**
 * The share of one core's real time that one voice of each kind takes at 48 kHz: three times what `speed.test.ts`
 * measured on 2026-11-11, 2026-11-12 and 2026-11-13 (the measured kind, and the stack of four of its violins) for the kind's heaviest preset (a 20-core workstation; a laptop's core is
 * slower). A stack's voice is one note of all its layers. The audio thread reports its true load, and `scale` in
 * `chooseFrozen` carries it, so these only choose which parts to freeze before the song has played.
 */
export const VOICE_SHARE: Readonly<Record<string, number>> = {
  string: 0.0075,
  modal: 0.0045,
  wind: 0.0065,
  additive: 0.0025,
  measured: 0.031,
  fm: 0.0075,
  subtractive: 0.007,
  sampler: 0.007,
  drums: 0.021,
  wavetable: 0.013,
  granular: 0.045,
  stack: 0.2,
  fx: 0.03,
};
/** Seconds a voice of each kind still sounds, and costs, after its note's end. */
const RINGS: Readonly<Record<string, number>> = { string: 1.5, modal: 1.5, wind: 0.2, additive: 0.3, fm: 0.5, subtractive: 0.5, sampler: 0.5, drums: 0.6, wavetable: 0.5, granular: 2, stack: 1.5, fx: 0.4 };
/** A measured instrument rings by what it is: a held tone (bowed, blown) stops soon after its note's end, a struck one rings. */
function ringOf(instrument: Part["instrument"]): number {
  if (instrument?.kind !== "measured") return RINGS[instrument?.kind ?? ""] ?? 0.5;
  const table = typeof instrument.table === "string" ? measuredTable(instrument.table) : undefined;
  return (table?.held ?? instrument.held) === true ? 0.25 : 1.5;
}
/** The share of real time of one effect, by the same measure: the kinds that take more than the rest. */
const EFFECT_SHARE: Readonly<Record<string, number>> = {
  saturate: 0.18, exciter: 0.18, convolve: 0.065, reverb: 0.05, multiband: 0.025, chorus: 0.015, phaser: 0.014, deesser: 0.011, flanger: 0.008, transient: 0.008, compressor: 0.006,
  // Three times the share of one instance with its defaults, 10 s of noise in blocks of 128 (2026-11-12, docs/music.md
  // § the cost of each kind).
  clipper: 0.16, waveshape: 0.15, shimmer: 0.13, declick: 0.097, pitchShift: 0.067, autotune: 0.043, denoise: 0.043, harmonizer: 0.041, vocoder: 0.04, dehum: 0.018, rotary: 0.013, lofi: 0.01, spectralFreeze: 0.008,
  voiceRemove: 0.18, voiceIsolate: 0.18,
};
const OTHER_EFFECT = 0.003;

/** The most voices of a part that sound at once. */
export function polyphony(part: Part): number {
  const ring = ringOf(part.instrument);
  const edges: [number, number][] = [];
  for (const note of part.notes ?? []) edges.push([note.t, 1], [note.t + note.dur + ring, -1]);
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, most = 0;
  for (const [, change] of edges) most = Math.max(most, (now += change));
  return most;
}

/** The share of one core's real time that freezing a part takes off the audio thread, at the part's busiest. A part
 *  that is only recordings and has no effects is 0. */
export function partLoad(part: Part): number {
  if (part.mute) return 0;
  const effects = (part.effects ?? []).reduce((sum, effect) => sum + (effect.bypass ? 0 : (EFFECT_SHARE[effect.kind] ?? OTHER_EFFECT)), 0);
  return (part.instrument ? polyphony(part) * (VOICE_SHARE[part.instrument.kind] ?? 0.01) : 0) + effects;
}

/** The share of real time the audio thread may be expected to take before a part is frozen. */
export const LIVE_BUDGET = 0.5;

/** The parts to freeze so that the rest is expected to fit the budget: the heaviest first. `scale` is the audio
 *  thread's measured load over the expected one (1 before it has played). */
export function chooseFrozen(performance: Performance, budget = LIVE_BUDGET, scale = 1): string[] {
  const loads = performance.parts.map((part) => ({ id: part.id, load: partLoad(part) * scale, listens: (part.effects ?? []).some((effect) => typeof effect.sidechain === "string") })).sort((a, b) => b.load - a.load);
  let total = loads.reduce((sum, part) => sum + part.load, 0);
  const chosen: string[] = [];
  for (const part of loads) {
    if (total <= budget || part.load <= 0) break;
    // A part that listens to another is played live: alone in its stem, its key would be silence.
    if (part.listens) continue;
    chosen.push(part.id);
    total -= part.load;
  }
  return chosen;
}
