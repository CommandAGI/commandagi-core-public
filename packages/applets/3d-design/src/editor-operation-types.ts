/**
 * THE PARAMETERS OF THE 3D EDITOR'S OWN OPERATIONS: the ones that are not one feature (docs/operations-and-tools.md
 * § the 3D editor). Emboss writes a sketch and an extrude; Fillet all edges reads the rebuilt bodies; the sketch
 * operations edit the geometry of a sketch; Save view keeps a camera under a name in the document. The sketch is not a parameter: the editor gives the sketch being edited, and an
 * agent's tool takes it as an argument beside these. The entities are a picked parameter (`@pick sketchEntities`).
 *
 * Their schemas are generated from these types (`editor-operation-types.schemas.json`, scripts/workbench/schemas.mjs);
 * `ui/model/editor-operations.ts` performs them, the declarations are `editor-operations.ts`.
 */
import type { TopoRef, ViewCamera, ViewRide } from "@commandagi/3d-core/types";

/** Text raised from a face of the body, or cut into it. */
export interface EmbossTextOptions {
  /**
   * The face the text sits on.
   * @pick face
   */
  face: TopoRef;
  /**
   * The words.
   * @default "Text"
   */
  text: string;
  /**
   * The height of the letters.
   * @unit mm
   * @exclusiveMinimum 0
   * @default 10
   */
  size: number;
  /**
   * How far the letters rise from the face, or cut into it.
   * @unit mm
   * @exclusiveMinimum 0
   * @default 1
   */
  depth: number;
  /**
   * Raise the letters, or cut them into the face.
   * @default "emboss"
   */
  mode: "emboss" | "engrave";
  /**
   * Wrap the letters around a curved face instead of extruding them along the face's normal.
   * @default false
   */
  wrap?: boolean;
}

/** One round over every edge of every body. */
export interface FilletAllEdgesOptions {
  /**
   * The radius of the round.
   * @unit mm
   * @exclusiveMinimum 0
   * @default 2
   */
  radius: number;
}

/** One bevel over every edge of every body. */
export interface ChamferAllEdgesOptions {
  /**
   * The bevel's distance from each edge.
   * @unit mm
   * @exclusiveMinimum 0
   * @default 2
   */
  distance: number;
}

/** A copy of the selected sketch geometry at a distance from it. */
export interface SketchOffsetOptions {
  /**
   * The points and segments of the sketch being edited that it acts on, as the file's code names them (in the editor:
   * the ones picked in the sketch, or the sketch selection).
   * @pick sketchEntities
   * @minItems 1
   */
  entities: string[];
  /**
   * How far the copy lies from the geometry (negative: inside).
   * @unit mm
   * @default 5
   */
  distance: number;
}

/** The selected sketch geometry moved, or a moved copy of it. */
export interface SketchMoveOptions {
  /**
   * The points and segments of the sketch being edited that it acts on, as the file's code names them (in the editor:
   * the ones picked in the sketch, or the sketch selection).
   * @pick sketchEntities
   * @minItems 1
   */
  entities: string[];
  /**
   * How far along the sketch's horizontal axis.
   * @unit mm
   * @default 10
   */
  across: number;
  /**
   * How far along the sketch's vertical axis.
   * @unit mm
   * @default 0
   */
  up: number;
  /**
   * Keep the geometry where it is and move a copy.
   * @default false
   */
  copy?: boolean;
}

/** Copies of the selected sketch geometry in rows and columns. */
export interface SketchGridPatternOptions {
  /**
   * The points and segments of the sketch being edited that it acts on, as the file's code names them (in the editor:
   * the ones picked in the sketch, or the sketch selection).
   * @pick sketchEntities
   * @minItems 1
   */
  entities: string[];
  /**
   * The distance between columns.
   * @unit mm
   * @default 20
   */
  across: number;
  /**
   * The distance between rows.
   * @unit mm
   * @default 0
   */
  up: number;
  /**
   * How many columns, the original's included.
   * @integer
   * @minimum 1
   * @default 3
   */
  columns: number;
  /**
   * How many rows, the original's included.
   * @integer
   * @minimum 1
   * @default 1
   */
  rows: number;
}

/** The outlines of a text, added to the sketch being edited. */
export interface SketchTextOptions {
  /**
   * The words.
   * @default "Text"
   */
  text: string;
  /**
   * The height of the letters.
   * @unit mm
   * @exclusiveMinimum 0
   * @default 10
   */
  size: number;
  /**
   * The typeface: one of the editor's bundled faces (`liberation-sans`, `noto-serif`, `noto-sans-mono`, each under the
   * SIL Open Font License), or a font file in the design's folder by its path from there (`.ttf`, `.otf`, `.woff`,
   * `.woff2`).
   * @default "liberation-sans"
   * @pattern \S
   */
  font?: string;
  /**
   * Where its baseline starts, horizontally.
   * @unit mm
   * @default 0
   */
  x?: number;
  /**
   * Where its baseline starts, vertically.
   * @unit mm
   * @default 0
   */
  y?: number;
  /**
   * The baseline's angle from the sketch's horizontal.
   * @unit rad
   * @default 0
   */
  angle?: number;
}

/** The selected sketch geometry scaled about a point, or a scaled copy of it. */
export interface SketchScaleOptions {
  /**
   * The points and segments of the sketch being edited that it acts on, as the file's code names them (in the editor:
   * the ones picked in the sketch, or the sketch selection).
   * @pick sketchEntities
   * @minItems 1
   */
  entities: string[];
  /**
   * How many times larger (less than 1: smaller). Dimensions wholly within the geometry scale with it.
   * @exclusiveMinimum 0
   * @step 0.1
   * @default 2
   */
  factor: number;
  /**
   * The horizontal coordinate of the point that stays where it is.
   * @unit mm
   * @default 0
   */
  centerX: number;
  /**
   * The vertical coordinate of the point that stays where it is.
   * @unit mm
   * @default 0
   */
  centerY: number;
  /**
   * Keep the geometry and scale a copy.
   * @default false
   */
  copy?: boolean;
}

/** A curve drawn by an equation: x(t) and y(t) over a range of t, added to the sketch being edited (or changed). */
export interface SketchEquationOptions {
  /** The equation curve to change, by its id (in the editor: the one selected); absent: a new one. */
  id?: string;
  /**
   * The curve's horizontal coordinate as arithmetic of `t` (millimetres; sin, cos, sqrt, pi …).
   * @pattern \S
   * @default "30 * cos(t)"
   */
  x: string;
  /**
   * The curve's vertical coordinate as arithmetic of `t`.
   * @pattern \S
   * @default "15 * sin(t)"
   */
  y: string;
  /**
   * The first value of t.
   * @default 0
   */
  from: number;
  /**
   * The last value of t.
   * @default 6.283185307179586
   */
  to: number;
  /**
   * How many points the curve passes through, its ends included.
   * @integer
   * @minimum 3
   * @maximum 500
   * @default 48
   */
  points: number;
}

/** A 2D drawing (a DXF or an SVG file) read into the sketch being edited, at its own size in its own units. */
export interface SketchInsertDrawingOptions {
  /** The file's format. */
  format: "dxf" | "svg";
  /**
   * The file's content (in the editor: the file picked).
   * @pattern \S
   */
  text: string;
  /**
   * Where the middle of the drawing goes, horizontally; absent: where the file puts it.
   * @unit mm
   */
  x?: number;
  /**
   * Where the middle of the drawing goes, vertically; absent: where the file puts it.
   * @unit mm
   */
  y?: number;
}

/** Copies of the selected sketch geometry turned about a point. */
export interface SketchCircularPatternOptions {
  /**
   * The points and segments of the sketch being edited that it acts on, as the file's code names them (in the editor:
   * the ones picked in the sketch, or the sketch selection).
   * @pick sketchEntities
   * @minItems 1
   */
  entities: string[];
  /**
   * The centre's horizontal coordinate.
   * @unit mm
   * @default 0
   */
  centerX: number;
  /**
   * The centre's vertical coordinate.
   * @unit mm
   * @default 0
   */
  centerY: number;
  /**
   * How many there are, the original included.
   * @integer
   * @minimum 2
   * @default 6
   */
  count: number;
  /**
   * The angle the copies spread over.
   * @unit rad
   * @exclusiveMinimum 0
   * @maximum 6.283185307179586
   * @default 6.283185307179586
   */
  sweep: number;
}

/** A camera kept under a name in the document: the Views menu applies it. */
export interface SaveViewOptions {
  /**
   * The view's name in the Views menu.
   * @pattern \S
   */
  name: string;
  /**
   * The camera it keeps (in the editor: the camera of the viewport now).
   * @pick view
   */
  camera: ViewCamera;
  /** What the camera rides (in the editor: what it rides now); absent when it rides nothing. */
  ride?: ViewRide;
}
