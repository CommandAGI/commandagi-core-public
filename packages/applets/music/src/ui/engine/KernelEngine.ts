// The music studio's engine, on the page: it gives the song (a kernel `Performance`) to the audio thread, runs the
// transport in beats, reads the sound files the song names, freezes the parts that are too heavy to play live, and
// exports the song as a WAV. It makes no sound itself: the sound kernel does, on the audio thread
// (StudioProcessor.ts), and what plays is what the offline render writes.
//
// The browser is behind `EngineHost` (browserHost.ts: the AudioContext, the AudioWorklet, the worker), so a test
// runs this file and the audio thread's code together with no browser.
import { beatsToSeconds as beatsToSecondsOf, secondsToBeats, type TempoMap } from "@commandagi/time";
import { presets, type EffectSpec, type InstrumentSpec, type LoudnessReading, type Part, type Pcm, type Performance } from "@commandagi/audio-core";
import type { OpGraph } from "@commandagi/document/graph";
import { beatsPerBar, constantTempo, songBeats, tempoAt } from "../../audio";
import { mediaOf, performanceOf } from "../../performance";
import type { RenderAudioOptions } from "../../project";
import type { SoundFile } from "../../sound";
import type { MasterParams } from "../../types";
import { LIVE_BUDGET, chooseFrozen, partLoad, stemKey, type Frozen, type FrozenPart } from "./freeze";
import type { FromWorker, ToWorker } from "./renderJobs";
import type { SeparationState } from "./separation";
import type { FromProcessor, ToProcessor } from "./StudioProcessor";

export interface TransportState {
  playing: boolean;
  /** Current playhead in beats. */
  positionBeats: number;
  /** The tempo in force at the playhead, in bpm: a readout. The authority is the master's map. */
  tempo: number;
  bars: number;
  beatsPerBar: number;
  metronome: boolean;
  loop: boolean;
  /** Why a part of the song does not sound, or why nothing does. */
  problem?: Problem;
  /** The audio thread takes longer to make the sound than the sound lasts, and no part is left to freeze. */
  overloaded?: boolean;
  /** How the voice separation model's reads go, once a voice effect asked it (./separation.ts). */
  separation?: SeparationState;
}
/** What the transport says when the song cannot sound whole: the sound files it names that are not beside it; what
 *  the sound kernel refused (its own words); or that the browser's audio did not start. */
export type Problem = { missing: string[] } | { refused: string } | { silent: true };
export type TransportListener = (s: TransportState) => void;

/** Reads a sound file a song names by a path relative to it (`src`): the studio's `readSibling`. */
export type SoundLoader = (src: string) => Promise<ArrayBuffer | Uint8Array | null>;

/** The audio thread, once it runs. */
export interface AudioPort {
  post(message: ToProcessor): void;
  /** Asks the audio to run: a browser holds it until a person's gesture. */
  resume(): void;
  /** Milliseconds from a block's last sample to the loudspeaker, as the browser reports it. */
  outputLatency(): number;
  close(): void;
}

/** What the engine needs of the browser. */
export interface EngineHost {
  /** The audio thread's sample rate: the offline render's, so the two are the same samples. */
  readonly sampleRate: number;
  /** Starts the audio thread (a person's gesture allows it), or resumes it. */
  open(receive: (message: FromProcessor) => void): Promise<AudioPort>;
  decode(bytes: ArrayBuffer): Promise<Pcm>;
  worker(receive: (message: FromWorker) => void): { post(message: ToWorker): void; end(): void };
  /** Calls `tick` for every frame the page draws, until the returned function is called. */
  frames(tick: () => void): () => void;
  /** A clock in milliseconds. */
  now(): number;
  later(run: () => void, ms: number): () => void;
}

/** A render of the song: the mix's file, then each stem's; and its measured facts (seconds, LUFS, true peak, the
 *  master's notes), as the `renderAudio` operation answers them. */
export interface Rendering {
  files: SoundFile[];
  facts: Record<string, unknown>;
}

/** The part the metronome plays: no song has it, and no export. */
export const METRONOME = "(metronome)";
/** Seconds of sustained overload before the transport says so, or before a part more is frozen. */
const PATIENCE = 1;

/** The performance with what names a missing recording taken out: the rest of the song still plays. */
export function withoutMissing(performance: Performance, missing: ReadonlySet<string>): Performance {
  if (missing.size === 0) return performance;
  const lost = (part: Part) => mediaOf({ duration: 0, parts: [part] }).some((src) => missing.has(src));
  const names = (effect: EffectSpec) => lost({ id: "", effects: [effect] });
  return {
    ...performance,
    parts: performance.parts.map((part): Part => ({
      ...part,
      clips: part.clips?.filter((clip) => !missing.has(clip.src)),
      instrument: part.instrument && lost({ id: "", instrument: part.instrument }) ? undefined : part.instrument,
      effects: part.effects?.filter((effect) => !names(effect)),
    })),
    buses: performance.buses?.map((bus) => ({ ...bus, effects: bus.effects?.filter((effect) => !names(effect)) })),
    master: performance.master && { ...performance.master, effects: performance.master.effects?.filter((effect) => !names(effect)) },
  };
}

export class KernelEngine {
  private port: AudioPort | null = null;
  private opening: Promise<AudioPort> | null = null;
  private performance: Performance | null = null;
  private master: MasterParams = { name: "Master", volumeDb: 0, tempo: constantTempo(120), timeSig: { num: 4, den: 4 }, bars: 8 };
  private loader: SoundLoader | null = null;
  /** Each recording the song names, by `src`: decoded, or null when it cannot be read. */
  private readonly media = new Map<string, Promise<Pcm | null>>();
  private readonly decoded = new Map<string, Pcm>();
  private readonly sent = new Set<string>();
  private readonly missing = new Set<string>();
  /** Counts the songs given, so that a song whose files were still being read is not sent over a later one. */
  private generation = 0;

  private playing = false;
  private metronome = false;
  private loop = true;
  private pausedAt = 0;
  /** The audio thread's last word on where the playhead is: seconds of the performance, and when it was said. */
  private heard: { seconds: number; at: number } | null = null;
  private stopFrames: (() => void) | null = null;
  private readonly listeners = new Set<TransportListener>();
  private peaks: { master: number; tracks: Record<string, number> } = { master: 0, tracks: {} };
  private reading: LoudnessReading | null = null;
  private problem: Problem | undefined;
  private separation: SeparationState | undefined;
  /** The count of the last song the audio thread was given. */
  private posted = -1;
  private load = 0;
  private overSince: number | null = null;
  private overloaded = false;

  private jobs: { post(message: ToWorker): void; end(): void } | null = null;
  private nextJob = 1;
  private readonly workerMedia = new Set<string>();
  /** The stems made, by part: the key of what each holds. */
  private readonly stems = new Map<string, { key: string; part: FrozenPart }>();
  private readonly freezing = new Map<string, { key: string; job: number }>();
  /** The audio thread's measured load over the expected one. */
  private scale = 1;
  private rendering: { job: number; resolve(result: Rendering): void; reject(error: Error): void; progress?: (done: number) => void } | null = null;
  private nextKey = 1;
  private readonly timers = new Set<() => void>();
  private disposed = false;

  constructor(private readonly host: EngineHost) {}

  // ── the song ──
  /** How the engine reads a sound file a song names by path. */
  setLoader(loader: SoundLoader | null) {
    if (loader === this.loader) return;
    this.loader = loader;
    // A file that could not be read may be readable now.
    for (const src of this.missing) this.media.delete(src);
    this.missing.clear();
  }

  /** The song as it is now: what the kernel renders, and the song's clock (tempo, bar, length, cycle range). An
   *  edit is heard without a restart of the transport. */
  setSong(performance: Performance | null, master: MasterParams) {
    const before = this.master;
    const beat = this.currentBeat();
    this.performance = performance;
    this.master = master;
    // A tempo change moves every time of the song: the playhead keeps its beat.
    const moved = this.playing && JSON.stringify(before.tempo) !== JSON.stringify(master.tempo) ? this.seconds(beat) : undefined;
    void this.send(moved);
    if (this.playing && (before.bars !== master.bars || JSON.stringify(before.cycle) !== JSON.stringify(master.cycle) || moved !== undefined)) this.port?.post({ type: "bounds", ...this.bounds() });
    this.emit();
  }

  private tempo(): TempoMap {
    return this.master.tempo;
  }
  private seconds(beat: number): number {
    return beatsToSecondsOf(Math.max(0, beat), this.tempo());
  }
  private bounds(): { end: number; cycle: { from: number; to: number } | null } {
    const end = this.seconds(songBeats(this.master));
    if (!this.loop) return { end, cycle: null };
    const c = this.master.cycle;
    return { end, cycle: c && c.end > c.start ? { from: this.seconds(c.start), to: this.seconds(c.end) } : { from: 0, to: end } };
  }

  /** The performance the audio thread plays: the song, and the metronome's part while it is on. */
  private live(): Performance | null {
    const song = this.performance;
    if (!song) return null;
    if (!this.metronome) return song;
    const bar = beatsPerBar(this.master.timeSig);
    const notes = [];
    // A clave on every beat, harder on the bar's first.
    for (let beat = 0; beat < songBeats(this.master); beat++) notes.push({ t: this.seconds(beat), dur: 0.05, pitch: 75, vel: bar > 0 && beat % bar === 0 ? 1 : 0.55 });
    return { ...song, parts: [...song.parts, { id: METRONOME, instrument: presets.drumKit, notes, gainDb: -6 }] };
  }

  private read(src: string): Promise<Pcm | null> {
    let reading = this.media.get(src);
    if (!reading) {
      reading = (async () => {
        try {
          let bytes = (await this.loader?.(src)) ?? null;
          if (!bytes && /^(https?:|\/)/.test(src)) {
            const response = await fetch(src);
            if (response.ok) bytes = await response.arrayBuffer();
          }
          if (!bytes) return null;
          const buffer = bytes instanceof ArrayBuffer ? bytes.slice(0) : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
          const pcm = await this.host.decode(buffer);
          this.decoded.set(src, pcm);
          return pcm;
        } catch {
          return null;
        }
      })();
      this.media.set(src, reading);
    }
    return reading;
  }

  /** Reads what the song names, then gives the song to the audio thread (when it runs). */
  private async send(position?: number): Promise<void> {
    const generation = ++this.generation;
    const live = this.live();
    if (!live) return;
    const names = mediaOf(live);
    await Promise.all(names.map((src) => this.read(src)));
    if (generation !== this.generation || this.disposed) return;
    this.missing.clear();
    for (const src of names) if (!this.decoded.has(src)) this.missing.add(src);
    this.problem = this.missing.size > 0 ? { missing: [...this.missing] } : undefined;
    const playable = withoutMissing(live, this.missing);
    this.freeze(playable);
    if (!this.port) return this.emit();
    const frozen: Record<string, FrozenPart> = {};
    for (const part of playable.parts) {
      const stem = this.stems.get(part.id);
      if (stem && stem.key === stemKey(playable, part)) frozen[part.id] = stem.part;
    }
    // The recordings the audio thread does not have yet: the song's files, and the stems of its frozen parts.
    const media: Record<string, Pcm> = {};
    for (const src of [...names, ...Object.values(frozen).map((part) => part.src)]) {
      const pcm = this.decoded.get(src);
      if (pcm && !this.sent.has(src)) {
        media[src] = pcm;
        this.sent.add(src);
      }
    }
    this.port.post({ type: "song", performance: playable, frozen: frozen as Frozen, ...(Object.keys(media).length > 0 ? { media } : {}), ...(position === undefined ? {} : { position }) });
    this.posted = generation;
    this.emit();
  }

  // ── freezing ──
  /** Starts the stems of the parts that are too heavy to play live, and forgets the stems of parts that changed. */
  private freeze(song: Performance) {
    const forget: string[] = [];
    for (const [id, stem] of this.stems) {
      const part = song.parts.find((p) => p.id === id);
      if (part && stem.key === stemKey(song, part)) continue;
      this.stems.delete(id);
      this.decoded.delete(stem.part.src);
      if (this.sent.delete(stem.part.src)) forget.push(stem.part.src);
    }
    if (forget.length > 0) this.port?.post({ type: "forget", media: forget });
    const wanted = new Set(chooseFrozen(song, LIVE_BUDGET, this.scale));
    wanted.delete(METRONOME);
    for (const [id, running] of this.freezing) {
      const part = song.parts.find((p) => p.id === id);
      if (part && wanted.has(id) && running.key === stemKey(song, part)) continue;
      this.jobs?.post({ type: "cancel", job: running.job });
      this.freezing.delete(id);
    }
    for (const id of wanted) {
      const part = song.parts.find((p) => p.id === id)!;
      const key = stemKey(song, part);
      if (this.stems.get(id)?.key === key || this.freezing.has(id)) continue;
      const job = this.nextJob++;
      this.freezing.set(id, { key, job });
      this.work(song).post({ type: "freeze", job, performance: song, part: id, sampleRate: this.host.sampleRate });
    }
  }

  /** The worker, with every recording the performance names. */
  private work(performance: Performance) {
    this.jobs ??= this.host.worker((message) => this.worked(message));
    const media: Record<string, Pcm> = {};
    for (const src of mediaOf(performance)) {
      // (The worker keeps what it was given: each recording goes once.)
      const pcm = this.decoded.get(src);
      if (pcm && !this.workerMedia.has(src)) {
        media[src] = pcm;
        this.workerMedia.add(src);
      }
    }
    if (Object.keys(media).length > 0) this.jobs.post({ type: "media", media });
    return this.jobs;
  }

  private worked(message: FromWorker) {
    if (message.type === "frozen") {
      const running = this.freezing.get(message.part);
      if (!running || running.job !== message.job) return;
      this.freezing.delete(message.part);
      const src = `freeze:${message.part}:${this.nextKey++}`;
      this.stems.set(message.part, { key: running.key, part: { src, ...message.frozen } });
      this.decoded.set(src, message.pcm);
      // The stem goes to the audio thread with the song: the part crosses to its recording while it plays.
      void this.send();
      return;
    }
    const rendering = this.rendering;
    if (message.type === "error") {
      for (const [id, running] of this.freezing) if (running.job === message.job) this.freezing.delete(id);
      if (rendering?.job === message.job) {
        this.rendering = null;
        rendering.reject(new Error(message.message));
      }
      return;
    }
    if (!rendering || rendering.job !== message.job) return;
    if (message.type === "progress") return rendering.progress?.(message.done);
    this.rendering = null;
    rendering.resolve({ files: message.files, facts: message.facts });
  }

  /** The song as WAV files: what the `renderAudio` operation makes (the kernel's offline render with the master
   *  chain, ../../sound.ts), run in the worker. `progress` is 0..1 of the music. One render at a time. */
  async renderAudio(graph: OpGraph, options: Partial<RenderAudioOptions>, name: string, progress?: (done: number) => void): Promise<Rendering> {
    if (this.rendering) throw new Error("a render of this song is running");
    const performance = performanceOf(graph);
    await Promise.all(mediaOf(performance).map((src) => this.read(src)));
    const job = this.nextJob++;
    return new Promise<Rendering>((resolve, reject) => {
      this.rendering = { job, resolve, reject, progress };
      this.work(performance).post({ type: "render", job, graph, options, name });
    });
  }

  /** A sound file beside the song, decoded (an operation that analyzes or compares one reads it here). */
  async sound(src: string): Promise<Pcm> {
    const pcm = await this.read(src);
    if (!pcm) throw new Error(`${src} does not exist beside the song`);
    return pcm;
  }

  // ── the audio thread ──
  private open(): Promise<AudioPort> {
    this.opening ??= this.host.open((message) => this.hear(message)).then((port) => {
      this.port = port;
      return port;
    });
    return this.opening;
  }

  private hear(message: FromProcessor) {
    if (message.type === "error") {
      this.problem = { refused: message.message };
      return this.emit();
    }
    this.peaks = { master: message.master, tracks: message.parts };
    if (message.loudness) this.reading = message.loudness;
    this.load = message.load;
    if (JSON.stringify(message.separation) !== JSON.stringify(this.separation)) {
      this.separation = message.separation;
      this.emit();
    }
    if (this.playing && message.playing) this.heard = { seconds: message.position, at: this.host.now() };
    if (message.ended && this.playing) {
      // The song's end: the playhead goes back to the start, as Stop puts it.
      this.playing = false;
      this.pausedAt = 0;
      this.halt();
    }
    this.watchLoad();
  }

  /** A load over real time for a second: one part more is frozen; when none is left to freeze, the transport says
   *  so in one line. */
  private watchLoad() {
    const now = this.host.now();
    if (!this.playing || this.load <= 1) {
      this.overSince = null;
      if (this.overloaded && this.load < 0.9) {
        this.overloaded = false;
        this.emit();
      }
      return;
    }
    this.overSince ??= now;
    if (now - this.overSince < PATIENCE * 1000) return;
    this.overSince = now;
    const song = this.performance;
    const live = song ? song.parts.filter((part) => !this.stems.has(part.id) && !this.freezing.has(part.id)).reduce((sum, part) => sum + partLoad(part), 0) : 0;
    if (song && live > 0) {
      // What plays live is expected to take `live` of real time and takes `load`: the budget holds that much less.
      this.scale = Math.max(this.scale * 2, (this.load * LIVE_BUDGET) / Math.max(live, 1e-6));
      this.freeze(withoutMissing(song, this.missing));
    }
    const pending = this.freezing.size > 0;
    if (!pending && !this.overloaded) {
      this.overloaded = true;
      this.emit();
    }
  }

  subscribe(fn: TransportListener): () => void {
    this.listeners.add(fn);
    fn(this.state());
    return () => this.listeners.delete(fn);
  }
  private emit() {
    const state = this.state();
    for (const fn of this.listeners) fn(state);
  }
  private state(): TransportState {
    const beat = this.currentBeat();
    return {
      playing: this.playing,
      positionBeats: beat,
      tempo: tempoAt(this.master.tempo, beat),
      bars: this.master.bars,
      beatsPerBar: beatsPerBar(this.master.timeSig),
      metronome: this.metronome,
      loop: this.loop,
      ...(this.problem ? { problem: this.problem } : {}),
      ...(this.overloaded ? { overloaded: true } : {}),
      ...(this.separation ? { separation: this.separation } : {}),
    };
  }

  private currentBeat(): number {
    if (!this.playing || !this.heard) return this.pausedAt;
    // Between two words of the audio thread the playhead runs on with the clock, for one state's time at most.
    const ahead = Math.min(0.05, Math.max(0, (this.host.now() - this.heard.at) / 1000));
    return secondsToBeats(this.heard.seconds + ahead, this.tempo());
  }

  // ── the transport ──
  /** Counts the plays asked, so that a play that waited for the song's files does not start after a later one. */
  private plays = 0;
  isPlaying() {
    return this.playing;
  }

  play(fromBeat?: number) {
    if (!this.performance) return;
    const from = Math.max(0, fromBeat ?? this.pausedAt);
    this.pausedAt = from;
    this.heard = null;
    this.playing = true;
    this.stopFrames ??= this.host.frames(() => this.emit());
    const asked = ++this.plays;
    void this.open()
      .then(async (port) => {
        port.resume();
        // The song goes first (with its files), then the transport.
        if (this.posted !== this.generation) await this.send();
        if (!this.playing || this.disposed || asked !== this.plays) return;
        this.port!.post({ type: "play", from: this.seconds(from), ...this.bounds() });
      })
      .catch(() => {
        this.playing = false;
        this.problem = { silent: true };
        this.halt();
      });
    this.emit();
  }

  /** Stop and put the playhead at the start. */
  stop() {
    this.pausedAt = 0;
    this.playing = false;
    this.port?.post({ type: "stop" });
    this.halt();
  }
  /** Pause where the playhead is. */
  pause() {
    this.pausedAt = this.currentBeat();
    this.playing = false;
    this.port?.post({ type: "stop" });
    this.halt();
  }
  private halt() {
    this.stopFrames?.();
    this.stopFrames = null;
    this.heard = null;
    this.overSince = null;
    this.overloaded = false;
    this.peaks = { master: 0, tracks: {} };
    this.emit();
  }

  seek(beat: number) {
    this.pausedAt = Math.max(0, beat);
    if (this.playing) this.play(this.pausedAt);
    else this.emit();
  }

  setLoop(on: boolean) {
    this.loop = on;
    if (this.playing) this.port?.post({ type: "bounds", ...this.bounds() });
    this.emit();
  }

  /** The click is a part of what plays, so it comes and goes without a restart. */
  setMetronome(on: boolean) {
    this.metronome = on;
    void this.send();
    this.emit();
  }

  // ── the meters ──
  /** The peak level (linear) of each part after its fader, and of the master after its chain, now. */
  levels(): { master: number; tracks: Record<string, number> } {
    return this.playing ? this.peaks : { master: 0, tracks: {} };
  }
  /** The master's loudness since play started (BS.1770, the kernel's meter on the audio thread). */
  loudness(): LoudnessReading | null {
    return this.reading;
  }
  /** Milliseconds a played key waits before it is heard: one block of the audio thread at most, then the browser's
   *  way to the loudspeaker. */
  latency(): { block: number; output: number } {
    return { block: (128 / this.host.sampleRate) * 1000, output: this.port?.outputLatency() ?? 0 };
  }

  // ── held keys ──
  private nextNote = 1;
  /** A key goes down on a part of the song, or on an instrument that is in no part (a preview). The note sounds
   *  the kernel's instrument at that velocity until `noteOff`. */
  noteOn(target: { part: string } | { instrument: InstrumentSpec }, pitch: number, velocity: number): number {
    const id = this.nextNote++;
    const vel = Math.max(0, Math.min(1, velocity));
    void this.open()
      .then(async (port) => {
        port.resume();
        if (this.posted !== this.generation && this.performance) await this.send();
        port.post({ type: "noteOn", id, pitch, vel, ...target });
      })
      .catch(() => undefined);
    return id;
  }
  noteOff(id: number) {
    void this.opening?.then((port) => port.post({ type: "noteOff", id })).catch(() => undefined);
  }
  /** A key pressed and let go after `seconds` (a click in the piano roll, a preview). */
  audition(target: { part: string } | { instrument: InstrumentSpec }, pitch: number, options: { velocity?: number; seconds?: number } = {}) {
    const id = this.noteOn(target, pitch, options.velocity ?? 0.9);
    const cancel = this.host.later(() => {
      this.timers.delete(cancel);
      this.noteOff(id);
    }, (options.seconds ?? 0.35) * 1000);
    this.timers.add(cancel);
  }

  /** A sound file's duration and per-column peaks, for the arrangement to draw an audio clip. */
  async soundFile(src: string, columns = 2048): Promise<{ duration: number; peaks: Float32Array }> {
    const pcm = await this.sound(src);
    const frames = pcm.channels[0]?.length ?? 0;
    const out = new Float32Array(columns * 2);
    const per = frames / columns;
    for (const data of pcm.channels) {
      for (let c = 0; c < columns; c++) {
        let lo = out[c * 2]!, hi = out[c * 2 + 1]!;
        const end = Math.min(data.length, Math.floor((c + 1) * per));
        for (let i = Math.floor(c * per); i < end; i++) {
          const v = data[i]!;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        out[c * 2] = lo;
        out[c * 2 + 1] = hi;
      }
    }
    return { duration: frames / pcm.sampleRate, peaks: out };
  }

  dispose() {
    this.disposed = true;
    this.playing = false;
    this.stopFrames?.();
    this.stopFrames = null;
    for (const cancel of this.timers) cancel();
    this.timers.clear();
    this.listeners.clear();
    this.jobs?.end();
    this.jobs = null;
    this.rendering?.reject(new Error("the studio was closed"));
    this.rendering = null;
    void this.opening?.then((port) => port.close()).catch(() => undefined);
    this.port = null;
  }
}
