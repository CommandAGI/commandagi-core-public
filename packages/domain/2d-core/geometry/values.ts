/**
 * THE DIMENSIONAL LADDER, AS VALUES.
 *
 * ```
 * 0D points → [route: 45°/90°/any, emits MORE curves than points] → 1D CENTRELINE
 *           → [offset: apply width — an EXTRUSION WITHIN THE PLANE] → 2D region
 *           → [extrude: through a layer's thickness]               → 3D body   (NOT here)
 * ```
 *
 * The rungs are separate VALUES rather than one fused sweep, and that separation is the point: the
 * 1D centreline is a first-class value, so length-matching, pairing and any downstream extraction read
 * it instead of re-deriving it from an outline. Fused, every consumer re-derives it, and re-deriving
 * it is how two answers to one question start.
 *
 * `packages/domain/2d-core` knows nothing about what the ladder is used FOR. A duct run, a cable route, a
 * seam and a toolpath are the same three rungs; that PCB traces asked first is an accident of order.
 * `scripts/check-graphics-boundary.mjs` is the guard that keeps it that way.
 */

import type { Vec2 } from "../2d/geometry.js";

/** Which rung of the ladder a value sits on. `scalar` is the measurement rung (Family 7). */
export type Dim = "0D" | "1D" | "2D" | "scalar";

export interface LineSegment {
  kind: "line";
  from: Vec2;
  to: Vec2;
}

/**
 * A circular arc, carried EXACTLY rather than as a flattened polyline.
 *
 * `cornerTreatment` produces arcs and `length` has to be exact over them — a chain flattened at
 * authoring time cannot answer "how long is this" to better than its tolerance, and length matching is
 * the one consumer that notices. `ccw` is in the ordinary atan2 sense (increasing angle about
 * `center`), independent of which way the containing coordinate system points its Y axis.
 */
export interface ArcSegment {
  kind: "arc";
  from: Vec2;
  to: Vec2;
  center: Vec2;
  radius: number;
  ccw: boolean;
}

export type ChainSegment = LineSegment | ArcSegment;

/** 1D — the CENTRELINE. A contiguous chain of lines and arcs. */
export interface Chain {
  segments: readonly ChainSegment[];
  closed: boolean;
}

/** One boundary loop of a region. Outer and hole loops are distinguished by winding, not by field. */
export type Ring = readonly Vec2[];

/** 2D — a planar area. */
export interface Region {
  rings: readonly Ring[];
}

/** Every value that travels between geometry operators, tagged with its rung. */
export type GeometryValue =
  | { dim: "0D"; points: readonly Vec2[] }
  | { dim: "1D"; chain: Chain }
  | { dim: "2D"; region: Region }
  | { dim: "scalar"; value: number };

export const points = (p: readonly Vec2[]): GeometryValue => ({ dim: "0D", points: p });
export const chainValue = (c: Chain): GeometryValue => ({ dim: "1D", chain: c });
export const regionValue = (r: Region): GeometryValue => ({ dim: "2D", region: r });
export const scalarValue = (v: number): GeometryValue => ({ dim: "scalar", value: v });

/* ── chain queries ─────────────────────────────────────────────────────────────────────────────── */

/** The chain's vertices in order: the first segment's start, then every segment's end. */
export function chainVertices(chain: Chain): Vec2[] {
  const first = chain.segments[0];
  if (!first) return [];
  const out: Vec2[] = [first.from];
  for (const s of chain.segments) out.push(s.to);
  return out;
}

/** The signed sweep of an arc, in radians, always in (0, 2π]. */
export function arcSweep(a: ArcSegment): number {
  const a0 = Math.atan2(a.from.y - a.center.y, a.from.x - a.center.x);
  const a1 = Math.atan2(a.to.y - a.center.y, a.to.x - a.center.x);
  const norm = (t: number): number => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const sweep = a.ccw ? norm(a1 - a0) : norm(a0 - a1);
  return sweep === 0 ? 2 * Math.PI : sweep;
}

/** Exact segment length — `r · θ` for an arc, not a chord sum. */
export function segmentLength(s: ChainSegment): number {
  return s.kind === "line"
    ? Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y)
    : s.radius * arcSweep(s);
}

/**
 * FAMILY 7 — `length` of a chain, and the reason the 1D centreline is its own value.
 *
 * Exact over arcs. A consumer that flattened first would report a chord-sum, which is short by
 * `θ³/24` per arc — 0.1% on a 90° fillet flattened to eight chords, and length matching is specified
 * in fractions of a percent.
 */
export function chainLength(chain: Chain): number {
  let total = 0;
  for (const s of chain.segments) total += segmentLength(s);
  return total;
}

/** A chain as a polyline, arcs flattened to within `tolerance` of the true arc. */
export function flattenChain(chain: Chain, tolerance = 0.01): Vec2[] {
  const out: Vec2[] = [];
  const push = (p: Vec2): void => {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-12 && Math.abs(last.y - p.y) < 1e-12) return;
    out.push(p);
  };
  for (const s of chain.segments) {
    push(s.from);
    if (s.kind === "arc") {
      const sweep = arcSweep(s);
      // Sagitta of one step is r(1 - cos(step/2)); solve it for the step that meets `tolerance`.
      const ratio = Math.min(1, Math.max(0, 1 - tolerance / Math.max(s.radius, 1e-12)));
      const step = 2 * Math.acos(ratio);
      const steps = Math.max(2, Math.ceil(sweep / Math.max(step, 1e-6)));
      const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
      const dir = s.ccw ? 1 : -1;
      for (let i = 1; i < steps; i++) {
        const a = a0 + (dir * (sweep * i)) / steps;
        push({ x: s.center.x + s.radius * Math.cos(a), y: s.center.y + s.radius * Math.sin(a) });
      }
    }
    push(s.to);
  }
  return out;
}

/** Do the two open segments `[a0,a1]` and `[b0,b1]` cross at an interior point of both? */
export function segmentsProperlyIntersect(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): boolean {
  const cross = (p: Vec2, q: Vec2, r: Vec2): number =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(a0, a1, b0);
  const d2 = cross(a0, a1, b1);
  const d3 = cross(b0, b1, a0);
  const d4 = cross(b0, b1, a1);
  const eps = 1e-12;
  // Strict on both sides: a shared endpoint is contact, not a crossing, and adjacent chain segments
  // always share one.
  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

/**
 * Is the chain SIMPLE — does it cross itself anywhere?
 *
 * This is a PRECONDITION, not a nicety. The portable constant-width `offset` resolves a stroke's own
 * tight-join self-intersections with the nonzero fill rule, which is exact; it cannot resolve a
 * CENTRELINE that crosses itself, because the outline then has a genuine loop that only a polygon
 * boolean removes. So a self-intersecting chain is exactly the input that must fall through to the
 * class-C implementation, and `select()` needs a decidable answer rather than a hope.
 */
export function chainIsSimple(chain: Chain, tolerance = 0.01): boolean {
  const flat = flattenChain(chain, tolerance);
  for (let i = 0; i + 1 < flat.length; i++) {
    for (let j = i + 2; j + 1 < flat.length; j++) {
      if (i === 0 && j + 2 === flat.length && chain.closed) continue; // first and last touch by design
      if (segmentsProperlyIntersect(flat[i]!, flat[i + 1]!, flat[j]!, flat[j + 1]!)) return false;
    }
  }
  return true;
}

/** A chain of straight segments through `pts`. The unconstrained 1D value. */
export function polylineChain(pts: readonly Vec2[], closed = false): Chain {
  const segments: ChainSegment[] = [];
  for (let i = 0; i + 1 < pts.length; i++)
    segments.push({ kind: "line", from: pts[i]!, to: pts[i + 1]! });
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (closed && first && last && pts.length > 2)
    segments.push({ kind: "line", from: last, to: first });
  return { segments, closed };
}

/** A point and directed unit tangent at a fraction of the whole chain's analytic arclength.
 * Empty/zero-length, disconnected, malformed and out-of-range requests have no sample. At an exact
 * corner the outgoing segment supplies the tangent, except the final endpoint uses its incoming one.
 */
export function sampleChainAtFraction(
  chain: Chain,
  fraction: number,
): { point: Vec2; tangent: Vec2 } | null {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1 || !chain.segments.length)
    return null;
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < chain.segments.length; i++) {
    const s = chain.segments[i]!;
    if (![s.from.x, s.from.y, s.to.x, s.to.y].every(Number.isFinite)) return null;
    const previous = chain.segments[i - 1];
    if (previous && (previous.to.x !== s.from.x || previous.to.y !== s.from.y)) return null;
    if (s.kind === "arc") {
      if (![s.radius, s.center.x, s.center.y].every(Number.isFinite) || s.radius <= 0) return null;
      const tolerance = Math.max(1, s.radius) * 1e-9;
      if (
        Math.abs(Math.hypot(s.from.x - s.center.x, s.from.y - s.center.y) - s.radius) > tolerance ||
        Math.abs(Math.hypot(s.to.x - s.center.x, s.to.y - s.center.y) - s.radius) > tolerance
      )
        return null;
    }
    const length = segmentLength(s);
    if (!Number.isFinite(length) || length < 0) return null;
    lengths.push(length);
    total += length;
  }
  if (!(total > 0) || !Number.isFinite(total)) return null;
  let remaining = total * fraction;
  const lastNonzero = lengths.reduce((last, length, i) => (length > 0 ? i : last), -1);
  for (let i = 0; i < chain.segments.length; i++) {
    const s = chain.segments[i]!,
      length = lengths[i]!;
    if (!length) continue;
    if (remaining >= length && i < lastNonzero) {
      remaining -= length;
      continue;
    }
    const t = Math.min(1, remaining / length);
    if (s.kind === "line")
      return {
        point: { x: s.from.x + t * (s.to.x - s.from.x), y: s.from.y + t * (s.to.y - s.from.y) },
        tangent: { x: (s.to.x - s.from.x) / length, y: (s.to.y - s.from.y) / length },
      };
    const sign = s.ccw ? 1 : -1;
    const angle = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x) + sign * arcSweep(s) * t;
    return {
      point: {
        x: s.center.x + s.radius * Math.cos(angle),
        y: s.center.y + s.radius * Math.sin(angle),
      },
      tangent: { x: -sign * Math.sin(angle), y: sign * Math.cos(angle) },
    };
  }
  return null;
}
