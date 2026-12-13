// WHICH SIDE OF THE ATLAS THE MATERIAL IS ON — one answer for the whole domain, propagated across
// the stitches from the chart the atlas is anchored to.
//
// ── WHY A CHART'S OWN NORMAL CANNOT ANSWER IT ───────────────────────────────────────────────────
//
// `surfaceNormal` is `Su × Sv`, so a chart's normal is decided by its PARAMETERIZATION — and a
// chart's parameterization is decided by the flat layout, which is a different question entirely.
// MEASURED on `bevelAtlas`, the motivating five-chart rail: the top face's axis is `(0, 0, -1)` and
// the fillet it stitches to has `(0, 0, +1)` at the very edge they share. Both are correct charts of
// the same part; their normals point at opposite sides of it. A conductor thickened along each
// chart's own normal would therefore lie ON the rail over the fillets and INSIDE it over the top
// face — one body, half of it buried, and nothing in a body count or a net check would notice.
//
// The charts cannot simply be re-oriented, either: `top`'s axes are fixed by where the flat domain
// has to put it, and flipping one of them moves the chart in the layout. `ChartPlacement.mirror`
// exists BECAUSE the atlas already tolerates charts whose parameterizations run with opposite
// handedness — so a consistently-oriented atlas is not a property this design may assume.
//
// ── SO IT IS THE ANCHOR'S, EXACTLY AS THE COORDINATES ARE ───────────────────────────────────────
//
// `buildUnwrapDomain` refuses an atlas with no declared ANCHOR because the chart the layout starts
// from fixes the absolute coordinates of the flat domain. The same declaration fixes the material
// side: the anchor's own `Su × Sv` is the side, and every other chart follows it by CONTINUITY
// across the stitches. That makes this the same rule the flat case already obeys — a copper layer
// grows along its datum plane's declared normal — rather than a second convention for curved parts.
//
// A stitch where the two normals are PERPENDICULAR carries no answer (the two faces meet at a sharp
// edge, and which side is "the same side" is not decided by their normals), so it is refused by
// name rather than resolved by a sign that happens to be 1e-17.

import type { Id } from "../ids";
import { edgeParamAt } from "./chart";
import type { UnwrapDomain, UnwrapIdentification } from "./domain";
import { surfaceNormal, v3 } from "./surface";

/**
 * How nearly parallel two charts' normals must be along a stitch for the stitch to say which side is
 * which. `|cos| < this` is a junction the normals do not decide.
 */
const SIDE_AGREEMENT_TOLERANCE = 1e-6;

/** Which of a chart's two normals the material grows along: `+1` for `Su × Sv`, `-1` for its opposite. */
export type MaterialSide = 1 | -1;

/** How the two charts of one stitch are oriented relative to each other, measured at their shared curve. */
function relativeSide(domain: UnwrapDomain, join: UnwrapIdentification): MaterialSide {
  const chartOf = (id: Id) => {
    const c = domain.charts.find((x) => x.id === id);
    if (!c) throw new Error(`unwrap "${domain.id}" has no chart "${id}"`);
    return c;
  };
  const a = chartOf(join.a.chart);
  const b = chartOf(join.b.chart);
  // The MIDDLE of the shared curve, because an endpoint of a chart's rectangle can be a parametric
  // pole (a cone's apex, a sphere's), where there is no normal to compare.
  const [au, av] = edgeParamAt(join.a.edge, 0.5);
  const [bu, bv] = edgeParamAt(join.b.edge, 0.5);
  const na = surfaceNormal(a.surface, au, av);
  const nb = surfaceNormal(b.surface, bu, bv);
  const cos = v3.dot(na, nb);
  if (Math.abs(cos) < SIDE_AGREEMENT_TOLERANCE)
    throw new Error(
      `charts "${a.id}" and "${b.id}" of unwrap "${domain.id}" meet along "${join.id}" at a sharp ` +
        `edge — their surface normals are perpendicular there (cos = ${cos.toExponential(3)}), so ` +
        `they do not say which side of the part is the same side. A conductor crossing that junction ` +
        `has no continuous material side to grow on. Fillet the junction, or split the run`,
    );
  return cos > 0 ? 1 : -1;
}

/**
 * The material side of EVERY chart of the atlas, in agreement across every stitch.
 *
 * Refuses an atlas the stitches do not connect: two islands have two independent sides and nothing
 * relates them, so "the outside of this part" is not a thing the domain states. That is a real
 * refusal rather than a defensive one — `buildUnwrapDomain` admits several anchors on purpose, and a
 * conductor cannot span the gap between two of them in any case.
 *
 * SEAMS ARE USED TOO. A seam is a cut in the flat domain that is NOT a cut on the part, so the two
 * charts either side of it are as physically continuous as a stitched pair; excluding them would
 * leave a barrel's far chart unrelated to its near one, which is precisely the case an FFC needs.
 */
export function atlasSides(domain: UnwrapDomain): Map<Id, MaterialSide> {
  const sides = new Map<Id, MaterialSide>();
  const joins = [...domain.stitches, ...domain.seams];
  const root = domain.anchor;
  if (!domain.charts.some((c) => c.id === root))
    throw new Error(
      `unwrap "${domain.id}" names anchor chart "${root}", which is not one of its charts. The ` +
        `anchor fixes both where the flat domain sits and which side of the part material grows on`,
    );
  sides.set(root, 1);
  let progress = true;
  while (progress) {
    progress = false;
    for (const j of joins) {
      const a = sides.get(j.a.chart);
      const b = sides.get(j.b.chart);
      if ((a === undefined) === (b === undefined)) continue; // both known, or neither
      const rel = relativeSide(domain, j);
      if (a !== undefined) sides.set(j.b.chart, (a * rel) as MaterialSide);
      else sides.set(j.a.chart, (b! * rel) as MaterialSide);
      progress = true;
    }
  }
  // A CYCLE THAT DISAGREES IS A NON-ORIENTABLE ATLAS, and it is checked rather than assumed away:
  // the propagation above takes the first path it finds, so a Möbius-like identification set would
  // silently get whichever answer the loop reached first.
  for (const j of joins) {
    const a = sides.get(j.a.chart);
    const b = sides.get(j.b.chart);
    if (a === undefined || b === undefined) continue;
    if (a * relativeSide(domain, j) !== b)
      throw new Error(
        `unwrap "${domain.id}" is NOT ORIENTABLE: following its identifications round to ` +
          `"${j.id}" gives chart "${j.b.chart}" both sides of itself. A part with no consistent ` +
          `outside cannot carry a conductor, because there is no side for the copper to be on`,
      );
  }
  const unreached = domain.charts.filter((c) => !sides.has(c.id));
  if (unreached.length)
    throw new Error(
      `chart(s) ${unreached.map((c) => `"${c.id}"`).join(", ")} of unwrap "${domain.id}" are not ` +
        `joined to anchor chart "${root}" by any identification, so which side of the part their ` +
        `material grows on is undetermined. The atlas is in more than one piece`,
    );
  return sides;
}
