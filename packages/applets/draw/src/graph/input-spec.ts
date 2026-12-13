// DRAW'S INPUT SPECS — what every op's literal-holding inputs ARE (`OpDef.inputSpec`), declared once.
//
// These replace hand-written `defaultInputs: () => ({...})` factories inside each `OpDef`. A
// default is a value; a spec is a value PLUS its type, its bounds, its permitted set and — where it is
// a measurement — its dimension. Five things read this rather than one: the authoring SDK (`../sdk`),
// the node editor's widgets, input validation, generated documentation, and anything that wants to
// render a number in the viewer's own units.
//
// `as const satisfies InputSpec` is load-bearing: `satisfies` checks each row against the contract
// while `as const` keeps the literal types, which is what lets `InputsOf<typeof RECT>` come out as
// `{ w: number; align: "left" | "center" | "right" }` instead of `{ w: number; align: string }`. That
// is the entire reason the SDK needs no code generation.
//
// A note on what is NOT here. Ops whose inputs are structured geometry rather than settings — `path`'s
// subpaths, `connector`'s endpoints, `brush-stroke`'s point list, `image`/`raster-layer`'s pixel
// handles — take a `json` input. Declaring `json` is honest: the substrate cannot check the shape, and
// pretending otherwise with a hand-rolled validator would be a second, weaker copy of the domain types
// in `../types`. Those ops are authored by the editor's tools, not typed by hand in an SDK.
//
// `absent` is how this file says "none". A stroke that is not set, a fill of none, a placement not yet
// chosen: a value cannot say any of them (`""` is a paint, `0` is a length), so those inputs are left out
// of a fresh node entirely and the op reads the missing key as none.

import type { InputSpec } from "@commandagi/document/graph/input-spec";

const COLOR = (d: string) => ({ type: "color", default: d }) as const;
const LEN = (d: number, label?: string) =>
  ({ type: "number", default: d, dimension: "length", ...(label ? { label } : {}) }) as const;

// ─── Sources ──────────────────────────────────────────────────────────────────

export const RECT = {
  x: LEN(0, "X"),
  y: LEN(0, "Y"),
  w: LEN(200, "Width"),
  h: LEN(120, "Height"),
  rx: { type: "number", default: 0, min: 0, label: "Corner radius", dimension: "length" },
  fill: COLOR("#d4d4d8"),
  strokeColor: { type: "color", default: "", absent: true, label: "Stroke" },
  strokeWidth: { type: "number", default: 0, min: 0, absent: true, label: "Stroke width" },
  rotation: { type: "number", default: 0, dimension: "angle", label: "Rotation", absent: true },
} as const satisfies InputSpec;

export const ELLIPSE = {
  cx: LEN(100, "Centre X"),
  cy: LEN(100, "Centre Y"),
  rx: LEN(100, "Radius X"),
  ry: LEN(100, "Radius Y"),
  fill: COLOR("#d4d4d8"),
} as const satisfies InputSpec;

export const POLYGON = {
  sides: { type: "integer", default: 5, min: 3, max: 512, label: "Sides" },
  radius: LEN(100, "Radius"),
  cx: LEN(100, "Centre X"),
  cy: LEN(100, "Centre Y"),
  fill: COLOR("#d4d4d8"),
} as const satisfies InputSpec;

export const PATH = {
  /** Subpath geometry — see the note at the top of this file on `json` params. */
  subpaths: { type: "json", default: [], label: "Subpaths" },
  fill: { type: "color", default: "", absent: true },
  strokeColor: COLOR("#111111"),
  strokeWidth: { type: "number", default: 2, min: 0, label: "Stroke width" },
} as const satisfies InputSpec;

export const TEXT = {
  text: { type: "string", default: "Text" },
  x: LEN(0, "X"),
  y: LEN(0, "Y"),
  family: { type: "string", default: "Inter, system-ui, sans-serif", label: "Font" },
  size: { type: "number", default: 48, min: 1, label: "Size", dimension: "length" },
  fill: COLOR("#111111"),
  align: {
    type: "enum",
    default: "left",
    options: [
      { value: "left", label: "Left" },
      { value: "center", label: "Centre" },
      { value: "right", label: "Right" },
    ],
  },
  // Character and Paragraph, in Illustrator's names and units. Absent leading is Auto (the font's own).
  leading: { type: "number", default: 0, absent: true, min: 0, dimension: "length", label: "Leading" },
  tracking: { type: "number", default: 0, absent: true, label: "Tracking (1/1000 em)" },
  kerning: {
    type: "enum",
    default: "auto",
    absent: true,
    options: [
      { value: "auto", label: "Auto" },
      { value: "none", label: "0" },
    ],
  },
  indentLeft: { type: "number", default: 0, absent: true, dimension: "length", label: "Left indent" },
  indentRight: { type: "number", default: 0, absent: true, dimension: "length", label: "Right indent" },
  indentFirst: { type: "number", default: 0, absent: true, dimension: "length", label: "First-line indent" },
  spaceBefore: { type: "number", default: 0, absent: true, min: 0, dimension: "length", label: "Space before" },
  spaceAfter: { type: "number", default: 0, absent: true, min: 0, dimension: "length", label: "Space after" },
} as const satisfies InputSpec;

export const IMAGE = {
  /** The placed bitmap's asset handle + placement. Authored by the import tool. */
  asset: { type: "asset", default: "", absent: true },
  x: { type: "number", default: 0, dimension: "length", label: "X", absent: true },
  y: { type: "number", default: 0, dimension: "length", label: "Y", absent: true },
  w: { type: "number", default: 0, absent: true, dimension: "length", label: "Width" },
  h: { type: "number", default: 0, absent: true, dimension: "length", label: "Height" },
} as const satisfies InputSpec;

/** A layer holding the pixels of an image file: its size is the file's, so `width` and `height` are
 *  values a person may set, never a fresh node's. */
export const RASTER_LAYER = {
  asset: { type: "asset", default: "", absent: true },
  width: { type: "integer", default: 0, min: 0, absent: true },
  height: { type: "integer", default: 0, min: 0, absent: true },
} as const satisfies InputSpec;

export const INSTANCE = {
  /** The linked drawing (`./link.ts`): the reference to its file, where its artboard is placed, the values of its parameters. */
  __instance: { type: "json", default: {}, absent: true },
  x: { type: "number", default: 0, absent: true },
  y: { type: "number", default: 0, absent: true },
  inputs: { type: "json", default: {}, absent: true },
} as const satisfies InputSpec;

/**
 * A CONSTRAINED SKETCH (`./sketch.ts`). `sketch` is a `@commandagi/2d-core` `Sketch`, the object a 3D document
 * sketch holds — a `json` param for the reason at the top of this file: the substrate cannot check its
 * shape and a hand-rolled validator here would be a second, weaker copy of graphics' model
 * (`sketchProblems` is the real check). The rest is PLACEMENT: the origin on the page, what a sketch
 * unit is, and the drawing scale.
 */
export const SKETCH = {
  sketch: {
    type: "json",
    default: { points: {}, segments: {}, constraints: {}, pointOrder: [], segmentOrder: [], constraintOrder: [] },
    label: "Sketch",
  },
  x: LEN(0, "Origin X"),
  y: LEN(0, "Origin Y"),
  unit: {
    type: "enum",
    default: "mm",
    label: "Unit",
    options: [
      { value: "mm", label: "Millimetres" },
      { value: "cm", label: "Centimetres" },
      { value: "in", label: "Inches" },
      { value: "pt", label: "Points" },
      { value: "px", label: "Pixels" },
    ],
  },
  drawingScale: { type: "number", default: 1, min: 0.0001, dimension: "ratio", label: "Drawing scale" },
  strokeColor: COLOR("#111111"),
  strokeWidth: { type: "number", default: 1.5, min: 0, label: "Stroke width", dimension: "length" },
  fill: { type: "color", default: "", absent: true, label: "Fill" },
  annotations: { type: "boolean", default: true, label: "Show constraints" },
} as const satisfies InputSpec;

// ─── Shape operations ─────────────────────────────────────────────────────────

/** A compound shape: Illustrator's Pathfinder kept live. Its own paint, when set, is drawn in place of its shapes'. */
export const COMPOUND = {
  op: {
    type: "enum",
    default: "unite",
    options: [
      { value: "unite", label: "Unite" },
      { value: "minus", label: "Minus Front" },
      { value: "intersect", label: "Intersect" },
      { value: "exclude", label: "Exclude" },
    ],
  },
  fill: { type: "color", default: "", absent: true, label: "Fill" },
  strokeColor: { type: "color", default: "", absent: true, label: "Stroke" },
  strokeWidth: { type: "number", default: 0, min: 0, absent: true, label: "Stroke width" },
} as const satisfies InputSpec;

export const TRANSFORM = {
  x: LEN(0, "Move X"),
  y: LEN(0, "Move Y"),
  rotation: { type: "number", default: 0, dimension: "angle", label: "Rotate" },
  scaleX: { type: "number", default: 1, label: "Scale X" },
  scaleY: { type: "number", default: 1, label: "Scale Y" },
} as const satisfies InputSpec;

export const OFFSET = {
  delta: { type: "number", default: 8, dimension: "length", label: "Distance" },
  join: {
    type: "enum",
    default: "miter",
    options: [
      { value: "miter", label: "Miter" },
      { value: "round", label: "Round" },
    ],
  },
} as const satisfies InputSpec;

/**
 * A pattern of copies: a GRID (`countX × countY` at `dx, dy`, the original first) or a CIRCULAR pattern
 * (`count` copies turned about `cx, cy` through `sweep` — a full turn spaces them evenly, a partial one
 * lands the last copy on its end). The placements are graphics' (`geometry/placement.ts`). A document
 * written before `kind` existed is a grid, which is what `array` always was.
 */
export const ARRAY_OP = {
  kind: {
    type: "enum",
    default: "grid",
    label: "Pattern",
    options: [
      { value: "grid", label: "Grid" },
      { value: "circular", label: "Circular" },
    ],
  },
  countX: { type: "integer", default: 3, min: 1, max: 4096, label: "Columns" },
  countY: { type: "integer", default: 1, min: 1, max: 4096, label: "Rows" },
  dx: LEN(120, "Spacing X"),
  dy: LEN(0, "Spacing Y"),
  count: { type: "integer", default: 6, min: 1, max: 4096, label: "Copies" },
  cx: LEN(0, "Centre X"),
  cy: LEN(0, "Centre Y"),
  sweep: { type: "number", default: 2 * Math.PI, dimension: "angle", label: "Sweep" },
} as const satisfies InputSpec;

export const MIRROR = {
  axis: {
    type: "enum",
    default: "x",
    options: [
      { value: "x", label: "Horizontal" },
      { value: "y", label: "Vertical" },
    ],
  },
  at: LEN(0, "Axis position"),
} as const satisfies InputSpec;

export const STROKE = {
  strokeColor: COLOR("#111111"),
  strokeWidth: { type: "number", default: 4, min: 0, label: "Width", dimension: "length" },
} as const satisfies InputSpec;

export const FILL = { fill: COLOR("#3b82f6") } as const satisfies InputSpec;

export const CLIP = {} as const satisfies InputSpec;

export const CONNECTOR = {
  fromEnd: { type: "json", default: { anchor: "auto", dx: 0, dy: 0 } },
  toEnd: { type: "json", default: { anchor: "auto", dx: 0, dy: 0 } },
  routing: {
    type: "enum",
    default: "straight",
    options: [
      { value: "straight", label: "Straight" },
      { value: "orthogonal", label: "Orthogonal" },
      { value: "curved", label: "Curved" },
    ],
  },
  startCap: {
    type: "enum",
    default: "none",
    options: [
      { value: "none", label: "None" },
      { value: "arrow", label: "Arrow" },
      { value: "dot", label: "Dot" },
    ],
  },
  endCap: {
    type: "enum",
    default: "arrow",
    options: [
      { value: "none", label: "None" },
      { value: "arrow", label: "Arrow" },
      { value: "dot", label: "Dot" },
    ],
  },
  stroke: { type: "json", default: { paint: { kind: "solid", color: "#111111" }, width: 2 } },
} as const satisfies InputSpec;

export const GROUP = {
  name: { type: "string", default: "Group" },
  opacity: { type: "number", default: 1, min: 0, max: 1, dimension: "ratio" },
  blend: { type: "string", default: "source-over", label: "Blend mode" },
  visible: { type: "boolean", default: true },
  locked: { type: "boolean", default: false },
} as const satisfies InputSpec;

// ─── Raster ───────────────────────────────────────────────────────────────────

export const BRUSH_STROKE = {
  points: { type: "json", default: [], label: "Points" },
  color: COLOR("#111111"),
  width: { type: "number", default: 8, min: 0, dimension: "length" },
  texture: {
    type: "enum",
    default: "round",
    options: [
      { value: "round", label: "Round" },
      { value: "soft", label: "Soft" },
      { value: "square", label: "Square" },
    ],
  },
  spacing: { type: "number", default: 0.35, min: 0.01, max: 4, dimension: "ratio" },
  opacity: { type: "number", default: 1, min: 0, max: 1, dimension: "ratio" },
  erase: { type: "boolean", default: false },
} as const satisfies InputSpec;

export const BUCKET_FILL = {
  x: LEN(0, "X"),
  y: LEN(0, "Y"),
  color: COLOR("#111111"),
  tolerance: { type: "number", default: 16, min: 0, max: 255, label: "Tolerance" },
} as const satisfies InputSpec;

export const BLUR = {
  radius: { type: "number", default: 4, min: 0, max: 1024, dimension: "length" },
} as const satisfies InputSpec;

export const LEVELS = {
  inBlack: { type: "number", default: 0, min: 0, max: 255 },
  inWhite: { type: "number", default: 255, min: 0, max: 255 },
  gamma: { type: "number", default: 1, min: 0.01, max: 10 },
  outBlack: { type: "number", default: 0, min: 0, max: 255 },
  outWhite: { type: "number", default: 255, min: 0, max: 255 },
} as const satisfies InputSpec;

export const THRESHOLD = {
  level: { type: "number", default: 128, min: 0, max: 255 },
} as const satisfies InputSpec;

export const ADJUST = {
  brightness: { type: "number", default: 0, min: -1, max: 1 },
  contrast: { type: "number", default: 0, min: -1, max: 1 },
  saturation: { type: "number", default: 0, min: -1, max: 1 },
  hue: { type: "number", default: 0, dimension: "angle" },
  exposure: { type: "number", default: 0, min: -5, max: 5 },
  temperature: { type: "number", default: 0, min: -1, max: 1 },
  vibrance: { type: "number", default: 0, min: -1, max: 1 },
} as const satisfies InputSpec;

export const CROP = {
  x: LEN(0, "X"),
  y: LEN(0, "Y"),
  w: LEN(100, "Width"),
  h: LEN(100, "Height"),
} as const satisfies InputSpec;

export const COMPOSITE = {
  background: { type: "color", default: "", absent: true, label: "Background" },
} as const satisfies InputSpec;
