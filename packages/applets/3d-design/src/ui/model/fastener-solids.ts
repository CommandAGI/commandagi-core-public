/**
 * THE KERNEL'S HALF OF A FASTENER STACK (`@commandagi/3d-core/fasteners` says what a stack places): the stack seated
 * on the part it bears on, each piece's solids made, fused, and its bore cut. A stack the library cannot place is an
 * error under the stack's id, so a build with a stack that is not there is not whole. A stack that finds no seat is
 * placed where its `at` says, and the reason goes to the fasteners check.
 */
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { along, fastenerBearing, fastenerSpec, fastenerSpecs, seatedStack, type FastenerSolid, type FastenerSpec } from "@commandagi/3d-core/fasteners";
import { checkBodies, selects } from "@commandagi/3d-core/design-checks";
import type { FastenerStack } from "@commandagi/3d-core/check-elements";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { bodyPieces } from "./body-pieces";
import type { Vec3 } from "../kernel/geom";

function solid(occ: OccApi, s: FastenerSolid): ShapeHandle {
  if (s.kind === "cylinder") return occ.makeCylinder(s.start, s.axis, s.radius, s.height);
  if (s.kind === "cone") return occ.makeCone(s.start, s.axis, s.r1, s.r2, s.height);
  // A hexagon across flats `across`, in the plane through `start` square to the axis, a corner along `corner`.
  const z = s.axis, x = s.corner;
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const r = s.across / Math.sqrt(3);
  const points: Vec3[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    points.push([s.start[0] + r * (Math.cos(a) * x[0] + Math.sin(a) * y[0]), s.start[1] + r * (Math.cos(a) * x[1] + Math.sin(a) * y[1]), s.start[2] + r * (Math.cos(a) * x[2] + Math.sin(a) * y[2])]);
  }
  return occ.extrude(occ.makeFace(occ.makePolygon(points)), s.axis, s.height);
}

/** The bodies a stack may bear on: what its first clamped part names, never a fastener piece. */
function bearingTargets(doc: ThreeDDocument, built: readonly BuiltBody[]): (spec: FastenerSpec) => { body: BuiltBody; name: string }[] {
  const named = checkBodies(doc, built.map((b) => ({ id: b.id, featureIds: b.featureIds, volume: 0, area: 0, bounds: { min: [0, 0, 0], max: [0, 0, 0] } })));
  return (spec) => built.flatMap((b, i) => (!named[i]!.stack && selects(spec.stack.clamped[0]!, named[i]!) ? [{ body: b, name: named[i]!.name }] : []));
}

/**
 * How far along its axis a stack moves from its `at` until what bears (`fastenerBearing`) meets the first part it
 * clamps, or why it does not. Only that part's material within the bearing's radius of the axis is read, so a
 * counterbore's wall is not in the way and its floor is. The bearing is moved by the distance between it and that
 * material until they touch: a flat ring gets there in one step, a countersunk cone in a few. A flat ring starts at
 * `at`; a cone starts one head height above it, so a head wider than its countersink stands proud of the face.
 */
function seat(occ: OccApi, spec: FastenerSpec, targets: { body: BuiltBody; name: string }[], pieces: ReturnType<typeof bodyPieces>): { t: number } | { why: string } {
  const at = spec.stack.at as Vec3, axis = spec.axis;
  const bearing = fastenerBearing(spec);
  // 0.02 mm inside the bearing's edge, so a counterbore exactly as wide as the head is not read as a face under it.
  const radius = (bearing.kind === "flat" ? bearing.radius : bearing.r1) - 0.02;
  const what = bearing.piece === "washer" ? "washer" : "head";
  if (!targets.length) return { why: `${spec.stack.clamped[0]} names no body to bear on` };
  const ahead = (box: { min: Vec3; max: Vec3 }) => {
    let far = -Infinity;
    for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]])
      far = Math.max(far, (x - at[0]) * axis[0] + (y - at[1]) * axis[1] + (z - at[2]) * axis[2]);
    return far;
  };
  const start = bearing.kind === "flat" ? 0 : -bearing.height;
  const tool = (s: number): ShapeHandle => bearing.kind === "flat"
    ? occ.makeCylinder(along(at, axis, s - 0.01), axis, radius, 0.01)
    : occ.makeCone(along(at, axis, s), axis, bearing.r1, bearing.r2, bearing.height);
  let best: number | null = null;
  for (const { body } of targets) {
    const box = occ.getBoundingBox(body.shape) as { min: Vec3; max: Vec3 };
    const reach = ahead(box);
    if (!(reach > 0)) continue;
    const probe = occ.makeCylinder(along(at, axis, start - 0.01), axis, radius, reach - start + 1.01);
    const under = pieces.common(probe, body.shape, [occ.getBoundingBox(probe) as { min: Vec3; max: Vec3 }, box]);
    if (!occ.getSolids(under).length) continue;
    let s = start;
    for (let i = 0; i < 60; i++) {
      const gap = occ.measureDistance(tool(s), under);
      if (!(gap > 1e-5)) break;
      s += gap;
    }
    if (best === null || s < best) best = s;
  }
  if (best !== null) return { t: Math.round(best * 1e5) / 1e5 };
  const names = [...new Set(targets.map((x) => x.name))].join(", ");
  return { why: `nothing of ${names} lies under its ${what} (Ø${(2 * (radius + 0.02)).toFixed(2)}) along its axis from at: the axis misses it, at is past it, or its hole there is as wide as the ${what}` };
}

/** A rebuilt body: its id, its solid and its feature lineage (what names it). */
export interface BuiltBody { id: string; shape: ShapeHandle; featureIds: string[] }

/**
 * The bodies a document's fastener stacks place, each stack seated on the bodies built so far (`seat`); the stacks as
 * seated, which the rebuilt document carries; why a stack found no seat; and the stacks that could not be placed.
 */
/**
 * Where each stack was seated, kept by a key of what the seat reads (`SeatKeeper.key`: the stack, and the bodies it may
 * bear on with their versions and places). A stack whose key is kept is not seated again: seating measures each target
 * by a boolean and a distance per step, and the router's 30 stacks took 1.5 s of every rebuild.
 */
export interface SeatKeeper {
  key(stack: FastenerStack, targets: readonly { body: BuiltBody; name: string }[]): string | null;
  get(key: string): { t: number } | { why: string } | undefined;
  set(key: string, seat: { t: number } | { why: string }): void;
}

export function fastenerBodies(occ: OccApi, doc: ThreeDDocument, built: readonly BuiltBody[], kept?: SeatKeeper): {
  /** Each piece, with the bodies its stack bears on (`bearsOn`): the piece changes only when one of them, or its stack, does. */
  bodies: { id: string; shape: ShapeHandle; bearsOn: string[] }[];
  stacks: FastenerStack[];
  unseated: Record<string, string>;
  errors: Record<string, string>;
} {
  const { specs, refused } = fastenerSpecs(doc.fasteners);
  const errors: Record<string, string> = Object.fromEntries(refused.map((r) => [r.id, r.message]));
  const unseated: Record<string, string> = {};
  const seated = new Map<string, FastenerStack>();
  const bodies: { id: string; shape: ShapeHandle; bearsOn: string[] }[] = [];
  const targetsOf = bearingTargets(doc, built);
  const pieces = bodyPieces(occ);
  for (const spec0 of specs) {
    try {
      const targets = targetsOf(spec0);
      const key = kept?.key(spec0.stack, targets) ?? null;
      let found = key == null ? undefined : kept!.get(key);
      if (!found) {
        try {
          found = seat(occ, spec0, targets, pieces);
        } catch (e) {
          found = { why: `the kernel could not measure where it bears (${e instanceof Error ? e.message : String(e)})` };
        }
        if (key != null) kept!.set(key, found);
      }
      if ("why" in found) unseated[spec0.stack.id] = found.why;
      const stack = seatedStack(spec0, "t" in found ? found.t : 0);
      seated.set(stack.id, stack);
      const spec = stack === spec0.stack ? spec0 : fastenerSpec(stack);
      for (const piece of spec.pieces) {
        let shape = piece.solids.map((s) => solid(occ, s)).reduce((a, b) => occ.fuse(a, b));
        if (piece.bore) shape = occ.cut(shape, solid(occ, piece.bore));
        bodies.push({ id: piece.id, shape, bearsOn: targets.map((t) => t.body.id) });
      }
    } catch (e) {
      errors[spec0.stack.id] = e instanceof Error ? e.message : String(e);
    }
  }
  return { bodies, stacks: (doc.fasteners ?? []).map((s) => seated.get(s.id) ?? s), unseated, errors };
}
