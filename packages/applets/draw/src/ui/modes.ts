// Draw's tools: what each one does, where it sits in the tool strip and which key picks it. The strip follows Illustrator
// (and vectorcraft): labelled groups — Select, Shapes, Draw, Modify, Type, Navigate, Color — with related tools
// behind a tool in a flyout, so the strip stays short. A drawing shows the vector tools; a schematic sheet shows its
// binding tools in place of the shapes.
//
// The raster tools (brush, fill, raster eraser) belong to app-paint, the bitmap editor. Draw renders raster layers
// because a drawing can hold them; it does not author them. Its eraser is a vector one: it cuts the paths it crosses.

import type { DrawModeId } from "@commandagi/app-draw";

export type ToolId =
  | "select" // move and scale whole objects
  | "direct" // anchors and handles of one path
  | "lasso" // select the objects a freehand loop takes in
  | "rect"
  | "ellipse"
  | "polygon"
  | "star"
  | "line"
  | "connector" // a diagram edge between two objects
  | "pen" // anchor by anchor: click a corner, drag a smooth anchor
  | "addAnchor" // click a path's segment to add an anchor there
  | "deleteAnchor" // click an anchor to take it out of its path
  | "anchorPoint" // click an anchor to make it a corner or smooth; drag a corner to pull handles out
  | "curvature" // click points; the path runs smoothly through them
  | "pencil" // freehand, smoothed
  | "paintbrush" // a brushed stroke, written as its filled outline
  | "eraser" // cut the paths a stroke crosses
  | "scissors" // cut a path at an anchor or on a segment
  | "sketch" // a constrained sketch (its sub-tools are in the options bar)
  | "rotate"
  | "artboard" // resize the artboard by its edges; add another
  | "text"
  | "sticky" // a diagram sticky note
  | "hand"
  | "rotateView" // turn the view, never the drawing
  | "zoom"
  | "eyedropper"
  // ── schematic: each a BINDING gesture, never a drawing one (../schematic/binding.ts) ─────────────────
  | "wire"
  | "symbol"
  | "junction"
  | "netlabel";

/**
 * HOW THE EDITOR PERFORMS A TOOL, declared beside it so "offered" and "handled" cannot drift: `modes.test.ts`
 * reads DrawEditor's source and fails when a tool has no branch.
 */
export type ToolBehaviour =
  | "select"
  | "direct"
  | "lasso"
  /** Drag to build a shape. `finishCreate` has a branch for it. */
  | "create"
  /** Click by click: the pen and the curvature tool. */
  | "path"
  | "erase"
  /** Clicks on the selected path's anchors and segments: add, delete, convert, cut. */
  | "anchor"
  | "rotate"
  | "artboard"
  | "artboard" // resize the artboard by its edges; add another
  | "text"
  | "sticky"
  | "connector"
  | "pan"
  | "rotateView"
  | "zoom"
  | "eyedropper"
  /** A schematic BINDING gesture, performed by a {@link import("../schematic/host.js").SchematicHost}. */
  | "binding"
  /** Clicks build entities in the open sketch (`./sketchTools.ts`). */
  | "sketch";

export type RailSection = "select" | "shapes" | "draw" | "modify" | "type" | "navigate" | "color" | "schematic";

export interface ToolDef {
  id: ToolId;
  behaviour: ToolBehaviour;
  /** Catalog key under `editors.draw.modes.tools.<toolKey>`, resolved at the render site. */
  toolKey: string;
  /** The key that picks it ("V", "Shift+E"); never translated. */
  shortcut?: string;
  section: RailSection;
  /** The rail tool this one sits behind, in a flyout. */
  behind?: ToolId;
}

const T: Record<ToolId, ToolDef> = {
  select: { id: "select", behaviour: "select", toolKey: "select", shortcut: "V", section: "select" },
  direct: { id: "direct", behaviour: "direct", toolKey: "directSelect", shortcut: "A", section: "select" },
  lasso: { id: "lasso", behaviour: "lasso", toolKey: "lasso", shortcut: "Q", section: "select" },
  rect: { id: "rect", behaviour: "create", toolKey: "rectangle", shortcut: "M", section: "shapes" },
  ellipse: { id: "ellipse", behaviour: "create", toolKey: "ellipse", shortcut: "L", section: "shapes" },
  polygon: { id: "polygon", behaviour: "create", toolKey: "polygon", section: "shapes" },
  star: { id: "star", behaviour: "create", toolKey: "star", section: "shapes", behind: "polygon" },
  line: { id: "line", behaviour: "create", toolKey: "line", shortcut: "\\", section: "shapes" },
  connector: { id: "connector", behaviour: "connector", toolKey: "connector", section: "shapes", behind: "line" },
  pen: { id: "pen", behaviour: "path", toolKey: "pen", shortcut: "P", section: "draw" },
  addAnchor: { id: "addAnchor", behaviour: "anchor", toolKey: "addAnchor", shortcut: "+", section: "draw", behind: "pen" },
  deleteAnchor: { id: "deleteAnchor", behaviour: "anchor", toolKey: "deleteAnchor", shortcut: "-", section: "draw", behind: "pen" },
  anchorPoint: { id: "anchorPoint", behaviour: "anchor", toolKey: "anchorPoint", shortcut: "Shift+C", section: "draw", behind: "pen" },
  curvature: { id: "curvature", behaviour: "path", toolKey: "curvature", shortcut: "Shift+~", section: "draw", behind: "pen" },
  paintbrush: { id: "paintbrush", behaviour: "create", toolKey: "paintbrush", shortcut: "B", section: "draw" },
  pencil: { id: "pencil", behaviour: "create", toolKey: "pencil", shortcut: "N", section: "draw" },
  eraser: { id: "eraser", behaviour: "erase", toolKey: "eraser", shortcut: "Shift+E", section: "draw" },
  scissors: { id: "scissors", behaviour: "anchor", toolKey: "scissors", shortcut: "C", section: "draw", behind: "eraser" },
  sketch: { id: "sketch", behaviour: "sketch", toolKey: "sketch", shortcut: "K", section: "draw" },
  rotate: { id: "rotate", behaviour: "rotate", toolKey: "rotate", shortcut: "R", section: "modify" },
  artboard: { id: "artboard", behaviour: "artboard", toolKey: "artboard", shortcut: "Shift+O", section: "modify" },
  text: { id: "text", behaviour: "text", toolKey: "text", shortcut: "T", section: "type" },
  sticky: { id: "sticky", behaviour: "sticky", toolKey: "stickyNote", section: "type", behind: "text" },
  hand: { id: "hand", behaviour: "pan", toolKey: "hand", shortcut: "H", section: "navigate" },
  rotateView: { id: "rotateView", behaviour: "rotateView", toolKey: "rotateView", shortcut: "Shift+H", section: "navigate", behind: "hand" },
  zoom: { id: "zoom", behaviour: "zoom", toolKey: "zoom", shortcut: "Z", section: "navigate" },
  eyedropper: { id: "eyedropper", behaviour: "eyedropper", toolKey: "eyedropper", shortcut: "I", section: "color" },
  wire: { id: "wire", behaviour: "binding", toolKey: "wire", shortcut: "W", section: "schematic" },
  symbol: { id: "symbol", behaviour: "binding", toolKey: "symbol", shortcut: "A", section: "schematic" },
  junction: { id: "junction", behaviour: "binding", toolKey: "junction", shortcut: "J", section: "schematic" },
  netlabel: { id: "netlabel", behaviour: "binding", toolKey: "netLabel", shortcut: "N", section: "schematic" },
};

/**
 * The sketch tool's sub-tools, in the order the options bar shows them. Labels resolve at the render site as
 * `tTools(\`tools.${td.toolKey}\`)`. The ids are `SketchToolId`s (`./sketchTools.ts`).
 */
export const SKETCH_SUB_TOOLS = [
  { id: "line", toolKey: "sketchLine" },
  { id: "rect", toolKey: "sketchRect" },
  { id: "circle", toolKey: "sketchCircle" },
  { id: "arc", toolKey: "sketchArc" },
  { id: "spline", toolKey: "sketchSpline" },
  { id: "point", toolKey: "sketchPoint" },
] as const satisfies readonly { id: string; toolKey: string }[];

const VECTOR_RAIL: ToolDef[] = [
  T.select, T.direct, T.lasso,
  T.rect, T.ellipse, T.polygon, T.star, T.line, T.connector,
  T.pen, T.addAnchor, T.deleteAnchor, T.anchorPoint, T.curvature, T.paintbrush, T.pencil, T.eraser, T.scissors, T.sketch,
  T.rotate, T.artboard,
  T.text, T.sticky,
  T.hand, T.rotateView, T.zoom,
  T.eyedropper,
];

/**
 * The tools each mode offers. A diagram is a drawing with connectors and notes, so it has the vector rail. A
 * schematic offers NO free-form shape: a schematic is a net relation with a picture, and `connector` in particular
 * is the near miss — a diagram edge whose end falls back to a raw coordinate would put a wire-shaped thing on the
 * sheet that connects nothing. `text` stays: an annotation is honestly a picture.
 */
export const TOOLS_BY_MODE: Record<DrawModeId, ToolDef[]> = {
  vector: VECTOR_RAIL,
  diagram: VECTOR_RAIL,
  schematic: [T.select, T.wire, T.symbol, T.junction, T.netlabel, T.text, T.hand, T.zoom],
};

/** The default tool when entering a mode. */
export const DEFAULT_TOOL: Record<DrawModeId, ToolId> = { vector: "select", diagram: "select", schematic: "select" };

/** Every tool, in any mode: the census the guards walk. */
export const ALL_TOOLS: ToolDef[] = Object.values(T);

export const toolDef = (id: ToolId): ToolDef => T[id];
