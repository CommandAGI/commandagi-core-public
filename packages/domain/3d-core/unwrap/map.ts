// PROJECTING IN AND LIFTING BACK OUT — the only two things an unwrapped sketch plane changes.
//
// `PlaneGCS NEEDS NO CHANGE.` `SketchPoint` has always held x/y in SKETCH-PLANE coordinates, so the
// solver has always worked in an abstract 2D domain, and an unwrapped surface IS such a domain. What
// an unwrap replaces is the MAP used to project geometry in and lift it back out — the same seam
// `SketchPin` and `SketchProjection` already established when they made derived geometry resolve
// BEFORE the solve so the 2D solver never reaches into geometry. That discipline, adopted for an
// unrelated reason, is what makes this file small.
//
// ── THE ONE FAILURE THIS FILE EXISTS TO PREVENT ─────────────────────────────────────────────────────
//
// A SEAM IS A CUT IN 2D THAT IS NOT A CUT IN 3D. A trace crossing one is ONE continuous conductor; in
// the flattened view it is TWO CURVES with endpoints on opposite edges of the domain. If the lift
// treats them as two conductors, **the design silently gains a break** — the worst possible failure
// for this feature, because it renders as two neat traces and simulates as an open circuit nobody
// drew.
//
// ── WHY A RUN IS A LIST OF CURVES AND NOT ONE POLYLINE ──────────────────────────────────────────────
//
// The brief's own words are "in the flattened view it is TWO CURVES with endpoints on opposite edges",
// and taking that literally is what makes the mechanism decidable. It was not, for a while: with one
// polyline carrying the jump, the STEP `[2πR, y] → [0, y]` and the STEP `[0, y] → [2πR, y]` are the
// same two points in the same domain, and the first means "stop at the cut and resume on the other
// side" while the second means "run all the way round the barrel". Nothing in the geometry tells them
// apart. The implementation guessed — it collapsed any step whose two ends land on the same point of
// the part — and so a flex circuit wrapped exactly once round its barrel measured **0 mm** and lifted
// to a single point, with `isometric: true` and no report. That is this file's own named failure ("a
// length that is wrong with no error") produced by the code written to prevent it.
//
// So the ambiguity is removed at the source rather than guessed at: WITHIN a curve every segment is
// drawn and has length, and BETWEEN curves a coincidence on the part is a join. A full wrap is one
// curve; a seam crossing is two.
//
// The join test is 3D COINCIDENCE, never 2D adjacency, so a stitch and a seam share one code path —
// which is what stops the seam case from being the special case somebody forgets.
//
// The author must land ON the cut: `JOIN_TOLERANCE` is a nanometre, and two curve ends that miss it
// are NOT bridged. That is deliberate — a nearest-fit bridge is the "fallback" this repo forbids, and
// a miss is reported loudly (two conductors, four open ends) instead of being silently absorbed into
// a run that goes the long way round. A sketch whose ends are constrained onto the seam edges lands
// exactly; one that is eyeballed does not, and should not.
//
// `liftedNet` is the check that matters and it is deliberately not "count the bodies": a lift that
// FAILED to join at a seam produces two conductors whose facing terminals are AT THE SAME POINT. An
// open between two coincident points is a break nobody drew, and it is what a net-level check sees
// that a body count does not.

import type { Vec2, Vec3 } from "../kernel/geom";
import type { Id } from "../ids";
import type { UnwrapChart } from "./chart";
import { domainToParam, paramToDomain, rectContains } from "./chart";
import { distortionAt } from "./distortion";
import type { UnwrapDomain, UnwrapIdentification } from "./domain";
import { chartAtDomainPoint, chartsAtDomainPoint } from "./domain";
import { invertSurface, surfacePoint, v3 } from "./surface";

/** How close two lifted points must be to be the SAME point of the part, in millimetres. */
export const JOIN_TOLERANCE = 1e-6;

/** How many places a straight domain segment is examined at when following it across the atlas. */
const SEGMENT_SAMPLES = 64;

export interface LiftedPoint {
  chart: Id;
  /** The surface parameters — OCC's own, which is what makes this a b-rep-defined map. */
  uv: Vec2;
  position: Vec3;
}

/**
 * Lift ONE domain point onto the part.
 *
 * Refuses rather than clamping: a sketch point outside every chart is not "the nearest place on the
 * model", it is a point the designer put somewhere the atlas does not cover, and answering with a
 * nearest fit is how a trace ends up somewhere nobody drew it.
 */
export function liftPoint(domain: UnwrapDomain, p: Vec2, eps = 1e-9): LiftedPoint {
  const chart = chartAtDomainPoint(domain, p, eps);
  if (!chart)
    throw new Error(
      `the domain point (${p[0]}, ${p[1]}) is not covered by any chart of unwrap "${domain.id}". ` +
        `The atlas covers only the faces it was built from; a point outside it has no place on the ` +
        `part, and the nearest chart is not an answer to where it is`,
    );
  const [u, v] = domainToParam(chart, p);
  return { chart: chart.id, uv: [u, v], position: surfacePoint(chart.surface, u, v) };
}

/** Where a point of the part lands in the flat domain — the REVERSE map that replaces plane selection. */
export interface ProjectedPoint {
  chart: Id;
  uv: Vec2;
  xy: Vec2;
  /** How far the given point was from the surface it projected onto, in millimetres. */
  distance: number;
}

/**
 * Project a 3D point into the domain.
 *
 * Every chart is tried and the closest admissible one wins; a TIE — which is what a point on a curve
 * two charts share always produces, since both are exactly on it — is broken by chart id and never by
 * which chart was declared first, for the same reason {@link chartAtDomainPoint} does (L1: insertion
 * order may not reach evaluation). A point that is not on any chart's patch is refused, with the
 * closest distance named — "0.31 mm off" is a fixable report and `null` is not.
 */
export function projectPoint(domain: UnwrapDomain, p: Vec3, tolerance = 1e-6): ProjectedPoint {
  let best: ProjectedPoint | null = null;
  let nearestMiss = Number.POSITIVE_INFINITY;
  for (const chart of domain.charts) {
    const [u, v] = invertSurface(chart.surface, p);
    const distance = v3.dist(p, surfacePoint(chart.surface, u, v));
    if (!rectContains(chart.rect, u, v, 1e-9)) {
      nearestMiss = Math.min(nearestMiss, distance);
      continue;
    }
    if (distance > tolerance) {
      nearestMiss = Math.min(nearestMiss, distance);
      continue;
    }
    const candidate: ProjectedPoint = {
      chart: chart.id,
      uv: [u, v],
      xy: paramToDomain(chart, u, v),
      distance,
    };
    if (!best) {
      best = candidate;
      continue;
    }
    if (distance < best.distance - 1e-12) best = candidate;
    else if (distance <= best.distance + 1e-12 && candidate.chart < best.chart) best = candidate;
  }
  if (!best)
    throw new Error(
      `(${p[0]}, ${p[1]}, ${p[2]}) does not lie on any chart of unwrap "${domain.id}" — the closest ` +
        `chart surface is ${Number.isFinite(nearestMiss) ? `${nearestMiss.toExponential(3)} mm` : "unreachably far"} ` +
        `away, against a tolerance of ${tolerance.toExponential(3)} mm`,
    );
  return best;
}

/**
 * ONE VERTEX of a lifted conductor — where it is on the part, where it was drawn, and which face it
 * sits on, in ONE record.
 *
 * These were three parallel arrays until a verifier measured them going RAGGED at exactly the seam
 * this file is about: a join contributed a domain point and a chart but no position, so from the seam
 * onward `points[k]` belonged with `charts[k+1]` and a consumer zipping them would lay copper on the
 * wrong face. Nothing declared they were parallel and nothing checked. One record cannot desynchronise.
 */
export interface LiftedVertex {
  position: Vec3;
  /** The point in the flat domain the designer actually drew. */
  domainPoint: Vec2;
  chart: Id;
}

/**
 * One electrically continuous run of the lifted path.
 *
 * ── IT IS A VERTEX LIFT, AND THE SEGMENT BETWEEN TWO VERTICES IS A CHORD ─────────────────────────
 *
 * Each vertex is an AUTHORED (or routed) domain point mapped onto the part. What joins two of them
 * is not stated here at all, and reading it as the straight 3D line between them is reading a
 * SECANT: on a barrel of radius 12 mm, a half-wrap lifts to exactly two vertices at (12, 0, 15) and
 * (−12, 0, 15), whose midpoint is on the axis and whose 3D distance is 24 mm against a surface
 * length of 37.699 mm.
 *
 * That is not a defect; it is what this value is FOR. The lift answers three topological questions —
 * which charts a run passes through, whether it came apart, and where its open ends are — and none
 * of them need a resampled curve. The GEOMETRIC answer is {@link LengthMeasurement}, which
 * `measurePath` computes by sampling, and which is what `ConductorPlan.lengthMm` carries.
 *
 * It is written down because the distinction is invisible at the call site and a consumer that
 * mistook these vertices for the conductor's path on the part would build a chord through the
 * middle of the part and never know. W6's kernel rung is that consumer: a face bounded by a ring of
 * DOMAIN coordinates on a parametric surface takes the DOMAIN points, not these positions.
 * `copper-pour.test.ts` asserts the secant explicitly rather than asserting a radius the two
 * endpoints satisfy by construction — an assertion that was true of a conformal path and of a chord
 * alike, and therefore evidence of neither.
 */
export interface LiftedConductor {
  vertices: LiftedVertex[];
}

/** A place the path left one chart and continued on another, or jumped a seam. */
export interface DomainCrossing {
  /** Index of the curve the crossing happened on or, for a join, of the curve being joined TO. */
  curve: number;
  /**
   * Index into that curve's authored polyline of the point AFTER the crossing.
   *
   * One authored segment can cross several charts — a straight run from the top face to the web
   * passes over the fillet between them — so several crossings may share an index. They are emitted
   * in the order the segment meets them.
   */
  index: number;
  kind: "seam" | "stitch";
  position: Vec3;
  from: Id;
  to: Id;
}

export interface LiftedPath {
  conductors: LiftedConductor[];
  crossings: DomainCrossing[];
  /** The ends of every conductor. On a correct lift there are exactly two, and they are the authored ends. */
  openEnds: Vec3[];
}

/**
 * Whether the atlas's layout laid these two charts against each other — an identification the
 * spanning tree USED, so the two are adjacent both on the part and in the flat domain.
 */
function stitchedPair(domain: UnwrapDomain, a: Id, b: Id): boolean {
  return joins(domain.stitches, a, b);
}

/** Whether the atlas CUT the domain between these two charts: an identification the layout could not use. */
function seamedPair(domain: UnwrapDomain, a: Id, b: Id): boolean {
  return joins(domain.seams, a, b);
}

function joins(set: readonly UnwrapIdentification[], a: Id, b: Id): boolean {
  return set.some(
    (j) => (j.a.chart === a && j.b.chart === b) || (j.a.chart === b && j.b.chart === a),
  );
}

/**
 * WHAT KIND OF CROSSING THIS IS, asked of the ATLAS rather than assumed.
 *
 * This was `stitchedPair(...) ? "stitch" : "seam"`, and a ternary with no third answer is a nearest
 * fit wearing a type: "not a directly stitched pair" silently became "seam", so the motivating bevel
 * — an atlas with FOUR stitches and ZERO seams — reported a seam crossing on a part with no cut
 * anywhere. A report that cannot be wrong is not a report. Both answers are now looked up, and a pair
 * the atlas joins NEITHER way is a refusal naming what it could not classify.
 */
function classifyCrossing(domain: UnwrapDomain, from: Id, to: Id): "stitch" | "seam" {
  if (stitchedPair(domain, from, to)) return "stitch";
  if (seamedPair(domain, from, to)) return "seam";
  throw new Error(
    `the run passes from chart "${from}" to chart "${to}" of unwrap "${domain.id}", and no ` +
      `identification joins them — neither as a STITCH (adjacent in the flat domain and on the part) ` +
      `nor as a SEAM (a cut in 2D that is not a cut in 3D). The two charts abut in the flat view ` +
      `without sharing a curve on the model, so a conductor drawn across that line would be ` +
      `continuous on the drawing and broken on the part. Declare the identification, or move the ` +
      `charts apart so the gap is visible`,
  );
}

/**
 * The charts a straight domain segment passes through, in order, or `null` if any point of it is
 * outside the atlas.
 *
 * The segment is FOLLOWED rather than judged by its two ends: a run from the top face to the web
 * crosses the fillet between them, and asking only about the endpoints reports one crossing between
 * two charts that never touch. (`chartsAtDomainPoint` answers with every chart covering a point, so a
 * sample landing exactly on a shared edge does not invent a transition and then invent it back.)
 */
function chartsAlongSegment(
  domain: UnwrapDomain,
  a: Vec2,
  b: Vec2,
  steps = SEGMENT_SAMPLES,
): Id[] | null {
  const sequence: Id[] = [];
  let held: Id | null = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const here = chartsAtDomainPoint(domain, p, 1e-9);
    if (here.length === 0) return null;
    const ids = here.map((c) => c.id);
    if (held !== null && ids.includes(held)) continue; // still on the chart we were on
    // Prefer continuing from a chart the atlas actually joins to the one we are leaving.
    const from: Id | null = held;
    const next: Id =
      from === null
        ? ids[0]!
        : (ids.find((id) => stitchedPair(domain, from, id) || seamedPair(domain, from, id)) ??
          ids[0]!);
    sequence.push(next);
    held = next;
  }
  return sequence;
}

/**
 * Lift a run drawn in the domain onto the part.
 *
 * A RUN IS A LIST OF CURVES. Within a curve, consecutive points are joined by the segment between
 * them and that segment has length, whatever it crosses and wherever it ends up. Between curves, two
 * ends that land on the SAME POINT OF THE PART are the same point of the conductor — which is what a
 * seam crossing looks like in a flat domain, and what a stitch crossing looks like when the author
 * happened to break the curve there. One rule covers both; see this file's header for why the
 * one-polyline form could not decide it at all.
 */
export function liftPath(
  domain: UnwrapDomain,
  curves: readonly (readonly Vec2[])[],
  joinTolerance = JOIN_TOLERANCE,
): LiftedPath {
  const conductors: LiftedConductor[] = [];
  const crossings: DomainCrossing[] = [];
  /** The run being accumulated, or `null` when the next vertex starts a new one. */
  let open: LiftedVertex[] | null = null;

  for (let ci = 0; ci < curves.length; ci++) {
    const points = curves[ci]!;
    if (points.length === 0) continue;
    const lifted = points.map((p) => liftPoint(domain, p));

    // ── the JOIN: does this curve continue the previous one on the part? ────────────────────────
    const tail = open?.[open.length - 1];
    if (tail && v3.dist(tail.position, lifted[0]!.position) <= joinTolerance) {
      const moved = Math.hypot(
        points[0]![0] - tail.domainPoint[0],
        points[0]![1] - tail.domainPoint[1],
      );
      // Jumped in the flat view and stayed put on the part: the domain is CUT here and the part is
      // not. Landing on the same domain point instead is just the author repeating a vertex.
      if (moved > joinTolerance)
        crossings.push({
          curve: ci,
          index: 0,
          kind: classifyCrossing(domain, tail.chart, lifted[0]!.chart),
          position: lifted[0]!.position,
          from: tail.chart,
          to: lifted[0]!.chart,
        });
    } else {
      open = null; // a genuinely separate run: the previous conductor ends where it ended
    }
    if (!open) {
      open = [];
      conductors.push({ vertices: open });
    }
    open.push({ position: lifted[0]!.position, domainPoint: points[0]!, chart: lifted[0]!.chart });

    for (let i = 1; i < points.length; i++) {
      const next = lifted[i]!;
      const sequence = chartsAlongSegment(domain, points[i - 1]!, points[i]!);
      if (sequence === null) {
        // The straight run between these two points leaves the atlas: there is nothing under it, so
        // the two halves really are separate conductors. Named as such rather than silently bridged.
        open = [];
        conductors.push({ vertices: open });
        open.push({ position: next.position, domainPoint: points[i]!, chart: next.chart });
        continue;
      }
      // Every chart transition the segment actually makes, classified against the atlas's own
      // relations. A run that skips a chart is reported as the two crossings it really performs.
      for (let k = 1; k < sequence.length; k++) {
        const from = sequence[k - 1]!;
        const to = sequence[k]!;
        if (from === to) continue;
        crossings.push({
          curve: ci,
          index: i,
          kind: classifyCrossing(domain, from, to),
          position: next.position,
          from,
          to,
        });
      }
      open.push({ position: next.position, domainPoint: points[i]!, chart: next.chart });
    }
  }

  const openEnds: Vec3[] = [];
  for (const c of conductors) {
    if (c.vertices.length === 0) continue;
    openEnds.push(c.vertices[0]!.position);
    if (c.vertices.length > 1) openEnds.push(c.vertices[c.vertices.length - 1]!.position);
  }
  return { conductors, crossings, openEnds };
}

/** The NET a lifted path realises — the question a body count cannot answer. */
export interface LiftedNet {
  /** How many electrically separate runs the lift produced. A single drawn trace must yield 1. */
  conductors: number;
  /** The ends of those runs. */
  terminals: Vec3[];
  /**
   * Terminals of DIFFERENT conductors that sit at the SAME point of the part.
   *
   * Always a defect: the part has no break there, so the net has gained an open nobody drew. This is
   * the check that distinguishes "the lift split a trace at a seam" from "the designer drew two
   * traces", which counting bodies cannot do — and it is an INDEPENDENT derivation rather than a
   * second copy of the lift's join rule, which is why it can still catch a lift that stopped joining.
   */
  phantomOpens: { position: Vec3; conductors: [number, number] }[];
}

export function liftedNet(path: LiftedPath, tolerance = JOIN_TOLERANCE): LiftedNet {
  const ends: { position: Vec3; conductor: number }[] = [];
  path.conductors.forEach((c, index) => {
    if (c.vertices.length === 0) return;
    ends.push({ position: c.vertices[0]!.position, conductor: index });
    if (c.vertices.length > 1)
      ends.push({ position: c.vertices[c.vertices.length - 1]!.position, conductor: index });
  });
  const phantomOpens: { position: Vec3; conductors: [number, number] }[] = [];
  for (let i = 0; i < ends.length; i++)
    for (let j = i + 1; j < ends.length; j++) {
      const a = ends[i]!;
      const b = ends[j]!;
      if (a.conductor === b.conductor) continue;
      if (v3.dist(a.position, b.position) <= tolerance)
        phantomOpens.push({ position: a.position, conductors: [a.conductor, b.conductor] });
    }
  return {
    conductors: path.conductors.length,
    terminals: ends.map((e) => e.position),
    phantomOpens,
  };
}

/** What a ruler in the flat view says, and what it means on the part. */
export interface LengthMeasurement {
  /**
   * The flat ruler's reading. NOT a length on the part unless `isometric` — reporting it as one is
   * exactly the failure a theorem guarantees on a doubly-curved surface.
   */
  domainLength: number;
  /** The length ON THE PART. This is the answer to "how long is this trace". */
  surfaceLength: number;
  /** The distortion bracket over the run: domain-per-part length factors. `[1, 1]` on an isometry. */
  scaleRange: [number, number];
  isometric: boolean;
}

/**
 * Measure a run BOTH ways, and never let the flat reading stand alone.
 *
 * Every segment of every curve is drawn and is measured. There is no "this step is a seam jump so it
 * has no length" case any more, and there must not be: that test could not tell a jump across the cut
 * from a lap all the way round the part, and it answered 0 mm for a flex circuit wrapped once round
 * its barrel. The cut lies BETWEEN curves, where nothing is drawn and so nothing is measured.
 *
 * The part length is integrated through the lift rather than divided by an average scale, because an
 * average is the scalar this whole feature exists to refuse. `scaleRange` comes from the distortion
 * field along the run and is what a caller reports next to the number.
 */
export function measurePath(
  domain: UnwrapDomain,
  curves: readonly (readonly Vec2[])[],
  steps = 1024,
): LengthMeasurement {
  let domainLength = 0;
  let surfaceLength = 0;
  let scaleMin = Number.POSITIVE_INFINITY;
  let scaleMax = 0;
  const segments = curves.reduce((n, c) => n + Math.max(0, c.length - 1), 0);
  const perSegment = Math.max(1, Math.floor(steps / Math.max(1, segments)));
  for (const points of curves)
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      domainLength += Math.hypot(b[0] - a[0], b[1] - a[1]);
      let prev = liftPoint(domain, a).position;
      for (let k = 1; k <= perSegment; k++) {
        const t = k / perSegment;
        const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const lifted = liftPoint(domain, p);
        surfaceLength += v3.dist(prev, lifted.position);
        prev = lifted.position;
        const chart = chartOf(domain, lifted.chart);
        const d = distortionAt(chart, lifted.uv[0], lifted.uv[1]);
        scaleMin = Math.min(scaleMin, d.scaleMin);
        scaleMax = Math.max(scaleMax, d.scaleMax);
      }
    }
  if (!Number.isFinite(scaleMin)) {
    scaleMin = 1;
    scaleMax = 1;
  }
  return {
    domainLength,
    surfaceLength,
    scaleRange: [scaleMin, scaleMax],
    isometric: domain.isometric,
  };
}

function chartOf(domain: UnwrapDomain, id: Id): UnwrapChart {
  const c = domain.charts.find((x) => x.id === id);
  if (!c) throw new Error(`unwrap "${domain.id}" has no chart "${id}"`);
  return c;
}
