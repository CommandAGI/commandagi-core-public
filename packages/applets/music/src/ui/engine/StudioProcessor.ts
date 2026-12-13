// What the music studio's audio thread runs: the sound kernel's block renderer, pulled 128 frames at a time. It is
// the one way the studio sounds, and its samples are the offline render's (`render`, before the master's loudness
// gain): a play from the song's start with no edit is the same samples, held by StudioProcessor.test.ts.
//
// Pure: no AudioWorklet global is named here. engine.worklet.ts wraps it; a test drives it directly.
//
//   the song (`song`)     → `update` on the renderer that plays: an edit is heard without a restart
//   the transport         → a renderer from `start` (play, seek), `cycle` (the cycle range), a short fade (stop)
//   a held key (`noteOn`) → a second renderer of the same parts with no notes, so a key sounds while stopped too
//   the master            → the master's effects and its limiter, block by block (no loudness gain: that needs the
//                           whole song, and the export applies it)
//   the meters            → peaks of each part and the master, and the kernel's loudness meter
import {
  BLOCK,
  LoudnessMeter,
  createRenderer,
  dbToGain,
  makeEffect,
  prng,
  seedOf,
  type Effect,
  type InstrumentSpec,
  type LoudnessReading,
  type NoteEvent,
  type Pcm,
  type Performance,
  type Renderer,
  type Separator,
} from "@commandagi/audio-core";
// The kinds register themselves when their files load: a bundler must not leave them out.
import "@commandagi/audio-core/instruments";
import "@commandagi/audio-core/effects";
import { withFrozen, type Frozen } from "./freeze";
import type { SeparationState } from "./separation";

export type ToProcessor =
  /** The song as it is now. `media` adds recordings by key. `position`: the seconds of this performance where the
   *  playhead is (a tempo change moves every time). */
  | { type: "song"; performance: Performance; frozen?: Frozen; media?: Record<string, Pcm>; position?: number }
  /** Play from `from` seconds. The song ends at `end`; with `cycle`, the playhead goes from `cycle.to` back to
   *  `cycle.from` (from beyond the range: from `end`). */
  | { type: "play"; from: number; end: number; cycle: { from: number; to: number } | null }
  /** The end and the cycle changed while it plays. */
  | { type: "bounds"; end: number; cycle: { from: number; to: number } | null }
  | { type: "stop" }
  /** A key goes down: on a part of the song, or on an instrument that is in no part (a preview). */
  | { type: "noteOn"; id: number; part?: string; instrument?: InstrumentSpec; pitch: number; vel: number }
  | { type: "noteOff"; id: number }
  /** Recordings the song no longer names (a frozen part that changed). */
  | { type: "forget"; media: string[] };

export interface EngineState {
  type: "state";
  playing: boolean;
  /** Seconds of the performance at the frame that sounds next. */
  position: number;
  /** Peaks since the last state, linear: the master after its chain, each part after its fader. */
  master: number;
  parts: Record<string, number>;
  /** The master's loudness since play began. Only when it has a new 100 ms block. */
  loudness?: LoudnessReading;
  /** The share of real time the last 100 ms of sound took to make. Over 1, the sound breaks up. */
  load: number;
  /** How many 100 ms spans since play began took longer to make than they last. */
  underruns: number;
  /** The song reached its end and the transport stopped. */
  ended?: boolean;
  /** The voice separation model's reads, once an effect has asked it (./separation.ts). */
  separation?: SeparationState;
}
export type FromProcessor = EngineState | { type: "error"; message: string };

/** The name the AudioWorklet registers the processor under. */
export const PROCESSOR = "commandagi-music-engine";
/** Frames of the fade when the transport stops or jumps: 11 ms. */
export const FADE = 512;
/** Blocks between two states: 21 ms at 48 kHz. */
const REPORT = 8;
/** Seconds a held key may sound with no note-off (a lost key-up). */
const HELD = 60;
/** The part of the keys' renderer that plays an instrument which is in no part. */
export const PREVIEW = "(preview)";

interface Leaving {
  renderer: Renderer;
  /** Frames of the fade still to make. Infinity: it rings out by itself (the song's end). */
  fade: number;
  frames: number;
}

/** The parts with nothing to play: what a held key sounds through. */
function keysOf(performance: Performance | null, preview: InstrumentSpec | null): Performance {
  const parts = (performance?.parts ?? []).map((part) => ({ ...part, notes: [], clips: [], controls: undefined }));
  if (preview) parts.push({ id: PREVIEW, instrument: preview, notes: [], clips: [], controls: undefined });
  return { tuningHz: performance?.tuningHz, seed: performance?.seed, duration: 0, parts, buses: performance?.buses, room: performance?.room };
}

export class StudioProcessor {
  private performance: Performance | null = null;
  private played: Performance | null = null;
  private media: Record<string, Pcm> = {};
  private main: Renderer | null = null;
  /** Frames of `main`'s fade-in still to make (it replaced a renderer that sounded). */
  private mainFade = 0;
  private leaving: Leaving[] = [];
  private keys: Renderer | null = null;
  private preview: InstrumentSpec | null = null;
  private readonly held = new Map<number, { part: string; note: NoteEvent }>();
  private end = 0;
  private cycle: { from: number; to: number } | null = null;
  private master: Effect[] = [];
  private masterKey = "null";

  private readonly a = new Float32Array(BLOCK);
  private readonly b = new Float32Array(BLOCK);
  private stems: Record<string, [Float32Array, Float32Array]> = {};
  private gains: Record<string, number> = {};
  private peaks: Record<string, number> = {};
  private masterPeak = 0;
  private readonly meter: LoudnessMeter;
  private readonly meterBlock: [Float32Array, Float32Array];
  private meterAt = 0;
  private fresh = false;
  private blocks = 0;
  private spent = 0;
  private window = 0;
  private windowSpent = 0;
  private load = 0;
  private underruns = 0;
  private ended = false;

  constructor(
    readonly sampleRate: number,
    private readonly post: (message: FromProcessor) => void,
    private readonly now: () => number = Date.now,
    /** The voice separation model for `voiceRemove` and `voiceIsolate` (engine.worklet.ts gives the worker's), and
     *  what to say of it. None: they are classical. */
    private readonly separation: { separator: Separator; state(): SeparationState | null } | null = null,
  ) {
    this.meter = new LoudnessMeter(sampleRate);
    const n = Math.round(sampleRate / 10);
    this.meterBlock = [new Float32Array(n), new Float32Array(n)];
  }

  receive(message: ToProcessor): void {
    try {
      switch (message.type) {
        case "song":
          return this.song(message);
        case "play":
          this.end = message.end;
          this.cycle = message.cycle;
          return this.start(message.from, false);
        case "bounds":
          this.end = message.end;
          this.cycle = message.cycle;
          return;
        case "stop":
          return this.leave();
        case "noteOn":
          return this.noteOn(message);
        case "forget": {
          const media = { ...this.media };
          for (const key of message.media) delete media[key];
          this.media = media;
          return;
        }
        case "noteOff": {
          const key = this.held.get(message.id);
          this.held.delete(message.id);
          if (key) this.keys?.noteOff(key.part, key.note);
          return;
        }
      }
    } catch (error) {
      this.post({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  private song(message: Extract<ToProcessor, { type: "song" }>) {
    if (message.media) this.media = { ...this.media, ...message.media };
    const played = withFrozen(message.performance, message.frozen ?? {}, this.sampleRate);
    if (this.main) {
      // A renderer that refuses the change (its wiring changed) is replaced at the playhead, under a fade.
      const seconds = message.position ?? Math.max(0, this.main.position - this.main.latency) / this.sampleRate;
      if (!this.main.update(played, { media: message.media, position: message.position === undefined ? undefined : message.position + this.main.latency / this.sampleRate })) {
        const before = this.played;
        this.played = played;
        try {
          this.start(seconds, true);
        } catch (error) {
          this.played = before;
          throw error;
        }
      }
    }
    this.performance = message.performance;
    this.played = played;
    this.setKeys();
    this.setMaster();
    this.stems = {};
    this.gains = {};
    for (const part of played.parts) {
      this.stems[part.id] = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
      this.gains[part.id] = part.mute ? 0 : dbToGain(part.gainDb ?? 0);
    }
  }

  /** The renderer a held key sounds through follows the song. It is made with the song, so that a kind that does
   *  not exist or a recording that is missing is said at once and not at the first note. */
  private setKeys() {
    const keys = keysOf(this.performance, this.preview);
    if (this.keys?.update(keys, { media: this.media })) return;
    if (this.keys) this.leaving.push({ renderer: this.keys, fade: FADE, frames: 0 });
    this.held.clear();
    this.keys = null;
    this.keys = createRenderer(keys, { sampleRate: this.sampleRate, media: this.media, ...this.separated() });
  }

  private separated(): { separator?: Separator } {
    return this.separation ? { separator: this.separation.separator } : {};
  }

  private setMaster() {
    const master = this.performance?.master;
    const key = JSON.stringify(master ?? null);
    if (key === this.masterKey) return;
    const ctx = { sampleRate: this.sampleRate, tuningHz: this.performance?.tuningHz ?? 440, media: this.media, random: prng(seedOf(this.performance?.seed ?? 0, "master")) };
    const chain = master ? (master.effects ?? []).filter((spec) => !spec.bypass).map((spec) => makeEffect(spec, ctx)) : [];
    if (master) chain.push(makeEffect({ kind: "limiter", ceilingDb: master.ceilingDb ?? -1 }, ctx));
    this.master = chain;
    this.masterKey = key;
  }

  private start(from: number, fadeIn: boolean) {
    if (!this.played) return;
    const next = createRenderer(this.played, { sampleRate: this.sampleRate, media: this.media, start: Math.max(0, from), ...this.separated() });
    const sounded = this.main !== null;
    this.leave();
    this.main = next;
    this.mainFade = fadeIn || sounded ? FADE : 0;
    this.ended = false;
    if (!sounded) {
      // Loudness counts from where play begins.
      this.meter.reset();
      this.meterAt = 0;
      this.underruns = 0;
    }
  }

  private leave() {
    if (this.main) this.leaving.push({ renderer: this.main, fade: FADE, frames: 0 });
    this.main = null;
  }

  private noteOn(message: Extract<ToProcessor, { type: "noteOn" }>) {
    if (message.instrument && JSON.stringify(message.instrument) !== JSON.stringify(this.preview)) {
      this.preview = message.instrument;
      this.setKeys();
    }
    const part = message.instrument ? PREVIEW : message.part;
    if (part === undefined || !this.keys) return;
    const note: NoteEvent = { t: 0, dur: HELD, pitch: message.pitch, vel: message.vel };
    if (this.keys.noteOn(part, note)) this.held.set(message.id, { part, note });
  }

  /** The next 128 frames. */
  process(left: Float32Array, right: Float32Array): void {
    const began = this.now();
    const frames = left.length;
    const { a, b } = this;
    left.fill(0);
    right.fill(0);
    if (this.main && !this.cycle && this.main.position - this.main.latency >= this.end * this.sampleRate) {
      // The song's end: the transport stops, and what still sounds rings out.
      this.leaving.push({ renderer: this.main, fade: Infinity, frames: 0 });
      this.main = null;
      this.ended = true;
    }
    const main = this.main;
    if (main) {
      // Where the playhead turns: at the cycle's end while it is before it, else at the song's end.
      // The renderer turns where it reads the notes, which is `latency` frames ahead of what sounds.
      if (this.cycle) {
        const at = main.position / this.sampleRate;
        main.cycle({ at: at < this.cycle.to ? this.cycle.to : Math.max(this.end, at), to: this.cycle.from });
      } else main.cycle(null);
      main.process(a, b, frames, this.stems);
      if (this.mainFade > 0) {
        for (let i = 0; i < frames; i++) {
          const g = Math.min(1, 1 - (this.mainFade - i - 1) / FADE);
          left[i] = a[i]! * g;
          right[i] = b[i]! * g;
        }
        this.mainFade = Math.max(0, this.mainFade - frames);
      } else {
        left.set(a.subarray(0, frames));
        right.set(b.subarray(0, frames));
      }
      for (const id in this.stems) {
        const [l, r] = this.stems[id]!;
        let peak = 0;
        for (let i = 0; i < frames; i++) {
          const v = Math.max(Math.abs(l[i]!), Math.abs(r[i]!));
          if (v > peak) peak = v;
        }
        peak *= this.gains[id] ?? 1;
        if (peak > (this.peaks[id] ?? 0)) this.peaks[id] = peak;
      }
    }
    for (let k = 0; k < this.leaving.length; k++) {
      const one = this.leaving[k]!;
      one.renderer.cycle(null);
      one.renderer.process(a, b, frames);
      one.frames += frames;
      if (one.fade === Infinity) {
        for (let i = 0; i < frames; i++) {
          left[i] = left[i]! + a[i]!;
          right[i] = right[i]! + b[i]!;
        }
        if (!one.renderer.active() || one.frames > 20 * this.sampleRate) one.fade = FADE;
        continue;
      }
      for (let i = 0; i < frames; i++) {
        const g = Math.max(0, (one.fade - i - 1) / FADE);
        left[i] = left[i]! + a[i]! * g;
        right[i] = right[i]! + b[i]! * g;
      }
      one.fade -= frames;
      if (one.fade <= 0) this.leaving.splice(k--, 1);
    }
    if (this.keys?.active()) {
      this.keys.process(a, b, frames);
      for (let i = 0; i < frames; i++) {
        left[i] = left[i]! + a[i]!;
        right[i] = right[i]! + b[i]!;
      }
    }
    for (const effect of this.master) effect.process(left, right, frames);

    let peak = 0;
    for (let i = 0; i < frames; i++) {
      const v = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
      if (v > peak) peak = v;
    }
    if (peak > this.masterPeak) this.masterPeak = peak;
    if (this.main) this.measure(left, right, frames);

    const took = this.now() - began;
    this.spent += took;
    this.windowSpent += took;
    this.window += frames;
    if (this.window >= this.sampleRate / 10) {
      this.load = this.windowSpent / ((this.window / this.sampleRate) * 1000);
      if (this.load > 1 && this.main) this.underruns++;
      this.window = 0;
      this.windowSpent = 0;
    }
    if (++this.blocks % REPORT === 0 || this.ended) this.report();
  }

  private measure(left: Float32Array, right: Float32Array, frames: number) {
    const [l, r] = this.meterBlock;
    for (let i = 0; i < frames; i++) {
      l[this.meterAt] = left[i]!;
      r[this.meterAt] = right[i]!;
      if (++this.meterAt === l.length) {
        this.meter.push(this.meterBlock);
        this.meterAt = 0;
        this.fresh = true;
      }
    }
  }

  private report() {
    const main = this.main;
    const state: EngineState = {
      type: "state",
      playing: main !== null,
      position: main ? Math.max(0, main.position - main.latency) / this.sampleRate : 0,
      master: this.masterPeak,
      parts: this.peaks,
      load: this.load,
      underruns: this.underruns,
    };
    if (this.fresh) state.loudness = this.meter.reading();
    if (this.ended) state.ended = true;
    const separation = this.separation?.state();
    if (separation) state.separation = separation;
    this.fresh = false;
    this.ended = false;
    this.masterPeak = 0;
    this.peaks = {};
    this.post(state);
  }
}
