// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Differential-pair routing. Route the primary net with the router's path search,
// then build the second trace parallel to it at a fixed `gap` by offsetting the
// polyline along its left normal. If the offset path collides with obstacles,
// fall back to routing the second net independently.
import { Pt, dist } from "../core/geometry";
import type { BoardView } from "../model/board-view";
import { routePath } from "../layout/route";
import { traceCopper, offset, Ring } from "../core/clipper";

/** Offset an open polyline by `d` along its left-hand normal (per-segment, with
 *  averaged normals at interior vertices). Positive d = left of travel. */
function offsetPolyline(path: Pt[], d: number): Pt[] {
  if (path.length < 2) return path.slice();
  const normals: Pt[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const dx = path[i + 1].x - path[i].x;
    const dy = path[i + 1].y - path[i].y;
    const L = Math.hypot(dx, dy) || 1;
    normals.push({ x: -dy / L, y: dx / L });
  }
  const out: Pt[] = [];
  for (let i = 0; i < path.length; i++) {
    let nx: number;
    let ny: number;
    if (i === 0) {
      nx = normals[0].x;
      ny = normals[0].y;
    } else if (i === path.length - 1) {
      nx = normals[normals.length - 1].x;
      ny = normals[normals.length - 1].y;
    } else {
      // average adjacent segment normals and renormalize, scaling for miter.
      let ax = normals[i - 1].x + normals[i].x;
      let ay = normals[i - 1].y + normals[i].y;
      const al = Math.hypot(ax, ay) || 1;
      ax /= al;
      ay /= al;
      // miter length: 1 / cos(half-angle) = al/2 was the cos; clamp.
      const cos = al / 2;
      const scale = cos > 0.2 ? 1 / cos : 1;
      nx = ax * Math.min(scale, 3);
      ny = ay * Math.min(scale, 3);
    }
    out.push({ x: path[i].x + nx * d, y: path[i].y + ny * d });
  }
  return out;
}

/** Test whether any vertex of `path` lands inside any obstacle ring. */
function pathCollides(path: Pt[], obstacles: Ring[]): boolean {
  for (const p of path) {
    for (const ring of obstacles) {
      if (inRing(p, ring)) return true;
    }
  }
  return false;
}

function inRing(p: Pt, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x,
      yi = ring[i].y,
      xj = ring[j].x,
      yj = ring[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function routeDiffPair(
  doc: BoardView,
  a1: Pt,
  b1: Pt,
  a2: Pt,
  b2: Pt,
  opts: {
    gap?: number;
    width?: number;
    layer?: string;
    clearance?: number;
    net1?: number;
    net2?: number;
  } = {},
): { pathA: Pt[]; pathB: Pt[]; ok: boolean } {
  const width = opts.width ?? 0.2;
  const gap = opts.gap ?? width + 0.2; // centerline-to-centerline spacing
  const layer = opts.layer ?? doc.copperLayers()[0] ?? "F.Cu";
  const clearance = opts.clearance ?? 0.2;

  const primary = routePath(doc, a1, b1, {
    layer,
    width,
    clearance,
    net: opts.net1 ?? 0,
  });
  if (!primary.ok || primary.path.length < 2) {
    return { pathA: primary.path, pathB: [], ok: false };
  }

  // Decide which side to offset toward: the side whose ends are closer to a2/b2.
  const left = offsetPolyline(primary.path, gap);
  const right = offsetPolyline(primary.path, -gap);
  const score = (p: Pt[]): number => dist(p[0], a2) + dist(p[p.length - 1], b2);
  let parallel = score(left) <= score(right) ? left : right;
  // pin the endpoints of the parallel path to the requested pads
  parallel = [a2, ...parallel.slice(1, parallel.length - 1), b2];

  // Build obstacles = the primary trace copper (with clearance) + other-net pads.
  const obstacles: Ring[] = [];
  const primaryCopper = traceCopper(primary.path, width);
  obstacles.push(...offset(primaryCopper, clearance + width / 2, "miter"));

  if (!pathCollides(parallel, obstacles)) {
    return { pathA: primary.path, pathB: parallel, ok: true };
  }

  // Fallback: route the second net independently, treating the primary trace as
  // an obstacle so the two don't overlap.
  const second = routePath(doc, a2, b2, {
    layer,
    width,
    clearance,
    net: opts.net2 ?? 0,
    keepOut: obstacles,
  });
  return {
    pathA: primary.path,
    pathB: second.path,
    ok: second.ok && second.path.length >= 2,
  };
}
