import { Clip, MediaAsset, Project, Track } from "../../types";
import { typewriterReveal } from "../../clipAnim";
import { clipSourceTime } from "../../project";
import { clamp } from "../../utils";
import { Compositor } from "./compositor";
import { OverlayRasterizer } from "./overlayRaster";
import { effectiveVolume } from "../../keyframes";
import { buildAudioChain } from "./audioEffects";
import { buildScene, ClipSource, framePlan, SceneProvider } from "./sceneBuilder";
import { MidiScheduler } from "./midiSynth";
import { connectClipSound, MAX_NEST_DEPTH, nestedMixes, projectHasAudio, renderProjectAudio } from "./projectAudio";
import {
  precompClipMap,
  resolvePrecompFrame,
  type PrecompClipRef,
  type VideoEvalCtx,
} from "@commandagi/app-video/graph";
import type { InstanceResolver, OpGraph } from "@commandagi/document/graph";
import type { RenderableResolver } from "@commandagi/app-video/renderableClip";

interface MediaSlot {
  kind: "video" | "audio";
  el: HTMLMediaElement;
  /** The file the element plays. */
  url: string;
  sourceNode?: MediaElementAudioSourceNode;
  gain?: GainNode;
  fxOutput?: AudioNode;
  fxHash?: string;
  ready: boolean;
}

/** A composition clip's sound in the monitor: its video's mix (the export's own, rendered once for each version of
 *  what the clip shows) and the source that plays it now. */
interface NestedSound {
  key: string;
  /** Null while the mix renders, or when the video is silent. */
  buffer: AudioBuffer | null;
  playing?: { source: AudioBufferSourceNode; gain: GainNode; ctxStart: number; offset: number; speed: number; fx: string };
}

interface StateProvider {
  getState: () => {
    project: Project;
    assets: Record<string, MediaAsset>;
    currentTime: number;
    playing: boolean;
    /** Wall-clock rate while playing (default 1): 2/4/8 shuttle forward; negative runs backward (video is seeked). */
    playRate?: number;
    loop: boolean;
    rangeIn: number | null;
    rangeOut: number | null;
    /** The canonical op-graph — lets the preview find which clips are LIVE precomps (instance-sourced). */
    graph?: OpGraph;
    /** Shared resolver of nested compositions (their sub-graph + hydrated media). Empty until loaded. */
    instanceResolver?: InstanceResolver<VideoEvalCtx>;
    /** Bumped when a fresh resolver installs — folded into render deps so a newly-loaded sub repaints. */
    resolverVersion?: number;
    /**
     * Resolves a `renderable` clip's live reference (a drawing artboard) to the source's scene.
     *
     * INJECTED for the same reason `instanceResolver` is: video names no address and reads no drawing
     * — the host that knows how to fetch from Drive supplies it. Absent ⇒ the frame reports
     * `renderable-unresolved` rather than quietly losing the artboard. Build one with
     * `drawingRenderableResolver` (`@commandagi/app-video/renderableClip`).
     */
    renderableResolver?: RenderableResolver;
  };
  setCurrentTime: (t: number) => void;
  setPlaying: (p: boolean) => void;
}

/** A paused seek lands this far past a frame's timestamp (seconds): under the shortest real frame, above float error. */
const SEEK_NUDGE = 0.0005;
const RESYNC_THRESHOLD = 0.25;
/** How far ahead of its start a clip's media is loaded while playing (seconds of the timeline at 1×). */
const PRELOAD_AHEAD = 2;
/** The rates a media element plays; threePoint.ts refuses a fit to fill that needs a rate outside them. */
export const MEDIA_RATE_MIN = 0.0625;
export const MEDIA_RATE_MAX = 16;

/**
 * A playhead that runs on the wall clock at a shuttle rate (J / K / L: 1, 2, 4, 8, either way). The program monitor
 * and the source monitor each hold one. `tick` gives the time now and says when it started again from a new base (the
 * first tick, a new rate, or a seek from outside): what plays in time with it (the midi scheduler) starts again then.
 */
export class ShuttleClock {
  private baseTime = 0;
  private basePerf = 0;
  private rate = 1;
  private last = -1;
  private running = false;

  tick(storeTime: number, rate: number, now: number): { time: number; rebased: boolean } {
    let rebased = true;
    if (!this.running) this.rebase(storeTime, now);
    // A new speed carries on from where the playhead is.
    else if (rate !== this.rate) this.rebase(this.last, now);
    else if (Math.abs(storeTime - this.last) > 0.05 * Math.max(1, Math.abs(rate))) this.rebase(storeTime, now);
    else rebased = false;
    this.running = true;
    this.rate = rate;
    return { time: this.baseTime + (rate * (now - this.basePerf)) / 1000, rebased };
  }
  /** Run on from `time` (a loop's wrap). */
  rebase(time: number, now: number): void {
    this.baseTime = time;
    this.basePerf = now;
    this.last = time;
  }
  /** The time the playhead was set to, after any wrap or stop. */
  emitted(time: number): void {
    this.last = time;
  }
  stop(): void {
    this.running = false;
  }
}

/**
 * Show `target` (source seconds) in one media element. Forward play runs the element at `speed × rate`, held to the
 * rates it plays, and seeks it again when it drifts. Anything else (still, a scrub, a frame step, reverse play) is a
 * paused seek to the exact frame: reverse has no decoder to lean on, so it is a run of these, silent like a scrub. Half
 * a frame is the tolerance (a whole frame let a one-frame step skip its seek, so the picture lagged the timecode), and
 * the seek lands a hair past the frame's own timestamp so float error in `n / fps` never picks the frame before it.
 * `target` undefined: pause and leave the picture where it is.
 */
export function driveMedia(el: HTMLMediaElement, target: number | undefined, o: { play: boolean; rate: number; speed?: number; fps: number; now?: number }): void {
  const now = o.now ?? performance.now();
  if (o.play && o.rate > 0 && target !== undefined) {
    const speed = clamp((o.speed ?? 1) * o.rate, MEDIA_RATE_MIN, MEDIA_RATE_MAX);
    el.playbackRate = speed;
    const lag = seekLag(el, now);
    if (el.paused) {
      // Do not interrupt an in-flight play() promise with redundant seek+play thrashing on consecutive frames.
      if (!pendingPlay.has(el)) {
        // An element parked on the frame (a clip about to start, the paused picture) plays from there, without a seek.
        if (Math.abs(el.currentTime - target) > 1 / o.fps) seekTo(el, target + lag * speed, now);
        pendingPlay.add(el);
        Promise.resolve(el.play())
          .catch(() => undefined)
          .finally(() => pendingPlay.delete(el));
      }
    } else if (!el.seeking && el.readyState >= HAVE_FUTURE_DATA && Math.abs(el.currentTime - target) > RESYNC_THRESHOLD)
      // A seek while one is under way, or while the element waits for data, starts it again: on a slow decoder every
      // seek then takes longer than the drift it corrects, and the picture stays black (2026-11-03, a 1080p cut). The
      // seek aims where the playhead will be when it lands, by the time this element's last seek took.
      seekTo(el, target + lag * speed, now);
    return;
  }
  seekLag(el, now);
  if (!el.paused) el.pause();
  if (target !== undefined && Math.abs(el.currentTime - (target + SEEK_NUDGE)) > 0.25 / o.fps) seekTo(el, target + SEEK_NUDGE, now);
}

/** `HTMLMediaElement.HAVE_FUTURE_DATA`, which a page outside a browser does not define. */
const HAVE_FUTURE_DATA = 3;
/** The longest a playing seek aims ahead (seconds). */
const SEEK_LEAD_MAX = 1;
/** Per element: when its seek under way started (ms), and how long its last finished seek took (s). */
const seeks = new WeakMap<HTMLMediaElement, { since: number | null; took: number }>();
/** Elements whose `el.play()` promise is currently settling. */
const pendingPlay = new WeakSet<HTMLMediaElement>();

/** How long `el`'s last seek took (s), taking the one that just finished into account. */
function seekLag(el: HTMLMediaElement, now: number): number {
  const s = seeks.get(el);
  if (!s) return 0;
  if (s.since !== null && !el.seeking) {
    s.took = Math.min(SEEK_LEAD_MAX, Math.max(0, (now - s.since) / 1000));
    s.since = null;
  }
  return s.took;
}

function seekTo(el: HTMLMediaElement, time: number, now: number): void {
  try {
    el.currentTime = time;
    const s = seeks.get(el);
    if (s) s.since = now;
    else seeks.set(el, { since: now, took: 0 });
  } catch {
    /* noop */
  }
}

export class PlaybackEngine implements SceneProvider {
  private compositor: Compositor;
  private media = new Map<string, MediaSlot>();
  private images = new Map<string, HTMLImageElement>();
  private overlays = new Map<string, OverlayRasterizer>();
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterBus: GainNode | null = null;
  private masterFxOutput?: AudioNode;
  private masterFxHash?: string;
  private trackBuses = new Map<string, { bus: GainNode; fxOutput?: AudioNode; fxHash?: string }>();
  private midiScheduler: MidiScheduler | null = null;
  private midiGen = 0;
  /** The master output's two channels, tapped for the meters. */
  private meterTaps: [AnalyserNode, AnalyserNode] | null = null;
  private meterBuffer: Float32Array | null = null;

  private raf = 0;
  private running = false;
  private wasPlaying = false;
  private clock = new ShuttleClock();
  private gestureBound = false;
  private onUserGesture = (): void => {
    this.unlockAudio();
  };

  /**
   * Synchronously create/resume the Web Audio graph inside a real user gesture (click / Space / pointerdown).
   * Without a gesture-scoped resume, Chrome/Safari keep an AudioContext created during rAF suspended forever,
   * silencing every `<audio>` element connected via `createMediaElementSource`.
   */
  unlockAudio(): void {
    if (this.nested) return;
    try {
      const ctx = this.ensureAudio();
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    } catch {
      /* noop */
    }
  }

  // Nested-composition (live precomp) rendering: which clips are instance-sourced (recomputed when the
  // graph identity changes), and a recursively-driven sub-renderer per precomp clip.
  private nested: boolean;
  private depth: number;
  private precompMap: Record<string, PrecompClipRef> = {};
  private precompMapGraph: OpGraph | null = null;
  private nestedComps = new Map<string, NestedComp>();
  private nestedSounds = new Map<string, NestedSound>();
  private nestedSoundsFor: { project?: Project; graph?: OpGraph; version?: number } = {};

  constructor(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    private provider: StateProvider,
    opts?: { nested?: boolean; depth?: number },
  ) {
    this.nested = opts?.nested ?? false;
    this.depth = opts?.depth ?? 0;
    this.compositor = new Compositor(canvas);
    const { project } = provider.getState();
    this.compositor.resize(project.settings.width, project.settings.height);
  }

  /** Refresh the clip→precomp map when the graph identity changes (cheap: pure map over nodes). */
  private refreshPrecomps(graph: OpGraph | undefined): void {
    if (!graph) {
      if (this.precompMapGraph) {
        this.precompMap = {};
        this.precompMapGraph = null;
      }
      return;
    }
    if (graph === this.precompMapGraph) return;
    this.precompMap = precompClipMap(graph);
    this.precompMapGraph = graph;
  }

  /**
   * Render a live nested composition (an instance-sourced clip) into an offscreen canvas at the clip-local
   * time, returning it as the clip's pixel source. Resolves the sub through the shared resolver, applies the
   * instance's overrides, and drives a recursive sub-engine (its own media, its own nested precomps). Returns
   * null when the sub isn't loaded yet (renders empty; the raf loop repaints once the resolver populates) or
   * at the recursion-depth guard.
   */
  private visualPrecomp(clip: Clip, precomp: PrecompClipRef, time: number): ClipSource | null {
    if (this.depth >= MAX_NEST_DEPTH) return null;
    const state = this.provider.getState();
    const frame = resolvePrecompFrame(state.instanceResolver, precomp, clip, time);
    if (!frame) return null; // not loaded yet → empty until the resolver populates (raf repaints)
    try {
      let nc = this.nestedComps.get(clip.id);
      if (!nc) {
        nc = new NestedComp(
          frame.project.settings.width,
          frame.project.settings.height,
          this.depth + 1,
        );
        this.nestedComps.set(clip.id, nc);
      }
      const canvas = nc.render(
        frame.project,
        frame.assets,
        frame.subTime,
        frame.graph,
        state.instanceResolver,
        state.resolverVersion,
        state.renderableResolver,
      );
      if (!canvas.width || !canvas.height) return null;
      return { source: canvas, width: canvas.width, height: canvas.height };
    } catch {
      // A malformed sub (e.g. no composite output) renders empty rather than breaking the frame loop.
      return null;
    }
  }

  /** Drop nested sub-renderers whose clip is gone or is no longer a precomp (bounded resources). */
  private reconcileNested(project: Project): void {
    if (this.nestedComps.size === 0) return;
    const live = new Set<string>();
    for (const t of project.tracks) for (const c of t.clips) live.add(c.id);
    for (const [clipId, nc] of this.nestedComps) {
      if (!live.has(clipId) || !this.precompMap[clipId]) {
        nc.dispose();
        this.nestedComps.delete(clipId);
      }
    }
  }

  /**
   * The mixes of the composition clips (top level only: a nested sub-engine draws pictures, and the mix of its video
   * holds its own nested sound, at any depth to the guard). A mix renders again when what its clip shows changes.
   */
  private syncNestedSounds(
    project: Project,
    graph: OpGraph | undefined,
    resolver: InstanceResolver<VideoEvalCtx> | undefined,
    version: number | undefined,
  ): void {
    if (this.nested) return;
    const was = this.nestedSoundsFor;
    if (was.project === project && was.graph === graph && was.version === version) return;
    this.nestedSoundsFor = { project, graph, version };
    const mixes = nestedMixes(project, { graph, instanceResolver: resolver, depth: this.depth });
    for (const [clipId, sound] of this.nestedSounds)
      if (!mixes.has(clipId)) {
        this.stopNestedSound(sound);
        this.nestedSounds.delete(clipId);
      }
    for (const [clipId, mix] of mixes) {
      const key = `${version ?? 0}|${JSON.stringify(mix.project)}`;
      const had = this.nestedSounds.get(clipId);
      if (had?.key === key) continue;
      if (had) this.stopNestedSound(had);
      const sound: NestedSound = { key, buffer: null };
      this.nestedSounds.set(clipId, sound);
      if (!projectHasAudio(mix.project, mix.assets, mix.nesting)) continue;
      renderProjectAudio(mix.project, mix.assets, undefined, mix.nesting).then(
        (buffer) => {
          if (this.nestedSounds.get(clipId) === sound) sound.buffer = buffer;
        },
        (err) => console.warn("The nested composition's sound did not render for clip", clipId, err),
      );
    }
  }

  private stopNestedSound(sound: NestedSound): void {
    const p = sound.playing;
    if (!p) return;
    sound.playing = undefined;
    try {
      p.source.stop();
      p.source.disconnect();
      p.gain.disconnect();
    } catch {
      /* noop */
    }
  }

  /** Play each composition clip's mix under the playhead, as a sound clip's file plays (at normal speed only). */
  private scheduleNestedSounds(project: Project, time: number, playing: boolean, rate: number): void {
    if (!this.nestedSounds.size) return;
    for (const track of project.tracks)
      for (const clip of track.clips) {
        const sound = this.nestedSounds.get(clip.id);
        if (!sound) continue;
        const active = time >= clip.start && time < clip.start + clip.duration;
        const ctx = this.audioCtx;
        if (!active || !playing || rate !== 1 || !sound.buffer || !ctx) {
          this.stopNestedSound(sound);
          continue;
        }
        const offset = clipSourceTime(clip, time);
        const fx = JSON.stringify(clip.audioEffects ?? []);
        const p = sound.playing;
        const drift = p ? Math.abs(p.offset + (ctx.currentTime - p.ctxStart) * p.speed - offset) : 0;
        if (p && (p.speed !== clip.speed || p.fx !== fx || drift > RESYNC_THRESHOLD)) this.stopNestedSound(sound);
        if (!sound.playing) {
          const { source, gain } = connectClipSound(ctx, sound.buffer, clip, this.trackBusFor(track.id));
          try {
            source.start(0, Math.max(0, offset), Math.max(0, (clip.start + clip.duration - time) * clip.speed));
          } catch {
            continue;
          }
          sound.playing = { source, gain, ctxStart: ctx.currentTime, offset, speed: clip.speed, fx };
        }
        sound.playing.gain.gain.value = track.muted ? 0 : effectiveVolume(clip, time) * track.volume;
      }
  }

  private ensureAudio(): AudioContext {
    if (!this.audioCtx) {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      this.audioCtx = new Ctx({ sampleRate: this.provider.getState().project.settings.sampleRate });
      this.masterGain = this.audioCtx.createGain();
      // Two channels always, so a mono source shows on both meters.
      this.masterGain.channelCount = 2;
      this.masterGain.channelCountMode = "explicit";
      this.masterGain.connect(this.audioCtx.destination);
      const split = this.audioCtx.createChannelSplitter(2);
      this.masterGain.connect(split);
      const left = this.audioCtx.createAnalyser();
      const right = this.audioCtx.createAnalyser();
      left.fftSize = right.fftSize = 1024;
      split.connect(left, 0);
      split.connect(right, 1);
      this.meterTaps = [left, right];
      this.masterBus = this.audioCtx.createGain();
      this.masterBus.connect(this.masterGain);
      this.midiScheduler = new MidiScheduler(this.audioCtx, (trackId) => this.trackBusFor(trackId));
    }
    if (this.audioCtx.state === "suspended") void this.audioCtx.resume();
    return this.audioCtx;
  }

  /** Lazily create a track's bus, routed into the master bus. */
  private trackBusFor(trackId: string): GainNode {
    let entry = this.trackBuses.get(trackId);
    if (!entry) {
      const bus = this.audioCtx!.createGain();
      bus.connect(this.masterBus!);
      entry = { bus };
      this.trackBuses.set(trackId, entry);
    }
    return entry.bus;
  }

  /** Rebuild a track's effect chain (bus -> [fx] -> masterBus) on change. */
  private syncTrackFx(track: Track): void {
    if (!this.audioCtx || !this.masterBus) return;
    const entry = this.trackBuses.get(track.id);
    if (!entry) return;
    const hash = JSON.stringify(track.audioEffects ?? []);
    if (hash === entry.fxHash) return;
    try {
      entry.bus.disconnect();
      entry.fxOutput?.disconnect();
    } catch {
      /* noop */
    }
    const chain = buildAudioChain(this.audioCtx, track.audioEffects);
    if (chain) {
      entry.bus.connect(chain.input);
      chain.output.connect(this.masterBus);
      entry.fxOutput = chain.output;
    } else {
      entry.bus.connect(this.masterBus);
      entry.fxOutput = undefined;
    }
    entry.fxHash = hash;
  }

  /** Rebuild the master effect chain (masterBus -> [fx] -> masterGain) on change. */
  private syncMasterFx(project: Project): void {
    if (!this.audioCtx || !this.masterBus || !this.masterGain) return;
    const hash = JSON.stringify(project.masterEffects ?? []);
    if (hash === this.masterFxHash) return;
    try {
      this.masterBus.disconnect();
      this.masterFxOutput?.disconnect();
    } catch {
      /* noop */
    }
    const chain = buildAudioChain(this.audioCtx, project.masterEffects);
    if (chain) {
      this.masterBus.connect(chain.input);
      chain.output.connect(this.masterGain);
      this.masterFxOutput = chain.output;
    } else {
      this.masterBus.connect(this.masterGain);
      this.masterFxOutput = undefined;
    }
    this.masterFxHash = hash;
  }

  // -- resources -------------------------------------------------------------

  private attachAudioGraph(slot: MediaSlot, clip: Clip): void {
    if (slot.sourceNode || this.nested) return;
    try {
      const ctx = this.ensureAudio();
      const sourceNode = ctx.createMediaElementSource(slot.el);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      sourceNode.connect(gain);
      gain.connect(this.trackBusFor(clip.trackId));
      slot.sourceNode = sourceNode;
      slot.gain = gain;
    } catch (err) {
      console.warn("Audio routing failed for clip", clip.id, err);
    }
  }

  private slotFor(clip: Clip, asset: MediaAsset): MediaSlot {
    const wantsAudio = (clip.kind === "audio" || !!asset.hasAudio) && !this.nested;
    let slot = this.media.get(clip.id);
    if (slot && slot.url !== asset.url) {
      // The clip shows another file now (another artboard's, or Replace media): the same element plays it.
      const s = slot;
      s.url = asset.url;
      s.ready = false;
      if (asset.url) {
        s.el.src = asset.url;
        s.el.load();
      } else {
        s.el.removeAttribute("src");
        s.el.load();
      }
      this.compositor.evict(`video:${clip.id}`);
    }
    if (slot) {
      if (wantsAudio && !slot.sourceNode && slot.url) this.attachAudioGraph(slot, clip);
      return slot;
    }
    const isVideo = clip.kind === "video";
    const el: HTMLMediaElement = isVideo
      ? document.createElement("video")
      : document.createElement("audio");
    el.preload = "auto";
    (el as HTMLVideoElement).crossOrigin = "anonymous";
    if (isVideo) {
      (el as HTMLVideoElement).playsInline = true;
    }
    el.muted = false;
    if (asset.url) {
      el.src = asset.url;
      el.load();
    }
    slot = { kind: isVideo ? "video" : "audio", el, url: asset.url, ready: false };
    el.addEventListener("loadeddata", () => (slot!.ready = true));
    el.addEventListener("canplay", () => (slot!.ready = true));
    // A nested (precomp) sub-engine is VISUAL-ONLY: never build an audio graph for it. The parent plays the
    // nested video's mix (syncNestedSounds), the same mix an export writes.
    if (wantsAudio && asset.url) this.attachAudioGraph(slot, clip);
    this.media.set(clip.id, slot);
    return slot;
  }

  private imageFor(asset: MediaAsset): HTMLImageElement {
    let img = this.images.get(asset.id);
    if (!img) {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.src = asset.url;
      this.images.set(asset.id, img);
    }
    return img;
  }

  private overlayFor(id: string): OverlayRasterizer {
    let r = this.overlays.get(id);
    if (!r) {
      r = new OverlayRasterizer();
      this.overlays.set(id, r);
    }
    return r;
  }

  // SceneProvider implementation.
  visual(
    clip: Clip,
    asset: MediaAsset | undefined,
    _frozen: boolean,
    time: number,
  ): ClipSource | null {
    const state = this.provider.getState();
    const { project } = state;
    // A LIVE nested composition (instance-sourced clip): render the sub recursively into a canvas.
    const precomp = this.precompMap[clip.id];
    if (precomp) return this.visualPrecomp(clip, precomp, time);
    if (clip.kind === "text" && clip.text) {
      const { canvas } = this.overlayFor(clip.id).text(
        clip.text,
        project.settings.width,
        project.settings.height,
        typewriterReveal(clip, time),
      );
      return { source: canvas, width: canvas.width, height: canvas.height };
    }
    if (clip.kind === "shape" && clip.sticker) {
      const { canvas } = this.overlayFor(clip.id).sticker(
        clip.sticker,
        project.settings.width,
        project.settings.height,
      );
      return { source: canvas, width: canvas.width, height: canvas.height };
    }
    // A LIVE 2D document instanced on the timeline. The artboard is resolved on EVERY frame and never
    // copied into the project, so an edit to the source shows up here the moment its digest changes;
    // the compositor below places and animates this canvas with the clip's own transform/opacity.
    if (clip.kind === "renderable" && clip.renderable) {
      const { canvas } = this.overlayFor(clip.id).renderable(
        clip.renderable,
        project.settings.width,
        project.settings.height,
        state.renderableResolver,
      );
      return { source: canvas, width: canvas.width, height: canvas.height };
    }
    if (clip.kind === "image" && asset) {
      const img = this.imageFor(asset);
      if (!img.complete || img.naturalWidth === 0) return null;
      return { source: img, width: img.naturalWidth, height: img.naturalHeight };
    }
    if (clip.kind === "video" && asset) {
      const slot = this.slotFor(clip, asset);
      const v = slot.el as HTMLVideoElement;
      // While a seek runs the element still holds the frame it showed last: that frame is drawn, not black (a seek on
      // a slow decoder takes longer than a frame).
      if (v.videoWidth === 0 || (v.readyState < 2 && !(slot.ready && v.seeking))) return null;
      return { source: v, width: v.videoWidth, height: v.videoHeight };
    }
    return null;
  }

  private reconcile(project: Project): void {
    const live = new Set<string>();
    for (const t of project.tracks) for (const c of t.clips) live.add(c.id);
    for (const [clipId, slot] of this.media) {
      if (!live.has(clipId)) {
        slot.el.pause();
        slot.el.removeAttribute("src");
        slot.el.load();
        try {
          slot.sourceNode?.disconnect();
          slot.gain?.disconnect();
        } catch {
          /* noop */
        }
        this.compositor.evict(`video:${clipId}`);
        this.media.delete(clipId);
      }
    }
    for (const id of this.overlays.keys()) if (!live.has(id)) this.overlays.delete(id);
  }

  /** Reconnect a clip's audio effect chain when its audioEffects change. */
  private syncAudioFx(slot: MediaSlot, clip: Clip): void {
    if (!slot.sourceNode || !slot.gain || !this.audioCtx) return;
    const hash = JSON.stringify(clip.audioEffects ?? []);
    if (hash === slot.fxHash) return;
    try {
      slot.sourceNode.disconnect();
      slot.fxOutput?.disconnect();
    } catch {
      /* noop */
    }
    const chain = buildAudioChain(this.audioCtx, clip.audioEffects);
    if (chain) {
      slot.sourceNode.connect(chain.input);
      chain.output.connect(slot.gain);
      slot.fxOutput = chain.output;
    } else {
      slot.sourceNode.connect(slot.gain);
      slot.fxOutput = undefined;
    }
    slot.fxHash = hash;
  }

  private scheduleMedia(
    project: Project,
    assets: Record<string, MediaAsset>,
    time: number,
    playing: boolean,
    rate = 1,
  ): void {
    const frozen = new Map<string, number>();
    for (const entry of framePlan(project, time))
      if (entry.frozen) frozen.set(entry.clip.id, entry.sourceTime);

    for (const track of project.tracks) {
      for (const clip of track.clips) {
        if (clip.kind !== "video" && clip.kind !== "audio") continue;
        const asset = clip.assetId ? assets[clip.assetId] : undefined;
        if (!asset) continue;
        const active = time >= clip.start && time < clip.start + clip.duration;
        // A clip about to start is loaded and parked on its first frame while the one before it plays: a file opened
        // only at its cut shows black while it loads.
        const upcoming = !active && playing && rate > 0 && clip.start > time && clip.start - time <= PRELOAD_AHEAD * rate;
        const freezeAt = frozen.get(clip.id) ?? (upcoming ? clamp(clipSourceTime(clip, clip.start), 0, asset.duration || 1e9) : undefined);
        if (!active && freezeAt === undefined && !this.media.has(clip.id)) continue;

        const slot = this.slotFor(clip, asset);
        if (!slot.url) continue;
        this.syncAudioFx(slot, clip);
        const srcTime = clamp(clipSourceTime(clip, time), 0, asset.duration || 1e9);

        const play = active && playing && rate > 0;
        // Sound only at normal speed forward: a 4× shuttle is for finding a place, not for listening.
        const audibleVol = play && !track.muted && rate === 1 ? effectiveVolume(clip, time) * track.volume : 0;
        if (slot.gain) {
          slot.gain.gain.value = audibleVol;
        } else if (clip.kind === "audio" || asset.hasAudio) {
          slot.el.volume = clamp(audibleVol, 0, 1);
        }
        driveMedia(slot.el, active ? srcTime : freezeAt, { play, rate, speed: clip.speed, fps: project.settings.fps });
      }
    }
  }

  private projectDuration(project: Project): number {
    let max = 0;
    for (const t of project.tracks)
      for (const c of t.clips) max = Math.max(max, c.start + c.duration);
    return max;
  }

  private frame = (): void => {
    if (!this.running) return;
    const s = this.provider.getState();
    const { project, assets } = s;
    this.compositor.resize(project.settings.width, project.settings.height);

    let time = s.currentTime;
    const duration = this.projectDuration(project);
    const rate = s.playing ? (s.playRate ?? 1) || 1 : 1;

    if (s.playing) {
      if (!this.wasPlaying) {
        this.ensureAudio();
        this.wasPlaying = true;
      }
      const tick = this.clock.tick(s.currentTime, rate, performance.now());
      if (tick.rebased) {
        this.midiScheduler?.reset();
        this.midiGen++;
      }
      time = tick.time;
      // Loop within the work-area range when both ends are set.
      const hasRange = s.rangeIn != null && s.rangeOut != null && s.rangeOut > s.rangeIn;
      const loopStart = hasRange ? (s.rangeIn as number) : 0;
      const loopEnd = hasRange ? (s.rangeOut as number) : duration;
      if (rate < 0 && time <= loopStart) {
        // Backward to the start: wrap when looping, else stop there.
        if (s.loop && loopEnd > 0) {
          time = loopEnd;
          this.clock.rebase(loopEnd, performance.now());
        } else {
          time = loopStart;
          this.provider.setPlaying(false);
        }
      } else if (rate > 0 && time >= loopEnd && loopEnd > 0) {
        if (s.loop) {
          time = loopStart;
          this.clock.rebase(loopStart, performance.now());
          this.midiScheduler?.reset();
          this.midiGen++;
        } else {
          time = loopEnd;
          this.provider.setPlaying(false);
        }
      }
      this.provider.setCurrentTime(time);
      this.clock.emitted(time);
      if (rate === 1) this.midiScheduler?.tick(project, time, this.midiGen);
    } else {
      this.wasPlaying = false;
      this.clock.stop();
    }

    this.refreshPrecomps(s.graph);
    this.reconcile(project);
    this.reconcileNested(project);
    this.scheduleMedia(project, assets, time, s.playing, rate);
    this.syncNestedSounds(project, s.graph, s.instanceResolver, s.resolverVersion);
    this.scheduleNestedSounds(project, time, s.playing, rate);
    if (this.audioCtx) {
      for (const track of project.tracks) {
        this.trackBusFor(track.id);
        this.syncTrackFx(track);
      }
      this.syncMasterFx(project);
    }
    const layers = buildScene(project, assets, time, this);
    this.compositor.render(project.settings.background, layers);

    this.raf = requestAnimationFrame(this.frame);
  };

  start(): void {
    if (this.running) return;
    this.running = true;
    if (!this.nested && !this.gestureBound && typeof window !== "undefined") {
      window.addEventListener("pointerdown", this.onUserGesture, { capture: true, passive: true });
      window.addEventListener("keydown", this.onUserGesture, { capture: true, passive: true });
      this.gestureBound = true;
    }
    this.raf = requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    if (this.gestureBound && typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.onUserGesture, true);
      window.removeEventListener("keydown", this.onUserGesture, true);
      this.gestureBound = false;
    }
    for (const slot of this.media.values()) slot.el.pause();
    for (const sound of this.nestedSounds.values()) this.stopNestedSound(sound);
  }

  renderOnce(): void {
    const s = this.provider.getState();
    const { project, assets, currentTime } = s;
    this.compositor.resize(project.settings.width, project.settings.height);
    this.refreshPrecomps(s.graph);
    this.reconcileNested(project);
    this.scheduleMedia(project, assets, currentTime, false);
    const layers = buildScene(project, assets, currentTime, this);
    this.compositor.render(project.settings.background, layers);
  }

  /** The master output's peak level per channel (dBFS) over the last few milliseconds; null before any sound. */
  levels(): [number, number] | null {
    if (!this.meterTaps) return null;
    const peakDb = (a: AnalyserNode) => {
      if (!this.meterBuffer || this.meterBuffer.length !== a.fftSize) this.meterBuffer = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(this.meterBuffer as Float32Array<ArrayBuffer>);
      let peak = 0;
      for (const v of this.meterBuffer) peak = Math.max(peak, Math.abs(v));
      return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
    };
    return [peakDb(this.meterTaps[0]), peakDb(this.meterTaps[1])];
  }

  dispose(): void {
    this.stop();
    for (const slot of this.media.values()) {
      slot.el.removeAttribute("src");
      slot.el.load();
      try {
        slot.sourceNode?.disconnect();
        slot.gain?.disconnect();
      } catch {
        /* noop */
      }
    }
    this.media.clear();
    this.images.clear();
    this.overlays.clear();
    for (const nc of this.nestedComps.values()) nc.dispose();
    this.nestedComps.clear();
    this.nestedSounds.clear();
    this.compositor.dispose();
    void this.audioCtx?.close();
  }
}

/** The mutable state a {@link NestedComp}'s sub-engine reads each render. */
interface NestedState {
  project: Project;
  assets: Record<string, MediaAsset>;
  currentTime: number;
  playing: boolean;
  loop: boolean;
  rangeIn: number | null;
  rangeOut: number | null;
  graph?: OpGraph;
  instanceResolver?: InstanceResolver<VideoEvalCtx>;
  resolverVersion?: number;
  renderableResolver?: RenderableResolver;
}

/**
 * A live nested composition renderer: a VISUAL-ONLY {@link PlaybackEngine} bound to an offscreen canvas,
 * driven synchronously by the parent (never its own raf loop, never an AudioContext). Each parent frame the
 * parent hands it the sub's `Project` + hydrated media + the clip-local time; it renders one frame and the
 * parent uploads the canvas as that clip's layer texture. It carries the graph + resolver so the sub's OWN
 * precomp clips recurse (depth-guarded by `depth`).
 */
export class NestedComp {
  readonly canvas: HTMLCanvasElement;
  private engine: PlaybackEngine;
  private st: NestedState;

  constructor(width: number, height: number, depth: number) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = Math.max(2, width);
    this.canvas.height = Math.max(2, height);
    this.st = {
      project: {
        settings: { width: this.canvas.width, height: this.canvas.height },
      } as unknown as Project,
      assets: {},
      currentTime: 0,
      playing: false,
      loop: false,
      rangeIn: null,
      rangeOut: null,
    };
    this.engine = new PlaybackEngine(
      this.canvas,
      { getState: () => this.st, setCurrentTime: () => {}, setPlaying: () => {} },
      { nested: true, depth },
    );
  }

  render(
    project: Project,
    assets: Record<string, MediaAsset>,
    time: number,
    graph: OpGraph | undefined,
    instanceResolver: InstanceResolver<VideoEvalCtx> | undefined,
    resolverVersion: number | undefined,
    renderableResolver?: RenderableResolver,
  ): HTMLCanvasElement {
    const w = Math.max(2, project.settings.width);
    const h = Math.max(2, project.settings.height);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.st = {
      project,
      assets,
      currentTime: time,
      playing: false,
      loop: false,
      rangeIn: null,
      rangeOut: null,
      graph,
      instanceResolver,
      resolverVersion,
      renderableResolver,
    };
    this.engine.renderOnce();
    return this.canvas;
  }

  dispose(): void {
    this.engine.dispose();
  }
}
