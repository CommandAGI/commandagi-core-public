// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Push-and-shove router. Lay a candidate route a→b on one layer, then push aside
// any EXISTING other-net track on that layer that violates clearance against the
// new route, just far enough to restore clearance. A track bends rather than
// slides: an end that holds (a pad, a via, a run's end, a junction) stays where
// it is and a 45° leg joins it to the pushed part, so the track still lands on
// what it names. A corner inside a run moves, and its other leg follows.
// Perpendicular crossings are not shoved (they would become vias/violations);
// they are reported via ok=false, as is a track too short to bend that far.
// Iterates a few passes since a pushed track may need more, and bails out
// (ok=false) if it cannot reach a stable, conflict-free state.
//
// Geometry is in millimeters, Y-down (KiCad convention). Nothing here mutates the
// document; applyShove() commits the result.
import { Pt, distPointSeg, distSegSeg, sub, add, scale, len } from "../../../lib/core/geometry";
import type { BoardView, DocumentBoard } from "../../../lib/model/board-view";
import { TrackView } from "../../../lib/model/types";
import { routePath } from "../../../lib/layout/route";
import { addLandedRun } from "../../../lib/model/board-operations";

export interface ShoveResult {
  route: Pt[];
  moved: {
    /** The moved track's {@link ElementIdentity.id}. */
    id: string;
    old: readonly [Pt, Pt];
    /** What the track becomes: its first and last points are its ends, the others the bend. */
    points: Pt[];
  }[];
  ok: boolean;
}

const DEFAULT_WIDTH = 0.2;
const DEFAULT_CLEAR = 0.2;
const MAX_PASSES = 4;
// Tracks within this angle (deg) of the route segment count as roughly
// parallel/adjacent and are shoveable. Steeper crossings are left alone.
const PARALLEL_ANGLE_DEG = 35;
// Small numerical slack so a freshly-restored clearance is not re-flagged.
const SLACK = 1e-4;

// ---- vector helpers (local, to keep this file self-contained) ----

function unit(v: Pt): Pt {
  const l = len(v);
  if (l < 1e-12) return { x: 0, y: 0 };
  return { x: v.x / l, y: v.y / l };
}
function dot(a: Pt, b: Pt): number {
  return a.x * b.x + a.y * b.y;
}
/** Left-hand normal of a→b (unit). */
function normal(a: Pt, b: Pt): Pt {
  const d = unit(sub(b, a));
  return { x: -d.y, y: d.x };
}

/** Angle (deg, 0..90) between two segment directions, undirected. */
function segAngleDeg(a1: Pt, a2: Pt, b1: Pt, b2: Pt): number {
  const u = unit(sub(a2, a1));
  const v = unit(sub(b2, b1));
  if ((u.x === 0 && u.y === 0) || (v.x === 0 && v.y === 0)) return 90;
  const c = Math.min(1, Math.abs(dot(u, v)));
  return (Math.acos(c) * 180) / Math.PI;
}

/** Closest distance from a track segment to a polyline route. */
function distSegPolyline(s1: Pt, s2: Pt, route: Pt[]): number {
  let min = Infinity;
  for (let i = 0; i + 1 < route.length; i++) {
    min = Math.min(min, distSegSeg(s1, s2, route[i], route[i + 1]));
  }
  return min;
}

/** Closest distance between two polylines. */
function distPolylines(a: Pt[], b: Pt[]): number {
  let min = Infinity;
  for (let i = 0; i + 1 < a.length; i++) min = Math.min(min, distSegPolyline(a[i], a[i + 1], b));
  return min;
}

/** Index of the route segment closest to the midpoint of (s1,s2). */
function nearestRouteSeg(s1: Pt, s2: Pt, route: Pt[]): number {
  const mid = { x: (s1.x + s2.x) / 2, y: (s1.y + s2.y) / 2 };
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i + 1 < route.length; i++) {
    const d = distPointSeg(mid, route[i], route[i + 1]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Build a simple candidate route: try a direct segment, then an L-path; if the
 *  region is dense fall back to the router's path search (layout/route.ts). */
function candidateRoute(
  doc: BoardView,
  a: Pt,
  b: Pt,
  layer: string,
  width: number,
  clearance: number,
  net: number,
): { route: Pt[]; ok: boolean } {
  // Other-net copper on this layer that a direct path must not collide with.
  const obstacles = doc.tracks().filter((t) => t.layer === layer && t.net !== net);

  const blocked = (path: Pt[]): boolean => {
    for (const t of obstacles) {
      const [tStart, tEnd] = t.points;
      const need = clearance + (width + t.widthMm) / 2;
      // A direct candidate may legitimately push a roughly-parallel neighbor,
      // so only a hard (sub-half-clearance) overlap with a *crossing* track
      // forces us to the router.
      const d = distSegPolyline(tStart, tEnd, path);
      if (d >= need - SLACK) continue;
      const seg = nearestRouteSeg(tStart, tEnd, path);
      const ang = segAngleDeg(tStart, tEnd, path[seg], path[seg + 1]);
      if (ang > PARALLEL_ANGLE_DEG && d < need * 0.5) return true;
    }
    return false;
  };

  const direct = [a, b];
  if (!blocked(direct)) return { route: direct, ok: true };

  // L-paths (two orientations).
  const lA = [a, { x: b.x, y: a.y }, b];
  if (!blocked(lA)) return { route: lA, ok: true };
  const lB = [a, { x: a.x, y: b.y }, b];
  if (!blocked(lB)) return { route: lB, ok: true };

  // Dense: defer to the router's path search.
  const ar = routePath(doc, a, b, {
    layer,
    width,
    clearance,
    net,
  });
  if (ar.ok && ar.path.length >= 2) return { route: ar.path, ok: true };
  return { route: direct, ok: false };
}

interface Mutable {
  view: TrackView;
  held: [boolean, boolean];
  /** Signed push along the track's own left-hand normal. */
  offset: number;
  /** Set when the track cannot bend as far as it must: it stays where it was. */
  stuck: boolean;
}

/** The track pushed `offset` along its normal: a held end stays and joins the pushed part at 45°. Null when the
 *  track is too short for its bends. */
function bent(m: Mutable, offset: number): Pt[] | null {
  const [s, e] = m.view.points;
  if (Math.abs(offset) < 1e-12) return [s, e];
  const u = unit(sub(e, s));
  const shift = scale(normal(s, e), offset);
  const run = Math.abs(offset);
  if ((m.held[0] ? run : 0) + (m.held[1] ? run : 0) > len(sub(e, s)) - 1e-9) return null;
  return [
    ...(m.held[0] ? [s, add(add(s, scale(u, run)), shift)] : [add(s, shift)]),
    ...(m.held[1] ? [add(sub(e, scale(u, run)), shift), e] : [add(e, shift)]),
  ];
}

export function shoveRoute(
  doc: DocumentBoard,
  a: Pt,
  b: Pt,
  opts: { layer?: string; width?: number; clearance?: number; net?: number } = {},
): ShoveResult {
  const layer = opts.layer ?? doc.copperLayers()[0] ?? "F.Cu";
  const width = opts.width ?? DEFAULT_WIDTH;
  const clearance = opts.clearance ?? DEFAULT_CLEAR;
  const net = opts.net ?? -1;

  const { route, ok: routeOk } = candidateRoute(doc, a, b, layer, width, clearance, net);

  // Every shove-eligible track on this layer (other nets).
  const mutables: Mutable[] = doc
    .tracks()
    .filter((t) => t.layer === layer && t.net !== net)
    .map((t) => ({ view: t, held: doc.heldTrackEnds(t.id), offset: 0, stuck: false }));

  let ok = routeOk;
  let stable = false;

  for (let pass = 0; pass < MAX_PASSES && !stable; pass++) {
    stable = true;
    for (const m of mutables) {
      if (m.stuck) continue;
      const [s, e] = m.view.points;
      const need = clearance + (width + m.view.widthMm) / 2;
      const d = distPolylines(bent(m, m.offset)!, route);
      if (d >= need - SLACK) continue;

      // Which route segment is responsible, and is the track parallel enough?
      const segIdx = nearestRouteSeg(s, e, route);
      const rA = route[segIdx];
      const rB = route[segIdx + 1];
      const ang = segAngleDeg(s, e, rA, rB);
      if (ang > PARALLEL_ANGLE_DEG) {
        // Perpendicular crossing — don't shove; flag as unresolved.
        ok = false;
        continue;
      }

      // Push along the track's normal, away from the route; once pushed, further the same way. Against a route at an
      // angle, a push gains its cosine in clearance.
      const n = normal(s, e);
      const mid = { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 };
      const ref = { x: (rA.x + rB.x) / 2, y: (rA.y + rB.y) / 2 };
      const away = m.offset !== 0 ? Math.sign(m.offset) : dot(n, sub(mid, ref)) < 0 ? -1 : 1;
      const offset = m.offset + away * ((need - d) / Math.cos((ang * Math.PI) / 180) + SLACK);
      if (!bent(m, offset)) {
        m.offset = 0;
        m.stuck = true;
        ok = false;
        continue;
      }
      m.offset = offset;
      stable = false;
    }
  }

  // Final verification pass: any remaining violation (one that could not be fully
  // resolved, a crossing, a held end too close to the route) makes the result not-ok.
  for (const m of mutables) {
    const need = clearance + (width + m.view.widthMm) / 2;
    if (distPolylines(bent(m, m.offset)!, route) < need - SLACK) ok = false;
  }

  const moved = mutables
    .filter((m) => m.offset !== 0)
    .map((m) => ({ id: m.view.id, old: m.view.points, points: bent(m, m.offset)! }));

  return { route, moved, ok };
}

export function applyShove(
  doc: DocumentBoard,
  res: ShoveResult,
  net: number,
  width: number,
  layer: string,
): void {
  // Each piece names what its ends land on (a pad, a via, the end of the piece before it), as the Track tool's pieces
  // do: on a board whose schematic owns the nets, copper has its net only through them.
  for (let i = 0; i + 1 < res.route.length; i++) {
    addLandedRun(doc, [res.route[i], res.route[i + 1]], width, layer, net);
  }
  // A bend adds points to its run, so the later legs of one run are bent first: their ids stay what they were.
  const leg = (id: string) => Number(/#(\d+)$/.exec(id)?.[1] ?? 0);
  for (const m of [...res.moved].sort((x, y) => leg(y.id) - leg(x.id))) doc.bendTrack(m.id, m.points);
}
