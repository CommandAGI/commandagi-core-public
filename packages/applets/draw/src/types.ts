// Draw — shared 2D primitives. Pure, server-safe (no DOM/React). These geometry/paint/stroke/text
// primitives are the foundation the Draw **op-graph** (`./graph`) is built on — every op-graph value
// (VShape fill/stroke, brush dabs, bézier subpaths, text runs) reuses them. The op-graph is the one Draw model.
//
// Coordinates are document pixels. Geometry is expressed with cubic-bézier paths (a line is a segment
// with handles colinear), so freehand brush strokes, pen paths, shapes, and diagram connectors share
// one primitive and render/transform/hit-test uniformly.

export type DrawId = string;

export interface Vec2 {
  x: number;
  y: number;
}

/** Affine placement of a node (defaults: origin, no rotation, unit scale). */
export interface Transform {
  x: number;
  y: number;
  rotation?: number; // radians
  scaleX?: number;
  scaleY?: number;
}

// ── Paint (fills & stroke colors) ───────────────────────────────────────────
export interface GradientStop {
  offset: number; // 0..1
  color: string; // #rrggbb or #rrggbbaa
}
export type Paint =
  | { kind: "none" }
  | { kind: "solid"; color: string; opacity?: number }
  | { kind: "linear"; stops: GradientStop[]; from: Vec2; to: Vec2 }
  | { kind: "radial"; stops: GradientStop[]; center: Vec2; radius: number }
  | { kind: "pattern"; assetId: DrawId; scale?: number; opacity?: number };

export type LineCap = "butt" | "round" | "square";
export type LineJoin = "miter" | "round" | "bevel";

/** Brush dynamics: when present, a stroke renders as an expressive brush instead of a plain line.
 *  `pressure` is an optional per-point 0..1 envelope (pen pressure / velocity) the renderer maps to
 *  width; `texture` selects the dab profile. This is what keeps raster-looking art op-based: a brush
 *  stroke is just a path node with a brush stroke style, fully re-editable. app-paint authors these
 *  and app-3d-design composes them; Draw renders them and no longer ships a brush of its own. */
export interface Brush {
  texture: "round" | "soft" | "marker" | "pencil" | "ink";
  pressure?: number[];
  spacing?: number; // dab spacing as a fraction of width (soft/marker brushes)
}

export interface StrokeStyle {
  paint: Paint;
  width: number;
  cap?: LineCap;
  join?: LineJoin;
  dash?: number[];
  brush?: Brush;
}

// ── Geometry ─────────────────────────────────────────────────────────────────
/** One cubic-bézier segment to `to`, with optional control handles (absent ⇒ straight line). */
export interface PathSeg {
  to: Vec2;
  c1?: Vec2;
  c2?: Vec2;
}
export interface SubPath {
  start: Vec2;
  segs: PathSeg[];
  closed?: boolean;
}

// ── Text ───────────────────────────────────────────────────────────────────
export type TextAlign = "left" | "center" | "right";

/** The Draw editor's surfaced modes (toolsets/panels over the one op-graph). */
// Draw is the SUBSTRATE, not a general-purpose everything-editor. It owns the shared 2D op
// vocabulary and two surfaces over it: free-form vector authoring, and node/edge diagramming.
//
// It used to also ship `paint`, `photo` and `slides` modes. Each shadowed a whole dedicated app
// (app-paint, app-photo, app-decks) with a thinner toolbar over the same canvas — `photo` mode was
// two tools and a side panel against a 2.1k-LOC editor. Keeping the lesser copy of a feature is how
// a platform grows two answers to one question, so the modes are gone. The raster OPS stay: they are
// document vocabulary, held by drawings and composed by app-3d-design's paint path.
//
// `schematic` is the third, and it is NOT a thinner copy of anything — it is the one surface in the
// tree that authors a CONNECTION RELATION rather than a picture. It gets a sheet pitch (1.27 mm /
// 50 mil), symbols placed as `draw.instance` sub-documents, and — the part that makes it a mode and
// not a second editor — links whose endpoints BIND to a terminal instead of sitting at a coordinate
// near one (`./schematic/binding.ts`). Draw supplies the surface and the binding law; the
// electricity (nets, pins, units, ERC) is `@commandagi/app-eda`'s, over exactly this.
export type DrawModeId = "vector" | "diagram" | "schematic";
