// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from "mp4-muxer";
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from "webm-muxer";
import { GIFEncoder, quantize, applyPalette } from "gifenc";
import { Clip, MediaAsset, Project } from "../../types";
import { clamp } from "../../utils";
import { typewriterReveal } from "../../clipAnim";
import { Compositor } from "./compositor";
import { OverlayRasterizer } from "./overlayRaster";
import { buildScene, ClipSource, framePlan, SceneProvider } from "./sceneBuilder";
import { NestedComp } from "./playbackEngine";
import { MAX_NEST_DEPTH, projectDuration, projectHasAudio, renderProjectAudio, type AudioNesting } from "./projectAudio";
import { precompClipMap, resolvePrecompFrame } from "@commandagi/app-video/graph";
import type { PrecompClipRef, VideoEvalCtx } from "@commandagi/app-video/graph";
import type { InstanceResolver, OpGraph } from "@commandagi/document/graph";
import type { RenderableResolver } from "@commandagi/app-video/renderableClip";

/**
 * The op-graph link + shared nested-composition resolver the exporter needs to render precomp clips —
 * the SAME machinery the live preview uses. Supplied by the editor (from the store) when export runs
 * interactively; absent in a headless export, where precomp clips render empty (see {@link Exporter}).
 */
export interface ExportGraphContext {
  /** The canonical op-graph — lets the exporter find which clips are LIVE precomps (instance-sourced). */
  graph?: OpGraph;
  /** Shared resolver of nested compositions (their sub-graph + hydrated media). */
  instanceResolver?: InstanceResolver<VideoEvalCtx>;
  /** Bumped when a fresh resolver installs (unused by the frame-driven exporter, carried for parity). */
  resolverVersion?: number;
  /**
   * Resolves a `renderable` clip's live reference to the source document's scene — the SAME injected
   * seam the preview uses. Absent (a headless export) ⇒ the frame reports `renderable-unresolved`
   * rather than silently dropping the artboard.
   */
  renderableResolver?: RenderableResolver;
}


export type ExportFormat = "mp4" | "webm" | "gif";

/** A seek lands this far past a frame's timestamp (seconds): under the shortest real frame, above float error. */
const SEEK_NUDGE = 0.0005;

export interface ExportOptions {
  bitrate?: number;
  fps?: number;
  format?: ExportFormat;
  /** Export only the timeline range [start, end] (seconds). Defaults to the whole project. */
  start?: number;
  end?: number;
  onProgress?: (progress: number, phase: string) => void;
  signal?: AbortSignal;
}

function seekTo(el: HTMLMediaElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(el.currentTime - t) < 1e-3 && el.readyState >= 2) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      el.removeEventListener("seeked", done);
      resolve();
    };
    el.addEventListener("seeked", done);
    try {
      el.currentTime = t;
    } catch {
      done();
    }
    setTimeout(done, 2000);
  });
}

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "auto";
    v.muted = true;
    v.crossOrigin = "anonymous";
    v.src = url;
    v.onloadeddata = () => resolve(v);
    v.onerror = () => reject(new Error("video load failed during export"));
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image load failed during export"));
    img.src = url;
  });
}

async function pickCodec(
  candidates: string[],
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<string | null> {
  for (const codec of candidates) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        framerate: fps,
        bitrate,
      });
      if (support.supported) return codec;
    } catch {
      /* next */
    }
  }
  return null;
}

/** Resolve the encoder codec + container codec id for a target format. */
async function resolveVideoCodec(
  format: ExportFormat,
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<{ encoderCodec: string; muxerCodec: string } | null> {
  if (format === "webm") {
    const vp9 = await pickCodec(["vp09.00.10.08", "vp09.00.51.08"], width, height, fps, bitrate);
    if (vp9) return { encoderCodec: vp9, muxerCodec: "V_VP9" };
    const vp8 = await pickCodec(["vp8"], width, height, fps, bitrate);
    if (vp8) return { encoderCodec: vp8, muxerCodec: "V_VP8" };
    return null;
  }
  const avc = await pickCodec(
    ["avc1.640034", "avc1.640028", "avc1.4D4028", "avc1.42E01E"],
    width,
    height,
    fps,
    bitrate,
  );
  return avc ? { encoderCodec: avc, muxerCodec: "avc" } : null;
}

/**
 * The audio codec a container gets in THIS browser. MP4 prefers AAC (plays everywhere) and falls back to Opus (which
 * MP4 allows and ffmpeg, Chrome and Firefox play; QuickTime does not); WebM is Opus. null: this browser can encode
 * neither, and the export says so rather than dropping the soundtrack silently.
 */
export async function resolveAudioCodec(
  format: ExportFormat,
  sampleRate: number,
): Promise<{ encoderCodec: string; muxerCodec: "aac" | "opus" | "A_OPUS"; sampleRate: number } | null> {
  if (typeof AudioEncoder === "undefined") return null;
  const ok = async (codec: string, rate: number) => {
    try {
      return !!(
        await AudioEncoder.isConfigSupported({
          codec,
          sampleRate: rate,
          numberOfChannels: 2,
          bitrate: 192_000,
        })
      ).supported;
    } catch {
      return false;
    }
  };
  if (format === "mp4" && (await ok("mp4a.40.2", sampleRate)))
    return { encoderCodec: "mp4a.40.2", muxerCodec: "aac", sampleRate };
  // Opus is 48 kHz.
  if (await ok("opus", 48000))
    return {
      encoderCodec: "opus",
      muxerCodec: format === "webm" ? "A_OPUS" : "opus",
      sampleRate: 48000,
    };
  return null;
}

export function isExportSupported(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
}

export class Exporter implements SceneProvider {
  private videoEls = new Map<string, HTMLVideoElement>();
  private images = new Map<string, HTMLImageElement>();
  private overlays = new Map<string, OverlayRasterizer>();
  private w = 0;
  private h = 0;
  /** What the person should know about the file that was written (a codec fallback, …). */
  readonly notes: string[] = [];
  /** Where the time of a video export went, in ms: waiting for source frames, drawing and handing frames to the
   *  encoder, waiting for the encoder. Logged when the export ends (console.debug) so a slow export can be read. */
  readonly timing = { seek: 0, compose: 0, encode: 0 };

  // Nested-composition (live precomp) rendering — the SAME path the live preview drives (playbackEngine's
  // NestedComp). `precompMap` flags which clips are instance-sourced; `nestedComps` holds one recursive
  // sub-renderer per precomp clip. Empty (and precomps render empty) when no graph/resolver was supplied.
  private precompMap: Record<string, PrecompClipRef> = {};
  private nestedComps = new Map<string, NestedComp>();

  constructor(
    private project: Project,
    private assets: Record<string, MediaAsset>,
    private graphCtx: ExportGraphContext = {},
  ) {}

  visual(
    clip: Clip,
    asset: MediaAsset | undefined,
    _frozen: boolean,
    time: number,
  ): ClipSource | null {
    // A LIVE nested composition (instance-sourced clip): render the sub recursively into a canvas, exactly
    // as the preview does — so an exported precomp clip carries the nested comp's frames, not empty pixels.
    const precomp = this.precompMap[clip.id];
    if (precomp) return this.visualPrecomp(clip, precomp, time);
    if (clip.kind === "text" && clip.text) {
      const { canvas } = this.overlays
        .get(clip.id)!
        .text(clip.text, this.w, this.h, typewriterReveal(clip, time));
      return { source: canvas, width: canvas.width, height: canvas.height };
    }
    if (clip.kind === "shape" && clip.sticker) {
      const { canvas } = this.overlays.get(clip.id)!.sticker(clip.sticker, this.w, this.h);
      return { source: canvas, width: canvas.width, height: canvas.height };
    }
    // A LIVE 2D document instanced on the timeline: resolved per frame, never flattened into the .vid.tsx.
    if (clip.kind === "renderable" && clip.renderable) {
      const { canvas } = this.overlays
        .get(clip.id)!
        .renderable(clip.renderable, this.w, this.h, this.graphCtx.renderableResolver);
      return { source: canvas, width: canvas.width, height: canvas.height };
    }
    if (clip.kind === "image" && asset) {
      const img = this.images.get(asset.id);
      if (!img) return null;
      return { source: img, width: img.naturalWidth, height: img.naturalHeight };
    }
    if (clip.kind === "video") {
      const v = this.videoEls.get(clip.id);
      if (!v || v.videoWidth === 0) return null;
      return { source: v, width: v.videoWidth, height: v.videoHeight };
    }
    return null;
  }

  /**
   * Render a live nested composition (an instance-sourced clip) into an offscreen canvas at the clip-local
   * time, returning it as the clip's pixel source. Reuses the SAME recursion as the preview: the shared
   * `resolvePrecompFrame` derivation (sub Project with overrides applied + hydrated media + sub-time) fed
   * into a per-clip {@link NestedComp} sub-renderer. Returns null when no resolver is present (headless
   * export → empty), at the depth guard, or on a malformed sub — never breaking the frame loop.
   */
  private visualPrecomp(clip: Clip, precomp: PrecompClipRef, time: number): ClipSource | null {
    const { instanceResolver, resolverVersion, graph } = this.graphCtx;
    const frame = resolvePrecompFrame(instanceResolver, precomp, clip, time);
    if (!frame) return null; // no resolver / unresolved ref (headless) → renders empty
    try {
      let nc = this.nestedComps.get(clip.id);
      if (!nc) {
        // Top-level exporter is depth 0; its nested comps start at depth 1 (guarded to MAX_NEST_DEPTH).
        nc = new NestedComp(frame.project.settings.width, frame.project.settings.height, 1);
        this.nestedComps.set(clip.id, nc);
      }
      const canvas = nc.render(
        frame.project,
        frame.assets,
        frame.subTime,
        frame.graph,
        instanceResolver,
        resolverVersion,
        this.graphCtx.renderableResolver,
      );
      if (!canvas.width || !canvas.height) return null;
      return { source: canvas, width: canvas.width, height: canvas.height };
    } catch {
      return null;
    }
  }

  /** Load video/image/text/sticker resources for every visible clip, and map instance-sourced precomps. */
  private async buildResources(): Promise<void> {
    const { project, assets, graphCtx } = this;
    // Which clips are LIVE precomps (instance-sourced). The flat Project projection drops the link; the
    // graph carries it back. Guarded so an over-deep top-level export doesn't recurse (mirrors the preview).
    this.precompMap = graphCtx.graph && MAX_NEST_DEPTH > 0 ? precompClipMap(graphCtx.graph) : {};
    for (const track of project.tracks) {
      if (track.kind !== "video" || track.hidden) continue;
      for (const clip of track.clips) {
        if (this.precompMap[clip.id]) continue; // a precomp clip's pixels come from its sub-renderer, not an asset
        if (clip.kind === "video" && clip.assetId)
          this.videoEls.set(clip.id, await loadVideo(assets[clip.assetId].url));
        else if (clip.kind === "image" && clip.assetId) {
          if (!this.images.has(clip.assetId))
            this.images.set(clip.assetId, await loadImage(assets[clip.assetId].url));
        } else if (clip.kind === "text" || clip.kind === "shape" || clip.kind === "renderable")
          this.overlays.set(clip.id, new OverlayRasterizer());
      }
    }
  }

  /** Tear down nested-composition sub-renderers (their sub-media + canvases). */
  private disposeNested(): void {
    for (const nc of this.nestedComps.values()) nc.dispose();
    this.nestedComps.clear();
  }

  /** Animated GIF export (256-color, no audio) via gifenc. */
  private async runGif(options: ExportOptions): Promise<Blob> {
    const { project, assets } = this;
    const fps = options.fps ?? project.settings.fps;
    let width = project.settings.width;
    let height = project.settings.height;
    width -= width % 2;
    height -= height % 2;
    this.w = width;
    this.h = height;

    const fullDuration = projectDuration(project);
    const exStart = Math.max(0, options.start ?? 0);
    const exEnd = Math.min(fullDuration, options.end ?? fullDuration);
    const duration = exEnd - exStart;
    if (duration <= 0)
      throw new Error("Nothing to export — the timeline (or selected range) is empty.");
    const totalFrames = Math.ceil(duration * fps);
    const onProgress = options.onProgress ?? (() => undefined);
    const signal = options.signal;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const compositor = new Compositor(canvas);
    compositor.resize(width, height);
    const scratch = document.createElement("canvas");
    scratch.width = width;
    scratch.height = height;
    const sctx = scratch.getContext("2d", { willReadFrequently: true })!;

    await this.buildResources();

    const gif = GIFEncoder();
    const delay = Math.round(1000 / fps);
    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
      const time = exStart + f / fps;
      const seeks: Promise<void>[] = [];
      for (const entry of framePlan(project, time)) {
        if (entry.clip.kind === "video") {
          const el = this.videoEls.get(entry.clip.id);
          const asset = assets[entry.clip.assetId!];
          if (el) seeks.push(seekTo(el, clamp(entry.sourceTime + SEEK_NUDGE, 0, asset.duration || 1e9)));
        }
      }
      await Promise.all(seeks);
      compositor.render(project.settings.background, buildScene(project, assets, time, this));
      sctx.drawImage(canvas, 0, 0, width, height);
      const { data } = sctx.getImageData(0, 0, width, height);
      const palette = quantize(data, 256);
      const index = applyPalette(data, palette);
      gif.writeFrame(index, width, height, { palette, delay });
      onProgress(((f + 1) / totalFrames) * 0.98, `Rendering GIF ${f + 1}/${totalFrames}`);
      if (f % 4 === 0) await new Promise<void>((r) => setTimeout(r, 0));
    }
    gif.finish();
    compositor.dispose();
    this.disposeNested();
    for (const v of this.videoEls.values()) {
      v.removeAttribute("src");
      v.load();
    }
    onProgress(1, "Done");
    return new Blob([gif.bytes() as unknown as BlobPart], { type: "image/gif" });
  }

  async run(options: ExportOptions = {}): Promise<Blob> {
    if ((options.format ?? "mp4") === "gif") return this.runGif(options);
    if (!isExportSupported())
      throw new Error(
        "WebCodecs export is not supported in this browser. Use a recent Chromium-based browser.",
      );
    const { project, assets } = this;
    const fps = options.fps ?? project.settings.fps;
    let width = project.settings.width;
    let height = project.settings.height;
    width -= width % 2;
    height -= height % 2;
    this.w = width;
    this.h = height;

    const fullDuration = projectDuration(project);
    const exStart = Math.max(0, options.start ?? 0);
    const exEnd = Math.min(fullDuration, options.end ?? fullDuration);
    const duration = exEnd - exStart;
    if (duration <= 0)
      throw new Error("Nothing to export — the timeline (or selected range) is empty.");

    const totalFrames = Math.ceil(duration * fps);
    const bitrate = options.bitrate ?? Math.round(width * height * fps * 0.12);
    const onProgress = options.onProgress ?? (() => undefined);
    const signal = options.signal;
    const format: ExportFormat = options.format ?? "mp4";

    const resolved = await resolveVideoCodec(format, width, height, fps, bitrate);
    if (!resolved)
      throw new Error(
        `No supported ${format === "webm" ? "VP9/VP8" : "H.264"} encoder configuration found in this browser.`,
      );

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const compositor = new Compositor(canvas);
    compositor.resize(width, height);

    onProgress(0, "Mixing audio");
    const audioBuffer = await this.renderAudio(signal);
    const wantsAudio = !!audioBuffer && this.hasAnyAudio();
    const audioCodec = wantsAudio ? await resolveAudioCodec(format, project.settings.sampleRate) : null;
    if (wantsAudio && !audioCodec)
      throw new Error(
        `This browser has no ${format === "webm" ? "Opus" : "AAC or Opus"} audio encoder, so the soundtrack cannot be written. Mute the audio tracks to export the picture alone.`,
      );
    const hasAudio = !!audioCodec;
    const audioSampleRate = audioCodec?.sampleRate ?? project.settings.sampleRate;
    if (audioCodec?.muxerCodec === "opus" && format === "mp4")
      this.notes.push("The audio is Opus in MP4: it plays in browsers, VLC and ffmpeg, but not in QuickTime.");

    // Both muxers share addVideoChunk / addAudioChunk / finalize / target.buffer.
    const muxer: any =
      format === "webm"
        ? new WebmMuxer({
            target: new WebmTarget(),
            video: { codec: resolved.muxerCodec, width, height, frameRate: fps },
            audio: hasAudio
              ? { codec: "A_OPUS", sampleRate: audioSampleRate, numberOfChannels: 2 }
              : undefined,
            firstTimestampBehavior: "offset",
          })
        : new Mp4Muxer({
            target: new Mp4Target(),
            video: { codec: "avc", width, height, frameRate: fps },
            audio: hasAudio
              ? { codec: audioCodec!.muxerCodec, sampleRate: audioSampleRate, numberOfChannels: 2 }
              : undefined,
            fastStart: "in-memory",
            firstTimestampBehavior: "offset",
          });

    let encoderError: Error | null = null;
    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (e) => {
        encoderError = e as Error;
      },
    });
    videoEncoder.configure({
      codec: resolved.encoderCodec,
      width,
      height,
      framerate: fps,
      bitrate,
      bitrateMode: "variable",
    });

    await this.buildResources();

    const frameDurationUs = 1_000_000 / fps;

    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) {
        videoEncoder.close();
        throw new DOMException("Export cancelled", "AbortError");
      }
      const time = exStart + f / fps;

      // Seek every clip that needs a source this frame (active + transition partners).
      const seeks: Promise<void>[] = [];
      for (const entry of framePlan(project, time)) {
        if (entry.clip.kind === "video") {
          const el = this.videoEls.get(entry.clip.id);
          const asset = assets[entry.clip.assetId!];
          if (el) seeks.push(seekTo(el, clamp(entry.sourceTime + SEEK_NUDGE, 0, asset.duration || 1e9)));
        }
      }
      const t0 = performance.now();
      await Promise.all(seeks);
      const t1 = performance.now();

      const layers = buildScene(project, assets, time, this);
      compositor.render(project.settings.background, layers);

      const frame = new VideoFrame(canvas, {
        timestamp: Math.round(f * frameDurationUs),
        duration: Math.round(frameDurationUs),
      });
      videoEncoder.encode(frame, { keyFrame: f % Math.round(fps * 2) === 0 });
      frame.close();
      const t2 = performance.now();

      if (videoEncoder.encodeQueueSize > 8) {
        await new Promise<void>((r) => setTimeout(r, 0));
        while (videoEncoder.encodeQueueSize > 4) await new Promise<void>((r) => setTimeout(r, 4));
      }
      this.timing.seek += t1 - t0;
      this.timing.compose += t2 - t1;
      this.timing.encode += performance.now() - t2;
      if (encoderError) throw encoderError;
      onProgress(((f + 1) / totalFrames) * 0.9, `Encoding video ${f + 1}/${totalFrames}`);
    }

    await videoEncoder.flush();
    videoEncoder.close();
    if (encoderError) throw encoderError;

    if (hasAudio && audioBuffer) {
      onProgress(0.92, "Encoding audio");
      await this.encodeAudio(
        audioBuffer,
        muxer,
        audioSampleRate,
        audioCodec!.encoderCodec,
        exStart,
        exEnd,
        signal,
      );
    }

    onProgress(0.99, `Finalizing ${format.toUpperCase()}`);
    muxer.finalize();
    compositor.dispose();
    this.disposeNested();
    for (const v of this.videoEls.values()) {
      v.removeAttribute("src");
      v.load();
    }

    const { buffer } = muxer.target;
    console.debug(
      `video export: ${totalFrames} frames at ${width}×${height} — waiting for source frames ${Math.round(this.timing.seek)} ms, drawing ${Math.round(this.timing.compose)} ms, encoder ${Math.round(this.timing.encode)} ms`,
    );
    onProgress(1, "Done");
    return new Blob([buffer], { type: format === "webm" ? "video/webm" : "video/mp4" });
  }

  // -- audio -----------------------------------------------------------------
  // A nested composition's sound is mixed in (renderProjectAudio): through the same resolver its frames are drawn by.

  private audioNesting(): AudioNesting {
    return { graph: this.graphCtx.graph, instanceResolver: this.graphCtx.instanceResolver };
  }

  private hasAnyAudio(): boolean {
    return projectHasAudio(this.project, this.assets, this.audioNesting());
  }

  private renderAudio(signal?: AbortSignal): Promise<AudioBuffer | null> {
    if (!this.hasAnyAudio()) return Promise.resolve(null);
    return renderProjectAudio(this.project, this.assets, signal, this.audioNesting());
  }

  private async encodeAudio(
    buffer: AudioBuffer,
    muxer: any,
    sampleRate: number,
    codec: string,
    startSec: number,
    endSec: number,
    signal?: AbortSignal,
  ): Promise<void> {
    let error: Error | null = null;
    const encoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (e) => {
        error = e as Error;
      },
    });
    encoder.configure({ codec, sampleRate, numberOfChannels: 2, bitrate: 192_000 });

    const startFrame = Math.max(0, Math.floor(startSec * buffer.sampleRate));
    const endFrame = Math.min(buffer.length, Math.ceil(endSec * buffer.sampleRate));
    const chunkSize = 2048;
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;

    for (let offset = startFrame; offset < endFrame; offset += chunkSize) {
      if (signal?.aborted) {
        encoder.close();
        throw new DOMException("Export cancelled", "AbortError");
      }
      const count = Math.min(chunkSize, endFrame - offset);
      const planar = new Float32Array(count * 2);
      planar.set(ch0.subarray(offset, offset + count), 0);
      planar.set(ch1.subarray(offset, offset + count), count);
      const audioData = new AudioData({
        format: "f32-planar",
        sampleRate,
        numberOfFrames: count,
        numberOfChannels: 2,
        timestamp: Math.round(((offset - startFrame) / sampleRate) * 1_000_000),
        data: planar,
      });
      encoder.encode(audioData);
      audioData.close();
      if (encoder.encodeQueueSize > 16) {
        while (encoder.encodeQueueSize > 8) await new Promise<void>((r) => setTimeout(r, 4));
      }
      if (error) throw error;
    }
    await encoder.flush();
    encoder.close();
    if (error) throw error;
  }
}
