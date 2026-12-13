// Draw 2D op-graph — the SKETCH node: constrained geometry, held as a `@commandagi/2d-core` `Sketch`.
//
// Decided 2026-09-11 (docs/records/decisions/2026-09-11-planegcs-leaves-the-3d-applet-as-gcs-core-and-draw-
// holds-a-sketch-node.md). The node's `sketch` param IS graphics' `Sketch`, unchanged — the object a
// 3D document's sketch holds — so there is ONE sketch model (`check-graphics-substrate` rule 6) and a sketch
// moves between Draw and 3D by copying one field. Everything a sketch MEANS is graphics':
//
//   the document     `Sketch`, `sketchProblems`                    @commandagi/2d-core/sketch/model
//   the solve        `solveSketch` over an injected backend        …/sketch/solve (PlaneGCS: gcs-core)
//   the drawing      `sketchToScene2D`, `sketchSegmentSamples`     …/sketch/scene
//   the regions      `closedRegions`                                …/sketch/regions
//   the palette      `constraintProposals`, `measureConstraint`     …/sketch/palette
//
// What is Draw's is only the PLACEMENT: where the sketch origin sits on the page (`x`, `y`, document px),
// what one sketch unit is (`unit`, default mm at the CSS reference 96/25.4 px per mm, so a printed page
// is true size) and the drawing scale (1:2 → 0.5). A sketch's Y points UP, as in 3D; placement maps it
// onto the page's Y-down space, which is exactly what `sketchToScene2D` already emits.
//
// The node's VALUE carries the `sketchToScene2D` fragment (`VectorValue.scene`), which every render path
// draws, plus its geometry as ordinary shapes for bounds, hit-testing, connectors and downstream ops.

import { setLiterals } from "@commandagi/document/graph/mutate";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { Mat2D, Path } from "@commandagi/2d-core/2d/geometry";
import { group as sceneGroup, pathNode, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import {
  closedRegions,
  emptySketch,
  profileEdgePolyline,
  refreshDrivenDimensions,
  sketchProblems,
  sketchSegmentSamples,
  sketchToScene2D,
  solveSketch,
  type ConstraintBackend,
  type ProfileLoop,
  type Sketch,
  type SketchId,
  type SketchSceneStyle,
  type SketchSolveResult,
} from "@commandagi/2d-core/sketch";
import type { SubPath, Vec2 } from "../types.js";
import type { VectorValue, VShape } from "./values.js";

import { literals } from "@commandagi/document/graph";
export const SKETCH_NODE_TYPE = "sketch";

/** Document px per sketch unit, for each unit a sketch may be drawn in (CSS reference pixel: 96 per inch). */
export const SKETCH_UNIT_PX = {
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
  pt: 96 / 72,
  px: 1,
} as const;
export type SketchUnit = keyof typeof SKETCH_UNIT_PX;

export const isSketchUnit = (u: unknown): u is SketchUnit =>
  typeof u === "string" && Object.prototype.hasOwnProperty.call(SKETCH_UNIT_PX, u);

/** Where a sketch sits on its page: its origin in document px, and document px per sketch unit. */
export interface SketchPlacement {
  x: number;
  y: number;
  pxPerUnit: number;
}

const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

export function sketchPlacement(params: Record<string, unknown>): SketchPlacement {
  const unit = isSketchUnit(params.unit) ? params.unit : "mm";
  const scale = num(params.drawingScale, 1);
  return {
    x: num(params.x, 0),
    y: num(params.y, 0),
    pxPerUnit: SKETCH_UNIT_PX[unit] * (scale > 0 ? scale : 1),
  };
}

/** A sketch point (Y up, sketch units) → the page (Y down, document px). */
export const sketchToPage = (pl: SketchPlacement, p: Vec2): Vec2 => ({
  x: pl.x + pl.pxPerUnit * p.x,
  y: pl.y - pl.pxPerUnit * p.y,
});

/** A page point → the sketch. The inverse of {@link sketchToPage}. */
export const pageToSketch = (pl: SketchPlacement, p: Vec2): Vec2 => ({
  x: (p.x - pl.x) / pl.pxPerUnit,
  y: (pl.y - p.y) / pl.pxPerUnit,
});

/**
 * The placement as a scene transform. `sketchToScene2D` emits a sketch point as (x, -y) in sketch units,
 * so a uniform scale plus the origin lands it exactly where {@link sketchToPage} does — the fragment and
 * the shapes are the same geometry, one as a drawing and one as values.
 */
export const placementMatrix = (pl: SketchPlacement): Mat2D => [pl.pxPerUnit, 0, 0, pl.pxPerUnit, pl.x, pl.y];

/**
 * The sketch a node holds. A missing param is an empty sketch (a freshly placed node); anything else
 * that is not shaped like a `Sketch` THROWS, which the evaluator records against the node — a drawing
 * whose sketch is not a sketch must not render as blank and say nothing.
 */
export function readSketch(v: unknown): Sketch {
  if (v == null) return emptySketch();
  const s = v as Partial<Sketch>;
  if (
    typeof s !== "object" ||
    typeof s.points !== "object" ||
    typeof s.segments !== "object" ||
    typeof s.constraints !== "object" ||
    !Array.isArray(s.pointOrder) ||
    !Array.isArray(s.segmentOrder) ||
    !Array.isArray(s.constraintOrder)
  ) {
    throw new Error("sketch param is not a Sketch (points/segments/constraints and their *Order arrays)");
  }
  return s as Sketch;
}

/** A deep copy, for the edit → commit cycle (every graphics edit mutates the sketch it is handed). */
export const cloneSketch = (s: Sketch): Sketch => JSON.parse(JSON.stringify(s)) as Sketch;

/* ── the drawing ───────────────────────────────────────────────────────────────────────────────── */

/** Construction geometry's colour — the drafting convention of a lighter, dashed reference line. */
const CONSTRUCTION = "#94a3b8";

const hexRgba = (c: string, fallback: Rgba): Rgba => parseCssColor(c) ?? fallback;

/** graphics' sketch colours for a page (the 3D editor's are for a dark viewport, and read poorly on white). */
function pageStyle(stroke: string): SketchSceneStyle {
  const ink = hexRgba(stroke, [0.07, 0.07, 0.07, 1]);
  return {
    real: ink,
    construction: hexRgba(CONSTRUCTION, [0.58, 0.64, 0.72, 1]),
    derived: ink,
    pinned: ink,
    glyph: [0.39, 0.45, 0.55, 1],
    dimension: [0.2, 0.25, 0.33, 1],
  };
}

/** Scene ids are page-wide; a duplicated sketch node holds the same entity ids, so they are prefixed. */
function prefixIds(n: SceneNode, prefix: string): SceneNode {
  return n.kind === "group"
    ? { ...n, id: prefix + n.id, children: n.children.map((c) => prefixIds(c, prefix)) }
    : { ...n, id: prefix + n.id };
}

const fixedPoints = (s: Sketch): Set<SketchId> =>
  new Set(s.pointOrder.filter((id) => s.points[id]?.fixed));

/** A closed profile loop as sketch-space samples (first point not repeated). */
function loopSamples(loop: ProfileLoop): Vec2[] {
  const out: Vec2[] = [];
  for (const edge of loop) {
    const pts = profileEdgePolyline(edge);
    for (let i = out.length ? 1 : 0; i < pts.length; i++) out.push(pts[i]!);
  }
  return out;
}

/** The label a page shows a sketch's dimensions and glyphs at, in document px. */
const LABEL_PX = 12;

/**
 * A sketch node's value: the `sketchToScene2D` fragment placed on the page, and the drawn geometry as
 * shapes in document px. With a `fill`, every closed region (`closedRegions`, holes cut even-odd) is
 * filled beneath the geometry. `annotations: false` hides the constraint glyphs and dimensions from
 * every render of the document — a finished part drawing that wants only its outline.
 */
export function sketchValue(nodeId: string, params: Record<string, unknown>): VectorValue {
  const sketch = readSketch(params.sketch);
  const pl = sketchPlacement(params);
  const strokePx = num(params.strokeWidth, 1.5);
  const stroke = typeof params.strokeColor === "string" && params.strokeColor ? params.strokeColor : "#111111";
  const fill = typeof params.fill === "string" && params.fill && params.fill !== "none" ? params.fill : null;
  const annotations = params.annotations !== false;
  const s = pl.pxPerUnit;

  const regions = fill ? closedRegions(sketch) : [];
  const regionLoops = regions.map((r) => [r.outer, ...r.holes].map(loopSamples).filter((l) => l.length >= 3));

  const { scene } = sketchToScene2D(sketch, {
    strokeWidth: strokePx / s,
    textSize: LABEL_PX / s,
    glyphs: annotations,
    dimensions: annotations,
    margin: 0,
    markPoints: fixedPoints(sketch),
    style: pageStyle(stroke),
  });
  const fillRgba = fill ? parseCssColor(fill) : null;
  const regionNodes: SceneNode[] = fillRgba
    ? regionLoops.map((loops, i) => {
        const path: Path = {
          subpaths: loops.map((loop) => ({
            start: { x: loop[0]!.x, y: -loop[0]!.y },
            segments: loop.slice(1).map((p) => ({ to: { x: p.x, y: -p.y } })),
            closed: true,
          })),
        };
        return pathNode(`region:${i}`, path, { fill: { kind: "solid", color: fillRgba }, fillRule: "evenodd" });
      })
    : [];
  const fragment = prefixIds(
    sceneGroup("sketch", [sceneGroup("regions", regionNodes), ...scene.nodes], {
      transform: placementMatrix(pl),
      source: { domain: "draw", node: nodeId },
      label: "sketch",
    }),
    `${nodeId}/`,
  );

  const shapes: VShape[] = [];
  if (fill) {
    for (const loops of regionLoops) {
      shapes.push({
        subpaths: loops.map((loop): SubPath => {
          const pts = loop.map((p) => sketchToPage(pl, p));
          return { start: pts[0]!, segs: pts.slice(1).map((to) => ({ to })), closed: true };
        }),
        fill: { kind: "solid", color: fill },
      });
    }
  }
  for (const id of sketch.segmentOrder) {
    const seg = sketch.segments[id];
    const samples = seg ? sketchSegmentSamples(sketch, id) : [];
    if (!seg || samples.length < 2) continue;
    const pts = samples.map((p) => sketchToPage(pl, p));
    shapes.push({
      subpaths: [{ start: pts[0]!, segs: pts.slice(1).map((to) => ({ to })) }],
      fill: { kind: "none" },
      stroke: {
        paint: { kind: "solid", color: seg.construction ? CONSTRUCTION : stroke },
        width: strokePx,
        cap: "round",
        join: "round",
        ...(seg.construction ? { dash: [strokePx * 6, strokePx * 4] } : {}),
      },
    });
  }
  return { kind: "vector", shapes, scene: fragment };
}

/* ── solving ───────────────────────────────────────────────────────────────────────────────────── */

export interface DrawSketchSolve {
  nodeId: string;
  result: SketchSolveResult;
  /** `sketchProblems` — structural defects, found without a solver. Empty on a well-formed sketch. */
  problems: string[];
}

/** Every sketch node in the graph, in node-map order. */
export function sketchNodeIds(graph: OpGraph): string[] {
  return Object.values(graph.nodes)
    .filter((n) => n.type === SKETCH_NODE_TYPE)
    .map((n) => n.id);
}

/** A Draw sketch after a solve: the solved copy, the solver's report, and the structural problems. */
export interface SolvedDrawSketch {
  sketch: Sketch;
  result: SketchSolveResult;
  problems: string[];
}

/**
 * THE one definition of "solve a Draw sketch": copy it, find its structural problems (`sketchProblems`,
 * no solver needed), run graphics' `solveSketch` with `backend`, then re-measure its driven dimensions
 * (`refreshDrivenDimensions`), which the solve never touches. The editor, the node helpers below and the
 * eval Lambda's `/solve` all call this, so a sketch solves the same way wherever it is solved. `fixed`
 * holds extra points still — the point under a drag. A backend that throws still throws.
 */
export function solveDrawSketch(
  input: Sketch,
  backend: ConstraintBackend,
  fixed?: ReadonlySet<SketchId>,
): SolvedDrawSketch {
  const sketch = cloneSketch(input);
  const problems = sketchProblems(sketch);
  const result = solveSketch(sketch, backend, fixed ? { fixed } : {});
  refreshDrivenDimensions(sketch);
  return { sketch, result, problems };
}

/**
 * Solve one sketch node with `backend` (PlaneGCS from `@commandagi/gcs-core` in every runtime that has
 * one) and write the solved sketch back. Throws when `nodeId` is not a sketch node.
 */
export function solveSketchNode(
  graph: OpGraph,
  nodeId: string,
  backend: ConstraintBackend,
  fixed?: ReadonlySet<SketchId>,
): { graph: OpGraph; solve: DrawSketchSolve } {
  const node = graph.nodes[nodeId];
  if (!node || node.type !== SKETCH_NODE_TYPE) throw new Error(`"${nodeId}" is not a sketch node`);
  const { sketch, result, problems } = solveDrawSketch(readSketch(literals(node).sketch), backend, fixed);
  return { graph: setLiterals(graph, nodeId, { sketch }), solve: { nodeId, result, problems } };
}
