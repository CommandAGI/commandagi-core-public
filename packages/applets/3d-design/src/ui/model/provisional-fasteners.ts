/**
 * FASTENER STACKS SEATED AGAIN ON THE PAGE, FOR A DRAW BEFORE THE BUILD (`./provisional.ts`). A stack is seated by the
 * rebuild on the bodies it bears on (`./fastener-solids.ts` `seat`): moved along its axis from its `at` until what bears
 * (a head's or a washer's flat ring, a countersunk head's cone) first touches the first part it clamps. When an edit
 * moves or changes one of those bodies, the draw seats the stack again on the bodies as the draw shows them: rays along
 * the axis from inside the bearing's ring, against those bodies' triangles, and the same rule (the first contact; a
 * cone touches where its surface over a ray's radius meets the hit). Each piece's triangles move by the change of the
 * seat. The pieces are provisional, as the bodies are; the build replaces them.
 */
import { along, fastenerBearing, fastenerSpecs } from "@commandagi/3d-core/fasteners";
import type { FastenerStack } from "@commandagi/3d-core/check-elements";
import type { MeshData } from "../kernel/occ/api";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { checkBodies, selects } from "@commandagi/3d-core/design-checks";

type V3 = number[];
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const unit = (a: readonly number[]): V3 => { const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1; return [a[0]! / l, a[1]! / l, a[2]! / l]; };

/** The rings of rays across the bearing, and the rays on each ring. */
const RINGS = [0, 0.35, 0.6, 0.8, 1];
const RAYS = 36;

/** The distance along `dir` from `o` to triangle a b c, or Infinity (Möller–Trumbore, both faces). */
export function hit(o: V3, dir: V3, a: V3, b: V3, c: V3): number {
  const e1 = sub(b, a), e2 = sub(c, a), p = cross(dir, e2), det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return Infinity;
  const t0 = sub(o, a), u = dot(t0, p) / det;
  if (u < 0 || u > 1) return Infinity;
  const q = cross(t0, e1), v = dot(dir, q) / det;
  if (v < 0 || u + v > 1) return Infinity;
  const t = dot(e2, q) / det;
  return t >= 0 ? t : Infinity;
}

/**
 * Where `stack` (as written, unseated) seats on `targets` (the triangles of the bodies it bears on, as drawn): how far
 * along its axis from its `at`, or null when nothing lies under what bears (the build then leaves it at `at`).
 */
export function seatOnMeshes(stack: FastenerStack, targets: readonly MeshData[]): number | null {
  const { specs } = fastenerSpecs([stack]);
  const spec = specs[0];
  if (!spec) return null;
  const at = spec.stack.at as V3, axis = unit(spec.axis);
  const bearing = fastenerBearing(spec);
  // As the kernel's seat: 0.02 mm inside the bearing's edge; a cone starts one head height above `at`.
  const radius = (bearing.kind === "flat" ? bearing.radius : bearing.r1) - 0.02;
  const start = bearing.kind === "flat" ? 0 : -bearing.height;
  const helper = Math.abs(axis[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(axis, helper)), e2 = cross(axis, e1);
  // Where the bearing's surface stands over a ray at radius rho, ahead of its own start.
  const lead = (rho: number) => {
    if (bearing.kind === "flat") return 0;
    if (rho <= bearing.r2) return bearing.height;
    return (bearing.height * (bearing.r1 - rho)) / (bearing.r1 - bearing.r2);
  };
  // Only triangles near the axis, within the bearing's radius of it and ahead of where the rays start.
  const near: [V3, V3, V3][] = [];
  for (const m of targets)
    for (let i = 0; i < m.indices.length; i += 3) {
      const tri = [0, 1, 2].map((k) => { const v = m.indices[i + k]!; return [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!]; }) as [V3, V3, V3];
      let lo = Infinity, ahead = -Infinity;
      for (const p of tri) {
        const d = sub(p, at), h = dot(d, axis);
        lo = Math.min(lo, Math.hypot(...sub(d, [axis[0]! * h, axis[1]! * h, axis[2]! * h])));
        ahead = Math.max(ahead, h);
      }
      // A triangle whose corners are all off the ring may still cross it (its middle over the axis): kept while its
      // nearest corner is within its own size of the ring.
      if (ahead < start - 0.01) continue;
      const span = Math.hypot(...sub(tri[0], tri[1])) + Math.hypot(...sub(tri[1], tri[2]));
      if (lo - span > radius) continue;
      near.push(tri);
    }
  let best: number | null = null;
  for (const ring of RINGS) {
    const rho = ring * radius;
    for (let k = 0; k < (ring === 0 ? 1 : RAYS); k++) {
      const a = (2 * Math.PI * k) / RAYS;
      const side = [0, 1, 2].map((c) => rho * (Math.cos(a) * e1[c]! + Math.sin(a) * e2[c]!));
      const o = [0, 1, 2].map((c) => at[c]! + (start - 0.01) * axis[c]! + side[c]!);
      let d = Infinity, crossings = 0;
      for (const [p, q, r] of near) {
        const t = hit(o, axis, p, q, r);
        if (Number.isFinite(t)) (crossings++, (d = Math.min(d, t)));
      }
      if (!Number.isFinite(d)) continue;
      // A ray that starts inside the material (it leaves the closed body an odd number of times) touches at once, as
      // the kernel's seat does; else the hit's place along the axis, less how far the bearing's surface leads there.
      const s = crossings % 2 === 1 ? start : Math.max(start, start - 0.01 + d - lead(rho));
      if (best === null || s < best) best = s;
    }
  }
  return best === null ? null : Math.round(best * 1e5) / 1e5;
}

/**
 * The bodies each stack bears on: what its first clamped part names, never a fastener's piece (as the rebuild chooses
 * them: `./fastener-solids.ts`). `bodies`: the build's, each by its id and the features that made it.
 */
export function bearingBodies(doc: ThreeDDocument, bodies: readonly { id: string; featureIds: readonly string[] }[]): (stack: FastenerStack) => string[] {
  const named = checkBodies(doc, bodies.map((b) => ({ id: b.id, featureIds: [...b.featureIds], volume: 0, area: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] } })));
  return (stack) => bodies.flatMap((b, i) => (!named[i]!.stack && selects(stack.clamped[0]!, named[i]!) ? [b.id] : []));
}

/**
 * Each stack among `stacks` that bears on a body in `changed`, seated again: on the bodies as the last build drew them
 * (`was`) and as the draw shows them (`now`), by the same rays, and the move of its pieces is the difference.
 */
export function reseated(
  stacks: readonly FastenerStack[],
  bearsOn: (stack: FastenerStack) => readonly string[],
  changed: ReadonlySet<string>,
  was: (body: string) => MeshData | null,
  now: (body: string) => MeshData | null,
): { stack: string; move: V3 }[] {
  const out: { stack: string; move: V3 }[] = [];
  for (const stack of stacks) {
    const targets = bearsOn(stack);
    if (!targets.some((b) => changed.has(b))) continue;
    const { specs } = fastenerSpecs([stack]);
    if (!specs[0]) continue;
    const seat = (of: (body: string) => MeshData | null) => seatOnMeshes(stack, targets.map(of).filter((m): m is MeshData => !!m)) ?? 0;
    const t = seat(now) - seat(was);
    if (Math.abs(t) > 1e-9) out.push({ stack: stack.id, move: along([0, 0, 0], specs[0].axis, t) as V3 });
  }
  return out;
}

/** Whether `p` lies inside the closed mesh `m`: a ray from it crosses the mesh an odd number of times. */
export function inside(m: MeshData, p: readonly number[]): boolean {
  const dir = unit([0.5773, 0.5774, 0.5771]);
  let n = 0;
  for (let i = 0; i < m.indices.length; i += 3) {
    const t = [0, 1, 2].map((k) => { const v = m.indices[i + k]!; return [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!]; });
    if (Number.isFinite(hit([...p], dir, t[0]!, t[1]!, t[2]!))) n++;
  }
  return n % 2 === 1;
}
