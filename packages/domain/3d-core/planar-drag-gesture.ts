/**
 * THE GEOMETRY OF A VIEWPORT DRAG, with no viewport in it.
 *
 * ```
 *   pointer ray ──▶ ∩ the MATE'S OWN PLANE ──▶ translation ──▶ planarDragCommit ──▶ mate (u, v)
 *                   └──────────── this module ────────────┘
 * ```
 *
 * `ui/ui/Viewport.tsx` is 6.5k lines of three.js that no test in this repo can run, so every decision
 * a drag makes is here instead, where a test calls it. What is left in the viewport is a raycast, two
 * calls to this module, and a `position.copy(base).add(translation)` on the meshes it is previewing.
 *
 * ── WHY THE DRAG PLANE IS THE MATE'S PLANE AND NOT A CAMERA-FACING ONE ───────────────────────────
 *
 * `beginSourceDrag` (the emitter handle, same file) drags on a plane through the handle facing the
 * camera, because an emitter is free in all three axes and "follow the cursor" is the whole contract.
 * A MATED component is not: its plane is a constraint, and a gesture that produced an out-of-plane
 * component would hand {@link import("./planar-mate").planarDragBy} a pose whose normal component the
 * constraint then silently discards — the part slides sideways by an amount nobody asked for. Taking
 * the intersection with the component's OWN plane makes the discarded residual exactly zero by
 * construction, which is the difference between "the drag writes the mate parameter" and "the drag
 * writes something the mate happens to round to".
 *
 * {@link planarDragTranslation} is therefore guaranteed to return a vector lying IN that plane, and
 * `planar-drag-gesture.test.ts` asserts it as an identity rather than to a tolerance a widening could
 * hide.
 *
 * ── A REFUSAL, NOT A CLAMP ───────────────────────────────────────────────────────────────────────
 *
 * A ray parallel to the plane (the camera edge-on to the board) meets it nowhere. `null` is returned
 * and the caller does not start a drag — the alternative, projecting onto the nearest point, would
 * teleport a component to the horizon on the first pixel of movement.
 */

import type { Vec3 } from "./types";

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * WHERE A RAY MEETS A PLANE, or `null` when it never does.
 *
 * `direction` need not be normalised — the parameter it solves for scales with it and the point does
 * not. Parallel (|n·d| below `eps`) is the refusal; so is a ray pointing AWAY from the plane, because
 * a drag is done with what is in front of the camera and a negative t is a point behind the eye.
 */
export function rayPlanePoint(
  origin: Vec3,
  direction: Vec3,
  planeOrigin: Vec3,
  planeNormal: Vec3,
  eps = 1e-12,
): Vec3 | null {
  const denominator = dot(planeNormal, direction);
  if (!Number.isFinite(denominator) || Math.abs(denominator) <= eps) return null;
  const t =
    dot(planeNormal, [
      planeOrigin[0] - origin[0],
      planeOrigin[1] - origin[1],
      planeOrigin[2] - origin[2],
    ]) / denominator;
  if (!Number.isFinite(t) || t < 0) return null;
  return [origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t];
}

/**
 * THE TRANSLATION A DRAG HAS PRODUCED SO FAR — the current cursor's point on the plane minus the one
 * the gesture was grabbed at.
 *
 * The grab point is subtracted rather than the component's origin, so a part does not jump its own
 * centre under the cursor on the first pixel: the offset between where you grabbed it and where its
 * origin is is preserved for the whole gesture, which is what "drag" means everywhere else.
 */
export function planarDragTranslation(grabbedAt: Vec3, cursorAt: Vec3): Vec3 {
  return [cursorAt[0] - grabbedAt[0], cursorAt[1] - grabbedAt[1], cursorAt[2] - grabbedAt[2]];
}
