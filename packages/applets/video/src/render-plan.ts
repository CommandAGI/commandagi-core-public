// ---------------------------------------------------------------------------
// The video render plan — the runtime-agnostic bridge between the .vid.tsx model and
// ANY concrete renderer.
// ---------------------------------------------------------------------------
// `buildRenderPlan(project, opts)` interprets the pure video `Project` model into
// an abstract, serializable description of the timeline to render:
//
//   • a base-layer VIDEO timeline: an ordered, gap-filled list of `VideoSegment`s
//     (trim window, out-time, fit, transform, leading-edge transition, fades),
//   • an AUDIO plan: per-track sources + a `MixSpec` (built from the SAME
//     `@commandagi/document/audio/dsp` model the client preview uses), and
//   • `unsupported[]`: an HONEST list of everything in the .vid.tsx this reduced
//     plan cannot express (GPU effects, blend modes, keyframes, multi-layer
//     compositing, non-fade animations, exotic transitions, text/shape/midi …).
//
// This module is PURE — no ffmpeg, no browser, no DOM, no Blob/File I/O, no asset
// bytes. It only reads the model. The SAME plan drives two renderers:
//   • packages/applets/video/eval — an ffmpeg ADAPTER for the feasible subset (headless MP4), and
//   • (future) a WebCodecs client renderer on deployments/workloads/machines/desktop-vm-runtime — the full-fidelity path
//     that can honor the transform/effects the ffmpeg subset drops.
// Because the interpretation lives here once, both renderers agree on the timeline.
// ---------------------------------------------------------------------------

import type { Project, Clip, Track, TransitionKind, AudioEffectInstance } from "./types";
import type {
  AudioChain,
  AudioNodeSpec,
  MixSpec,
  MixTrack,
} from "@commandagi/document/audio/dsp";
import { gainToDb } from "@commandagi/document/audio/dsp";
import { projectDuration } from "./project";
import { projectTimebase, secondsToTicks, ticksToMs } from "./timebase";
import type { Rounding } from "@commandagi/time";
import type { RenderOptions } from "./operation-options";

export interface RenderPlanOpts {
  /**
   * Override the project's output RESOLUTION. A thumbnail or a proof render at a smaller size is a
   * property of this render, not of the document, so it belongs here.
   */
  width?: number;
  height?: number;
  /**
   * There is deliberately NO `fps` override.
   *
   * The frame rate is not a rendering preference — it is the unit every authored number in the document
   * counts in (`./timebase.ts`). Letting a caller override it meant the same `.vid.tsx` compiled to
   * different frame boundaries depending on an option the document never saw, which is precisely the
   * hidden channel this work exists to close. Re-time a composition by editing it, or by placing it in
   * another one at a rate.
   */
}

export type FitMode = "fit" | "fill" | "stretch";

/** A static 2D transform snapshot (keyframe animation is flagged, not sampled). */
export interface PlanTransform {
  x: number;
  y: number;
  /** Uniform scale (mean of scaleX/scaleY; non-uniform scale is flagged unsupported). */
  scale: number;
  rotation: number;
}

/** One base-layer visual span on the timeline. `gap` segments are the project background. */
export interface VideoSegment {
  clipId: string;
  /** undefined for a `gap` (background) segment, and for a `precomp` (its content is a nested plan). */
  assetId?: string;
  kind: "video" | "image" | "gap" | "precomp";
  /**
   * For a `precomp` segment: the RECURSIVELY-built {@link RenderPlan} of the nested composition an
   * instance-sourced clip contributes. A renderer produces this clip's pixels by rendering the sub plan
   * (its own segments, at the sub's own resolution) and compositing the result with this segment's
   * transform / fit / in-out / fades. Nesting is to depth — the sub plan may itself carry `precomp`
   * segments. `undefined` on any non-precomp segment.
   */
  precomp?: RenderPlan;
  /** Source-media trim window, in ms (speed is ignored in the reduced plan — see unsupported). */
  srcInMs: number;
  srcOutMs: number;
  /** Where this segment begins on the output timeline, in ms. */
  outStartMs: number;
  /** Visible length on the timeline, in ms. */
  durMs: number;
  /** Track index in `project.tracks` (0 = front). The ffmpeg adapter renders one base layer only. */
  layer: number;
  fit: FitMode;
  transform: PlanTransform;
  /** Leading-edge transition, blending with the PREVIOUS segment. */
  transition: { kind: TransitionKind; ms: number };
  /** Per-segment fade from/to a solid color (from a fade animIn/animOut preset). */
  fadeInMs: number;
  fadeOutMs: number;
  fadeColor: "black" | "white";
}

/** One clip contributing audio to a track, with its clip-level insert chain. */
export interface AudioSourcePlan {
  clipId: string;
  assetId: string;
  srcInMs: number;
  durMs: number;
  outStartMs: number;
  /** Linear per-clip gain (already validated finite; 1 = unity). */
  volume: number;
  /** Clip-level insert chain, translated from the clip's audioEffects. */
  chain: AudioChain;
}

/** A mixer channel plan: a `MixTrack` (fed to dsp `mixdown`) plus the sources that fill its buffer. */
export interface AudioTrackPlan extends MixTrack {
  sources: AudioSourcePlan[];
}

export interface AudioPlan {
  sampleRate: number;
  durationMs: number;
  tracks: AudioTrackPlan[];
  master: AudioChain;
}

/** Something in the .vid.tsx the reduced plan could not represent. */
export interface UnsupportedItem {
  scope: "clip" | "track" | "project" | "transition" | "effect" | "audio";
  /** Owning clip/track/effect id when applicable. */
  id?: string;
  /** Short machine-stable feature key (e.g. "gpuEffect", "blendMode", "keyframes"). */
  feature: string;
  /** Human-readable detail. */
  detail: string;
}

export interface RenderPlan {
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  /** Background color behind all video (project.settings.background). */
  background: string;
  /** Base-layer timeline, sorted by outStartMs, with gaps filled by background segments. */
  segments: VideoSegment[];
  audio: AudioPlan;
  /** HONEST list of everything dropped from the full .vid.tsx. Empty ⇒ a faithful render. */
  unsupported: UnsupportedItem[];
}

/**
 * The transition kinds the REDUCED plan promises (an ffmpeg adapter maps these to xfade names).
 * `none`/`cut` are hard cuts (always fine). Any other kind is flagged unsupported and cut.
 */
export const SUPPORTED_TRANSITIONS: ReadonlySet<TransitionKind> = new Set<TransitionKind>([
  "crossDissolve",
  "fadeToBlack",
  "fadeToWhite",
  "dipToColor",
  "wipeLeft",
  "wipeRight",
  "wipeUp",
  "wipeDown",
  "pushLeft",
  "pushRight",
  "slideUp",
  "slideDown",
  "iris",
  "pixelDissolve",
  "zoomIn",
]);

const EPS_MS = 1; // sub-ms scheduling slop

/**
 * Authored clip seconds → milliseconds, **snapped to a real frame boundary, exactly.**
 *
 * This replaces `s2ms = s => Math.round(s * 1000)`, which was called at nine independent sites. Two
 * defects, both structural rather than cosmetic:
 *
 *  1. It rounded to the millisecond, and a millisecond is not a frame. At 29.97 fps a frame edge falls
 *     at 33.3667 ms, so every cut landed up to half a millisecond off the frame it was made on — and
 *     the plan then described a timeline the document does not have.
 *  2. Each of the nine call sites rounded INDEPENDENTLY. A clip's end and the next clip's start are the
 *     same instant in the document; rounded apart, they leave a sub-millisecond seam that the gap-filler
 *     dutifully renders as a gap.
 *
 * Here the second goes to an exact frame tick in the project's own declared timebase, and that tick goes
 * to milliseconds — both through `@commandagi/time`'s rational rescale, with the rounding stated.
 * Adjacent quantities snap to the SAME frame, so they still meet.
 */
function makeToMs(settings: Project["settings"]): (seconds: number) => number {
  const tb = projectTimebase(settings);
  // TWO STEPS, and the order matters. First snap the authored float second to the NEAREST FRAME — that
  // is the instant the author actually chose, and the float is only its decimal approximation. Then
  // convert that exact frame to milliseconds, always flooring. Flooring uniformly is what makes the
  // conversion a monotone function of the document: two instants that are equal in frames are equal in
  // milliseconds, which is the property adjacency depends on.
  return (seconds) => ticksToMs(secondsToTicks(seconds, tb, "nearest"), tb, "floor");
}

function isDefaultColor(c: Clip): boolean {
  const g = c.color;
  return (
    g.exposure === 0 &&
    g.contrast === 0 &&
    g.saturation === 0 &&
    g.temperature === 0 &&
    g.brightness === 0 &&
    g.hue === 0
  );
}

/**
 * Translate a clip/track/master audio effect (the editor's `AudioEffectInstance`) into a dsp
 * `AudioNodeSpec` the mixdown understands. Returns null for effects with no dsp equivalent
 * (recorded as unsupported by the caller). Param names are read defensively with sane fallbacks
 * because the editor's param schema is loose.
 */
function translateAudioEffect(fx: AudioEffectInstance): AudioNodeSpec | null {
  const p = fx.params || {};
  const num = (keys: string[], dflt: number): number => {
    for (const k of keys) {
      const v = p[k];
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
    return dflt;
  };
  switch (fx.type) {
    case "gain": {
      const g = num(["gain"], 1);
      return { kind: "gain", db: g > 0 ? 20 * Math.log10(g) : -120 };
    }
    // The editor's three bands (its Web Audio EQ): a low shelf at 250 Hz, a peak at 1 kHz (Q 0.8), a high shelf at 4 kHz.
    case "eq":
      return {
        kind: "eq",
        bands: [
          { type: "lowshelf", freq: 250, q: 0.707, gainDb: num(["lowGain"], 0) },
          { type: "peaking", freq: 1000, q: 0.8, gainDb: num(["midGain"], 0) },
          { type: "highshelf", freq: 4000, q: 0.707, gainDb: num(["highGain"], 0) },
        ],
      };
    case "lowpass":
      return {
        kind: "eq",
        bands: [
          {
            type: "lowpass",
            freq: num(["frequency", "freq", "cutoff"], 8000),
            q: num(["Q", "q"], 0.707),
            gainDb: 0,
          },
        ],
      };
    case "highpass":
      return {
        kind: "eq",
        bands: [
          {
            type: "highpass",
            freq: num(["frequency", "freq", "cutoff"], 120),
            q: num(["Q", "q"], 0.707),
            gainDb: 0,
          },
        ],
      };
    // A video's `attack` and `release` are seconds (the SDK's and Web Audio's unit); the dsp's are milliseconds.
    case "compressor":
      return {
        kind: "compressor",
        thresholdDb: num(["threshold", "thresholdDb"], -24),
        ratio: num(["ratio"], 4),
        attackMs: p.attack != null ? num(["attack"], 0.003) * 1000 : num(["attackMs"], 3),
        releaseMs: p.release != null ? num(["release"], 0.25) * 1000 : num(["releaseMs"], 250),
        makeupDb: num(["makeup", "makeupDb", "gain"], 0),
      };
    case "denoise":
      return { kind: "denoise", reductionDb: num(["reduction"], 12), floorDb: num(["floor"], -50) };
    case "loudness":
      return { kind: "loudness", targetLufs: num(["target"], -14), peakDb: num(["peak"], -1) };
    case "reverb":
      return {
        kind: "reverb",
        roomSize: num(["roomSize", "size", "decay"], 0.5),
        mix: num(["mix", "wet"], 0.3),
      };
    case "delay":
      return {
        kind: "delay",
        ms: num(["delayMs", "ms"], p.time != null ? Number(p.time) * 1000 : 250),
        feedback: num(["feedback"], 0.3),
        mix: num(["mix", "wet"], 0.3),
      };
    // 'bandpass' (no single dsp band) and 'distortion' (no dsp node) have no equivalent.
    default:
      return null;
  }
}

/** Build a clip/track/master insert chain from audioEffects, pushing any untranslatable ones to `unsupported`. */
function buildChain(
  fxs: AudioEffectInstance[] | undefined,
  ownerScope: UnsupportedItem["scope"],
  ownerId: string,
  unsupported: UnsupportedItem[],
): AudioChain {
  const chain: AudioChain = [];
  for (const fx of fxs || []) {
    if (fx.enabled === false) continue;
    const node = translateAudioEffect(fx);
    if (node) chain.push(node);
    else
      unsupported.push({
        scope: ownerScope,
        id: ownerId,
        feature: "audioEffect",
        detail: `audio effect '${fx.type}' has no headless-DSP equivalent (rendered dry)`,
      });
  }
  return chain;
}

/** The base video track = the bottom-most video track that has clips (renders behind the others). */
function pickBaseVideoTrack(project: Project): Track | null {
  let base: Track | null = null;
  for (const t of project.tracks) {
    if (t.kind === "video" && !t.hidden && t.clips.length > 0) base = t; // last wins ⇒ bottom-most
  }
  return base;
}

/**
 * Interpret a video `Project` into a reduced, runtime-agnostic `RenderPlan` for the ffmpeg-feasible
 * subset, honestly flagging everything it drops. Pure: reads the model only (no asset bytes).
 *
 * `precomps` (keyed by clip id) supplies the RECURSIVELY-built sub {@link RenderPlan} for each
 * instance-sourced (nested-composition) clip. A precomp clip has NO `assetId` — its pixels come from
 * rendering the sub plan — so it can only be materialized when its plan is passed here. The graph
 * `composite` op (which alone resolves instance nodes) threads this map in; a bare `buildRenderPlan`
 * called straight off a `Project` (no graph) has no precomps, and an instance-sourced clip falls
 * through to a background gap (honest: a flat Project projection can't carry the nested content).
 */
export function buildRenderPlan(
  project: Project,
  opts: RenderPlanOpts = {},
  precomps: Record<string, RenderPlan> = {},
): RenderPlan {
  const unsupported: UnsupportedItem[] = [];
  const width = opts.width ?? project.settings.width ?? 1920;
  const height = opts.height ?? project.settings.height ?? 1080;
  // The document's own rate, and therefore the document's own unit. Validated here rather than defaulted:
  // `rationalizeFps` refuses a rate with no exact rational form instead of inventing a denominator.
  const fps = project.settings.fps;
  const toMs = makeToMs(project.settings);
  const sampleRate = project.settings.sampleRate ?? 48000;
  const durationMs = toMs(projectDuration(project));
  const background = project.settings.background ?? "#000000";

  // ── Video: one base layer ────────────────────────────────────────────────
  const baseTrack = pickBaseVideoTrack(project);
  const baseIndex = baseTrack ? project.tracks.indexOf(baseTrack) : -1;

  // Flag every other video track's clips as multi-layer compositing (not expressible in the reduced plan).
  for (const t of project.tracks) {
    if (t.kind !== "video" || t === baseTrack) continue;
    for (const c of t.clips) {
      if (
        c.kind === "video" ||
        c.kind === "image" ||
        c.kind === "text" ||
        c.kind === "shape" ||
        c.kind === "renderable"
      ) {
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "multiLayerComposite",
          detail: `clip '${c.name}' on overlay track '${t.name}' — multi-track compositing needs the full renderer`,
        });
      }
    }
  }

  const segments: VideoSegment[] = [];
  const flagClipExtras = (c: Clip) => {
    if (c.effects && c.effects.length)
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "gpuEffect",
        detail: `${c.effects.length} GPU effect(s) on '${c.name}' (shaders — full renderer only)`,
      });
    if (c.blendMode && c.blendMode !== "normal")
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "blendMode",
        detail: `blend mode '${c.blendMode}' on '${c.name}'`,
      });
    if (c.keyframes && c.keyframes.length)
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "keyframes",
        detail: `keyframe animation on '${c.name}' (static values used)`,
      });
    if (c.trackers && c.trackers.length)
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "motionTracker",
        detail: `motion tracker(s) on '${c.name}'`,
      });
    if (c.followTrackerId)
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "followTracker",
        detail: `'${c.name}' follows a motion tracker`,
      });
    if (!isDefaultColor(c))
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "colorGrade",
        detail: `color grade on '${c.name}'`,
      });
    if (typeof c.opacity === "number" && c.opacity < 0.999)
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "opacity",
        detail: `opacity ${c.opacity} on '${c.name}' (rendered opaque)`,
      });
    if (c.crop && (c.crop.top || c.crop.right || c.crop.bottom || c.crop.left))
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "crop",
        detail: `edge crop on '${c.name}'`,
      });
    if (c.speed && Math.abs(c.speed - 1) > 1e-3)
      unsupported.push({
        scope: "clip",
        id: c.id,
        feature: "speed",
        detail: `speed ${c.speed}× on '${c.name}' (rendered at 1×)`,
      });
    // NOTE: transform (x/y/scale/rotation) is carried faithfully in the plan — a full renderer
    // (WebCodecs) honors it. Whether a given renderer can express it is that renderer's concern
    // (the ffmpeg adapter, e.g., renders fit-framed and reports transform as ITS own limitation).
    // Intro/outro presets: only 'fade' is expressible; everything else is dropped.
    for (const [edge, anim] of [
      ["animIn", c.animIn],
      ["animOut", c.animOut],
    ] as const) {
      if (anim && anim.preset !== "none" && anim.preset !== "fade") {
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "animPreset",
          detail: `${edge} '${anim.preset}' on '${c.name}' (only 'fade' is expressible)`,
        });
      }
    }
  };

  const segmentFromClip = (c: Clip): VideoSegment => {
    flagClipExtras(c);
    const trans = c.transitionIn ?? { kind: "none" as TransitionKind, duration: 0 };
    let tKind: TransitionKind = trans.kind;
    let tMs = toMs(trans.duration || 0);
    if (tKind !== "none" && tKind !== "cut" && !SUPPORTED_TRANSITIONS.has(tKind)) {
      unsupported.push({
        scope: "transition",
        id: c.id,
        feature: "transition",
        detail: `transition '${tKind}' on '${c.name}' is not in the ffmpeg subset (rendered as a cut)`,
      });
      tKind = "cut";
      tMs = 0;
    }
    const align = trans.params?.align;
    if (tKind !== "none" && tKind !== "cut" && align && align !== "start")
      unsupported.push({
        scope: "transition",
        id: c.id,
        feature: "transitionAlign",
        detail: `transition on '${c.name}' is aligned "${align}" on the cut (rendered starting at the cut)`,
      });
    const fadeColor: "black" | "white" = tKind === "fadeToWhite" ? "white" : "black";
    const fadeInMs = c.animIn?.preset === "fade" ? toMs(c.animIn.duration || 0) : 0;
    const fadeOutMs = c.animOut?.preset === "fade" ? toMs(c.animOut.duration || 0) : 0;
    // A clip's LENGTH is the distance between its converted endpoints, never a separately converted
    // duration. Converting a length independently is what left a seam: `toMs(start) + toMs(duration)`
    // and `toMs(start + duration)` are different numbers whenever either rounds, so the end of one clip
    // and the start of the next stopped agreeing on an instant the document says is the same one.
    const startMs = toMs(c.start);
    const endMs = toMs(c.start + c.duration);
    const durMs = endMs - startMs;
    const inMs = toMs(c.inPoint || 0);
    // An instance-sourced (nested-composition) clip: its content is the recursively-built sub plan,
    // composited at this clip's transform / fit / in-out. It carries no assetId.
    const sub = precomps[c.id];
    return {
      clipId: c.id,
      assetId: sub ? undefined : c.assetId,
      kind: sub ? "precomp" : c.kind === "image" ? "image" : "video",
      ...(sub ? { precomp: sub } : {}),
      srcInMs: inMs,
      srcOutMs: inMs + durMs,
      outStartMs: startMs,
      durMs,
      layer: baseIndex,
      fit: c.fitMode ?? "fit",
      transform: {
        x: c.transform.x,
        y: c.transform.y,
        scale: (c.transform.scaleX + c.transform.scaleY) / 2,
        rotation: c.transform.rotation,
      },
      transition: { kind: tKind, ms: tMs },
      fadeInMs,
      fadeOutMs,
      fadeColor,
    };
  };

  const gapSegment = (startMs: number, endMs: number): VideoSegment => ({
    clipId: `gap_${startMs}`,
    kind: "gap",
    srcInMs: 0,
    srcOutMs: endMs - startMs,
    outStartMs: startMs,
    durMs: endMs - startMs,
    layer: baseIndex,
    fit: "stretch",
    transform: { x: 0, y: 0, scale: 1, rotation: 0 },
    transition: { kind: "none", ms: 0 },
    fadeInMs: 0,
    fadeOutMs: 0,
    fadeColor: "black",
  });

  if (baseTrack) {
    const visual = baseTrack.clips
      .filter((c) => c.kind === "video" || c.kind === "image")
      .slice()
      .sort((a, b) => a.start - b.start);
    // Flag base-track clips we can't render as visuals (still occupy the timeline ⇒ becomes a gap).
    for (const c of baseTrack.clips) {
      if (c.kind === "text")
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "textClip",
          detail: `text clip '${c.name}' needs text rasterization (full renderer)`,
        });
      else if (c.kind === "shape")
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "shapeClip",
          detail: `sticker/shape clip '${c.name}' (full renderer)`,
        });
      else if (c.kind === "renderable")
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "renderableClip",
          // A live reference is not a media file: rendering it means resolving another document and
          // drawing its scene, which is the full renderer's job and not ffmpeg's. Saying so is the
          // whole contract of this list — the alternative is a frame that is silently missing an
          // artboard nobody can account for.
          detail: `clip '${c.name}' instances the live document '${c.renderable?.ref.locator ?? "?"}'; resolving a renderable reference needs the full renderer`,
        });
      else if (c.kind === "adjustment")
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "adjustmentClip",
          detail: `adjustment clip '${c.name}' (full renderer)`,
        });
    }
    let cursorMs = 0;
    for (const c of visual) {
      // The SAME expressions the clip's own segment uses, so the gap-filler and the segment can never
      // disagree about where a clip begins or ends.
      const startMs = toMs(c.start);
      if (startMs > cursorMs + EPS_MS) segments.push(gapSegment(cursorMs, startMs));
      segments.push(segmentFromClip(c));
      cursorMs = toMs(c.start + c.duration);
    }
    // Extend to the full project duration so audio that outlasts the video isn't clipped.
    if (durationMs > cursorMs + EPS_MS) segments.push(gapSegment(cursorMs, durationMs));
  } else if (durationMs > 0) {
    // No renderable video at all: a black canvas for the whole timeline (audio still plays).
    segments.push(gapSegment(0, durationMs));
  }

  // ── Audio: one MixTrack per contributing track ────────────────────────────
  const audioTracks: AudioTrackPlan[] = [];
  for (const t of project.tracks) {
    // Audio comes from audio-track audio clips and from video-track clips whose asset has audio.
    const sources: AudioSourcePlan[] = [];
    for (const c of t.clips) {
      if (!c.assetId) continue;
      const contributes = c.kind === "audio" || c.kind === "video";
      if (!contributes) continue;
      sources.push({
        clipId: c.id,
        assetId: c.assetId,
        srcInMs: toMs(c.inPoint || 0),
        durMs: toMs(c.start + c.duration) - toMs(c.start),
        outStartMs: toMs(c.start),
        volume: typeof c.volume === "number" && Number.isFinite(c.volume) ? c.volume : 1,
        chain: buildChain(c.audioEffects, "clip", c.id, unsupported),
      });
      if (c.kind === "midi") {
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "midiClip",
          detail: `MIDI clip '${c.name}' needs the software synth (full renderer)`,
        });
      }
    }
    // Flag midi clips even on midi tracks (they never get a source above).
    for (const c of t.clips) {
      if (c.kind === "midi")
        unsupported.push({
          scope: "clip",
          id: c.id,
          feature: "midiClip",
          detail: `MIDI clip '${c.name}' is not synthesized headlessly`,
        });
    }
    if (sources.length === 0) continue;
    audioTracks.push({
      id: t.id,
      name: t.name,
      gainDb: gainToDb(typeof t.volume === "number" && Number.isFinite(t.volume) ? t.volume : 1),
      pan: 0,
      mute: !!t.muted,
      solo: false,
      chain: buildChain(t.audioEffects, "track", t.id, unsupported),
      sources,
    });
  }
  const master = buildChain(project.masterEffects, "project", project.id, unsupported);

  const audio: AudioPlan = { sampleRate, durationMs, tracks: audioTracks, master };

  return { width, height, fps, durationMs, background, segments, audio, unsupported };
}

/** Bits per pixel per frame of each quality of the `render` operation (operation-options.ts). */
const QUALITY_BITS: Record<RenderOptions["quality"], number> = { high: 0.18, medium: 0.1, low: 0.05 };

/** The picture's bitrate (bits per second) of a render: both renderers (the browser's and video-eval's) ask here. */
export function renderBitrate(width: number, height: number, fps: number, quality: RenderOptions["quality"]): number {
  return Math.round(width * height * fps * QUALITY_BITS[quality]);
}

/**
 * The part of a video (`duration` seconds long) that a render writes: `start` and `end` held inside the video, the
 * whole of it when both are absent. A part with no length is refused, by both renderers, with one sentence.
 */
export function renderSpan(duration: number, start?: number, end?: number): { start: number; end: number } {
  const from = Math.max(0, start ?? 0);
  const to = Math.min(duration, end ?? duration);
  if (!(to > from)) throw new Error(`nothing to render between ${from} s and ${to} s: the video is ${duration} s long`);
  return { start: from, end: to };
}

/** Derive the dsp `MixSpec` from an `AudioPlan` (DRY: the ffmpeg adapter feeds this to `mixdown`). */
export function toMixSpec(audio: AudioPlan): MixSpec {
  return {
    sampleRate: audio.sampleRate,
    tracks: audio.tracks.map((t) => ({
      id: t.id,
      name: t.name,
      gainDb: t.gainDb,
      pan: t.pan,
      mute: t.mute,
      solo: t.solo,
      chain: t.chain,
    })),
    master: audio.master,
  };
}
