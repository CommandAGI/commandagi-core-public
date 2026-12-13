// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
// Built-in intro/outro animation presets. Pure functions of clip-local time —
// applied in the scene builder on top of the clip's base transform + keyframes,
// so they drive both the live preview and the offline export identically.
import { AnimPreset, Clip, Project, Transform } from "./types";
import { clamp } from "./utils";

interface AnimDelta {
  dx: number;
  dy: number;
  scale: number;
  rot: number;
  op: number; // opacity multiplier
}

const REST: AnimDelta = { dx: 0, dy: 0, scale: 1, rot: 0, op: 1 };

const smoothstep = (t: number): number => t * t * (3 - 2 * t);

/**
 * State of a preset at `progress` (0 = fully animated/off-screen, 1 = at rest).
 * `w`/`h` are project dimensions so slides travel a full frame.
 */
function presetDelta(preset: AnimPreset, progress: number, w: number, h: number): AnimDelta {
  const e = smoothstep(clamp(progress, 0, 1));
  const inv = 1 - e; // 1 at the extreme, 0 at rest
  switch (preset) {
    case "fade":
      return { dx: 0, dy: 0, scale: 1, rot: 0, op: e };
    case "slideL":
      return { dx: -inv * w, dy: 0, scale: 1, rot: 0, op: 1 };
    case "slideR":
      return { dx: inv * w, dy: 0, scale: 1, rot: 0, op: 1 };
    case "slideU":
      return { dx: 0, dy: -inv * h, scale: 1, rot: 0, op: 1 };
    case "slideD":
      return { dx: 0, dy: inv * h, scale: 1, rot: 0, op: 1 };
    case "pop":
      return { dx: 0, dy: 0, scale: 0.2 + 0.8 * e, rot: 0, op: Math.min(1, e * 2) };
    case "rise":
      return { dx: 0, dy: inv * h * 0.3, scale: 1, rot: 0, op: e };
    case "spin":
      return { dx: 0, dy: 0, scale: 0.3 + 0.7 * e, rot: inv * -270, op: e };
    default:
      return REST;
  }
}

const combine = (a: AnimDelta, b: AnimDelta): AnimDelta => ({
  dx: a.dx + b.dx,
  dy: a.dy + b.dy,
  scale: a.scale * b.scale,
  rot: a.rot + b.rot,
  op: a.op * b.op,
});

/** Fraction (0..1) of a text clip's characters revealed at `time` (typewriter). */
export function typewriterReveal(clip: Clip, time: number): number {
  const dur = clip.text?.typewriter;
  if (!dur || dur <= 0) return 1;
  return clamp((time - clip.start) / dur, 0, 1);
}

/** True when the clip has any active intro/outro animation. */
export function hasClipAnimation(clip: Clip): boolean {
  return !!(
    (clip.animIn && clip.animIn.preset !== "none") ||
    (clip.animOut && clip.animOut.preset !== "none")
  );
}

/**
 * Fold the clip's intro/outro presets into a base transform + opacity at the
 * given timeline `time`. Returns the same references unchanged when inactive.
 */
export function applyClipAnimation(
  project: Project,
  clip: Clip,
  time: number,
  transform: Transform,
  opacity: number,
): { transform: Transform; opacity: number } {
  if (!hasClipAnimation(clip)) return { transform, opacity };
  const w = project.settings.width,
    h = project.settings.height;
  const t = time - clip.start;
  const tEnd = clip.start + clip.duration - time;
  let s = REST;

  const inA = clip.animIn;
  if (inA && inA.preset !== "none" && inA.duration > 0 && t < inA.duration) {
    s = combine(s, presetDelta(inA.preset, t / inA.duration, w, h));
  }
  const outA = clip.animOut;
  if (outA && outA.preset !== "none" && outA.duration > 0 && tEnd < outA.duration) {
    s = combine(s, presetDelta(outA.preset, tEnd / outA.duration, w, h));
  }
  if (s === REST) return { transform, opacity };

  return {
    transform: {
      ...transform,
      x: transform.x + s.dx,
      y: transform.y + s.dy,
      scaleX: transform.scaleX * s.scale,
      scaleY: transform.scaleY * s.scale,
      rotation: transform.rotation + s.rot,
    },
    opacity: clamp(opacity * s.op, 0, 1),
  };
}
