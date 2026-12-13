/**
 * DRAWING A BOARD — the one entry point, over the one compiler.
 *
 * This file used to BE the editor's renderer: ~450 lines of `ctx.beginPath` / `ctx.arc` /
 * `ctx.fillText` that decided, privately, what a pad looks like, which colour a layer is, and where a
 * reference designator sits. `lib/export/plot-pcb.ts` decided all of the same things again, in SVG,
 * differently. Both walkers are deleted.
 *
 * What is left is: compile the board to a `Scene2D` (`lib/render/pcb-scene.ts`), hand it to a
 * `@commandagi/2d-core` backend, return the backend's `RenderReport`. The editor canvas, the
 * read-only preview and the SVG plot are the same three lines with a different backend.
 *
 * The VIEW is `View2D` now, not a private `{ scale, ox, oy }`. Typed coordinate spaces are the point:
 * a `Point<"client">` from a mouse event is not assignable to a `Point<"document">` in millimetres,
 * which is the class of bug this editor has had.
 */

import { rectOfSize } from "@commandagi/2d-core/image";
import { renderSceneToCanvas, type Canvas2DContext,
  domImageSource,
} from "@commandagi/2d-core/2d/backends/canvas2d";
import { DRAFT_POLICY, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import { group as sceneGroup, type Scene2D } from "@commandagi/2d-core/2d/scene";
import type { View2D } from "@commandagi/2d-core/2d/view";
import type { BoardView } from "../../lib/model/board-view";
import { cornersFor, type RouteBias, type RoutingRule } from "@commandagi/2d-core/geometry/route";
import { compilePcbScene, DARK_BOARD, type PcbSceneOptions } from "../../lib/render/pcb-scene";

/** The substrate's own DOM bridge. This was `drawable: () => null`, which does not mean "no images
 *  here" — it means an image node reports `asset-undrawable` and vanishes. */
const DOM_IMAGES = domImageSource();

export {
  layerPaintOrder,
  padPath,
  DARK_BOARD,
  compilePcbScene,
  plotPcbScene,
} from "../../lib/render/pcb-scene";
export type { PcbSceneOptions, RoutePreview, CompiledPcbScene } from "../../lib/render/pcb-scene";
export { PcbHitIndex } from "../../lib/render/pcb-hit";
export type { HitResult, HitKind, SnapTarget } from "../../lib/render/pcb-hit";

/** What the editor passes per frame. A superset of the compiler's options, minus the view-derived ones. */
export type PcbRenderOpts = Omit<PcbSceneOptions, "highlightWidth" | "cullTextBelow" | "background"> & {
  background?: string;
};

const RGBA8 = {
  sampleFormat: "rgba8",
  colorSpace: "srgb",
  alphaMode: "straight",
  storage: "cpu",
  extent: { width: 0, height: 0 },
} as const;

/**
 * Paint a board onto a Canvas2D context sized `cssW` x `cssH` CSS pixels.
 *
 * The document-space scene is re-hosted inside a client-space one whose root group carries the view's
 * `document -> client` matrix. That is the honest way to express a pan/zoom in a substrate whose render
 * request is a whole-numbered pixel region: the region stays the canvas, and the viewport is a
 * transform on the content — which is also what makes the same scene renderable to SVG at board scale
 * with no second code path.
 */
export function drawPcb(
  ctx: Canvas2DContext,
  doc: BoardView,
  view: View2D,
  opts: PcbRenderOpts,
  cssW: number,
  cssH: number,
): RenderReport {
  const zoom = Math.max(1e-9, view.state.zoom);
  const compiled = compilePcbScene(doc, {
    ...opts,
    background: opts.background ?? DARK_BOARD,
    // A 2-px selection outline and a 4-px text floor, expressed in millimetres at this zoom.
    highlightWidth: 2 / zoom,
    cullTextBelow: 4 / zoom,
  });
  const hosted: Scene2D = {
    bounds: { x: 0, y: 0, width: cssW, height: cssH },
    background: compiled.scene.background,
    nodes: [
      sceneGroup("viewport", compiled.scene.nodes, {
        transform: view.documentToClient.matrix,
        label: "board",
      }),
    ],
    unit: "px",
    source: compiled.scene.source,
  };
  const { report } = renderSceneToCanvas(
    hosted,
    {
      region: rectOfSize(cssW, cssH),
      scale: view.state.devicePixelRatio,
      target: RGBA8,
      policy: DRAFT_POLICY,
    },
    { image: () => null },
    { ctx, images: DOM_IMAGES },
  );
  report.degradations.push(...compiled.degradations);
  return report;
}

// ── routing angle constraint (two-leg L-routing) ─────────────────────────────────────────────────
// ROUTING SEMANTICS, not drawing: which legs a track takes to reach the cursor under a 45/90 degree
// constraint is an EDA rule and stays here.

/**
 * The angles a hand-drawn track takes, as the track tool's `angle` option names them (`eda.tools.track.angle`): "90" (horizontal and vertical legs),
 * "45" (one 45° leg and one straight leg), "free" (straight to the cursor) and "arc" (the 90° legs, their corner an
 * arc tangent to both).
 */
export type RouteAngle = "90" | "45" | "free" | "arc";
export const ROUTE_ANGLES: readonly RouteAngle[] = ["90", "45", "free", "arc"];

/**
 * The routing rule a run drawn at this angle keeps (the board file's `<trace rule>`): a point moved later re-routes the
 * run's legs under it. An arc corner's straight legs are 90° legs; a free run takes any angle.
 */
export function routingRuleOf(angle: RouteAngle): RoutingRule {
  return angle === "free" ? "any" : angle === "arc" ? "90" : angle;
}

/**
 * Compute the leg points from `start` to reach `cursor` under the angle mode.
 * Returns the points AFTER start (so the full chain is [start, ...result]):
 *  - free:     [cursor]
 *  - 90, arc:  [corner, cursor]  (one horizontal + one vertical leg)
 *  - 45:       [corner, cursor]  (one 45° leg + one orthogonal leg)
 * `posture` (0/1) chooses which leg comes first: 0 leaves `start` along x at 90° and on the diagonal at 45°. The
 * corner is the `route` op's (`cornersFor`), so the tool draws what the board later re-routes under the run's rule.
 */
export function routeSegments(
  start: { x: number; y: number },
  cursor: { x: number; y: number },
  mode: RouteAngle,
  posture = 0,
): { x: number; y: number }[] {
  if (mode === "free") return [cursor];
  const dominantX = Math.abs(cursor.x - start.x) >= Math.abs(cursor.y - start.y);
  // At 45° the diagonal leaves along the minor axis, so "diagonal first" is the bias of the minor axis.
  const bias: RouteBias =
    mode === "45" ? ((posture === 0) === dominantX ? "y-first" : "x-first") : posture === 0 ? "x-first" : "y-first";
  return [...cornersFor(routingRuleOf(mode), start, cursor, bias), cursor];
}

/**
 * The arc that rounds the corner of `a → corner → b`: tangent to both legs, taking half of the shorter leg on each
 * side. → its start, a point on it and its end (three points, as a board arc is stored), or null when the legs are
 * collinear or a leg has no length.
 */
export function roundCorner(
  a: { x: number; y: number },
  corner: { x: number; y: number },
  b: { x: number; y: number },
): { start: Pt2; mid: Pt2; end: Pt2 } | null {
  const l1 = Math.hypot(corner.x - a.x, corner.y - a.y);
  const l2 = Math.hypot(b.x - corner.x, b.y - corner.y);
  if (l1 < 1e-9 || l2 < 1e-9) return null;
  const u1 = { x: (corner.x - a.x) / l1, y: (corner.y - a.y) / l1 };
  const u2 = { x: (b.x - corner.x) / l2, y: (b.y - corner.y) / l2 };
  const turn = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
  if (turn < 1e-6 || Math.PI - turn < 1e-6) return null;
  const t = Math.min(l1, l2) / 2;
  const r = t / Math.tan(turn / 2);
  const bis = { x: u2.x - u1.x, y: u2.y - u1.y };
  const bl = Math.hypot(bis.x, bis.y);
  const d = r / Math.cos(turn / 2);
  const centre = { x: corner.x + (bis.x / bl) * d, y: corner.y + (bis.y / bl) * d };
  const toCorner = Math.hypot(corner.x - centre.x, corner.y - centre.y);
  return {
    start: { x: corner.x - u1.x * t, y: corner.y - u1.y * t },
    mid: {
      x: centre.x + ((corner.x - centre.x) / toCorner) * r,
      y: centre.y + ((corner.y - centre.y) / toCorner) * r,
    },
    end: { x: corner.x + u2.x * t, y: corner.y + u2.y * t },
  };
}
type Pt2 = { x: number; y: number };

/** The live preview of a route under `mode`: the legs, with an arc corner drawn as short chords. */
export function routePreviewPoints(
  start: Pt2,
  cursor: Pt2,
  mode: RouteAngle,
  posture = 0,
): Pt2[] {
  const legs = routeSegments(start, cursor, mode, posture);
  if (mode !== "arc" || legs.length < 2) return legs;
  const arc = roundCorner(start, legs[0]!, legs[1]!);
  if (!arc) return legs;
  // The circle through the three points, sampled from start to end through mid.
  const { start: p, mid: q, end: e } = arc;
  const d = 2 * (p.x * (q.y - e.y) + q.x * (e.y - p.y) + e.x * (p.y - q.y));
  const sq = (v: Pt2) => v.x * v.x + v.y * v.y;
  const c = {
    x: (sq(p) * (q.y - e.y) + sq(q) * (e.y - p.y) + sq(e) * (p.y - q.y)) / d,
    y: (sq(p) * (e.x - q.x) + sq(q) * (p.x - e.x) + sq(e) * (q.x - p.x)) / d,
  };
  const r = Math.hypot(p.x - c.x, p.y - c.y);
  const a0 = Math.atan2(p.y - c.y, p.x - c.x);
  let sweep = Math.atan2(e.y - c.y, e.x - c.x) - a0;
  const am = Math.atan2(q.y - c.y, q.x - c.x) - a0;
  const norm = (v: number) => ((v % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  sweep = norm(sweep);
  if (Math.sign(norm(am)) !== Math.sign(sweep)) sweep -= Math.sign(sweep) * 2 * Math.PI;
  const steps = 12;
  const chords = Array.from({ length: steps + 1 }, (_, i) => ({
    x: c.x + r * Math.cos(a0 + (sweep * i) / steps),
    y: c.y + r * Math.sin(a0 + (sweep * i) / steps),
  }));
  return [...chords, cursor];
}
