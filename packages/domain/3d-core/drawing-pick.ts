/**
 * A POINT OF A DRAWN SHEET, BACK ON THE MODEL: what a click on a sheet names. A view maps a model point to the sheet
 * by its basis, its centre and its scale (`SheetView`); this goes the other way, to the body's edge or corner whose
 * projection passes nearest the click. So a dimension is placed on the drawing, on the lines a person sees, and is
 * stored as the model's edge (a topology reference): it follows the model when the model changes.
 *
 * Pure: the sheet and the rebuild's observation in, a body's edge or vertex index out (what the editor's `edgeRef`
 * takes).
 */
import type { SheetScene, SheetView } from "./drawing-render";
import type { BodyObservation } from "./observation";

type V2 = [number, number];
type V3 = [number, number, number];

/** What a click on a sheet names: a body's edge or vertex, in a view, and how far from the click (sheet mm). */
export interface SheetPick {
  view: string;
  kind: "edge" | "vertex";
  bodyId: string;
  index: number;
  /** Sheet millimetres between the click and the line or corner. */
  distance: number;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The sheet point a model point is drawn at in a view. */
export function sheetPointOf(v: SheetView, p: V3): V2 {
  return [v.at[0] + (dot(p, v.basis.right) - v.centre[0]) * v.scale, v.at[1] + (dot(p, v.basis.up) - v.centre[1]) * v.scale];
}

/** The view a sheet point lies in: within its box (or a detail's circle), with `margin` sheet mm round it. */
export function viewAt(scene: Pick<SheetScene, "views">, q: V2, margin = 3): SheetView | null {
  let best: SheetView | null = null, area = Infinity;
  for (const v of scene.views) {
    const inside = v.clip !== undefined ? Math.hypot(q[0] - v.at[0], q[1] - v.at[1]) <= v.clip + margin : Math.abs(q[0] - v.at[0]) <= v.width / 2 + margin && Math.abs(q[1] - v.at[1]) <= v.height / 2 + margin;
    // A detail lies over its parent's sheet area only when placed there; the smaller view wins where two overlap.
    const a = v.clip !== undefined ? Math.PI * v.clip * v.clip : v.width * v.height;
    if (inside && a < area) [best, area] = [v, a];
  }
  return best;
}

function segmentDistance(q: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2));
  return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
}

/**
 * The edge or corner of the shown bodies nearest a sheet point, within `tolerance` sheet mm, in the view under it.
 * A corner within `tolerance` wins over an edge (a dimension between corners is what a click near one means). In a
 * section, what the cut removed (the +normal side of its plane) is not offered. Null: nothing near.
 */
export function pickOnSheet(scene: Pick<SheetScene, "views">, bodies: readonly BodyObservation[], q: V2, tolerance = 2, only?: "edge" | "vertex"): SheetPick | null {
  const v = viewAt(scene, q);
  if (!v) return null;
  const kept = (p: V3) => !v.section || dot(p, v.section.normal) <= dot(v.section.point, v.section.normal) + 1e-6;
  const inClip = (s: V2) => v.clip === undefined || Math.hypot(s[0] - v.at[0], s[1] - v.at[1]) <= v.clip + 1e-6;
  let edge: SheetPick | null = null, vertex: SheetPick | null = null;
  for (const b of bodies) {
    if (only !== "edge")
      for (const vx of b.vertices) {
        if (!kept(vx.position)) continue;
        const s = sheetPointOf(v, vx.position);
        if (!inClip(s)) continue;
        const d = Math.hypot(s[0] - q[0], s[1] - q[1]);
        if (d <= tolerance && (!vertex || d < vertex.distance)) vertex = { view: v.id, kind: "vertex", bodyId: b.id, index: vx.index, distance: d };
      }
    if (only === "vertex") continue;
    for (const e of b.edges) {
      const P = e.polyline;
      let prev: V2 | null = null;
      for (let i = 0; i + 2 < P.length; i += 3) {
        const p: V3 = [P[i]!, P[i + 1]!, P[i + 2]!];
        const s = sheetPointOf(v, p);
        if (prev && kept(p) && inClip(s)) {
          const d = segmentDistance(q, prev, s);
          if (d <= tolerance && (!edge || d < edge.distance)) edge = { view: v.id, kind: "edge", bodyId: b.id, index: e.index, distance: d };
        }
        prev = s;
      }
    }
  }
  return vertex ?? edge;
}
