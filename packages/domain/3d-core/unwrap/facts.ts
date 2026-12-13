// THE UNWRAP AS A SOURCE OF FACTS FOR W2'S PRECONDITION — one quantity, two purposes, no policy table.
//
// > Jacob: "obv, make sure the simulation identifies when the 2d flat board assumptions break down"
//
// Hammerstad–Jensen microstrip assumes a conductor of constant width over a reference plane at a FIXED
// HEIGHT h. On a bevel, `h` varies along the run — so the closed form does not return a coarser answer
// there, it returns a confident answer to a different problem. `packages/applets/eda`'s
// `PLANAR_CROSS_SECTION` already carries the clause that refuses it:
//
//   id:       "coplanar"
//   requires: "the conductor lies in ONE plane, at a fixed height above that return plane"
//   reads:    ["coplanar"]
//
// **Nothing here adds a clause, a table or a second mechanism.** The clause exists and is enforced; it
// reads a fact; this file DERIVES that fact from the geometry the designer is already working in.
// `packages/domain/sim-core/precondition.ts` predicted exactly this shape in its own header:
//
//   > A NEW SOURCE OF FACTS costs nothing. The eventual planar rule is *unwrap isometric AND a single
//   > flat face AND a return plane at fixed height ⇒ the closed form is admissible* — a distortion
//   > field supplies those three facts under their own names and the clause list reads them.
//
// ── TWO CORRECTIONS TO THAT SENTENCE, FOUND BY IMPLEMENTING IT ──────────────────────────────────────
//
// 1. **"unwrap isometric AND a single flat face" is ONE condition here, not two.** Flatness is the
//    stronger claim: a chart is flat when its Gaussian curvature vanishes, its map preserves lengths,
//    AND its surface normal is constant. A CYLINDER satisfies the first two — it is developable and it
//    unwraps isometrically — and fails the third, which is precisely why a trace rounding a bevel has
//    no constant cross-section even though the flat view of it is undistorted. So "isometric" is
//    implied by "flat" and adding it as a separate fact would be a second name for the same test.
//
// 2. **The "return plane at fixed height" half is NOT the unwrap's to state**, and it does not need to
//    be. A layer stack's copper layers are PARALLEL planes at declared offsets, so once the conductor
//    is known to lie in one plane, its height above a stack layer is constant by construction. The
//    unwrap supplies the half that only it can know; the stack supplies the other half by being a
//    stack. Returning a second fact nobody reads would be exactly the defect `precondition.ts` exists
//    to end — "an unchecked predicate is a comment with a type".
//
// So ONE fact is returned, and it is the one a clause reads.

import type { Vec2, Vec3 } from "../kernel/geom";
import type { PreconditionFacts } from "../precondition.js";
import type { UnwrapChart } from "./chart";
import { distortionAt } from "./distortion";
import type { UnwrapDomain } from "./domain";
import { chartsAtDomainPoint } from "./domain";
import { ISOMETRY_TOLERANCE } from "./distortion";
import { gaussianCurvature, surfaceNormal, surfacePoint, v3 } from "./surface";

/** How far a chart's curvature, scale or normal may wander and still be called FLAT. */
const FLATNESS_TOLERANCE = 1e-9;

/**
 * The plane a chart lies in, or `null` when it does not lie in one.
 *
 * Derived from the geometry — vanishing curvature, a length-preserving map, and a constant normal —
 * rather than from the surface's kind, so a fitted chart that happens to be flat answers the same way
 * an authored plane does, and a cylinder answers `null` despite unwrapping isometrically.
 *
 * ALL THREE CONJUNCTS ARE LOAD-BEARING, and the middle one is the least obvious. `coplanar` admits a
 * closed form whose inputs — the conductor's WIDTH and LENGTH — are read off the flat domain. A patch
 * can be geometrically planar (K = 0, one constant normal) and still carry a map that stretches: any
 * chart whose flattening was FITTED rather than taken in closed form can land off unit scale, and
 * `fixtures.ts`'s `stretchedPlaneChart` is exactly that. Admitting it would hand Hammerstad–Jensen a
 * width that is not the width of the copper — "a confident answer to a different problem" reached by
 * a different road than the bevel, and the road this clause is on.
 */
function chartPlane(chart: UnwrapChart, samples = 5): { normal: Vec3; offset: number } | null {
  const r = chart.rect;
  let normal: Vec3 | null = null;
  let offset = 0;
  for (let i = 0; i <= samples; i++) {
    const u = r.uMin + ((r.uMax - r.uMin) * i) / samples;
    for (let j = 0; j <= samples; j++) {
      const v = r.vMin + ((r.vMax - r.vMin) * j) / samples;
      if (Math.abs(gaussianCurvature(chart.surface, u, v)) > FLATNESS_TOLERANCE) return null;
      const d = distortionAt(chart, u, v);
      if (
        Math.abs(d.scaleMin - 1) > ISOMETRY_TOLERANCE ||
        Math.abs(d.scaleMax - 1) > ISOMETRY_TOLERANCE
      )
        return null;
      const n = surfaceNormal(chart.surface, u, v);
      const o = v3.dot(n, surfacePoint(chart.surface, u, v));
      if (normal === null) {
        normal = n;
        offset = o;
        continue;
      }
      if (Math.abs(v3.dot(normal, n) - 1) > FLATNESS_TOLERANCE) return null;
      if (Math.abs(o - offset) > FLATNESS_TOLERANCE) return null;
    }
  }
  return normal ? { normal, offset } : null;
}

/** How many places each authored segment is examined at. See {@link planarRunFacts}. */
const RUN_SAMPLES = 64;

/** The same plane, taken from either side: `n' = ±n`, and the offset flips with it. */
function samePlane(a: { normal: Vec3; offset: number }, b: { normal: Vec3; offset: number }): boolean {
  const parallel = v3.dot(a.normal, b.normal);
  const sign = parallel >= 0 ? 1 : -1;
  return (
    Math.abs(Math.abs(parallel) - 1) <= FLATNESS_TOLERANCE &&
    Math.abs(sign * b.offset - a.offset) <= FLATNESS_TOLERANCE
  );
}

/**
 * What a run drawn in this domain states about itself, in the vocabulary the planar closed form's
 * precondition already speaks.
 *
 * `coplanar` is true only when EVERY POINT OF THE RUN — not every vertex of it — is on a chart that
 * is FLAT, and all of those charts are the SAME plane. What matters is the geometry, not how many
 * faces the b-rep split it into, and not how finely the designer happened to subdivide the sketch. A
 * run that reaches a fillet leaves the plane, so its height above any return plane varies along its
 * length and there is no constant cross-section for a 2D closed form to be a closed form OF.
 *
 * ── L4: THE PROOF MUST BE OF THE GEOMETRY, NOT OF THE POLYLINE ──────────────────────────────────
 *
 * This read the run's VERTICES only, and a two-vertex run across an ordinary milled channel — plane,
 * half-cylinder groove, plane — came back `{coplanar: true}` because its two ends happened to sit on
 * the two flat faces. Adding a midpoint made the same run on the same part answer `false`. A
 * precondition whose answer depends on how many points the author clicked is not a proof of anything;
 * `map.ts` was already sampling 32 points per segment for the strictly less consequential question of
 * whether a segment stays inside the atlas.
 *
 * ── AND THE ANSWER MAY NOT DEPEND ON DECLARATION ORDER (L1) ─────────────────────────────────────
 *
 * A sample landing exactly on a curve two charts share is on BOTH of them, so it asks for every chart
 * covering it and is satisfied by any one of them being flat and in the plane. Asking only the FIRST
 * chart that answered made a run ending on the top face's own edge coplanar or not according to where
 * that face sat in an array.
 */
export function planarRunFacts(
  domain: UnwrapDomain,
  curves: readonly (readonly Vec2[])[],
): PreconditionFacts {
  // A RUN IS A LIST OF CURVES — the same shape `liftPath` and `measurePath` take, and for the same
  // reason: a run crossing a SEAM is drawn as two, and the gap between them is a place where nothing
  // was drawn. Sampling across it would ask what the part is like where there is no copper.
  const points = curves.flat();
  if (points.length === 0)
    throw new Error(
      `a run with no points states nothing about its cross-section; there is no fact to derive`,
    );

  const planeOf = new Map<string, { normal: Vec3; offset: number } | null>();
  const planeAt = (p: Vec2): { normal: Vec3; offset: number }[] => {
    const covering = chartsAtDomainPoint(domain, p);
    if (covering.length === 0)
      throw new Error(
        `the run passes through (${p[0]}, ${p[1]}), which no chart of unwrap "${domain.id}" covers, ` +
          `so there is no geometry to state a cross-section about`,
      );
    const out: { normal: Vec3; offset: number }[] = [];
    for (const chart of covering) {
      if (!planeOf.has(chart.id)) planeOf.set(chart.id, chartPlane(chart));
      const here = planeOf.get(chart.id)!;
      if (here) out.push(here);
    }
    return out;
  };

  // Candidate planes the WHOLE run could lie in, narrowed sample by sample. A run is coplanar exactly
  // when one plane survives every one of them.
  let candidates: { normal: Vec3; offset: number }[] | null = null;
  const visit = (p: Vec2): boolean => {
    const here = planeAt(p);
    if (here.length === 0) return false; // this point is on nothing flat: the run leaves the plane
    if (candidates === null) {
      candidates = here;
      return true;
    }
    candidates = candidates.filter((c) => here.some((h) => samePlane(c, h)));
    return candidates.length > 0;
  };

  for (const curve of curves) {
    if (curve.length === 0) continue;
    if (!visit(curve[0]!)) return { coplanar: false };
    for (let i = 1; i < curve.length; i++) {
      const a = curve[i - 1]!;
      const b = curve[i]!;
      for (let k = 1; k <= RUN_SAMPLES; k++) {
        const t = k / RUN_SAMPLES;
        if (!visit([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return { coplanar: false };
      }
    }
  }
  return { coplanar: true };
}
