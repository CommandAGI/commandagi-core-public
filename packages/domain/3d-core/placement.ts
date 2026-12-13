/**
 * THE PLACEMENT TRANSFORM — one implementation, because a pad and a body that disagree about where a
 * part is are the "looks connected and is not" failure wearing a third costume.
 *
 * A {@link Placement} is scale (uniform × optional per-axis), then rotation, then translation. That
 * order is not a choice made here: it is the order `rebuild.ts`'s mesh transform has always applied,
 * and this module exists so there is exactly one place it is written down.
 *
 * ── WHY THIS FILE EXISTS ─────────────────────────────────────────────────────────────────────────
 *
 * `componentPads` computed a pad's position as `projectOntoPlane(plane, placement.position) + pad.at`
 * — the TRANSLATION only. `quaternion` and `scale` appeared nowhere in `terminals.ts`, `conductor.ts`
 * or `binding.ts`, with no precondition check and no refusal. MEASURED on an 0805 fixture: identity
 * gave [[9,0],[11,0]]; rotated 90° about the board normal gave [[9,0],[11,0]] again (correct is
 * [[10,-1],[10,1]]); scale 3 gave [[9,0],[11,0]].
 *
 * Rotating a footprint is the most common PCB placement operation there is. Because a pad's `at` is
 * exactly what a `pad` SketchPin resolves to, rotating a placed part dragged every bound trace
 * endpoint to a coordinate the pad was not at, while the placed BODY did rotate — copper and model
 * disagreeing with nothing reporting it. A closed form (pure translation) applied with its
 * precondition neither checked nor stated is L4's exact failure, and a silent degradation where a
 * refusal belongs is this repo's alarm word.
 */

import type { Placement, Vec3 } from "./types";

/** Rotate a vector by a placement's quaternion. `v' = q v q⁻¹`, expanded. */
export function placementRotate(
  quaternion: readonly [number, number, number, number],
  v: readonly [number, number, number],
): Vec3 {
  const [qx, qy, qz, qw] = quaternion;
  const [x, y, z] = v;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/** A LOCAL direction/offset in world space: scale, then rotate. No translation. */
export function placementDirection(p: Placement, v: readonly [number, number, number]): Vec3 {
  const s = p.scale || 1;
  const [sx, sy, sz] = p.scaleXYZ ?? [1, 1, 1];
  return placementRotate(p.quaternion, [v[0] * s * sx, v[1] * s * sy, v[2] * s * sz]);
}

/** A LOCAL point in world space: scale, rotate, translate. */
export function placementApply(p: Placement, v: readonly [number, number, number]): Vec3 {
  const d = placementDirection(p, v);
  return [d[0] + p.position[0], d[1] + p.position[1], d[2] + p.position[2]];
}

/** Quaternion product `a·b` — apply `b` first, then `a`. */
function quaternionMultiply(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/**
 * A placement is RIGID when it neither scales nor stretches — the only shape a PARENT frame may have.
 *
 * Composition with a scaling parent is not a placement at all: `scale` then `rotate` then `translate`
 * applied twice with a rotation in between is a shear, and there is no `Placement` that expresses it.
 * So this is refused BY NAME rather than approximated, which is the difference between a component
 * frame and a number that happens to be close on the fixtures.
 */
function requireRigid(p: Placement, role: string): void {
  const stretched = (p.scaleXYZ ?? [1, 1, 1]).some((s) => Math.abs(s - 1) > 1e-12);
  if (Math.abs((p.scale || 1) - 1) > 1e-12 || stretched) {
    throw new Error(
      `the ${role} placement scales (scale=${p.scale}, scaleXYZ=${JSON.stringify(p.scaleXYZ ?? [1, 1, 1])}). ` +
        `A frame other things are expressed IN must be rigid: composing through a scaling frame is a ` +
        `shear, and no Placement can express one. Scale the BODY, never the component frame.`,
    );
  }
}

/**
 * `parent ∘ local` — the world placement of a body declared in a component's frame.
 *
 * This is the one arithmetic behind {@link import("./types").ExternalPartRef.localPlacement}: a
 * component's model bodies are declared once, in the component's own frame, and their world pose is
 * DERIVED from wherever the planar assembly constraint currently holds the component. Two accounts of
 * where a part is — the copper's and the model's — is precisely what this arc exists to remove.
 */
export function placementCompose(parent: Placement, local: Placement): Placement {
  requireRigid(parent, "parent");
  return {
    position: placementApply(parent, local.position),
    quaternion: quaternionMultiply(parent.quaternion, local.quaternion),
    scale: local.scale,
    ...(local.scaleXYZ ? { scaleXYZ: local.scaleXYZ } : {}),
  };
}

/**
 * The inverse of a RIGID placement — how to express a world pose in that placement's frame.
 *
 * Used once, at authoring time: a projection that knows both the component's pose and its model's
 * world pose states the model's LOCAL pose so that nothing downstream has to keep the two in step.
 */
export function placementInverse(p: Placement): Placement {
  requireRigid(p, "inverted");
  const [x, y, z, w] = p.quaternion;
  const conjugate: [number, number, number, number] = [-x, -y, -z, w];
  const back = placementRotate(conjugate, p.position);
  return { position: [-back[0], -back[1], -back[2]], quaternion: conjugate, scale: 1 };
}

/**
 * How far a placement's quaternion may be from unit length and still be read as the rotation its digits round: a
 * literal written to 6 decimals (the code write-back's precision, `at()` helpers that round) is up to about 1e-6 off.
 */
export const QUATERNION_TOLERANCE = 1e-5;

/**
 * A placement as a rigid turn (CORE-64). A quaternion is a rotation only at unit length; off it, `q v q⁻¹` scales the
 * part by |q|² (touching faces clash, a diff churns). Within {@link QUATERNION_TOLERANCE} it is the rotation the code
 * states, rounded, so it is normalised: no geometry changes that the code does not state (scale is its own field).
 * Further off it is refused by name: the code states no rotation, and a guess would change the geometry quietly.
 */
export function rigidTurn(p: Placement, where: string): Placement {
  const q = p.quaternion;
  if (!Array.isArray(q)) return p;
  const len = Math.hypot(...q);
  // A computed unit quaternion (Math.SQRT1_2) is a few ulps off 1: it is kept exactly as written.
  if (Math.abs(len - 1) <= 1e-12) return p;
  if (!(Math.abs(len - 1) <= QUATERNION_TOLERANCE))
    throw new Error(`${where}: the quaternion ${JSON.stringify(q)} is ${+len.toPrecision(9)} long, not 1: a placement's quaternion turns a part and never scales it (scale is its own field); give a unit quaternion (within ${QUATERNION_TOLERANCE})`);
  return { ...p, quaternion: [q[0] / len, q[1] / len, q[2] / len, q[3] / len] };
}
