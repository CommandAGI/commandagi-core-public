/**
 * THE KERNEL HALF OF BAND ④ — the calls that actually produce a conductor's solid, in a file the
 * TYPECHECKER AND THE TEST SUITE CAN BOTH SEE.
 *
 * ── WHY THIS IS NOT IN `rebuild.ts` ───────────────────────────────────────────────────────────────
 *
 * It was. `src/ui/model/rebuild.ts` carries `// @ts-nocheck` on line 1, so the three arms that build
 * a trace, a via and a plated hole were exempt from `tsc` — clause 8's "`npx tsc --noEmit` clean"
 * exited 0 having examined none of them. MEASURED (pragma temporarily removed, file restored
 * byte-identical): twelve errors inside the arms alone, including `TS2339` on `plan.kind` /
 * `plan.region` / `plan.distanceMm` and `TS7006` implicit-any on the ring loop's parameters. And the
 * suite could not see them either — a mutation replacing `occ.extrude(face, n, plan.distanceMm)`
 * with the literal `0.035` SURVIVED, 32 executed, 0 failed. Neither typecheck nor test covered the
 * only code that builds a conductor's body, while a bar clause cited both.
 *
 * So the geometry moved to where both tools reach, and the arms in `rebuild.ts` are now two calls
 * each. The kernel is taken as a NARROW INTERFACE rather than as `OccApi`, which is what makes the
 * test possible at all: `ShapeHandle` is a number, so a fake kernel that records its calls is a
 * dozen lines, and the assertion that a 2 oz conductor extrudes 0.070 mm is made against the extrude
 * ITSELF rather than against the plan one call upstream.
 *
 * Nothing here decides anything: every dimension comes from {@link ConductorPlan} / {@link ViaPlan},
 * which `conductor.ts` derived and refused on. This file is the hand, not the head.
 */

import type { Id } from "./ids";
import type { Vec2, Vec3 } from "./kernel/geom";
import type { ConductorPlan, ViaPlan } from "./conductor";
import type { MaterialSide } from "./unwrap/orientation";
import type { UnwrapSurface } from "./unwrap/surface";

/**
 * A sketch plane's frame in world space. Structurally the kernel's own `Frame`, restated here so the
 * model layer does not import from `src/ui/` — the same shape, not a second definition of it.
 */
export interface ConductorFrame {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  n: Vec3;
}

/** A (u,v) point in the plane, lifted into world space. Barrels only — a trace carries its surfaces. */
function lift(frame: ConductorFrame, p: readonly [number, number]): Vec3 {
  return [
    frame.origin[0] + frame.u[0] * p[0] + frame.v[0] * p[1],
    frame.origin[1] + frame.u[1] * p[0] + frame.v[1] * p[1],
    frame.origin[2] + frame.u[2] * p[0] + frame.v[2] * p[1],
  ];
}

const along = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/**
 * THE KERNEL SURFACE A CONDUCTOR NEEDS. Five calls, and not one of them is copper-specific — which
 * is the decomposition's whole claim: there is no copper geometry type and no copper kernel op.
 *
 * It used to be EIGHT, and losing three is the evidence that W6 generalised the rung rather than
 * adding an arm to it. `makeLineEdge`/`makeWire`/`makeFace`/`makeFaceWithHoles`/`extrude` built a
 * planar prism: a wire of straight 3D lines, a planar face, and a sweep along ONE constant normal. A
 * conductor on a moulded corner has no constant normal, so the flat case moved UP to the general
 * pair — a face bounded by a ring of the surface's OWN parameters, thickened along that surface — and
 * a datum plane goes through it as the `PlanarSurface` it is.
 */
export interface ConductorKernel<Shape> {
  /**
   * A FACE ON A PARAMETRIC SURFACE, bounded by a ring given in that surface's own `(u, v)`.
   *
   * Straight edges in PARAMETER space, which is what makes the boundary a curve ON the surface: a
   * constant-`v` edge on a cylinder is an exact circular arc and a sloped one an exact helical arc,
   * where the same two points joined in 3D would be a chord across the barrel.
   *
   * `side` is which of the surface's two normals the material grows along when the face is
   * thickened, and the face is oriented so that {@link ConductorKernel.thicken}`(patch, t, 0)` puts
   * it there. The convention is stated on THIS call rather than left to the caller because it is
   * measured, not obvious: OCCT's `MakeThickSolidBySimple` grows a face on the side its normal points
   * AWAY from, so a caller reasoning from the parameter `thickness1`'s name would build the copper
   * inside the board.
   */
  makeSurfacePatch(
    surface: UnwrapSurface,
    outer: readonly Vec2[],
    holes: readonly (readonly Vec2[])[],
    side: MaterialSide,
  ): Shape;
  /** Thicken a face into a solid. `thickness1` is the near side, `thickness2` the far one. */
  thicken(shape: Shape, thickness1: number, thickness2: number): Shape;
  makeCylinder(center: Vec3, axis: Vec3, radius: number, height: number): Shape;
  cut(a: Shape, b: Shape): Shape;
  fuse(a: Shape, b: Shape): Shape;
}

/**
 * A CONDUCTOR'S SOLID: one patch and one thicken PER CHART, fused.
 *
 * ── THIS IS THE RUNG W5 DEFERRED, AND IT HAS NO MOUNT BRANCH ────────────────────────────────────
 *
 * Until W6 this function opened with `if (plan.mount.kind !== "plane") throw` and then built a
 * planar prism: a face of straight 3D lines swept along ONE constant normal. The refusal was right
 * for what the code was — a prism along a constant normal is not the same solid as a patch thickened
 * along a varying one — and W5 scored its clause 4 NOT MET rather than adding an arm here. This is
 * the general form it named: a face bounded by a ring of the SURFACE'S OWN parameters, thickened
 * along that surface's own normal.
 *
 * The flat case did not get an arm either; it got GENERALISED. A datum plane is a `PlanarSurface`,
 * so `plan.patches` holds exactly one entry for a flat conductor and several for one crossing a
 * moulded corner, and this loop cannot tell them apart. A trace crossing plane -> bevel -> plane is
 * ONE BODY because the pieces FUSE, not because anything here detected the crossing.
 *
 * `plan.distanceMm` is the conductor's own declared finished thickness, refused upstream if it was
 * never stated. It is NOT a constant and it is not the layer stack's: see `conductor.ts`'s note on
 * why the thickness lives on the conductor.
 */
export function buildTraceSolid<Shape>(occ: ConductorKernel<Shape>, plan: ConductorPlan): Shape {
  return fuseConductorSolids(
    occ,
    plan.patches.map((patch) =>
      occ.thicken(
        occ.makeSurfacePatch(patch.surface, patch.outer, patch.holes, patch.side),
        plan.distanceMm,
        0,
      ),
    ),
  );
}

/**
 * How far past each end of a barrel the drill runs, mm.
 *
 * A coincident face is a case the kernel has to guess at; an overshoot makes the boolean a clean
 * through-cut. It is a NUMERICAL nicety of the cut and never a dimension of the finished part —
 * every face a fabricator sees comes from the barrel's own length.
 */
export const DRILL_OVERSHOOT_MM = 0.1;

/** One barrel's kernel product: the plated tube, and the drill that made its bore. */
export interface BarrelSolid<Shape> {
  point: Id;
  /** The plated tube — the outer cylinder with its bore removed. */
  barrel: Shape;
  /**
   * The drill cylinder, kept because a PLATED HOLE also cuts the board with it. One drill, plating
   * and board alike: a plated hole is a hole in the board that happens to be lined with copper, so
   * the barrel's bore and the board's hole are the same cylinder rather than two that must agree.
   */
  drill: Shape;
}

/** Every barrel a via or plated hole produces, at the points the sketch solved them to. */
export function buildBarrelSolids<Shape>(
  occ: ConductorKernel<Shape>,
  frame: ConductorFrame,
  plan: ViaPlan,
): BarrelSolid<Shape>[] {
  return plan.barrels.map((barrel) => {
    const base = plus(lift(frame, barrel.at), along(frame.n, barrel.axisOffsetMm));
    const outer = occ.makeCylinder(base, frame.n, barrel.padDiameterMm / 2, barrel.lengthMm);
    const drill = occ.makeCylinder(
      plus(base, along(frame.n, -DRILL_OVERSHOOT_MM)),
      frame.n,
      barrel.drillMm / 2,
      barrel.lengthMm + 2 * DRILL_OVERSHOOT_MM,
    );
    return { point: barrel.point, barrel: occ.cut(outer, drill), drill };
  });
}

/** Fuse a non-empty list of shapes into one. */
export function fuseConductorSolids<Shape>(occ: ConductorKernel<Shape>, shapes: Shape[]): Shape {
  if (shapes.length === 0) {
    throw new Error("a conductor produced no solid to fuse — an empty tool is not a body");
  }
  return shapes.reduce((a, b) => occ.fuse(a, b));
}
