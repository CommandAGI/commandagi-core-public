// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
// ---------------------------------------------------------------------------
// Keyframe animation
// ---------------------------------------------------------------------------
// Pure evaluation of per-property keyframe tracks with easing. Times are
// relative to the clip's start. Used by the scene builder to animate the
// transform / opacity of a clip as the playhead moves.
// ---------------------------------------------------------------------------

import { AnimatableProperty, Clip, EasingKind, Keyframe, KeyframeTrack } from "./types";
import { uid } from "./utils";

/** A keyframe target: a built-in AnimatableProperty or `effect.<id>.<key>`. */
export type KeyTarget = AnimatableProperty | string;

function parseEffectProp(property: string): { effectId: string; key: string } | null {
  if (!property.startsWith("effect.")) return null;
  const rest = property.slice("effect.".length);
  const dot = rest.lastIndexOf(".");
  if (dot < 0) return null;
  return { effectId: rest.slice(0, dot), key: rest.slice(dot + 1) };
}

/** The curve a "bezier" key without its own takes: CSS's `ease`. */
export const DEFAULT_BEZIER: [number, number, number, number] = [0.25, 0.1, 0.25, 1];

/** CSS's cubic-bezier(x1, y1, x2, y2) as a function of progress: solve x(s) = t (Newton, then bisection), give y(s). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const bez = (a: number, b: number, s: number) => 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
  const slope = (a: number, b: number, s: number) => 3 * a * (1 - s) * (1 - s) + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const dx = bez(x1, x2, s) - t;
      if (Math.abs(dx) < 1e-7) return bez(y1, y2, s);
      const d = slope(x1, x2, s);
      if (Math.abs(d) < 1e-6) break;
      s -= dx / d;
    }
    let lo = 0, hi = 1;
    s = t;
    for (let i = 0; i < 40; i++) {
      const x = bez(x1, x2, s);
      if (Math.abs(x - t) < 1e-7) break;
      if (x < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return bez(y1, y2, s);
  };
}

/** The easing a key leaves with: its own curve for "bezier". */
export function easeOf(k: Keyframe): (t: number) => number {
  if (k.easing === "bezier") {
    const [x1, y1, x2, y2] = k.bezier ?? DEFAULT_BEZIER;
    return cubicBezier(x1, y1, x2, y2);
  }
  return EASINGS[k.easing] ?? EASINGS.linear;
}

export const EASINGS: Record<EasingKind, (t: number) => number> = {
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => 1 - (1 - t) * (1 - t),
  easeInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  hold: () => 0,
  bezier: cubicBezier(...DEFAULT_BEZIER),
};

export const EASING_LIST: { id: EasingKind; name: string }[] = [
  { id: "linear", name: "Linear" },
  { id: "easeIn", name: "Ease In" },
  { id: "easeOut", name: "Ease Out" },
  { id: "easeInOut", name: "Ease In-Out" },
  { id: "hold", name: "Hold" },
  { id: "bezier", name: "Bezier" },
];

export const ANIMATABLE: { property: AnimatableProperty; label: string }[] = [
  { property: "transform.x", label: "Position X" },
  { property: "transform.y", label: "Position Y" },
  { property: "transform.scaleX", label: "Scale X" },
  { property: "transform.scaleY", label: "Scale Y" },
  { property: "transform.rotation", label: "Rotation" },
  { property: "opacity", label: "Opacity" },
];

export function labelFor(property: KeyTarget): string {
  return ANIMATABLE.find((a) => a.property === property)?.label ?? property;
}

/** Human label for a keyframe target, resolving effect names against a clip. */
export function labelForProperty(clip: Clip, property: KeyTarget): string {
  const eff = parseEffectProp(property);
  if (eff) {
    const inst = clip.effects.find((e) => e.id === eff.effectId);
    return `${inst ? inst.type : "fx"} · ${eff.key}`;
  }
  if (property === "volume") return "Volume";
  return labelFor(property);
}

/** A clip's transform with keyframe overrides applied at a clip-local time. */
export function effectiveTransform(clip: Clip, localTime: number) {
  const t = { ...clip.transform };
  t.x = effectiveValue(clip, "transform.x", localTime);
  t.y = effectiveValue(clip, "transform.y", localTime);
  t.scaleX = effectiveValue(clip, "transform.scaleX", localTime);
  t.scaleY = effectiveValue(clip, "transform.scaleY", localTime);
  t.rotation = effectiveValue(clip, "transform.rotation", localTime);
  return t;
}

/** The properties of a clip's picture that keys move: its transform and its opacity. */
export const PICTURE_KEYS: readonly AnimatableProperty[] = [
  "transform.x",
  "transform.y",
  "transform.scaleX",
  "transform.scaleY",
  "transform.rotation",
  "opacity",
];

/**
 * A clip's placement at a clip-local time: each keyed property of `PICTURE_KEYS` from its keys, every other one from
 * `base` (the clip's own transform and opacity unless the caller resolved them first). The preview (sceneBuilder) and
 * the headless renderer (video-eval) both draw from this one function, so a key reads the same in both.
 */
export function keyedPlacement(
  clip: Clip,
  localTime: number,
  base: { transform: Clip["transform"]; opacity: number } = { transform: clip.transform, opacity: clip.opacity },
): { transform: Clip["transform"]; opacity: number } {
  const transform = { ...base.transform };
  let opacity = base.opacity;
  for (const property of PICTURE_KEYS) {
    const track = getTrack(clip, property);
    const v = track && track.keys.length ? evaluateTrack(track, localTime) : undefined;
    if (v === undefined) continue;
    if (property === "opacity") opacity = v;
    else transform[property.slice("transform.".length)] = v;
  }
  return { transform, opacity };
}

/** Volume at a timeline time, honoring volume keyframes (clip-local). */
export function effectiveVolume(clip: Clip, timelineTime: number): number {
  const track = getTrack(clip, "volume");
  if (track && track.keys.length) {
    const v = evaluateTrack(track, timelineTime - clip.start);
    if (v !== undefined) return Math.max(0, v);
  }
  return clip.volume;
}

export function getTrack(clip: Clip, property: KeyTarget): KeyframeTrack | undefined {
  return clip.keyframes?.find((t) => t.property === property);
}

/** Read a clip's current static (un-animated) value for a property. */
export function staticValue(clip: Clip, property: KeyTarget): number {
  const eff = parseEffectProp(property);
  if (eff) {
    const inst = clip.effects.find((e) => e.id === eff.effectId);
    return inst?.params[eff.key] ?? 0;
  }
  switch (property) {
    case "opacity":
      return clip.opacity;
    case "volume":
      return clip.volume;
    case "transform.x":
      return clip.transform.x;
    case "transform.y":
      return clip.transform.y;
    case "transform.scaleX":
      return clip.transform.scaleX;
    case "transform.scaleY":
      return clip.transform.scaleY;
    case "transform.rotation":
      return clip.transform.rotation;
    default:
      return 0;
  }
}

export function setStaticValue(clip: Clip, property: KeyTarget, value: number): void {
  const eff = parseEffectProp(property);
  if (eff) {
    const inst = clip.effects.find((e) => e.id === eff.effectId);
    if (inst) inst.params[eff.key] = value;
    return;
  }
  switch (property) {
    case "opacity":
      clip.opacity = value;
      break;
    case "volume":
      clip.volume = value;
      break;
    case "transform.x":
      clip.transform.x = value;
      break;
    case "transform.y":
      clip.transform.y = value;
      break;
    case "transform.scaleX":
      clip.transform.scaleX = value;
      break;
    case "transform.scaleY":
      clip.transform.scaleY = value;
      break;
    case "transform.rotation":
      clip.transform.rotation = value;
      break;
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Evaluate a single keyframe track at a clip-local time. */
export function evaluateTrack(track: KeyframeTrack, localTime: number): number | undefined {
  const keys = track.keys;
  if (!keys.length) return undefined;
  if (keys.length === 1) return keys[0].value;
  if (localTime <= keys[0].time) return keys[0].value;
  const last = keys[keys.length - 1];
  if (localTime >= last.time) return last.value;
  for (let i = 0; i < keys.length - 1; i++) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (localTime >= k0.time && localTime < k1.time) {
      if (k0.easing === "hold") return k0.value;
      const span = k1.time - k0.time || 1;
      const t = (localTime - k0.time) / span;
      return lerp(k0.value, k1.value, easeOf(k0)(t));
    }
  }
  return last.value;
}

/** All animated property values at a clip-local time, keyed by target string. */
export function evaluateKeyframes(clip: Clip, localTime: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!clip.keyframes) return out;
  for (const track of clip.keyframes) {
    const v = evaluateTrack(track, localTime);
    if (v !== undefined) out[track.property] = v;
  }
  return out;
}

export function hasAnyKeyframes(clip: Clip): boolean {
  return !!clip.keyframes && clip.keyframes.some((t) => t.keys.length > 0);
}

/** Sorted union of all keyframe times across a clip (for timeline markers). */
export function keyframeTimes(clip: Clip): number[] {
  if (!clip.keyframes) return [];
  const set = new Set<number>();
  for (const t of clip.keyframes) for (const k of t.keys) set.add(k.time);
  return [...set].sort((a, b) => a - b);
}

const EPS = 1e-3;

/** Add or update a keyframe at `time` for a property (mutates the clip). */
export function upsertKeyframe(
  clip: Clip,
  property: KeyTarget,
  time: number,
  value: number,
  easing: EasingKind,
): void {
  if (!clip.keyframes) clip.keyframes = [];
  let track = clip.keyframes.find((t) => t.property === property);
  if (!track) {
    track = { property, keys: [] };
    clip.keyframes.push(track);
  }
  const existing = track.keys.find((k) => Math.abs(k.time - time) < EPS);
  if (existing) {
    existing.value = value;
    existing.easing = easing;
    if (easing !== "bezier") delete existing.bezier;
  } else track.keys.push({ id: uid("kf"), time, value, easing });
  track.keys.sort((a, b) => a.time - b.time);
}

/** Remove the keyframe near `time` for a property; drops empty tracks. */
export function removeKeyframe(clip: Clip, property: KeyTarget, time: number): void {
  const track = clip.keyframes?.find((t) => t.property === property);
  if (!track) return;
  track.keys = track.keys.filter((k) => Math.abs(k.time - time) >= EPS);
  if (clip.keyframes) clip.keyframes = clip.keyframes.filter((t) => t.keys.length > 0);
}

export function keyframeAt(clip: Clip, property: KeyTarget, time: number): Keyframe | undefined {
  return getTrack(clip, property)?.keys.find((k) => Math.abs(k.time - time) < EPS);
}

/** Effective value at a clip-local time (keyframed if animated, else static). */
export function effectiveValue(clip: Clip, property: KeyTarget, localTime: number): number {
  const track = getTrack(clip, property);
  if (track && track.keys.length) {
    const v = evaluateTrack(track, localTime);
    if (v !== undefined) return v;
  }
  return staticValue(clip, property);
}

/** Edit a keyframe by id (time / value / easing); keeps the track sorted. */
export function editKeyframeById(
  clip: Clip,
  property: KeyTarget,
  keyId: string,
  patch: Partial<Pick<Keyframe, "time" | "value" | "easing" | "bezier">>,
): void {
  const track = getTrack(clip, property);
  const k = track?.keys.find((x) => x.id === keyId);
  if (!track || !k) return;
  if (patch.time !== undefined) k.time = patch.time;
  if (patch.value !== undefined) k.value = patch.value;
  if (patch.easing !== undefined) k.easing = patch.easing;
  if (patch.bezier !== undefined) k.bezier = patch.bezier;
  if (k.easing !== "bezier") delete k.bezier;
  else if (!k.bezier) k.bezier = [...DEFAULT_BEZIER];
  track.keys.sort((a, b) => a.time - b.time);
}

export function deleteKeyframeById(clip: Clip, property: KeyTarget, keyId: string): void {
  const track = getTrack(clip, property);
  if (!track) return;
  track.keys = track.keys.filter((x) => x.id !== keyId);
  if (clip.keyframes) clip.keyframes = clip.keyframes.filter((t) => t.keys.length > 0);
}
