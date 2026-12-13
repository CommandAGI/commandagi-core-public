// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
// ---------------------------------------------------------------------------
// Scene builder
// ---------------------------------------------------------------------------
// Shared logic that turns the project + a time into an ordered list of
// RenderLayers (with effects + transitions + motion-tracked transforms).
// Both the live preview engine and the offline exporter feed this the same
// way, differing only in how they resolve a clip's pixel source.
// ---------------------------------------------------------------------------

import {
  Clip,
  MediaAsset,
  MotionTracker,
  Project,
  Transform,
} from "../../types";
import { clamp, deepClone } from "../../utils";
import { evaluateKeyframes, keyedPlacement } from "../../keyframes";
import { applyClipAnimation } from "../../clipAnim";
import { FitMode, RenderLayer } from "./compositor";

export interface ClipSource {
  source: TexImageSource;
  width: number;
  height: number;
}

export interface SceneProvider {
  /** Resolve a clip's current pixel source, or null if not ready. `time` is the timeline time. */
  visual(
    clip: Clip,
    asset: MediaAsset | undefined,
    frozen: boolean,
    time: number,
  ): ClipSource | null;
}

export function previousClip(track: { clips: Clip[] }, clip: Clip): Clip | null {
  let best: Clip | null = null;
  let bestEnd = -Infinity;
  for (const c of track.clips) {
    if (c.id === clip.id) continue;
    const end = c.start + c.duration;
    if (c.start < clip.start && end > bestEnd && end >= clip.start - 0.04) {
      best = c;
      bestEnd = end;
    }
  }
  return best;
}

/**
 * The timeline window a clip's transition plays in, by its alignment on the cut (the clip's start): it starts at the
 * cut ("start", the default), is centred on it ("center"), or ends at it ("end"). Null: no transition.
 */
export function transitionWindow(clip: Clip): { from: number; to: number } | null {
  const tr = clip.transitionIn;
  if (!tr || tr.kind === "none" || tr.kind === "cut" || tr.duration <= 0) return null;
  const align = tr.params?.align;
  const before = align === "center" ? 0.5 : align === "end" ? 1 : 0;
  const from = clip.start - tr.duration * before;
  return { from, to: from + tr.duration };
}

export function transitionProgress(clip: Clip, time: number): number | null {
  const w = transitionWindow(clip);
  if (!w || time < w.from || time >= w.to) return null;
  return clamp((time - w.from) / (w.to - w.from), 0, 1);
}

/** The clip a transition is bringing in before its cut (a "center" or "end" transition), at `time`, on a track. */
export function incomingClip(track: { clips: Clip[] }, time: number): Clip | null {
  return track.clips.find((c) => c.start > time && transitionProgress(c, time) !== null) ?? null;
}

/**
 * Where an incoming clip's picture is before its cut: its handle (the media before its in point) while there is one,
 * else its first frame.
 */
export function handleTime(clip: Clip, time: number): number {
  const t = clip.inPoint - (clip.start - time) * clip.speed;
  return t >= 0 ? t : clip.inPoint;
}

/** Source time at which a clip's previous neighbour is "frozen" during a transition. */
export function freezeTime(prev: Clip): number {
  return prev.start + prev.duration - 1e-3;
}

function findTrackerOwner(
  project: Project,
  trackerId: string,
): { clip: Clip; tracker: MotionTracker } | null {
  for (const t of project.tracks) {
    for (const c of t.clips) {
      const tracker = c.trackers.find((tr) => tr.id === trackerId);
      if (tracker) return { clip: c, tracker };
    }
  }
  return null;
}

function sampleTracker(tracker: MotionTracker, frame: number): { x: number; y: number } | null {
  if (!tracker.samples.length) return null;
  // Nearest / linear interpolation between samples.
  let lo = tracker.samples[0];
  let hi = tracker.samples[tracker.samples.length - 1];
  if (frame <= lo.frame) return { x: lo.x, y: lo.y };
  if (frame >= hi.frame) return { x: hi.x, y: hi.y };
  for (let i = 0; i < tracker.samples.length - 1; i++) {
    if (tracker.samples[i].frame <= frame && tracker.samples[i + 1].frame >= frame) {
      lo = tracker.samples[i];
      hi = tracker.samples[i + 1];
      break;
    }
  }
  const span = hi.frame - lo.frame || 1;
  const t = (frame - lo.frame) / span;
  return { x: lo.x + (hi.x - lo.x) * t, y: lo.y + (hi.y - lo.y) * t };
}

function computeTransform(project: Project, clip: Clip, time: number): Transform {
  if (!clip.followTrackerId) return clip.transform;
  const owner = findTrackerOwner(project, clip.followTrackerId);
  if (!owner || !owner.tracker.solved) return clip.transform;
  const fps = project.settings.fps;
  const frame = Math.round((time - owner.clip.start) * fps);
  const s = sampleTracker(owner.tracker, frame);
  if (!s) return clip.transform;
  const t = deepClone(clip.transform);
  // Normalized clip-space (0..1) → centered project pixels.
  t.x = (s.x - 0.5) * project.settings.width;
  t.y = (s.y - 0.5) * project.settings.height;
  return t;
}

function fitFor(clip: Clip): FitMode {
  return clip.kind === "text" || clip.kind === "shape" ? "stretch" : "fit";
}

const DUMMY = (() => {
  const c = typeof document !== "undefined" ? document.createElement("canvas") : null;
  if (c) {
    c.width = 1;
    c.height = 1;
  }
  return c;
})();

function makeLayer(
  project: Project,
  provider: SceneProvider,
  clip: Clip,
  assets: Record<string, MediaAsset>,
  time: number,
  frozen: boolean,
): RenderLayer | null {
  // Adjustment layers carry no pixel content — they re-process the layers below.
  if (clip.kind === "adjustment") {
    if (!DUMMY || !(clip.effects ?? []).some((e) => e.enabled)) return null;
    return {
      source: DUMMY,
      sourceWidth: project.settings.width,
      sourceHeight: project.settings.height,
      transform: clip.transform,
      opacity: clip.opacity,
      color: clip.color,
      fit: "stretch",
      dynamic: false,
      cacheKey: `adj:${clip.id}`,
      blendMode: clip.blendMode,
      effects: clip.effects,
      adjustment: true,
    };
  }
  const asset = clip.assetId ? assets[clip.assetId] : undefined;
  const vis = provider.visual(clip, asset, frozen, time);
  if (!vis) return null;
  const dynamic = clip.kind !== "image";
  const cacheKey =
    clip.kind === "image" && asset
      ? `image:${asset.id}`
      : `${clip.kind}:${clip.id}${frozen ? ":frz" : ""}`;

  // Keyframe animation (clip-local time) overrides static transform / opacity / effect params.
  let transform = computeTransform(project, clip, time);
  let opacity = clip.opacity;
  let effects = clip.effects;
  if (clip.keyframes && clip.keyframes.length) {
    // The headless renderer draws from the same function (video-eval render.ts).
    ({ transform, opacity } = keyedPlacement(clip, time - clip.start, { transform, opacity }));
    // Effect parameter keyframes: `effect.<id>.<key>`.
    if (clip.keyframes.some((t) => t.property.startsWith("effect."))) {
      const kf = evaluateKeyframes(clip, time - clip.start);
      effects = clip.effects.map((e) => {
        let changed = false;
        const params = { ...e.params };
        for (const key of Object.keys(params)) {
          const v = kf[`effect.${e.id}.${key}`];
          if (v !== undefined) {
            params[key] = v;
            changed = true;
          }
        }
        return changed ? { ...e, params } : e;
      });
    }
  }

  // Intro/outro animation presets ride on top of the resolved transform/opacity.
  const animated = applyClipAnimation(project, clip, time, transform, opacity);
  transform = animated.transform;
  opacity = animated.opacity;

  return {
    source: vis.source,
    sourceWidth: vis.width,
    sourceHeight: vis.height,
    transform,
    opacity,
    color: clip.color,
    fit: clip.fitMode ?? fitFor(clip),
    crop: clip.crop,
    dynamic,
    cacheKey,
    blendMode: clip.blendMode,
    effects,
  };
}

/** Active visual clips (+ their transition partners) needing a source this frame. */
export function framePlan(
  project: Project,
  time: number,
): { clip: Clip; sourceTime: number; frozen: boolean }[] {
  const out: { clip: Clip; sourceTime: number; frozen: boolean }[] = [];
  for (const track of project.tracks) {
    if (track.kind !== "video" || track.hidden) continue;
    const clip = track.clips.find((c) => time >= c.start && time < c.start + c.duration);
    const incoming = incomingClip(track, time);
    if (incoming) out.push({ clip: incoming, sourceTime: handleTime(incoming, time), frozen: true });
    if (!clip) continue;
    out.push({ clip, sourceTime: clip.inPoint + (time - clip.start) * clip.speed, frozen: false });
    if (!incoming && transitionProgress(clip, time) !== null) {
      const prev = previousClip(track, clip);
      if (prev) out.push({ clip: prev, sourceTime: freezeTime(prev), frozen: true });
    }
  }
  return out;
}

export function buildScene(
  project: Project,
  assets: Record<string, MediaAsset>,
  time: number,
  provider: SceneProvider,
): RenderLayer[] {
  const layers: RenderLayer[] = [];
  const videoTracks = project.tracks.filter((t) => t.kind === "video" && !t.hidden);
  for (let i = videoTracks.length - 1; i >= 0; i--) {
    const track = videoTracks[i];
    const clip = track.clips.find((c) => time >= c.start && time < c.start + c.duration);
    // Before the cut of a "center" or "end" transition, the clip coming in is drawn over the one still playing.
    const incoming = incomingClip(track, time);
    if (incoming) {
      const to = makeLayer(project, provider, incoming, assets, incoming.start, true);
      if (to) {
        const from = clip ? makeLayer(project, provider, clip, assets, time, false) : null;
        mix(to, incoming, transitionProgress(incoming, time)!, from);
        layers.push(to);
        continue;
      }
    }
    if (!clip) continue;
    const layer = makeLayer(project, provider, clip, assets, time, false);
    if (!layer) continue;

    const progress = transitionProgress(clip, time);
    if (progress !== null) {
      const prev = previousClip(track, clip);
      const fromLayer = prev
        ? makeLayer(project, provider, prev, assets, freezeTime(prev), true)
        : null;
      mix(layer, clip, progress, fromLayer);
    }
    layers.push(layer);
  }
  return layers;
}

/** Blend `layer` (the clip a transition brings in) over `from` at `progress`; with no partner, a fade-in. */
function mix(layer: RenderLayer, clip: Clip, progress: number, from: RenderLayer | null): void {
  if (!from) {
    layer.opacity *= progress;
    return;
  }
  layer.transition = {
    kind: clip.transitionIn.kind,
    progress,
    color: typeof clip.transitionIn.params?.color === "string" ? (clip.transitionIn.params.color as string) : "#000000",
    shape: typeof clip.transitionIn.params?.shape === "number" ? (clip.transitionIn.params.shape as number) : 0,
    from,
  };
}
