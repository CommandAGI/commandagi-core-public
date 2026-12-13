/**
 * PURE SKETCH SNAPPING — the candidates a sketch offers a cursor, and the two closed-form snaps.
 *
 * Work item S9 (`docs/platform/GEOMETRY_2D_OPS.md` § "The sketch"). Moved down from app-3d-design's
 * viewport (`snapUV`) and `snap-index.ts` (`closestOnSegment`), where they were written inline beside
 * the 3D-only parts. What stays in app-3d-design is everything that needs the model or the screen: the
 * projected snap index over b-rep vertices and edges, and the ranking of candidates in PIXELS (the
 * tolerance a user feels is a screen distance, and on a raked plane the two orders disagree).
 */

import type { Vec2 } from "../2d/geometry.js";
import type { Sketch, SketchId } from "./model.js";

/** The point on segment a→b closest to p — clamped to the segment, not the infinite line. */
export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return a;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return { x: a.x + dx * t, y: a.y + dy * t };
}

/** The nearest node of a square grid of pitch `size` through the origin. */
export function snapToGrid(p: Vec2, size: number): Vec2 {
  if (!(size > 0)) throw new Error(`snapToGrid needs a positive grid size, got ${String(size)}`);
  return { x: Math.round(p.x / size) * size, y: Math.round(p.y / size) * size };
}

export interface SketchSnapCandidate {
  at: Vec2;
  kind: "endpoint" | "midpoint";
}

export interface SketchSnapOptions {
  /** Every sketch point (endpoints, centres, free points). */
  points: boolean;
  /** The midpoint of every line. */
  midpoints: boolean;
  /**
   * A point id to leave out — the one being dragged, which is always under its own cursor. A midpoint
   * of a line that ends at it is left out too, since that midpoint follows the cursor as well.
   */
  exclude?: SketchId | null;
}

/** The sketch's own snap targets, in sketch coordinates. Ranking them is the caller's. */
export function sketchSnapCandidates(sketch: Sketch, options: SketchSnapOptions): SketchSnapCandidate[] {
  const out: SketchSnapCandidate[] = [];
  if (options.points) {
    for (const id of sketch.pointOrder) {
      if (id === options.exclude) continue;
      const p = sketch.points[id];
      if (p) out.push({ at: { x: p.x, y: p.y }, kind: "endpoint" });
    }
  }
  if (options.midpoints) {
    for (const sid of sketch.segmentOrder) {
      const s = sketch.segments[sid];
      if (s?.type !== "line" || s.a === options.exclude || s.b === options.exclude) continue;
      const a = sketch.points[s.a];
      const b = sketch.points[s.b];
      if (a && b) out.push({ at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, kind: "midpoint" });
    }
  }
  return out;
}
