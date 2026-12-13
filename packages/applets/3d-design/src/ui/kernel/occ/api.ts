/**
 * OpenCascade API interface.
 * This defines the contract that the OCC WASM bindings must implement.
 */

import type { Vec2, Vec3 } from "../geom";
import type { SkinEdge } from "./skin";
// The five ELEMENTARY SURFACES, as pure data. Declared in the model tier beside the intrinsic
// geometry that decides developability, and imported here as a TYPE so the kernel does not restate
// them — `payload.ts` already reaches into `model/observation` for the same reason.
import type { UnwrapSurface } from "@commandagi/3d-core/unwrap/surface";
import type { StepProduct } from "@commandagi/3d-core/step-structure";

export type ShapeHandle = number;
export type FaceHandle = number;
export type EdgeHandle = number;
export type VertexHandle = number;

/** A body's integral properties at unit density (`OccApi.getMassProperties`). */
export interface MassProperties {
  volume: number;
  surfaceArea: number;
  centerOfMass: Vec3;
  /** Row-major 3 × 3 about the centre of mass, as `getInertia`; null for a shape with no solid. */
  inertia: number[] | null;
  noInertia?: string;
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Per-vertex face-local UV (OCC surface params), for unwrapping curved faces when painting. */
  uv?: Float32Array;
  /** Per-OCC-face span into `indices`, in INDEX-ARRAY units (3 entries per triangle): face `f`'s
   *  triangles are `indices[start … start+count)`. Picking maps a hit triangle via `faceIndex*3`.
   *  `vStart`/`vCount` are the face's vertex range; `uMin..vMax` its UV bbox (for atlas packing). */
  faceGroups?: {
    start: number;
    count: number;
    vStart?: number;
    vCount?: number;
    uMin?: number;
    uMax?: number;
    vMin?: number;
    vMax?: number;
  }[];
}

/**
 * A complete NURBS curve — everything OCCT's `Geom_BSplineCurve` needs, and everything a STEP file
 * carries. This is the shape that survives a round trip; poles alone do not.
 *
 * `knots` holds the DISTINCT knot values with their `multiplicities` alongside, which is OCCT's own
 * (and STEP's) representation — not the flat repeated vector. The two are interconvertible, but the
 * distinct form is the one that states "this knot has multiplicity 3" without the reader counting.
 *
 * Validity, all of which {@link OccApi.makeNurbsEdge} enforces rather than silently repairing:
 * - `knots` strictly ascending, same length as `multiplicities`;
 * - non-periodic: Σ multiplicities = poles.length + degree + 1, first and last ≤ degree + 1;
 * - periodic: Σ multiplicities (excluding the last knot) = poles.length;
 * - `weights`, when present, one per pole and all > 0.
 */
export interface NurbsCurveSpec {
  /** Control points. NOT points on the curve — a clamped curve touches only the first and last. */
  poles: Vec3[];
  /** Per-pole weights. Omitted (or all equal) means the curve is polynomial, not rational. */
  weights?: number[];
  /** Distinct knot values, strictly ascending. */
  knots: number[];
  /** Multiplicity of each entry in `knots`. */
  multiplicities: number[];
  /** Curve degree (3 = cubic). */
  degree: number;
  /** Periodic (closed with wrap-around continuity) rather than clamped. */
  periodic?: boolean;
}

/** The operations OCCT keeps face history for. */
export type EvolveOp =
  | { op: "fuse" | "cut" | "intersect"; a: ShapeHandle; b: ShapeHandle }
  | { op: "fillet"; solid: ShapeHandle; edges: EdgeHandle[]; radius: number }
  | { op: "chamfer"; solid: ShapeHandle; edges: EdgeHandle[]; distance: number }
  | { op: "shell"; solid: ShapeHandle; faces: FaceHandle[]; thickness: number }
  | { op: "offset"; solid: ShapeHandle; distance: number }
  | { op: "translate"; shape: ShapeHandle; by: Vec3 }
  | { op: "rotate"; shape: ShapeHandle; origin: Vec3; dir: Vec3; angle: number }
  | { op: "mirror"; shape: ShapeHandle; origin: Vec3; normal: Vec3 }
  | { op: "scale"; shape: ShapeHandle; center: Vec3; factor: number };

export interface Evolution {
  result: ShapeHandle;
  modified: FaceHandle[];
  deleted: FaceHandle[];
  /** `faceHash`es of the faces the operation made. */
  generated: number[];
}

export interface OccApi {
  /**
   * A kernel failure → OCCT's words as the kernel gives them (`fillet: operation failed [CONSTRUCTION_FAILED]`), or
   * null when the value is not a kernel failure (an error of our own code keeps its own message).
   */
  describeError?(error: unknown): string | null;

  /**
   * One operation with OCCT's face history (occt-wasm's `*WithHistory`): the result, the input faces it modified and
   * deleted, and the hashes (`faceHash`) of the faces it generated. Optional: only a kernel keeps history.
   */
  evolve?(op: EvolveOp, inputFaces: FaceHandle[]): Evolution;
  /** A face's hash in `evolve`'s terms. */
  faceHash?(face: FaceHandle): number;
  /** Whether two handles name the same entity. */
  isSame?(a: ShapeHandle, b: ShapeHandle): boolean;

  // ============================================================================
  // Wire/Face Creation
  // ============================================================================

  /** Create a polygon wire from points */
  makePolygon(points: Vec3[]): ShapeHandle;

  /** Create a wire from edges */
  makeWire(edges: ShapeHandle[]): ShapeHandle;

  /** Create a face from a wire */
  makeFace(wire: ShapeHandle): ShapeHandle;

  /** Create a face from multiple wires (outer + holes) */
  makeFaceWithHoles(outerWire: ShapeHandle, innerWires: ShapeHandle[]): ShapeHandle;

  /** Create a circular wire */
  makeCircleWire(center: Vec3, normal: Vec3, radius: number): ShapeHandle;

  /** Create an arc edge */
  makeArcEdge(center: Vec3, start: Vec3, end: Vec3, normal: Vec3): ShapeHandle;

  /** Create a line edge */
  makeLineEdge(start: Vec3, end: Vec3): ShapeHandle;

  /**
   * Create a B-spline wire through a set of points.
   * Uses GeomAPI_PointsToBSpline to fit a smooth C2 curve through the points.
   * @param points - Ordered 3D points the curve passes through
   * @param closed - If true, close the curve by repeating the first point
   */
  makeBSplineWire(points: Vec3[], closed?: boolean): ShapeHandle;

  /**
   * A single B-spline EDGE through the points — the composable form, for a loop that mixes a curve
   * with lines and arcs (`makeBSplineWire` wraps this when the curve is the whole loop).
   *
   * Throws rather than degrading to a polygon: a caller that asked for a smooth edge and silently
   * received a faceted one has no way to tell, and every downstream operation inherits the facets.
   *
   * This one FITS a curve through points it must pass through. When the curve is already defined —
   * poles, knots, weights — use {@link makeNurbsEdge}, which builds it exactly instead of
   * re-approximating it.
   */
  makeBSplineEdge(points: Vec3[], closed?: boolean): ShapeHandle;

  /**
   * An EXACT NURBS edge from a full curve definition.
   *
   * The difference from {@link makeBSplineEdge} is the difference between authoring and fitting. A fit
   * takes points the curve must interpolate and solves for poles; this takes the poles, the knot
   * vector and the weights and builds precisely that curve. Only the second form can carry an
   * imported STEP curve through unchanged, or represent an exact conic — a circle is a rational
   * quadratic with weight cos(θ/2) at its middle pole, and no non-rational fit reproduces it.
   */
  makeNurbsEdge(spec: NurbsCurveSpec): ShapeHandle;

  /** {@link makeNurbsEdge}, wrapped as a single-edge wire. */
  makeNurbsWire(spec: NurbsCurveSpec): ShapeHandle;

  /**
   * A Bezier edge from its control polygon. `weights` makes it rational; omitted, it is polynomial.
   * The curve interpolates only the first and last pole.
   */
  makeBezierEdge(poles: Vec3[], weights?: number[]): ShapeHandle;

  /**
   * An exact ELLIPSE edge — a conic, not an approximation of one.
   *
   * `majorAxis` is projected onto the plane defined by `normal`, so a caller may pass any direction
   * that is not parallel to the normal. Omitting the angles gives the closed ellipse; supplying them
   * gives an elliptical ARC swept CCW about `normal` from `startAngle` to `endAngle`, both measured
   * from the major axis in the ellipse's own parameterization.
   */
  makeEllipseEdge(
    center: Vec3,
    normal: Vec3,
    majorAxis: Vec3,
    majorRadius: number,
    minorRadius: number,
    startAngle?: number,
    endAngle?: number,
  ): ShapeHandle;

  /** The closed ellipse of {@link makeEllipseEdge}, wrapped as a wire. */
  makeEllipseWire(
    center: Vec3,
    normal: Vec3,
    majorAxis: Vec3,
    majorRadius: number,
    minorRadius: number,
  ): ShapeHandle;

  // ============================================================================
  // Primitive Solids (Direct solid creation)
  // ============================================================================

  /** Create a box (rectangular prism) centered at a point */
  makeBox(center: Vec3, dimensions: Vec3): ShapeHandle;

  /** Create a cylinder */
  makeCylinder(center: Vec3, axis: Vec3, radius: number, height: number): ShapeHandle;

  /** Create a sphere */
  makeSphere(center: Vec3, radius: number): ShapeHandle;

  /** Create a cone (or truncated cone if radius2 > 0) */
  makeCone(center: Vec3, axis: Vec3, radius1: number, radius2: number, height: number): ShapeHandle;

  // ============================================================================
  // Transform Operations
  // ============================================================================

  /** Translate a shape by a vector */
  translate(shape: ShapeHandle, vector: Vec3): ShapeHandle;

  /** Rotate a shape around an axis */
  rotate(shape: ShapeHandle, axisOrigin: Vec3, axisDir: Vec3, angleRad: number): ShapeHandle;

  /**
   * The shape at a rigid motion (a 3 × 4 row-major matrix, `../../model/instances.ts` `Rigid`), as a location over the
   * same topology: no geometry is copied. An assembly that places one file many times holds it once.
   */
  located?(shape: ShapeHandle, motion: readonly number[]): ShapeHandle;

  /** Scale a shape uniformly from a center point */
  scale(shape: ShapeHandle, center: Vec3, factor: number): ShapeHandle;

  // ============================================================================
  // Primary Operations (Sketch -> Solid)
  // ============================================================================

  /** Extrude a face along a direction */
  extrude(face: ShapeHandle, direction: Vec3, depth: number): ShapeHandle;

  /** Revolve a face around an axis */
  revolve(face: ShapeHandle, axisOrigin: Vec3, axisDir: Vec3, angleRad: number): ShapeHandle;

  /** Sweep a profile along a path */
  sweep(profile: ShapeHandle, path: ShapeHandle): ShapeHandle;

  /**
   * Enhanced sweep with additional options.
   * @param profile - The profile (face or wire) to sweep
   * @param path - The path (wire or edge) to sweep along
   * @param options - Optional parameters for the sweep
   */
  sweepWithOptions(
    profile: ShapeHandle,
    path: ShapeHandle,
    options?: {
      /** Create solid (true) or shell (false). Default: true */
      solid?: boolean;
      /** Transition mode for corners: "transformed", "right", or "round" */
      transition?: "transformed" | "right" | "round";
      /**
       * How the profile turns along the path. "fixed" (the default): corrected Frenet, least twist. "frenet": the
       * path's own Frenet trihedron; along a helix that is a screw motion of the profile.
       */
      trihedron?: "fixed" | "frenet";
    },
  ): ShapeHandle;

  /**
   * A profile face swept along a spine with its frame chosen (BRepOffsetAPI_MakePipeShell, the profile where it is
   * drawn, ends capped): "minimal" (corrected Frenet), "frenet", "up" (the binormal stays `up`) or "guide" (the frame
   * points at the `guide` wire). A face with holes sweeps each wire on its own: the outer solid less the holes'.
   */
  sweepFramed(
    face: ShapeHandle,
    spine: ShapeHandle,
    frame: { mode: "minimal" | "frenet" | "up" | "guide"; up?: Vec3; guide?: ShapeHandle },
    /** At a sharp corner of the spine: "mitre" cuts each side on the plane that halves the corner (RightCorner). */
    corners?: "mitre",
  ): ShapeHandle;

  /** Loft between multiple profiles */
  loft(profiles: ShapeHandle[]): ShapeHandle;

  /**
   * A solid skin through three or more sections of lines and arcs, each a closed loop of as many edges as the others
   * (`./skin.ts`): one B-spline face per edge, cubic across the sections; `caps` are the first and last sections' faces.
   */
  skin?(sections: SkinEdge[][], caps: [ShapeHandle, ShapeHandle]): ShapeHandle;

  /**
   * Enhanced loft with additional options.
   * @param profiles - The profiles (wires or faces) to loft between
   * @param options - Optional parameters for the loft
   */
  loftWithOptions(
    profiles: ShapeHandle[],
    options?: {
      /** Create solid (true) or shell (false). Default: true */
      solid?: boolean;
      /** Use ruled surfaces (straight lines between profiles). Default: false */
      ruled?: boolean;
      /** Close the loft (connect last to first). Default: false */
      closed?: boolean;
      /** Guide curves to control the loft shape */
      guides?: ShapeHandle[];
    },
  ): ShapeHandle;

  // ============================================================================
  // Boolean Operations
  // ============================================================================

  /** Union of two shapes */
  fuse(a: ShapeHandle, b: ShapeHandle): ShapeHandle;

  /** Subtraction: a - b */
  cut(a: ShapeHandle, b: ShapeHandle): ShapeHandle;

  /** Intersection of two shapes */
  intersect(a: ShapeHandle, b: ShapeHandle): ShapeHandle;

  // ============================================================================
  // Modification Operations
  // ============================================================================

  /** Fillet edges */
  fillet(shape: ShapeHandle, edges: EdgeHandle[], radius: number): ShapeHandle;

  /** Variable-radius fillet: radius transitions from radius1 to radius2 along each edge. */
  filletVariable(
    shape: ShapeHandle,
    edges: EdgeHandle[],
    radius1: number,
    radius2: number,
  ): ShapeHandle;

  /**
   * Full-round fillet: replace a narrow strip face with a rolling-ball blend
   * tangent to its two neighbours. Fillets the strip's two long edges with
   * radius = half the strip width so the blends meet and consume the face.
   */
  fullRoundFillet(shape: ShapeHandle, face: FaceHandle): ShapeHandle;

  /** Chamfer edges */
  chamfer(shape: ShapeHandle, edges: EdgeHandle[], distance: number): ShapeHandle;

  /**
   * Asymmetric (two-distance) chamfer: distance1 is measured from a reference
   * face auto-picked per edge, distance2 from the adjacent face.
   */
  chamferTwoDist(
    shape: ShapeHandle,
    edges: EdgeHandle[],
    distance1: number,
    distance2: number,
  ): ShapeHandle;

  /**
   * Direct-modeling "delete face": remove the given faces and let the kernel
   * heal the body by extending/reconnecting the neighbours (e.g. erase a hole,
   * fillet, chamfer or boss). Uses BRepAlgoAPI_Defeaturing.
   */
  removeFaces(shape: ShapeHandle, faces: FaceHandle[]): ShapeHandle;

  /**
   * Sheet-metal edge flange: build a flange wall off a straight boundary edge
   * of a thin (sheet) body. The wall extends outward from the body for `length`
   * with the sheet thickness, bent up by `angleRad` (90° = perpendicular wall)
   * about the edge. Thickness is auto-derived from the body if not given.
   * Returns the flange as an independent solid — fuse it onto the body.
   */
  sheetFlange(
    shape: ShapeHandle,
    edge: EdgeHandle,
    length: number,
    angleRad: number,
    thickness?: number,
    bendRadius?: number,
  ): ShapeHandle;

  /**
   * Flat (coplanar) tab extending `length` outward from a sheet edge — the
   * unfolded form of a flange. Returns an independent solid to fuse onto the
   * flat base for a flat pattern.
   */
  sheetFlatTab(
    shape: ShapeHandle,
    edge: EdgeHandle,
    length: number,
    thickness?: number,
  ): ShapeHandle;

  /**
   * The bend `sheetFlange` makes at this edge with the same arguments: its hinge axis, signed angle, outward
   * direction, thickness and inner radius. A flat pattern unfolds a flange's wall by the inverse rotation.
   */
  sheetBend(
    shape: ShapeHandle,
    edge: EdgeHandle,
    angleRad: number,
    thickness?: number,
    bendRadius?: number,
  ): SheetBend;

  /**
   * The shape with each set of faces that lie on one surface merged into one face (and edges on one curve into one
   * edge): what a fuse of coplanar pieces leaves split, made whole.
   */
  unifyFaces(shape: ShapeHandle): ShapeHandle;

  /**
   * Build a smooth dome (bulge) on a planar face. Lofts the face boundary
   * through circular-arc profile rings up to an apex `height` along the face
   * normal (negative = inward dimple). Returns the dome as an independent solid
   * — fuse it onto the body. `rings` controls smoothness (default 6).
   */
  dome(face: FaceHandle, height: number, rings?: number): ShapeHandle;

  /**
   * Offset an entire solid uniformly (positive grows, negative shrinks),
   * returning the offset solid. Uses BRepOffsetAPI_MakeOffsetShape.
   */
  offsetShape(shape: ShapeHandle, distance: number): ShapeHandle;

  /** Shell (hollow out) a shape */
  shell(shape: ShapeHandle, facesToRemove: FaceHandle[], thickness: number): ShapeHandle;

  /**
   * Apply draft (taper) angle to faces of a solid.
   * Uses BRepOffsetAPI_DraftAngle.
   */
  draft(
    shape: ShapeHandle,
    faces: FaceHandle[],
    neutralNormal: Vec3,
    neutralOrigin: Vec3,
    angleRad: number,
    pullDirection: Vec3,
  ): ShapeHandle;

  /**
   * Split a solid with a tool shape (face or solid).
   * Uses BRepAlgoAPI_Splitter.
   */
  split(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle;

  /**
   * Get individual solid shapes from a compound.
   */
  getSolids(shape: ShapeHandle): ShapeHandle[];

  /**
   * OCCT's own validity verdict (`BRepCheck_Analyzer` with geometry checks). A kernel's word only: the
   * geometry conformance suite checks validity independently as well.
   */
  checkShape(shape: ShapeHandle): boolean;

  /**
   * Get bounding box of a shape.
   */
  getBoundingBox(shape: ShapeHandle): { min: Vec3; max: Vec3 };

  /**
   * Get face center and normal as a combined info object.
   */
  getFaceInfo(face: FaceHandle): { center: Vec3; normal: Vec3; area: number };

  /**
   * Thicken a surface/face to create a solid.
   * Uses BRepOffsetAPI_MakeThickSolid or BRepOffset_MakeOffset.
   * @param thickness1 - Offset in the normal direction
   * @param thickness2 - Offset in the anti-normal direction (0 = one-sided)
   */
  thicken(shape: ShapeHandle, thickness1: number, thickness2: number): ShapeHandle;

  /**
   * Offset selected faces of a solid by a specified distance.
   * Uses BRepOffsetAPI_MakeOffsetShape.
   */
  offsetFaces(shape: ShapeHandle, faces: FaceHandle[], distance: number): ShapeHandle;

  /**
   * Create a compound from multiple shapes.
   */
  makeCompound(shapes: ShapeHandle[]): ShapeHandle;

  /**
   * General boolean operation.
   */
  boolean(
    operation: "union" | "subtract" | "intersect",
    a: ShapeHandle,
    b: ShapeHandle,
  ): ShapeHandle;

  // ============================================================================
  // Topology Queries
  // ============================================================================

  /** Get all faces of a shape */
  getFaces(shape: ShapeHandle): FaceHandle[];

  /** Get all edges of a shape */
  getEdges(shape: ShapeHandle): EdgeHandle[];

  /** Get all vertices of a shape */
  getVertices(shape: ShapeHandle): VertexHandle[];

  /** Get the bounding box of a shape */
  getBounds(shape: ShapeHandle): { min: Vec3; max: Vec3 };

  /** Get top-level shapes from a compound or the shape itself */
  getTopLevelShapes(shape: ShapeHandle): ShapeHandle[];

  // ============================================================================
  // Geometry Queries
  // ============================================================================

  /** Get center point of a face */
  faceCenter(face: FaceHandle): Vec3;

  /** Get normal vector of a face */
  faceNormal(face: FaceHandle): Vec3;

  /** Get surface area of a face */
  faceArea(face: FaceHandle): number;

  /** Get midpoint of an edge */
  edgeMidpoint(edge: EdgeHandle): Vec3;

  /** Get length of an edge */
  edgeLength(edge: EdgeHandle): number;

  /** Get position of a vertex */
  vertexPosition(vertex: VertexHandle): Vec3;

  // ============================================================================
  // Edge Type Detection
  // ============================================================================

  /**
   * Get the type of curve that defines an edge.
   * @returns The edge type, or "unknown" if the type cannot be determined
   */
  getEdgeType(edge: EdgeHandle): EdgeType;

  /**
   * Get detailed geometry data for an edge based on its type.
   * Returns additional parameters depending on the edge type.
   */
  getEdgeGeometryData(edge: EdgeHandle): EdgeGeometryData;

  /**
   * Sample an edge into a polyline of world-space points by uniform parameter
   * subdivision. Returns `segments + 1` points (so a value of 32 yields 33
   * points). Robust for any curve type — used by "project geometry" to flatten
   * arbitrary edges onto a sketch plane.
   */
  discretizeEdge(edge: EdgeHandle, segments: number): Vec3[];

  // ============================================================================
  // Face Type Detection
  // ============================================================================

  /**
   * Get the type of surface that defines a face.
   * @returns The face type, or "unknown" if the type cannot be determined
   */
  getFaceType(face: FaceHandle): FaceType;

  /**
   * Get detailed geometry data for a face based on its type.
   * Returns additional parameters depending on the face type.
   */
  getFaceGeometryData(face: FaceHandle): FaceGeometryData;

  // ============================================================================
  // Face UV Parameter Methods
  // ============================================================================

  /**
   * Get the surface normal at a specific UV parameter on a face.
   * Uses BRepAdaptor_Surface.D1 and cross product of partial derivatives.
   */
  getFaceNormalAtUV(face: FaceHandle, u: number, v: number): Vec3;

  /**
   * Project a 3D point onto a face, returning the UV parameters.
   * Uses ShapeAnalysis_Surface.ValueOfUV.
   * Returns null if the point cannot be projected onto the face.
   */
  projectPointToFaceUV(face: FaceHandle, point: Vec3): { u: number; v: number } | null;

  /**
   * Evaluate a face surface at UV parameters, returning the 3D point.
   * Uses BRepAdaptor_Surface.D0.
   */
  evaluateFaceAtUV(face: FaceHandle, u: number, v: number): Vec3;

  // ============================================================================
  // Meshing
  // ============================================================================

  /**
   * Tessellate shape into triangles. `angularDeflection` (radians) defaults to twice the linear deflection's number,
   * which suits parts of tens of millimetres; a very small part needs it given, or its curved faces get millions of
   * triangles.
   */
  mesh(shape: ShapeHandle, deflection: number, angularDeflection?: number): MeshData;

  // ============================================================================
  // Import/Export
  // ============================================================================

  /**
   * Export shapes to STEP format (ISO 10303-21).
   * Returns STEP file content as a string, or null on error.
   *
   * @param shapes - Array of shape handles to export
   * @param asCompound - If true and multiple shapes, export as a compound
   */
  exportSTEP(shapes: ShapeHandle[], asCompound?: boolean): string | null;

  /**
   * Export products and their occurrences (`@commandagi/3d-core/step-structure`): each product written once, each use
   * of it an occurrence with its name and placement, each product named and numbered. `shapeOf`: a part's body's shape.
   */
  exportStepProducts(root: StepProduct, shapeOf: (body: string) => ShapeHandle): string | null;

  /**
   * Export a single shape to STEP format.
   * Convenience method for exporting a single shape.
   */
  exportShapeToSTEP(shape: ShapeHandle): string | null;

  /**
   * Export shapes to IGES format (5.3, millimetres; each solid as a BRep solid, entity 186).
   * Returns IGES file content as a string, or null on error / empty input.
   *
   * @param shapes - Array of shape handles to export
   */
  exportIGES(shapes: ShapeHandle[]): string | null;

  /**
   * Import shapes from STEP format (ISO 10303-21).
   * Returns array of shape handles for imported geometry.
   *
   * @param fileContent - STEP file content: its text, or its bytes (a placed file as read, handed to the kernel without
   *   being decoded into a string: a STEP file may be tens of megabytes)
   * @returns Array of shape handles, empty array on error
   */
  importSTEP(fileContent: string | Uint8Array): ShapeHandle[];

  /**
   * Import shapes from IGES format: one per shape the file's roots transfer to.
   *
   * @param fileContent - IGES file content: its text, or its bytes
   * @returns Array of shape handles, empty array on error
   */
  importIGES(fileContent: string | Uint8Array): ShapeHandle[];

  /**
   * Import the shape of an OpenCASCADE BRep file (the text `BRepTools::Write` writes; a FreeCAD document stores each
   * object's shape as one).
   *
   * @param fileContent - BRep file content as a string
   * @returns One shape handle, or an empty array on error
   */
  importBREP(fileContent: string): ShapeHandle[];

  /**
   * A shape's BRep text (`BRepTools::Write`), without its triangles: what `importBREP` reads back as the same shape. A
   * placed document's build is kept so (`../../model/placed-builds.ts`). Null on error.
   */
  exportBREP?(shape: ShapeHandle): string | null;

  /**
   * A shape in binary BRep (`BinTools::Write`), whole: with the triangulations a step left on it. Text holds 15
   * significant digits, so a vertex at 15.046999999999999 reads back at 15.047; binary holds each number as it is. And a
   * fillet's tolerance update reads the triangulations an earlier step left (the SO-101 shoulder's `backRound`): a body
   * read without them is filleted to other tolerances. What the frontier keeps (`../../model/frontier.ts`). Our occt-wasm
   * build (5.7.1-commandagi.4) writes a triangulation's normals too, and each location as its scale, form, matrix and
   * translation (record type 3, which a stock BinTools refuses). Null on error.
   */
  exportBREPBinary?(shape: ShapeHandle): Uint8Array | null;

  /**
   * The one shape binary BRep describes (`exportBREPBinary`), or an empty array on error. Exact in our occt-wasm build:
   * each direction, axis system and transformation holds the bits written (stock BinTools normalises a direction and
   * computes an axis system's X and Y again; scripts/workbench/occt-wasm/BinTools_Exact.hxx).
   */
  importBREPBinary?(bytes: Uint8Array): ShapeHandle[];

  /**
   * A STEP or IGES file's root shapes as BRep text, as `importSTEP` and `importIGES` read them (each root is then one
   * `importBREP`): what a source built in another kernel worker hands over (`../../model/sources.ts`). Empty on error.
   */
  translateFile?(format: "step" | "iges", fileContent: string): string[];

  // ============================================================================
  // 2D Projection (for Drawing Views)
  // ============================================================================

  /**
   * Project a 3D shape to 2D for technical drawings using HLR (Hidden Line Removal).
   * Returns categorized 2D edges (visible, hidden, silhouette).
   *
   * @param shape - The 3D shape to project
   * @param viewDir - From the model toward the viewer (the sense of `@commandagi/3d-core/drawing-render` VIEW_FRAMES: the front view is [0, -1, 0]); x in the view is upDir × viewDir
   * @param upDir - Up direction vector for the view
   * @param scale - Scale factor (default 1.0)
   */
  projectTo2D(shape: ShapeHandle, viewDir: Vec3, upDir: Vec3, scale?: number): ProjectionResult;

  /**
   * Create a section view by cutting a shape with a plane and projecting the result.
   * Returns the projected edges including the section cut line.
   *
   * @param shape - The 3D shape to section
   * @param planeOrigin - Origin point of the section plane
   * @param planeNormal - Normal vector of the section plane
   * @param viewDir - From the model toward the viewer, as in {@link projectTo2D}
   * @param upDir - Up direction for the view
   * @param scale - Scale factor (default 1.0)
   */
  projectSection(
    shape: ShapeHandle,
    planeOrigin: Vec3,
    planeNormal: Vec3,
    viewDir: Vec3,
    upDir: Vec3,
    scale?: number,
  ): ProjectionResult;

  /**
   * The edges where a plane cuts a shape: the curves a sketch on that plane intersects the model in. The edges are the
   * kernel's own (a line stays a line, a circle a circle), new shapes the caller frees, or makes inside
   * {@link withTemporaryShapes}. Empty when the plane misses the shape.
   */
  sectionEdges(shape: ShapeHandle, planeOrigin: Vec3, planeNormal: Vec3): EdgeHandle[];

  // ============================================================================
  // Pattern and Mirror Operations
  // ============================================================================

  /**
   * Mirror a shape across a plane.
   * @param shape - The shape to mirror
   * @param planeOrigin - A point on the mirror plane
   * @param planeNormal - Normal vector of the mirror plane
   * @returns The mirrored shape
   */
  mirror(shape: ShapeHandle, planeOrigin: Vec3, planeNormal: Vec3): ShapeHandle;

  /**
   * Fuse multiple shapes into one compound shape.
   * @param shapes - Array of shapes to fuse together
   * @returns The fused compound shape
   */
  fuseMultiple(shapes: ShapeHandle[]): ShapeHandle;

  /**
   * Subtract every tool from `a` in one boolean: what a pattern of cuts takes. The same solid as cutting them one
   * after another, without intersecting each tool with a result that has grown by every tool before it.
   */
  cutMultiple(a: ShapeHandle, tools: ShapeHandle[]): ShapeHandle;

  /**
   * Create a compound shape without boolean fusion (maintains separate bodies).
   * @param shapes - Array of shapes to combine
   * @returns The compound shape
   */
  makeCompound(shapes: ShapeHandle[]): ShapeHandle;

  // ============================================================================
  // Surface Modeling Operations
  // ============================================================================

  /**
   * A FACE ON A PARAMETRIC SURFACE, bounded by a ring given in that surface's OWN `(u, v)`.
   *
   * Every edge of the boundary is a straight line in PARAMETER space, so a constant-`v` edge on a
   * cylinder is an exact circular arc, a sloped one an exact helical arc, and the boundary is a curve
   * ON the surface rather than a chord across it. `UnwrapSurface`'s five kinds map onto OCCT's
   * elementary surfaces with the SAME parameterization (`model/unwrap/surface.ts` documents each
   * one), so a chart of an unwrapped sketch plane and a datum plane are built by the same call.
   *
   * This REPLACED `makeCylindricalPatch`, which was this operation restricted to one surface kind.
   * A conductor crossing a moulded corner runs over planes and fillets alike, and a cylinder-only
   * primitive would have forced exactly the special case the decomposition deletes.
   *
   * `side` is which of the surface's two normals material grows along when the face is thickened:
   * `+1` for `Su x Sv`, `-1` for its opposite. The face is RETURNED ORIENTED so that
   * `thicken(patch, t, 0)` puts the solid there — measured, because `MakeThickSolidBySimple` grows a
   * face on the side its normal points AWAY from, and a caller reading `thickness1`'s name would
   * build the material on the wrong side of the part.
   *
   * @param outer - The closed outer boundary in surface parameters; the closing edge is implied.
   * @param holes - Closed inner boundaries, each wholly inside `outer`, cut from the face.
   */
  makeSurfacePatch(
    surface: UnwrapSurface,
    outer: readonly Vec2[],
    holes: readonly (readonly Vec2[])[],
    side: 1 | -1,
  ): ShapeHandle;

  /**
   * Create a helix edge (3D curve) for use as a sweep path.
   * Uses Geom_CylindricalSurface + 2D line to generate a helix on the surface.
   *
   * @param axisOrigin - Origin of the helix axis
   * @param axisDir - Direction of the helix axis (normalized)
   * @param refDir - Where angle 0 points; the helix STARTS at `axisOrigin + refDir * radius`, so a
   *                 caller that placed a swept profile at a known point can name that point here
   * @param radius - Helix radius
   * @param pitch - Distance per revolution along the axis
   * @param height - Total height of the helix
   * @param rightHanded - true for right-handed (CCW), false for left-handed (CW)
   * @param taperAngleRad - Taper angle in radians (0 = cylindrical)
   * @returns Wire handle for the helix
   */
  makeHelixWire(
    axisOrigin: Vec3,
    axisDir: Vec3,
    refDir: Vec3,
    radius: number,
    pitch: number,
    height: number,
    rightHanded: boolean,
    taperAngleRad: number,
  ): ShapeHandle;

  // ============================================================================
  // Memory Management
  // ============================================================================

  /** Run synchronous work whose result contains no native handles. Every new native shape and
   * temporary is released on success or failure; previously existing geometry is preserved.
   * Native kernels provide this capability; observation-only adapters do not allocate shapes.
   */
  withTemporaryShapes?<T>(operation: () => T): T;

  /** Free a shape from memory */
  freeShape(shape: ShapeHandle): void;

  /**
   * A shape's twin: new topology over the shape's own curves and surfaces (`twin.cpp` of our occt-wasm build), which a
   * later operation on the shape does not reach. OCCT's booleans and fillets change their argument's topology in place
   * (they raise its edges' tolerances and add pcurves), so a shape kept for later (the feature cache's) is a twin.
   * Neither OCCT's copy (it gives each use of a curve or a surface its own) nor a BRep read back (it writes an axis's
   * zero with a sign) builds on as the shape does.
   */
  twinShape(shape: ShapeHandle): ShapeHandle;

  // ============================================================================
  // Measurement Operations
  // ============================================================================

  /**
   * Measure the minimum distance between two shapes.
   * Works with any shape types (solid, face, edge, vertex).
   * @returns The minimum distance in model units (mm)
   */
  measureDistance(shape1: ShapeHandle, shape2: ShapeHandle): number;

  /**
   * Measure the angle between two faces (in radians).
   * Returns the angle between the face normals at their closest points.
   * @returns Angle in radians
   */
  measureAngle(face1: FaceHandle, face2: FaceHandle): number;

  /**
   * Measure the radius of a circular edge or cylindrical/spherical face.
   * @returns Radius in model units (mm)
   */
  measureRadius(shape: ShapeHandle): number;

  /**
   * Get the volume of a solid shape.
   * @returns Volume in cubic model units (mm^3)
   */
  getVolume(shape: ShapeHandle): number;

  /**
   * Get the total surface area of a shape.
   * @returns Surface area in square model units (mm^2)
   */
  getSurfaceArea(shape: ShapeHandle): number;

  /**
   * Get the axis-aligned bounding box of a shape.
   * @returns min and max corners of the bounding box
   */
  getBoundingBox(shape: ShapeHandle): { min: Vec3; max: Vec3 };

  /**
   * Get the center of mass (centroid) of a shape.
   * For solids, this is the volumetric centroid.
   * For surfaces/shells, this is the surface centroid.
   * @returns Center of mass coordinates
   */
  getCenterOfMass(shape: ShapeHandle): Vec3;

  /**
   * The matrix of inertia of a solid about its centre of mass, for a density of 1: mm⁵, row-major 3 × 3, the products
   * as the tensor holds them (Ixy = −∫xy dV). Times a density (kg/mm³) it is kg·mm².
   */
  getInertia(shape: ShapeHandle): number[];

  /**
   * `getVolume`, `getSurfaceArea`, `getCenterOfMass` and `getInertia` at once, each the number its own call gives; a
   * shape with no solid has no inertia and says why (`noInertia`).
   */
  getMassProperties(shape: ShapeHandle): MassProperties;

  /**
   * Get the closest points between two shapes.
   * @returns The closest point on each shape
   */
  getClosestPoints(shape1: ShapeHandle, shape2: ShapeHandle): { point1: Vec3; point2: Vec3 };

  /**
   * Measure the length of an edge or wire.
   * @returns Length in model units (mm)
   */
  measureLength(shape: ShapeHandle): number;

  /**
   * A point on a face, inside its boundary: the centre of the largest triangle of its tessellation, moved onto the
   * surface. A face's centroid ({@link faceCenter}) can lie off the face (a ring's, a cylinder wall's).
   */
  pointOnFace(face: FaceHandle): Vec3;

  /**
   * The distance from a point to the nearest face of a shape: 0 on its boundary, positive inside a solid as well as
   * outside it. ({@link measureDistance} to a solid is 0 everywhere inside.)
   * @returns Distance in model units (mm)
   */
  distanceToBoundary(shape: ShapeHandle, point: Vec3): number;

  // ============================================================================
  // Offset and Thick Solid Operations (for Conformal Coating)
  // ============================================================================

  /**
   * Create an offset surface/shell from a shape.
   * Offsets all faces by a constant distance along their normals.
   * Uses BRepOffsetAPI_MakeOffsetShape internally.
   *
   * @param shape - The shape to offset (solid, shell, or face)
   * @param offset - Offset distance (positive = outward, negative = inward)
   * @param tolerance - Geometric tolerance (default: 0.001)
   * @param mode - Join mode for offset corners
   * @returns The offset shape, or null if operation fails
   */
  makeOffsetShape?(
    shape: ShapeHandle,
    offset: number,
    tolerance?: number,
    mode?: OffsetJoinMode,
  ): ShapeHandle | null;

  /**
   * Create a thick solid by adding material to faces.
   * Similar to shell but adds material instead of removing it.
   * Uses BRepOffsetAPI_MakeThickSolid internally.
   *
   * @param shape - The base solid shape
   * @param facesToOffset - Faces to offset (empty = all faces)
   * @param thickness - Thickness to add (positive = outward)
   * @param tolerance - Geometric tolerance (default: 0.001)
   * @param mode - Join mode for corners
   * @returns The thickened shape, or null if operation fails
   */
  makeThickSolid?(
    shape: ShapeHandle,
    facesToOffset: FaceHandle[],
    thickness: number,
    tolerance?: number,
    mode?: OffsetJoinMode,
  ): ShapeHandle | null;

  /**
   * Create an offset wire at a given distance from the original.
   * Useful for creating mask openings/expansions.
   * Uses BRepOffsetAPI_MakeOffset internally.
   *
   * @param wire - The wire to offset
   * @param offset - Offset distance (positive = outward for CCW wires)
   * @param joinType - How to join corners
   * @returns The offset wire, or null if operation fails
   */
  makeOffsetWire?(wire: ShapeHandle, offset: number, joinType?: OffsetJoinMode): ShapeHandle | null;

  /**
   * Create a pipe shell by sweeping a profile along a spine.
   * The profile is kept perpendicular to the spine throughout.
   * Uses BRepOffsetAPI_MakePipeShell internally.
   *
   * @param spine - The path to sweep along (wire or edge)
   * @param profile - The profile to sweep (wire or edge)
   * @param options - Additional pipe options
   * @returns The pipe shell shape, or null if operation fails
   */
  makePipeShell?(
    spine: ShapeHandle,
    profile: ShapeHandle,
    options?: PipeShellOptions,
  ): ShapeHandle | null;

  /**
   * Create a blend (rolling ball fillet) between two faces.
   * Useful for smooth transitions between coating and substrate.
   *
   * @param shape - The shape containing the faces
   * @param face1 - First face
   * @param face2 - Second face
   * @param radius - Blend radius
   * @returns The blended shape, or null if operation fails
   */
  makeBlend?(
    shape: ShapeHandle,
    face1: FaceHandle,
    face2: FaceHandle,
    radius: number,
  ): ShapeHandle | null;

  /**
   * Drape a profile onto a surface using projection.
   * Projects the profile down onto the target surface and creates a face.
   * Useful for conformal coating that follows underlying topology.
   *
   * @param profile - The 2D profile wire to drape
   * @param targetSurface - The surface to drape onto
   * @param projectionDir - Direction of projection (typically [0,0,-1] for top-down)
   * @returns The draped face, or null if operation fails
   */
  drapeOntoSurface?(
    profile: ShapeHandle,
    targetSurface: ShapeHandle,
    projectionDir: Vec3,
  ): ShapeHandle | null;

  /**
   * Extract the top/bottom face(s) of a solid based on normal direction.
   * Useful for getting the surface to drape coatings onto.
   *
   * @param shape - The solid shape
   * @param normalDir - The normal direction to match (e.g., [0,0,1] for top faces)
   * @param tolerance - Angular tolerance in radians (default: 0.1)
   * @returns Array of faces matching the normal direction
   */
  getFacesByNormal?(shape: ShapeHandle, normalDir: Vec3, tolerance?: number): FaceHandle[];

  /**
   * Sew faces/shells into one shell, and close it into a SOLID when the sewn shell is closed.
   *
   * This is what turns a bag of quads into a body — a subdivision cage's refined faces, a set of
   * draped patches. It was declared optional and implemented NOWHERE, so `occ.sewShapes` was always
   * `undefined`: every sculpt-mode `subdivBody` fell through to a compound of loose faces, which is a
   * face soup with no volume that renders exactly like the solid it is not.
   *
   * @param shapes - Faces or shells to sew together
   * @param tolerance - Sewing tolerance (default: 0.001)
   * @returns The sewn solid (closed shell) or shell; null when nothing sewed
   */
  sewShapes(shapes: ShapeHandle[], tolerance?: number): ShapeHandle | null;

  /**
   * The shape with every face's openings filled: each face rebuilt on its own surface within its outer boundary alone
   * (its inner wires taken away), the faces sewn back together. What an untrim of a surface does.
   */
  untrimFaces?(shape: ShapeHandle): ShapeHandle;

  /**
   * The face continued past one of its sides (`edge`) by `distance` along its own surface: the natural extension, a
   * face of its own that shares the edge.
   */
  extensionFace?(face: FaceHandle, edge: EdgeHandle, distance: number): ShapeHandle;

  /** A face that fills a closed wire which need not lie in one plane (BRepOffsetAPI_MakeFilling over its edges). */
  fillWire?(wire: ShapeHandle): ShapeHandle;

  /**
   * Which side of a surface a point is on: its distance from the surface's nearest face, signed by that face's normal
   * at the nearest point (+: the side the normal points to).
   */
  sideOf?(point: Vec3, surface: ShapeHandle): number;

  /** The edges of a shape that bound one face only (a surface's open edges); a seam, bounding its face twice, is not one. */
  openEdges?(shape: ShapeHandle): EdgeHandle[];

  /** Whether a point, moved onto a face's surface (its nearest point there), lies within the face's boundary. */
  overFace?(face: FaceHandle, point: Vec3): boolean;

  /** How far a point is from a shape (its nearest point). */
  distanceToPoint?(shape: ShapeHandle, point: Vec3): number;

  /** A wire swept along a spine with no end caps (BRepOffsetAPI_MakePipe): the walls a surface sweep makes. */
  pipeSurface?(wire: ShapeHandle, spine: ShapeHandle): ShapeHandle;

  // ============================================================================
  // Ray Casting (for Conformal Projection)
  // ============================================================================

  /**
   * Cast a ray against a shape and return all intersection points.
   * Uses BRepIntCurveSurface_Inter internally.
   *
   * @param rayOrigin - Origin point of the ray
   * @param rayDirection - Direction vector of the ray (will be normalized)
   * @param shape - The shape to test against
   * @returns Array of ray cast hits, sorted by distance from origin
   */
  rayCast?(rayOrigin: Vec3, rayDirection: Vec3, shape: ShapeHandle): RayCastHit[];

  /**
   * Get the position of a vertex.
   * @param vertex - Vertex handle
   * @returns Position as [x, y, z]
   */
  getVertexPosition?(vertex: VertexHandle): Vec3;

  /**
   * Create an arc edge from 3 points (start, midpoint on arc, end).
   * Useful for reconstructing arcs after vertex projection.
   *
   * @param start - Start point
   * @param mid - A point on the arc (typically the original arc midpoint)
   * @param end - End point
   * @returns Edge handle for the arc
   */
  makeArcEdge3Points?(start: Vec3, mid: Vec3, end: Vec3): ShapeHandle;
}

/**
 * The names a STEP file carries (its `PRODUCT` records): one per shape, in the shapes' order, and the assembly they
 * are components of. With `assembly` and more than one shape, the file is that assembly with one component per shape.
 */
/** A sheet-metal bend: rotating the flat tab by `angle` about the line through `origin` along `axis` folds it. */
export interface SheetBend {
  /** The edge's ends, as the edge runs (`axis` points from `start` to `end`). */
  start: Vec3;
  end: Vec3;
  /** The sheet face's outward normal at the edge: the side the wall bends to. */
  normal: Vec3;
  origin: Vec3;
  axis: Vec3;
  angle: number;
  /** In the sheet's plane, away from the body: the direction a flat tab grows. */
  outward: Vec3;
  thickness: number;
  /** The inner bend radius. */
  radius: number;
}

// ============================================================================
// Ray Cast Types (for Conformal Projection)
// ============================================================================

export interface RayCastHit {
  /** The intersection point */
  point: Vec3;
  /** Distance from ray origin to intersection point */
  distance: number;
  /** The face that was hit */
  face: FaceHandle;
  /** Surface normal at the intersection point */
  normal: Vec3;
  /** Parameter on the ray (t where intersection = origin + t * direction) */
  parameter: number;
}

// ============================================================================
// Offset and Conformal Coating Types
// ============================================================================

/**
 * Join mode for offset operations - how to handle corners.
 * Maps to GeomAbs_JoinType in OpenCascade.
 */
export type OffsetJoinMode =
  | "arc" // Rounded corners (GeomAbs_Arc) - smooth fillet at corners
  | "tangent" // Tangent extension (GeomAbs_Tangent) - extend edges until they meet
  | "intersection"; // Sharp corners (GeomAbs_Intersection) - extend and trim to intersection

/**
 * Options for pipe shell operations.
 */
export interface PipeShellOptions {
  /**
   * Transition mode for corners in the spine.
   * - "transformed": Profile follows spine curvature naturally
   * - "right": Profile maintains perpendicular orientation
   * - "round": Profile blends through corners
   */
  transition?: "transformed" | "right" | "round";

  /**
   * Contact mode between profile and spine.
   * - "normal": Profile normal to spine tangent
   * - "binormal": Profile aligned with binormal
   * - "auxiliary": Use auxiliary spine for orientation
   */
  contact?: "normal" | "binormal" | "auxiliary";

  /**
   * Auxiliary spine for controlling profile orientation.
   * Only used when contact is "auxiliary".
   */
  auxiliarySpine?: ShapeHandle;

  /**
   * Whether to create a solid (true) or shell (false).
   */
  solid?: boolean;

  /**
   * Scale factors along the spine [0, 1].
   * Each entry is { param: 0-1, scale: factor }.
   * Allows varying the profile size along the path.
   */
  scaling?: Array<{ param: number; scale: number }>;
}

/**
 * Result of a conformal draping operation.
 */
export interface DrapeResult {
  /** The draped shell/solid geometry */
  shape: ShapeHandle;

  /** Fillet edges where coating meets features */
  filletEdges: EdgeHandle[];

  /** Top surface faces of the draped coating */
  topFaces: FaceHandle[];

  /** Side wall faces (where coating wraps around features) */
  wallFaces: FaceHandle[];

  /** Statistics about the draping operation */
  stats: {
    /** Number of features the coating drapes over */
    featureCount: number;
    /** Total fillet length in mm */
    filletLength: number;
    /** Total wall area in mm^2 */
    wallArea: number;
    /** Average coating thickness (may vary due to draping) */
    avgThickness: number;
  };
}

// ============================================================================
// Projection Types
// ============================================================================

export type ProjectedEdgeType =
  | "visible"
  | "hidden"
  | "silhouette"
  | "sewn"
  | "outline"
  | "section";

export interface ProjectedEdge2D {
  type: ProjectedEdgeType;
  /** Polyline points in 2D (already projected and scaled) */
  points: [number, number][];
}

export interface ProjectionResult {
  edges: ProjectedEdge2D[];
  boundingBox: {
    min: [number, number];
    max: [number, number];
  };
}

// ============================================================================
// Edge Types
// ============================================================================

/** Types of curves that can define an edge */
export type EdgeType =
  | "line" // Straight line
  | "circle" // Full circle
  | "arc" // Circular arc (portion of a circle)
  | "ellipse" // Ellipse or elliptical arc
  | "spline" // B-spline curve
  | "bezier" // Bezier curve
  | "hyperbola" // Hyperbola or hyperbolic arc
  | "parabola" // Parabola or parabolic arc
  | "other" // Other curve type (e.g., offset, composite)
  | "unknown"; // Type could not be determined

/** Detailed geometry data for an edge */
export type EdgeGeometryData =
  | EdgeLineData
  | EdgeCircleData
  | EdgeArcData
  | EdgeEllipseData
  | EdgeSplineData
  | EdgeBezierData
  | EdgeHyperbolaData
  | EdgeParabolaData
  | EdgeOtherData;

/**
 * The parameter range an edge actually occupies on its underlying curve.
 *
 * Every curve query carries this, because a b-rep edge is a curve PLUS a trim and reporting only the
 * curve loses which piece of it the edge is. It is what tells a full ellipse from an elliptical arc
 * lying on the same conic, and what lets a NURBS edge be rebuilt as the same edge rather than as the
 * whole curve it was cut from.
 */
export interface EdgeParamRange {
  first: number;
  last: number;
}

export interface EdgeLineData {
  type: "line";
  /** Start point of the line */
  start: Vec3;
  /** End point of the line */
  end: Vec3;
  /** Direction vector (normalized) */
  direction: Vec3;
}

export interface EdgeCircleData {
  type: "circle";
  /** Center point of the circle */
  center: Vec3;
  /** Normal to the circle plane */
  normal: Vec3;
  /** Radius of the circle */
  radius: number;
}

export interface EdgeArcData {
  type: "arc";
  /** Center point of the arc's circle */
  center: Vec3;
  /** Normal to the arc plane */
  normal: Vec3;
  /** Radius of the arc */
  radius: number;
  /** Start point of the arc */
  start: Vec3;
  /** End point of the arc */
  end: Vec3;
  /** Arc angle in radians */
  angle: number;
}

export interface EdgeEllipseData extends EdgeParamRange {
  type: "ellipse";
  /** Center point of the ellipse */
  center: Vec3;
  /** Normal to the ellipse plane */
  normal: Vec3;
  /** Major axis direction */
  majorAxis: Vec3;
  /** Minor axis direction — reported rather than derived, so the handedness is not a guess. */
  minorAxis: Vec3;
  /** Major radius */
  majorRadius: number;
  /** Minor radius */
  minorRadius: number;
  /** Start point of the arc (the ellipse's own start when closed). */
  start: Vec3;
  /** End point of the arc. */
  end: Vec3;
  /** False for an elliptical ARC. Without this an arc reads as the whole conic. */
  closed: boolean;
}

/**
 * A B-spline edge, COMPLETE — the whole `Geom_BSplineCurve`, not a summary of it.
 *
 * This used to report degree, poles and `closed` only. Poles alone do not determine a curve: without
 * the knot vector the parameterization is unknown, and without the weights a rational curve (which is
 * what every conic in an imported STEP file is) evaluates to a different curve entirely. So the query
 * API could not rebuild what it had just read, and a caller wanting the true geometry had no path
 * except `discretizeEdge`.
 *
 * Everything except `closed` and the parameter range is exactly {@link NurbsCurveSpec}, so a read can
 * be handed straight back to {@link OccApi.makeNurbsEdge}.
 */
export interface EdgeSplineData extends EdgeParamRange, NurbsCurveSpec {
  type: "spline";
  /** Whether the spline is closed (first pole coincides with last). */
  closed: boolean;
  /** True when the curve carries non-uniform weights — i.e. it is a NURBS, not a plain B-spline. */
  rational: boolean;
}

export interface EdgeBezierData extends EdgeParamRange {
  type: "bezier";
  /** Degree — one less than the number of poles, always. */
  degree: number;
  /** Control polygon. The curve passes through the first and last pole only. */
  poles: Vec3[];
  /** Per-pole weights, present only when the Bezier is rational. */
  weights?: number[];
  rational: boolean;
}

export interface EdgeHyperbolaData extends EdgeParamRange {
  type: "hyperbola";
  center: Vec3;
  normal: Vec3;
  /** Direction of the transverse (major) axis. */
  majorAxis: Vec3;
  minorAxis: Vec3;
  /** Semi-transverse axis length. */
  majorRadius: number;
  /** Semi-conjugate axis length. */
  minorRadius: number;
  start: Vec3;
  end: Vec3;
}

export interface EdgeParabolaData extends EdgeParamRange {
  type: "parabola";
  /** The vertex — a parabola has no centre. */
  vertex: Vec3;
  normal: Vec3;
  /** Direction from vertex towards the focus. */
  axis: Vec3;
  /** Focal length (vertex to focus). */
  focal: number;
  start: Vec3;
  end: Vec3;
}

export interface EdgeOtherData {
  type: "other" | "unknown";
  /**
   * A polyline sample of the curve. An offset or composite curve has no closed form to report, so the
   * only honest answer is where it actually goes; `discretizeEdge` gives it at any density.
   */
  points?: Vec3[];
}

// ============================================================================
// Face Types
// ============================================================================

/** Types of surfaces that can define a face */
export type FaceType =
  | "plane" // Flat planar surface
  | "cylinder" // Cylindrical surface
  | "cone" // Conical surface (including full cones)
  | "sphere" // Spherical surface
  | "torus" // Toroidal surface
  | "spline" // B-spline surface (freeform)
  | "bezier" // Bezier surface
  | "revolution" // Surface of revolution
  | "extrusion" // Extruded/linear surface
  | "offset" // Offset surface
  | "other" // Other surface type
  | "unknown"; // Type could not be determined

/** Detailed geometry data for a face */
export type FaceGeometryData =
  | FacePlaneData
  | FaceCylinderData
  | FaceConeData
  | FaceSphereData
  | FaceTorusData
  | FaceSplineData
  | FaceOtherData;

export interface FacePlaneData {
  type: "plane";
  /** A point on the plane */
  origin: Vec3;
  /** Normal vector of the plane */
  normal: Vec3;
  /** U direction on the plane */
  uDirection: Vec3;
  /** V direction on the plane */
  vDirection: Vec3;
}

export interface FaceCylinderData {
  type: "cylinder";
  /** A point on the cylinder axis */
  axisPoint: Vec3;
  /** Direction of the cylinder axis */
  axisDirection: Vec3;
  /** Radius of the cylinder */
  radius: number;
}

export interface FaceConeData {
  type: "cone";
  /** Apex point of the cone */
  apex: Vec3;
  /** Direction of the cone axis (from apex toward base) */
  axisDirection: Vec3;
  /** Half-angle of the cone in radians */
  halfAngle: number;
  /** Radius at the base (if truncated) */
  baseRadius?: number;
}

export interface FaceSphereData {
  type: "sphere";
  /** Center of the sphere */
  center: Vec3;
  /** Radius of the sphere */
  radius: number;
}

export interface FaceTorusData {
  type: "torus";
  /** Center of the torus */
  center: Vec3;
  /** Axis direction of the torus */
  axisDirection: Vec3;
  /** Major radius (distance from center to tube center) */
  majorRadius: number;
  /** Minor radius (tube radius) */
  minorRadius: number;
}

/**
 * A B-spline (NURBS) surface, COMPLETE.
 *
 * It used to report the two degrees, the two pole COUNTS and the closed flags — enough to say "this
 * face is freeform with a 4×7 net", and not enough for anything to look at where that net is. A
 * freeform face was the one thing in the b-rep nothing could inspect.
 *
 * `poles[i][j]` is the pole at U index `i`, V index `j`; `weights` matches it index for index when
 * the surface is rational.
 */
export interface FaceSplineData {
  type: "spline";
  /** Degrees in U and V directions */
  degreeU: number;
  degreeV: number;
  /** Number of control points in U and V */
  polesU: number;
  polesV: number;
  /** Whether the surface is closed in U or V */
  closedU: boolean;
  closedV: boolean;
  /** Control net, `[uIndex][vIndex]`. */
  poles: Vec3[][];
  /** Weights, `[uIndex][vIndex]`. Present only when the surface is rational. */
  weights?: number[][];
  /** Distinct knot values in U, with their multiplicities. */
  uKnots: number[];
  uMultiplicities: number[];
  /** Distinct knot values in V, with their multiplicities. */
  vKnots: number[];
  vMultiplicities: number[];
  rational: boolean;
  periodicU: boolean;
  periodicV: boolean;
}

export interface FaceOtherData {
  type: "bezier" | "revolution" | "extrusion" | "offset" | "other" | "unknown";
  /** Additional surface-specific info (if available) */
  axisDirection?: Vec3;
  axisPoint?: Vec3;
}
