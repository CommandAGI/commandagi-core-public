// THE UNWRAP DOMAIN — an ATLAS over a set of faces, laid flat into ONE 2D space you can sketch in.
//
// ── This REPLACES "select several planes", it does not sit beside it ────────────────────────────────
//
// `docs/records/decisions/2026-09-02-the-unwrap-is-brep-defined-and-the-reverse-map-replaces-plane-selection.md`:
//
//   > Selecting planes was the degenerate case of this. A plane is trivially developable; "select
//   > several planes" is an atlas of planar charts. W6 (multi-planar sweep) becomes a special case of
//   > W16, and the multi-plane selection UX is deleted rather than kept beside it. One mechanism.
//
// The payoff is that a trace crossing a bevel is ONE CURVE in the domain rather than three segments
// joined at face boundaries — which is why the reverse map beats a plane list, and why the multi-plane
// half of MID collapses into this file.
//
// ── An IDENTIFICATION is the one primitive, and a SEAM is what is left over ─────────────────────────
//
// "these two chart edges are the SAME curve in 3D" is the only relation authored. The build then
// computes a spanning tree of the chart graph and USES those identifications to place charts. Every
// identification the tree did not need is, by definition, a place where the flat domain is CUT and the
// part is NOT — that is exactly what a seam is, and it falls out of the topology instead of being a
// second concept:
//
//   • a full cylinder is one chart plus one identification of its own two ends ⇒ one seam. It cannot
//     be flattened without that cut, which is why `closed-in-u` is a REFUSAL and not a warning;
//   • a plane → bevel → plane run is three charts and two identifications, both in the tree ⇒ NO seam;
//   • a closed band around a boss is charts in a ring ⇒ one identification too many for a tree ⇒ a seam.
//
// **A seam is a cut in 2D that is NOT a cut in 3D.** A trace crossing one is a SINGLE CONTINUOUS
// CONDUCTOR. If the lift treats it as two, the design silently gains a break in a net nobody drew —
// which renders and simulates as an open circuit. That hazard is handled in map.ts, and it applies to
// tree stitches for the same reason.
//
// ── A SNAP MUST BIND, OR BE REFUSED (L3), and here it has real mathematical teeth ───────────────────
//
// Two developable patches can be laid flat side by side only when the curve they share has the same
// shape in both flattened images. A cylindrical fillet between two planar faces shares a straight
// RULING with each, so it co-develops exactly. A CONICAL fillet meeting a plane along a CIRCLE does
// not: the circle of radius `r` is an arc of radius `r/sinα` on the developed cone, so no rigid motion
// brings the two images together. The build samples the whole shared curve and REFUSES when they
// disagree, naming the identification. That refusal is a theorem reporting itself, not a limitation.

import type { Vec2 } from "../kernel/geom";
import type { Id } from "../ids";
import type { ChartEdge, ChartPlacement, UnwrapChart } from "./chart";
import {
  chartLocal,
  edgeDomainAt,
  edgeParamAt,
  edgePoint3D,
  paramToDomain,
  domainToParam,
  tryDomainToParam,
  rectContains,
} from "./chart";
import type { DistortionField } from "./distortion";
import { distortionField, ISOMETRY_TOLERANCE } from "./distortion";
import type { DevelopabilityVerdict, ParamRect } from "./surface";
import { DEVELOPABLE_TOLERANCE, isDevelopable, surfacePeriods, surfacePoint, v3 } from "./surface";

/** "These two chart edges are the same curve on the part." The atlas's only authored relation. */
export interface UnwrapIdentification {
  id: Id;
  a: { chart: Id; edge: ChartEdge };
  b: { chart: Id; edge: ChartEdge };
  /** Human label for the panel — "top face ↔ fillet", "cylinder seam". */
  label?: string;
}

/** What a chart's map does to lengths, without the samples. The domain's honest self-description. */
export interface ChartDistortionSummary {
  chart: Id;
  scaleMin: number;
  scaleMax: number;
  areaScaleMin: number;
  areaScaleMax: number;
  maxDilatation: number;
  isometric: boolean;
  tolerance: number;
}

export function summarizeDistortion(field: DistortionField): ChartDistortionSummary {
  const { samples: _samples, ...summary } = field;
  return summary;
}

/** What the author declares. `isometric: true` is a CLAIM the build has to prove. */
export interface UnwrapDomainSpec {
  id: Id;
  charts: UnwrapChart[];
  identifications?: UnwrapIdentification[];
  /**
   * The claim that a ruler in this domain is a ruler on the part.
   *
   * Proved, never assumed: every chart must be developable (∫|K| dA ≤ tolerance, computed from the
   * second fundamental form) AND its map's length scale must be 1 everywhere. A doubly-curved chart
   * with this set is a REFUSAL naming the check that failed — the isometric path is a specialised
   * method and L4 says a specialised method proves its precondition.
   */
  isometric: boolean;
  /** Steradians of total absolute curvature a chart may carry and still be called developable. */
  developableTolerance?: number;
  /** Millimetres two identified curves may differ by and still be called the same curve. */
  bindTolerance?: number;
  /** Sampling density for the distortion summary and the binding check. AUTHORED, not a display setting. */
  resolution?: number;
  /**
   * Millimetres a FITTED chart map may deviate from the flattening it was fitted to.
   *
   * REQUIRED — with no default — as soon as any chart carries a fitted map, because it is a POLICY
   * threshold and this arc's rule for those is that they are "authored and REPORTED, never hidden".
   * `fitConformalMap` measures that deviation and stores it as `residual`; until this existed nothing
   * anywhere read it, so a Bernstein map arbitrarily far from its own solved LSCM flattening was
   * accepted and shipped into a document as the map that lifts traces onto copper. A number computed,
   * reported into a field no code path consults, and then relied on is the same lie as not computing
   * it, one indirection later.
   */
  fitTolerance?: number;
}

export interface UnwrapDomain {
  id: Id;
  /** Charts with their placements resolved. */
  charts: UnwrapChart[];
  /**
   * THE CHART THE ATLAS IS MEASURED FROM — the declared anchor the layout started at.
   *
   * It is recorded rather than recoverable because it answers a SECOND question as well as the one
   * it was introduced for. It already fixes the absolute coordinates of the flat domain (see the
   * anchor refusal in `buildUnwrapDomain`); it also fixes WHICH SIDE OF THE PART material grows on,
   * because a chart's own normal is `Su x Sv` and therefore a fact about its parameterization rather
   * than about the part — `bevelAtlas`'s top face and the fillet it stitches to have OPPOSITE
   * normals along the very edge they share. `unwrap/orientation.ts` propagates the anchor's side
   * across the identifications; without the anchor here, "the outside" would be whichever chart
   * happened to be first in an array, which is the same L1 defect the anchor was added to end.
   *
   * With several declared anchors (an atlas in several islands) this is the lowest id among them,
   * deterministically — and a conductor spanning two islands is refused, since nothing relates them.
   */
  anchor: Id;
  /** The identifications that PLACED a chart — adjacent on the part AND adjacent in the flat domain. */
  stitches: UnwrapIdentification[];
  /** The identifications the layout could not use: a cut in 2D that is NOT a cut in 3D. */
  seams: UnwrapIdentification[];
  /** Proved, not copied from the spec. */
  isometric: boolean;
  developability: DevelopabilityVerdict[];
  /**
   * The distortion each chart's map applies, as EXTREMES.
   *
   * The full field is a pure function of the chart (`distortionField`) and is available at any point
   * and any resolution, so storing samples here would bake a sampling density into the document —
   * the very hazard chart.ts's header is about. What is carried is the declaration; what is computed
   * on demand is the field.
   */
  distortion: ChartDistortionSummary[];
  /**
   * Every FITTED chart's residual against the flattening it was fitted to, in millimetres, and the
   * bound it was admitted under. Empty on an atlas whose charts are all closed-form.
   */
  fits: { chart: Id; residual: number; tolerance: number }[];
  bindTolerance: number;
  resolution: number;
}

const DEFAULT_BIND_TOLERANCE = 1e-6;
const DEFAULT_RESOLUTION = 16;

function chartById(domain: { charts: UnwrapChart[] }, id: Id): UnwrapChart {
  const c = domain.charts.find((x) => x.id === id);
  if (!c) throw new Error(`the atlas has no chart "${id}"`);
  return c;
}

/** A parameter point a little way INSIDE the chart from a point on one of its edges. */
function interiorParamNear(chart: UnwrapChart, edge: ChartEdge, t: number, delta: number): Vec2 {
  const [u, v] = edgeParamAt(edge, t);
  const r = chart.rect;
  if (edge.param === "u") {
    const mid = (r.uMin + r.uMax) / 2;
    return [u + Math.sign(mid - u || 1) * delta, v];
  }
  const mid = (r.vMin + r.vMax) / 2;
  return [u, v + Math.sign(mid - v || 1) * delta];
}

function perp(a: Vec2): Vec2 {
  return [-a[1], a[0]];
}

function sub2(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

function dot2(a: Vec2, b: Vec2): number {
  return a[0] * b[0] + a[1] * b[1];
}

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function applyPlacement(p: Vec2, pl: ChartPlacement): Vec2 {
  const x = pl.mirror ? -p[0] : p[0];
  const y = p[1];
  const c = Math.cos(pl.angle);
  const s = Math.sin(pl.angle);
  return [pl.origin[0] + c * x - s * y, pl.origin[1] + s * x + c * y];
}

/** The rigid (optionally reflecting) placement taking `b0 → a0` and `b1 → a1`. */
function placementMatching(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2, mirror: boolean): ChartPlacement {
  const m0: Vec2 = mirror ? [-b0[0], b0[1]] : b0;
  const m1: Vec2 = mirror ? [-b1[0], b1[1]] : b1;
  const angle = Math.atan2(a1[1] - a0[1], a1[0] - a0[0]) - Math.atan2(m1[1] - m0[1], m1[0] - m0[0]);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    origin: [a0[0] - (c * m0[0] - s * m0[1]), a0[1] - (s * m0[0] + c * m0[1])],
    angle,
    ...(mirror ? { mirror: true } : {}),
  };
}

/** Refuse an identification whose two edges are not the same curve on the part. */
function requireSameCurveIn3D(
  charts: UnwrapChart[],
  join: UnwrapIdentification,
  tolerance: number,
  samples: number,
): void {
  const a = chartById({ charts }, join.a.chart);
  const b = chartById({ charts }, join.b.chart);
  let worst = 0;
  let at = 0;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const d = v3.dist(edgePoint3D(a, join.a.edge, t), edgePoint3D(b, join.b.edge, t));
    if (d > worst) {
      worst = d;
      at = t;
    }
  }
  if (worst > tolerance)
    throw new Error(
      `identification "${join.id}"${join.label ? ` (${join.label})` : ""} claims chart ` +
        `"${join.a.chart}"'s edge and chart "${join.b.chart}"'s edge are the same curve on the part, ` +
        `and they are ${worst.toExponential(3)} mm apart at t=${at.toFixed(3)} (tolerance ` +
        `${tolerance.toExponential(3)} mm). A snap must BIND or be refused: an atlas stitched along a ` +
        `curve that is not shared would lift a trace onto two different places on the model. If the ` +
        `two edges run in opposite directions, swap "from" and "to" on one of them`,
    );
}

/**
 * Place `b` so its edge lies on top of `a`'s already-placed edge, and refuse if it cannot.
 *
 * There are exactly two isometries matching an edge — one reflecting, one not — and they put the
 * chart's body on opposite sides. The correct one is chosen by requiring `b`'s interior to fall on
 * the OTHER side of the shared curve from `a`'s, which is a statement about the part and not about
 * which candidate happened to fit.
 */
function placeAcross(
  a: UnwrapChart,
  aEdge: ChartEdge,
  b: UnwrapChart,
  bEdge: ChartEdge,
  join: UnwrapIdentification,
  tolerance: number,
  samples: number,
): ChartPlacement {
  const a0 = edgeDomainAt(a, aEdge, 0);
  const a1 = edgeDomainAt(a, aEdge, 1);
  const [bu0, bv0] = edgeParamAt(bEdge, 0);
  const [bu1, bv1] = edgeParamAt(bEdge, 1);
  const b0 = chartLocal(b, bu0, bv0);
  const b1 = chartLocal(b, bu1, bv1);

  const lenA = dist2(a0, a1);
  const lenB = dist2(b0, b1);
  if (Math.abs(lenA - lenB) > Math.max(tolerance, 1e-9 * Math.max(lenA, lenB)))
    throw new Error(
      `identification "${join.id}" cannot lay chart "${b.id}" beside "${a.id}": the two charts do not ` +
        `CO-DEVELOP along the curve they share. It is ${lenA.toFixed(9)} mm end to end in one ` +
        `flattened image and ${lenB.toFixed(9)} mm in the other, so no rigid placement reconciles ` +
        `them, and stretching one to fit would put a distortion into the atlas that nothing ` +
        `downstream would ever report. Two developable patches co-develop only when the curve they ` +
        `share has the same SHAPE in both flattened images: a cylindrical fillet shares a straight ` +
        `RULING with its planar neighbours and lays flat exactly, while a cone meeting a cylinder or ` +
        `a plane along a CIRCLE does not, because that circle has radius r there and ` +
        `r/sin(halfAngle) on the developed cone`,
    );

  // The side of the shared curve `a`'s body occupies, measured at the middle of the curve.
  const tangent = sub2(a1, a0);
  const normal = perp(tangent);
  const mid = edgeDomainAt(a, aEdge, 0.5);
  const aIn = interiorParamNear(a, aEdge, 0.5, 1e-4);
  const aSide = dot2(sub2(paramToDomain(a, aIn[0], aIn[1]), mid), normal);

  const tried: string[] = [];
  for (const mirror of [false, true]) {
    const placement = placementMatching(a0, a1, b0, b1, mirror);
    const placed: UnwrapChart = { ...b, placement };
    // The WHOLE shared curve, not just its ends: two developable patches co-develop only when the
    // curve they share has the same shape in both flat images (see this file's header).
    let worst = 0;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      worst = Math.max(worst, dist2(edgeDomainAt(a, aEdge, t), edgeDomainAt(placed, bEdge, t)));
    }
    if (worst > Math.max(tolerance, 1e-9 * Math.max(lenA, 1))) {
      tried.push(
        `${mirror ? "reflected" : "rigid"}: the flattened curves diverge by ` +
          `${worst.toExponential(3)} mm in the middle`,
      );
      continue;
    }
    const bIn = interiorParamNear(placed, bEdge, 0.5, 1e-4);
    const bSide = dot2(sub2(paramToDomain(placed, bIn[0], bIn[1]), mid), normal);
    if (aSide * bSide >= 0) {
      tried.push(
        `${mirror ? "reflected" : "rigid"}: it lands chart "${b.id}" on the SAME side of the shared ` +
          `curve as "${a.id}", which would overlay the two faces`,
      );
      continue;
    }
    return placement;
  }
  throw new Error(
    `identification "${join.id}" cannot lay chart "${b.id}" beside "${a.id}" in the flat domain. ` +
      `Both isometries were tried — ${tried.join("; ")}. Two developable patches co-develop only ` +
      `when the curve they share has the same shape in both flattened images: a cylindrical fillet ` +
      `shares a straight RULING with its planar neighbours and lays flat exactly, while a conical ` +
      `fillet meeting a plane along a CIRCLE does not, because that circle has radius r on the plane ` +
      `and r/sin(halfAngle) on the developed cone`,
  );
}

/**
 * A chart's parameter rectangle wraps the surface's own period, so its two ends are the SAME curve on
 * the part — the TOPOLOGICAL seam trigger, which comes before any distortion question and is not
 * negotiable. A surface that is not a disc cannot be flattened at all.
 */
function requireCutsWhereClosed(
  chart: UnwrapChart,
  joins: readonly UnwrapIdentification[],
  eps: number,
): void {
  const periods = surfacePeriods(chart.surface);
  const check = (
    param: "u" | "v",
    period: number | null,
    span: number,
    min: number,
    max: number,
  ): void => {
    if (period === null) return;
    if (span > period + eps)
      throw new Error(
        `chart "${chart.id}" spans ${span.toFixed(6)} in ${param}, past the surface's period of ` +
          `${period.toFixed(6)}. The patch covers part of the surface twice, so a domain point would ` +
          `name two places on the part`,
      );
    if (span < period - eps) return;
    const cut = joins.some(
      (j) =>
        (j.a.chart === chart.id &&
          j.b.chart === chart.id &&
          j.a.edge.param === param &&
          j.b.edge.param === param &&
          Math.abs(Math.min(j.a.edge.at, j.b.edge.at) - min) <= eps &&
          Math.abs(Math.max(j.a.edge.at, j.b.edge.at) - max) <= eps) ||
        false,
    );
    if (!cut)
      throw new Error(
        `chart "${chart.id}" is CLOSED in ${param} (it spans the full period ${period.toFixed(6)}), ` +
          `so it is a tube and not a disc, and no map flattens it without a cut. Declare an ` +
          `identification between its ${param}=${min} and ${param}=${max} edges — that cut is the ` +
          `SEAM, and it is topologically required regardless of how little the surface is curved`,
      );
  };
  check("u", periods.u, chart.rect.uMax - chart.rect.uMin, chart.rect.uMin, chart.rect.uMax);
  check("v", periods.v, chart.rect.vMax - chart.rect.vMin, chart.rect.vMin, chart.rect.vMax);
}

/**
 * REFUSE A CHART THAT CARRIES SAMPLED GEOMETRY.
 *
 * The stored unwrap is a map on the b-rep's own parameters. The moment a chart holds per-vertex UVs,
 * a triangle list or a tessellation tolerance, the FEATURE DEPENDS ON A DISPLAY SETTING: re-tessellate
 * at a different quality and the seam moves, the trace moves, and the manufactured part changes
 * because someone turned up render quality. That is the same failure as "presentation order reaches
 * evaluation" (L1) wearing different clothes, and it is why this is enforced on construction rather
 * than written down in a comment.
 */
export function assertParametricOnly(chart: UnwrapChart): void {
  const banned = [
    "uv",
    "vertexUv",
    "positions",
    "indices",
    "triangles",
    "vertices",
    "mesh",
    "tessellation",
    "tolerance",
    "deflection",
  ];
  const record = chart as unknown as Record<string, unknown>;
  for (const key of banned) {
    if (record[key] !== undefined)
      throw new Error(
        `chart "${chart.id}" carries "${key}", which is sampled geometry. An unwrap is stored as a ` +
          `map on the b-rep's own (u,v) domain precisely so that re-tessellating at a different ` +
          `tolerance moves NOTHING — a mesh-stored unwrap makes the manufactured part depend on a ` +
          `render setting. Tessellation is a scaffold for computing and a mesh for drawing; it is ` +
          `never the stored answer`,
      );
  }
  const rect: ParamRect = chart.rect;
  if (!(rect.uMax > rect.uMin) || !(rect.vMax > rect.vMin))
    throw new Error(
      `chart "${chart.id}" has an empty parameter rectangle ` +
        `(u ${rect.uMin}..${rect.uMax}, v ${rect.vMin}..${rect.vMax})`,
    );
}

/** No two charts may claim the same piece of the flat domain — a point there must name ONE place. */
function requireNoOverlap(charts: UnwrapChart[], samples: number): void {
  const inset = 0.02;
  for (const chart of charts) {
    const r = chart.rect;
    for (let i = 1; i < samples; i++) {
      for (let j = 1; j < samples; j++) {
        const u = r.uMin + (r.uMax - r.uMin) * (inset + ((1 - 2 * inset) * i) / samples);
        const v = r.vMin + (r.vMax - r.vMin) * (inset + ((1 - 2 * inset) * j) / samples);
        const p = paramToDomain(chart, u, v);
        for (const other of charts) {
          if (other.id === chart.id) continue;
          const uv = tryDomainToParam(other, p);
          if (!uv) continue;
          const [ou, ov] = uv;
          const or = other.rect;
          const marginU = (or.uMax - or.uMin) * inset;
          const marginV = (or.vMax - or.vMin) * inset;
          if (
            ou > or.uMin + marginU &&
            ou < or.uMax - marginU &&
            ov > or.vMin + marginV &&
            ov < or.vMax - marginV
          )
            throw new Error(
              `charts "${chart.id}" and "${other.id}" overlap in the flat domain near ` +
                `(${p[0].toFixed(4)}, ${p[1].toFixed(4)}). One domain point would name two different ` +
                `places on the part, so a sketch drawn there has no single lift`,
            );
        }
      }
    }
  }
}

/**
 * Build the atlas: place every chart, classify every identification, prove or refuse the isometry
 * claim, and compute the distortion the domain will carry.
 *
 * The spec is NOT mutated — placements are computed onto copies, so a caller can re-run the build on
 * the same spec and get the same domain.
 */
export function buildUnwrapDomain(spec: UnwrapDomainSpec): UnwrapDomain {
  if (spec.charts.length === 0) throw new Error(`unwrap "${spec.id}" declares no charts`);
  const seen = new Set<Id>();
  for (const c of spec.charts) {
    if (seen.has(c.id)) throw new Error(`unwrap "${spec.id}" declares chart "${c.id}" twice`);
    seen.add(c.id);
    assertParametricOnly(c);
  }
  const joins = spec.identifications ?? [];
  for (const j of joins) {
    for (const side of [j.a, j.b]) {
      if (!seen.has(side.chart))
        throw new Error(`identification "${j.id}" names chart "${side.chart}", which is not in the atlas`);
    }
  }

  const bindTolerance = spec.bindTolerance ?? DEFAULT_BIND_TOLERANCE;
  const resolution = spec.resolution ?? DEFAULT_RESOLUTION;
  const developableTolerance = spec.developableTolerance ?? DEVELOPABLE_TOLERANCE;

  for (const c of spec.charts) requireCutsWhereClosed(c, joins, 1e-9);
  for (const j of joins) requireSameCurveIn3D(spec.charts, j, bindTolerance, resolution);

  // ── layout: a spanning forest of the identification graph places the charts ────────────────────
  const placed = new Map<Id, UnwrapChart>();
  const stitches: UnwrapIdentification[] = [];
  const remaining = [...joins];
  // ── THE ANCHOR IS DECLARED, NEVER TAKEN FROM POSITION 0 ───────────────────────────────────────
  //
  // Every placement in the atlas is relative to the chart the layout starts from, so whichever chart
  // that is fixes the ABSOLUTE coordinates of the flat domain — and therefore where every sketch
  // point a designer ever drew sits on the part. This used to fall back to `spec.charts[0]`, which
  // made a pure PERMUTATION of the chart array move the whole domain (the bevel rail's top face
  // shifted from x = -4.712 to x = 0) and, worse, would move it again the day someone inserted a
  // chart at the front. L1 says insertion order may not reach evaluation; here it was deciding
  // millimetres. So the anchor is a declaration, and an atlas without one is refused rather than
  // given a silent default.
  const roots = spec.charts.filter((c) => c.placement);
  if (roots.length === 0)
    throw new Error(
      `unwrap "${spec.id}" declares no ANCHOR: no chart carries a \`placement\`, so where the flat ` +
        `domain sits is undetermined. Every other chart is placed RELATIVE to the one the layout ` +
        `starts from, so taking that from the chart array's first entry would let a reordering — or ` +
        `inserting a chart at the front — move every coordinate a sketch was drawn in. Give the ` +
        `chart the domain's origin belongs to an explicit placement (\`IDENTITY_PLACEMENT\` puts its ` +
        `own origin at (0,0))`,
    );
  for (const r of roots) placed.set(r.id, { ...r, placement: r.placement! });

  let progress = true;
  while (progress) {
    progress = false;
    for (const j of remaining) {
      if (stitches.includes(j)) continue;
      const aPlaced = placed.get(j.a.chart);
      const bPlaced = placed.get(j.b.chart);
      if (aPlaced && bPlaced) continue; // both already placed — this one is a SEAM
      if (!aPlaced && !bPlaced) continue; // nothing to hang it off yet
      const known = aPlaced ?? bPlaced!;
      const knownEdge = aPlaced ? j.a.edge : j.b.edge;
      const target = chartById({ charts: spec.charts }, aPlaced ? j.b.chart : j.a.chart);
      const targetEdge = aPlaced ? j.b.edge : j.a.edge;
      const placement = placeAcross(
        known,
        knownEdge,
        target,
        targetEdge,
        j,
        bindTolerance,
        resolution,
      );
      placed.set(target.id, { ...target, placement });
      stitches.push(j);
      progress = true;
    }
  }

  const unplaced = spec.charts.filter((c) => !placed.has(c.id));
  if (unplaced.length)
    throw new Error(
      `chart(s) ${unplaced.map((c) => `"${c.id}"`).join(", ")} are not joined to the atlas by any ` +
        `identification, so where they sit in the flat domain is undetermined. Declare the shared ` +
        `edge, or give the chart an explicit placement to start its own island`,
    );

  const charts = spec.charts.map((c) => placed.get(c.id)!);
  const seams = joins.filter((j) => !stitches.includes(j));
  requireNoOverlap(charts, 6);
  const fits = requireFitsWithinTolerance(spec, charts);

  // ── the isometry claim, PROVED ────────────────────────────────────────────────────────────────
  const developability = charts.map((c) =>
    isDevelopable(c.surface, c.rect, developableTolerance, resolution * 2),
  );
  const fields = charts.map((c) => distortionField(c, resolution));
  const distortion = fields.map(summarizeDistortion);

  if (spec.isometric) {
    for (let i = 0; i < charts.length; i++) {
      const chart = charts[i]!;
      const verdict = developability[i]!;
      if (!verdict.developable)
        throw new Error(
          `unwrap "${spec.id}" declares itself ISOMETRIC and chart "${chart.id}" ` +
            `(${chart.surface.kind}) fails the developability check: ${verdict.because}. A ` +
            `specialised method must prove its precondition — declare the unwrap non-isometric and it ` +
            `will carry a distortion field that every length, angle and area query consults`,
        );
      const field = fields[i]!;
      if (!field.isometric)
        throw new Error(
          `unwrap "${spec.id}" declares itself ISOMETRIC and chart "${chart.id}"'s map scales lengths ` +
            `by ${field.scaleMin.toFixed(12)}..${field.scaleMax.toFixed(12)} (tolerance ` +
            `${field.tolerance.toExponential(1)}). The patch is developable, so an isometric map ` +
            `EXISTS — this one is not it`,
        );
    }
  }

  return {
    id: spec.id,
    charts,
    anchor: roots.map((r) => r.id).sort()[0]!,
    stitches,
    seams,
    isometric: spec.isometric,
    developability,
    distortion,
    fits,
    bindTolerance,
    resolution,
  };
}

/**
 * A FITTED map must be close to the flattening it was fitted to, against a bound the author STATED.
 *
 * `fitConformalMap` computes that deviation (the worst distance between the Bernstein map and the
 * solved LSCM positions, in millimetres) and every fitted chart carries it. Nothing read it before
 * this: a fit that had degenerated into a smooth surface bearing no relation to the flattening would
 * be accepted, and every trace lifted through it would land somewhere nobody drew — silently, because
 * a fitted map's own distortion field describes the FIT and not the fit's error.
 *
 * There is no default bound, and that is the point: what counts as an acceptable residual depends on
 * the part, so it is a POLICY, and this arc's rule for a policy threshold is that it is authored and
 * reported rather than hidden in a constant nobody chose.
 */
function requireFitsWithinTolerance(
  spec: UnwrapDomainSpec,
  charts: readonly UnwrapChart[],
): { chart: Id; residual: number; tolerance: number }[] {
  const fitted = charts.filter((c) => c.map);
  if (fitted.length === 0) return [];
  const tolerance = spec.fitTolerance;
  if (tolerance === undefined)
    throw new Error(
      `unwrap "${spec.id}" carries FITTED chart map(s) (${fitted.map((c) => `"${c.id}"`).join(", ")}) ` +
        `and declares no \`fitTolerance\`. A fitted map is a polynomial APPROXIMATION of a numerical ` +
        `flattening and it reports how far it is from it; how far is acceptable is a property of the ` +
        `part, so it must be stated. An unstated threshold is one nobody chose and nobody can audit`,
    );
  if (!(tolerance > 0))
    throw new Error(`unwrap "${spec.id}" declares a fitTolerance of ${tolerance}, which admits nothing`);
  const out: { chart: Id; residual: number; tolerance: number }[] = [];
  for (const c of fitted) {
    const residual = c.map!.residual;
    if (!(residual <= tolerance))
      throw new Error(
        `chart "${c.id}"'s fitted map deviates from the flattening it was fitted to by ` +
          `${residual.toExponential(3)} mm, against the declared fitTolerance of ` +
          `${tolerance.toExponential(3)} mm. The map that lifts a trace onto copper is this ` +
          `polynomial, not the solve behind it, so the gap between them is an error in the part. ` +
          `Raise the fit's degree, refit on a denser scaffold, or state a tolerance that admits it`,
      );
    out.push({ chart: c.id, residual, tolerance });
  }
  return out;
}

/**
 * EVERY chart whose flat image contains `p`, in an order that is a fact about the CHARTS and never
 * about the order they were declared in.
 *
 * A point on a curve two charts SHARE is contained by both — that is what sharing a curve means — and
 * the atlas guarantees they agree about where it is on the part, so the lift is the same either way.
 * What is NOT the same either way is anything derived from WHICH chart answered, and this resolver
 * used to answer with the first chart in `domain.charts`. A pure permutation of the chart array then
 * flipped `planarRunFacts`'s `coplanar` from false to true for a point on the top face's own edge —
 * an array index deciding whether a manufacturing closed form is admissible, which is L1 ("insertion
 * order may not reach evaluation") broken with a physical consequence.
 *
 * So: a chart that contains `p` in its INTERIOR outranks one that only touches it on a boundary — a
 * run that merely grazes a fillet's edge is on the face, not on the fillet — and ties among those are
 * broken by chart id, which is authored and stable. Callers that need the whole set (deciding what a
 * RUN touches, following a segment across the atlas) take it; callers that need one place take the
 * first.
 */
export function chartsAtDomainPoint(domain: UnwrapDomain, p: Vec2, eps = 1e-9): UnwrapChart[] {
  const hits: { chart: UnwrapChart; interior: boolean }[] = [];
  for (const chart of domain.charts) {
    const uv = tryDomainToParam(chart, p);
    if (!uv) continue;
    if (!rectContains(chart.rect, uv[0], uv[1], eps)) continue;
    hits.push({ chart, interior: rectContains(chart.rect, uv[0], uv[1], -eps) });
  }
  hits.sort((a, b) =>
    a.interior === b.interior ? (a.chart.id < b.chart.id ? -1 : 1) : a.interior ? -1 : 1,
  );
  return hits.map((h) => h.chart);
}

/**
 * The chart whose flat image contains `p`, or `null` when the domain has no such point.
 *
 * There is no forward verification here and there deliberately no longer is one: it was
 * `paramToDomain(chart, uv)` compared back against `p`, which for an analytic chart is exact by
 * construction and for a FITTED one is the check `invertFitted` already performs before it will
 * return an answer at all (`chart.ts`: a Newton iteration that has not converged to 1e-9 answers
 * `null`, and `localToParam` refuses on it). A second copy of a check that cannot fail is a green
 * tick that means "not examined" — the exact defect this package's own finding note is about — so the
 * check lives in ONE place, and `map.test.ts` proves THAT one fails by answering a fitted inversion
 * with its nearest seed instead of refusing.
 */
export function chartAtDomainPoint(domain: UnwrapDomain, p: Vec2, eps = 1e-9): UnwrapChart | null {
  return chartsAtDomainPoint(domain, p, eps)[0] ?? null;
}
