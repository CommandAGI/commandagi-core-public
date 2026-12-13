/**
 * THE 2D→3D RUNG'S OWN STEP: one flat region, cut into the PATCHES the part's surfaces can carry.
 *
 * ```
 *  0D points -> [route] -> 1D centreline -> [offset] -> 2D region   <- @commandagi/2d-core/geometry
 *                                                          |
 *                                                     [THIS FILE]   region (domain mm) -> patches (surface u,v)
 *                                                          v
 *                                            [makeSurfacePatch + thicken]   <- conductor-build.ts
 * ```
 *
 * ── WHY THIS IS NOT A "MULTI-SURFACE CASE" ──────────────────────────────────────────────────────
 *
 * W6's brief is explicit: *"a path spanning several surfaces sweeps into ONE body. This IS moulded
 * interconnect and it is not a new case. If W6 needs a special branch for the non-planar case, W5 or
 * W3b was built wrong."* It does not, and the reason is that a DATUM PLANE IS A SURFACE — a
 * `PlanarSurface`, one of {@link UnwrapSurface}'s five kinds. So a flat conductor is an atlas of ONE
 * chart and a moulded one an atlas of several, and the function below walks charts either way. There
 * is no `mount.kind` test in this file, in `conductor-build.ts`, or in the kernel adapter: the number
 * of charts is DATA, and one is not a special value of it.
 *
 * What genuinely differs is the KERNEL CALL, and it differs by being GENERAL rather than by
 * branching: `extrude(face, n, d)` sweeps along ONE constant normal and a patch on a curved surface
 * has no such thing, so the flat case moved up to `makeSurfacePatch` + `thicken` — the same two calls
 * a conductor on a barrel makes. W5 reported clause 4 NOT MET rather than adding an arm to
 * `buildTraceSolid`, and this is the rung it deferred.
 *
 * ── THE THREE PRECONDITIONS, EACH PROVED RATHER THAN ASSUMED (L4) ───────────────────────────────
 *
 * 1. **The chart's flat map is AFFINE.** A face is built from a ring given in the surface's OWN
 *    parameters, with straight edges in that space — which is what makes a boundary crossing a
 *    cylinder an exact helical arc rather than a chord. A straight line the designer drew in the flat
 *    domain is a straight line in those parameters exactly when the chart's map is affine. It is
 *    MEASURED over the chart's rectangle, never looked up from the surface's kind, for the same
 *    reason `surface.ts` computes curvature instead of tabulating it: a cone's developed sector and a
 *    fitted conformal map are both non-affine and would silently bend the copper's edges.
 * 2. **The region meets each chart in ONE piece.** Sutherland-Hodgman clips a polygon against a
 *    convex window exactly, and answers a polygon with degenerate bridges when the intersection is
 *    disconnected. Rather than hand that to a kernel, the number of arcs of the ring's boundary
 *    inside the rectangle is counted first and more than one is refused by name.
 * 3. **A hole lies wholly within one chart.** A hole straddling a chart boundary is a legal shape and
 *    is not built here; it is refused naming the hole and the charts, because half a hole in one
 *    patch and half in another fuse into a body with no hole at all.
 */

import type { Vec2 } from "./kernel/geom";
import type { Id } from "./ids";
import type { Region } from "@commandagi/2d-core/geometry/values";
import {
  chartMapIsAffine,
  paramToDomain,
  rectContains,
  tryDomainToParam,
  type UnwrapChart,
} from "./unwrap/chart";
import type { ParamRect, UnwrapSurface } from "./unwrap/surface";
import type { MaterialSide } from "./unwrap/orientation";

/** One chart of a conductor's atlas, with the side of it the copper is on. */
export interface ConductorChart {
  chart: UnwrapChart;
  side: MaterialSide;
}

/**
 * ONE PIECE of a conductor's copper: a closed boundary in ONE surface's own parameters, plus the
 * holes wholly inside it, plus which of the surface's two normals the metal grows along.
 *
 * The boundary is in SURFACE PARAMETERS and not in millimetres because that is the space a face is
 * built in — an edge of constant `v` on a cylinder is an exact circular arc there and a chord in any
 * flattened one.
 */
export interface ConductorPatch {
  chart: Id;
  surface: UnwrapSurface;
  side: MaterialSide;
  outer: Vec2[];
  holes: Vec2[][];
}

/** How far outside a chart's rectangle a point may sit and still count as on it, in parameters. */
const RECT_EPS = 1e-9;

/** The portion of the segment `a → b` that lies inside `rect`, as a `[t0, t1]` interval, or `null`. */
function insideInterval(a: Vec2, b: Vec2, rect: ParamRect): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (!clip(-dx, a[0] - (rect.uMin - RECT_EPS))) return null;
  if (!clip(dx, rect.uMax + RECT_EPS - a[0])) return null;
  if (!clip(-dy, a[1] - (rect.vMin - RECT_EPS))) return null;
  if (!clip(dy, rect.vMax + RECT_EPS - a[1])) return null;
  return t1 >= t0 ? [t0, t1] : null;
}

/** Whether a point is inside a closed polygon, by the even-odd rule. */
function pointInRing(ring: readonly Vec2[], p: Vec2): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
      inside = !inside;
  }
  return inside;
}

/** A maximal run of the ring's boundary that lies inside the rectangle. Its ends are ON the rectangle. */
interface InsideRun {
  start: Vec2;
  end: Vec2;
}

/** The point a fraction `t` along `a → b`. */
function at(a: Vec2, b: Vec2, t: number): Vec2 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * The maximal runs of the closed ring's boundary that lie inside `rect`, walked in ring order.
 *
 * `allInside` is the ring that never leaves — the FLAT case, and the one a datum plane's generous
 * chart always produces.
 */
function insideRuns(ring: readonly Vec2[], rect: ParamRect): { runs: InsideRun[]; allInside: boolean } {
  const n = ring.length;
  const ivs = ring.map((_, i) => insideInterval(ring[i]!, ring[(i + 1) % n]!, rect));
  if (ivs.every((iv) => iv !== null && iv[0] <= RECT_EPS && iv[1] >= 1 - RECT_EPS))
    return { runs: [], allInside: true };
  const runs: InsideRun[] = [];
  let open: InsideRun | null = null;
  // Two laps, so a run that straddles the ring's own start point is closed exactly once.
  for (let k = 0; k < 2 * n; k++) {
    const i = k % n;
    const iv = ivs[i] ?? null;
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    const before = ivs[(i - 1 + n) % n] ?? null;
    const continues = before !== null && before[1] >= 1 - RECT_EPS && iv !== null && iv[0] <= RECT_EPS;
    if (iv === null) {
      if (open && k >= n) return { runs, allInside: false };
      open = null;
      continue;
    }
    if (!continues) {
      if (open && k >= n) return { runs, allInside: false };
      open = { start: at(a, b, iv[0]), end: at(a, b, iv[1]) };
      if (k >= n) return { runs, allInside: false };
      runs.push(open);
    } else if (open) {
      open.end = at(a, b, iv[1]);
    }
  }
  return { runs, allInside: false };
}

/** Where a point on the rectangle's boundary sits along its perimeter, measured anticlockwise from `(uMin, vMin)`. */
function perimeterAt(p: Vec2, rect: ParamRect): number {
  const w = rect.uMax - rect.uMin;
  const h = rect.vMax - rect.vMin;
  const dLeft = Math.abs(p[0] - rect.uMin);
  const dRight = Math.abs(p[0] - rect.uMax);
  const dBottom = Math.abs(p[1] - rect.vMin);
  const dTop = Math.abs(p[1] - rect.vMax);
  const nearest = Math.min(dLeft, dRight, dBottom, dTop);
  if (nearest === dBottom) return p[0] - rect.uMin;
  if (nearest === dRight) return w + (p[1] - rect.vMin);
  if (nearest === dTop) return w + h + (rect.uMax - p[0]);
  return 2 * w + h + (rect.vMax - p[1]);
}

/** The point a distance `s` along the rectangle's perimeter. */
function perimeterPoint(s: number, rect: ParamRect): Vec2 {
  const w = rect.uMax - rect.uMin;
  const h = rect.vMax - rect.vMin;
  const t = ((s % (2 * (w + h))) + 2 * (w + h)) % (2 * (w + h));
  if (t <= w) return [rect.uMin + t, rect.vMin];
  if (t <= w + h) return [rect.uMax, rect.vMin + (t - w)];
  if (t <= 2 * w + h) return [rect.uMax - (t - w - h), rect.vMax];
  return [rect.uMin, rect.vMax - (t - 2 * w - h)];
}

/**
 * HOW MANY SEPARATE PIECES the ring encloses inside the rectangle — counted, never guessed.
 *
 * The first version of this counted the ARCS of the ring's boundary inside the rectangle and refused
 * anything above one. That is wrong, and the motivating case proves it: a trace crossing a bevel's
 * fillet enters and leaves it TWICE — once on each side of the run — while the copper on that fillet
 * is plainly ONE strip. Two arcs, one piece.
 *
 * The piece count is a graph question, so it is answered as one. Every component of the intersection
 * is a disc whose boundary alternates arcs of the RING inside the rectangle with arcs of the
 * RECTANGLE inside the ring; both kinds join the same crossing points; so the number of pieces is the
 * number of connected classes of those crossings under both kinds of arc. Union-find over a handful
 * of points, with no walk to get the orientation of wrong.
 */
function piecesInRect(ring: readonly Vec2[], rect: ParamRect): number {
  const { runs, allInside } = insideRuns(ring, rect);
  if (allInside) return 1;
  if (runs.length === 0) return 0;
  const parent = runs.flatMap((_, i) => [2 * i, 2 * i + 1]);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let i = 0; i < runs.length; i++) union(2 * i, 2 * i + 1);
  // ...and the arcs of the RECTANGLE that run through the ring's interior join the crossings too.
  const marks = runs.flatMap((r, i) => [
    { s: perimeterAt(r.start, rect), id: 2 * i },
    { s: perimeterAt(r.end, rect), id: 2 * i + 1 },
  ]);
  marks.sort((a, b) => a.s - b.s);
  const perimeter = 2 * (rect.uMax - rect.uMin + rect.vMax - rect.vMin);
  for (let i = 0; i < marks.length; i++) {
    const here = marks[i]!;
    const next = marks[(i + 1) % marks.length]!;
    const span = i + 1 === marks.length ? next.s + perimeter - here.s : next.s - here.s;
    if (span <= RECT_EPS) {
      union(here.id, next.id);
      continue;
    }
    if (pointInRing(ring, perimeterPoint(here.s + span / 2, rect))) union(here.id, next.id);
  }
  return new Set(parent.map((_, i) => find(i))).size;
}

/** Sutherland-Hodgman: clip a closed polygon against one half-plane of an axis-aligned rectangle. */
function clipHalfPlane(ring: readonly Vec2[], inside: (p: Vec2) => boolean, cross: (a: Vec2, b: Vec2) => Vec2): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const ain = inside(a);
    const bin = inside(b);
    if (ain) out.push(a);
    if (ain !== bin) out.push(cross(a, b));
  }
  return out;
}

/** Clip a closed polygon to `rect`, exactly. The rectangle is convex, so this is not an approximation. */
function clipRingToRect(ring: readonly Vec2[], rect: ParamRect): Vec2[] {
  const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const edges: [(p: Vec2) => boolean, (a: Vec2, b: Vec2) => Vec2][] = [
    [
      (p) => p[0] >= rect.uMin - RECT_EPS,
      (a, b) => lerp(a, b, (rect.uMin - a[0]) / (b[0] - a[0])),
    ],
    [
      (p) => p[0] <= rect.uMax + RECT_EPS,
      (a, b) => lerp(a, b, (rect.uMax - a[0]) / (b[0] - a[0])),
    ],
    [
      (p) => p[1] >= rect.vMin - RECT_EPS,
      (a, b) => lerp(a, b, (rect.vMin - a[1]) / (b[1] - a[1])),
    ],
    [
      (p) => p[1] <= rect.vMax + RECT_EPS,
      (a, b) => lerp(a, b, (rect.vMax - a[1]) / (b[1] - a[1])),
    ],
  ];
  let out = [...ring];
  for (const [inside, cross] of edges) {
    if (out.length === 0) return [];
    out = clipHalfPlane(out, inside, cross);
  }
  return dedupe(out);
}

/** Drop consecutive duplicates (including the wrap-around pair) — a kernel wire cannot use them. */
function dedupe(ring: readonly Vec2[], eps = 1e-12): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) <= eps) continue;
    out.push(p);
  }
  while (out.length > 1) {
    const first = out[0]!;
    const last = out[out.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) > eps) break;
    out.pop();
  }
  return out;
}

/** Twice the signed area of a closed polygon. */
function doubleArea(ring: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a;
}

/**
 * A ring in the flat domain, in one chart's surface parameters.
 *
 * Exported so the "could not be inverted" refusal — this module's own no-fallback guard — can be
 * proved directly, the same way {@link chartMapIsAffine} is: through a chart whose map genuinely
 * fails to invert somewhere, independent of whether {@link conductorPatches}'s affine gate would let
 * that chart reach this call in the full pipeline. `tryDomainToParam` returning `null` and this
 * function refusing rather than guessing are one contract; testing them apart from the pipeline that
 * happens to route through it is what keeps the guard provable rather than merely plausible.
 */
export function ringToParam(chart: UnwrapChart, ring: readonly [number, number][], what: string): Vec2[] {
  return ring.map((p) => {
    const uv = tryDomainToParam(chart, [p[0], p[1]]);
    if (!uv)
      throw new Error(
        `${what}: chart "${chart.id}"'s map could not be inverted at domain point ` +
          `(${p[0]}, ${p[1]}), so where that corner of the copper sits in the surface's own ` +
          `parameters is unknown. A nearest fit is not an answer to where a point is`,
      );
    return uv;
  });
}

/**
 * CUT ONE FLAT REGION INTO THE PATCHES THE PART CAN CARRY — the whole of "multi-surface".
 *
 * `rings.outer` and `rings.holes` are in the sketch domain's millimetres, exactly as `regionRings`
 * returns them. Every chart of the atlas is asked what it holds; the ones that hold nothing
 * contribute no patch, and a conductor drawn entirely on one chart therefore produces exactly one —
 * which is the FLAT case, reached without a test for it.
 *
 * Charts are visited in ID ORDER. L1: presentation order may not reach evaluation, and an array
 * position is presentation order wearing a different name.
 */
export function conductorPatches(
  atlas: readonly ConductorChart[],
  rings: { outer: [number, number][]; holes: [number, number][][] },
  what: string,
): ConductorPatch[] {
  if (atlas.length === 0)
    throw new Error(`${what}: no chart to lay copper on — an atlas with no charts covers nothing`);
  const ordered = [...atlas].sort((a, b) => (a.chart.id < b.chart.id ? -1 : a.chart.id > b.chart.id ? 1 : 0));

  const patches: ConductorPatch[] = [];
  const holeHome = new Map<number, Id>();

  for (const { chart, side } of ordered) {
    if (!chartMapIsAffine(chart))
      throw new Error(
        `${what}: chart "${chart.id}" (${chart.surface.kind}) flattens by a map that is NOT AFFINE ` +
          `over its own parameter rectangle, so a straight edge drawn in the flat domain is a CURVE ` +
          `in the surface's parameters and the boundary a kernel would build from it is not the ` +
          `boundary that was drawn. A cone's developed sector and every fitted conformal map are of ` +
          `this shape; both need a boundary rung that carries curves in parameter space, which this ` +
          `one does not have`,
      );

    const outerUv = ringToParam(chart, rings.outer, what);
    const pieces = piecesInRect(outerUv, chart.rect);
    if (pieces > 1)
      throw new Error(
        `${what}: its copper lies on chart "${chart.id}" in ${pieces} separate pieces. This rung ` +
          `builds ONE patch per chart, so the pieces would be joined by a bridge of zero width that ` +
          `is neither drawn nor manufacturable — Sutherland-Hodgman answers a polygon with exactly ` +
          `such a bridge and never says so. Split the run, or move it clear of the chart`,
      );

    let ring: Vec2[];
    if (pieces === 0) {
      // The outline never touches this chart. Either the chart is untouched, or the chart is wholly
      // INSIDE the copper — a pour covering a whole face — and then the patch is the chart itself.
      const corner: Vec2 = [chart.rect.uMin, chart.rect.vMin];
      const domainCorner = paramToDomain(chart, corner[0], corner[1]);
      if (!pointInRing(rings.outer.map((p) => [p[0], p[1]] as Vec2), domainCorner)) continue;
      ring = [
        [chart.rect.uMin, chart.rect.vMin],
        [chart.rect.uMax, chart.rect.vMin],
        [chart.rect.uMax, chart.rect.vMax],
        [chart.rect.uMin, chart.rect.vMax],
      ];
    } else {
      ring = clipRingToRect(outerUv, chart.rect);
      if (ring.length < 3 || Math.abs(doubleArea(ring)) <= 0) continue;
    }

    const holes: Vec2[][] = [];
    rings.holes.forEach((hole, index) => {
      const holeUv = ringToParam(chart, hole, what);
      const allInside = holeUv.every((p) => rectContains(chart.rect, p[0], p[1], RECT_EPS));
      const anyInside = holeUv.some((p) => rectContains(chart.rect, p[0], p[1], RECT_EPS));
      if (!anyInside) return;
      if (!allInside)
        throw new Error(
          `${what}: a hole in its copper straddles the edge of chart "${chart.id}". A hole is cut ` +
            `into the patch it lies in, so half of it in one patch and half in another fuse into a ` +
            `body with no hole at all. Keep the opening within one face`,
        );
      const already = holeHome.get(index);
      if (already !== undefined && already !== chart.id)
        throw new Error(
          `${what}: a hole in its copper lies inside BOTH chart "${already}" and chart ` +
            `"${chart.id}", so which patch it is cut from is undetermined`,
        );
      holeHome.set(index, chart.id);
      holes.push(holeUv);
    });

    patches.push({ chart: chart.id, surface: chart.surface, side, outer: ring, holes });
  }

  if (patches.length === 0)
    throw new Error(
      `${what}: its outline lies on no chart of the atlas. There is nothing under the copper, so no ` +
        `body can be built — and the nearest chart is not an answer to where it is`,
    );
  return patches;
}
