// The simulation vocabulary this document REFERENCES. Imported as well as re-exported below: a
// `export type … from` does not bind the names in this module's own scope, and `ThreeDDocument` uses one.
import type { DynamicsSpec } from "./dynamics.js";
import type { OpGraph } from "@commandagi/document/graph";
import type { Vec3 } from "./kernel/geom";
import type { Id } from "./ids";
import type { Sketch } from "./sketch/types";
import type { BodyMeta, ConductorElectrical, MaterialDef, Decal } from "./materials";
import type { RoutingRule, RouteBias } from "@commandagi/2d-core/geometry/route";
import type { OffsetJoin, OffsetCap } from "@commandagi/2d-core/geometry/offset";
import type { FabricationLink } from "./fabrication";
import type { ThreeDAnimation } from "./animation";
import type { Armature, SkinBinding } from "./rig";
import type { Annotation } from "./annotations";
import type { SourceMaterial, SourceMaterialGroup } from "./source-materials";
import type { MacroParameters } from "./makehuman/macro";
import type { SemanticVisibilityState } from "./visibility-groups";
import type { ThreeDEnvironment } from "./environment";
import type { MechanicalStandardPartIdentity } from "./standard-parts";
import type { UnwrapDomain } from "./unwrap/domain";

export type { Vec3 } from "./kernel/geom";
export type {
  SourceMaterial,
  SourceMaterialGroup,
  SourceTexture,
  SourceTextureSlot,
} from "./source-materials";

// ============================================================================
// Datum geometry
// ============================================================================

/** A planar datum used to place sketches. Base document ships with XY/XZ/YZ. */
export interface DatumPlane {
  id: Id;
  name: string;
  origin: Vec3;
  /** Plane normal (w axis). */
  normal: Vec3;
  /** In-plane reference direction (u axis). v = normal × u. */
  xAxis: Vec3;
  builtin?: "XY" | "XZ" | "YZ";
}

// ============================================================================
// Topology references — robust handles to sub-shapes across rebuilds
// ============================================================================

export interface TopoSignature {
  /**
   * Faces: a point on the face (anywhere on it) or its centre; the face nearest to it wins. Edges: the midpoint.
   * Vertices: the position.
   */
  point: Vec3;
  /** Face normal (faces only): its outward sense, which tells two touching faces apart. */
  normal?: Vec3;
  /** Face area (faces only). */
  area?: number;
  /**
   * Faces: the box of its boundary, when its surface does not tell it from a neighbour's (a STEP file's freeform face:
   * a fillet's torus, a B-spline). The face whose boundary has this box wins.
   */
  box?: TopoBox;
  /** Edge length (edges only). */
  length?: number;
  /** Edge chord direction, normalized (edges only). */
  dir?: Vec3;
}

export interface TopoRef {
  /** The feature whose result body contains this sub-shape (optional hint). */
  feature?: Id;
  kind: "face" | "edge" | "vertex";
  signature: TopoSignature;
  /** Human label, e.g. "Top face of Extrude1". */
  label?: string;
}

/** A range of a measured value. An end left out is open. */
export interface TopoRange {
  /** At least this. */
  min?: number;
  /** At most this. */
  max?: number;
}

/** A box in model coordinates, by two opposite corners. */
export interface TopoBox {
  /** The least corner. @unit mm */
  min: Vec3;
  /** The greatest corner. @unit mm */
  max: Vec3;
}

/** The kinds of curve an edge lies on. */
export type TopoEdgeGeometry = "line" | "circle" | "arc" | "ellipse" | "spline" | "other";
/** The kinds of surface a face lies on. */
export type TopoFaceGeometry = "plane" | "cylinder" | "cone" | "sphere" | "torus" | "spline" | "other";

/**
 * WHAT FACES OR EDGES ARE, STATED AS DATA — the tests one face or edge of the bodies must pass to be chosen.
 *
 * Every field that is present must hold (AND). `any` holds when one of its queries does (OR); `not` holds when its
 * query does not. `farthest` is applied last, to what passed everything else. The answer is every face or edge that
 * passes, body by body in the kernel's own order, so the same document always chooses the same ones.
 *
 * Directions need not be unit length. Lengths are millimetres. A test that does not apply to the kind chosen (a
 * `normal` on an edge, a `parallel` on a face) is refused by name, never ignored.
 */
export interface TopoQuery {
  /** Faces: flat, facing this direction (its outward normal, same sense). */
  normal?: Vec3;
  /** Edges: straight, along this direction (either sense). */
  parallel?: Vec3;
  /** Edges: straight, at right angles to this direction. */
  perpendicular?: Vec3;
  /** Faces: a cylinder, cone or torus about an axis in this direction. Edges: a circle or arc about one. Either sense. */
  axis?: Vec3;
  /** The kind of surface (a face) or curve (an edge). */
  geometry?: TopoFaceGeometry | TopoEdgeGeometry;
  /** Edges: the length. @unit mm */
  length?: TopoRange;
  /** Faces: the radius of a cylinder or sphere. Edges: the radius of a circle or arc. @unit mm */
  radius?: TopoRange;
  /** Faces: the area, in square millimetres. */
  area?: TopoRange;
  /** Edges: the edges that bound a face this face query chooses ("the edges of the top face"). */
  ofFace?: TopoQuery;
  /**
   * Made by this feature: a face that lies on the bodies after the feature ran and not on the bodies before it, and
   * an edge that bounds such a face. A hole's wall and its rim are made by the hole; the face it was drilled in is not.
   */
  createdBy?: Id;
  /**
   * Faces: the face passes through this point (within 0.1 % of the diagonal of the bodies it is chosen from): "the
   * face that contains (x, y, z)". A point on the face, anywhere on it, not its centre. @unit mm
   */
  at?: Vec3;
  /** Its centre (a face's centroid, an edge's midpoint) lies in this box, in model coordinates. @unit mm */
  inBox?: TopoBox;
  /** Of what passes every other test, only the ones whose centre is farthest along this direction ("the top"). */
  farthest?: Vec3;
  /** One of these holds. @minItems 1 */
  any?: TopoQuery[];
  /** This does not hold. */
  not?: TopoQuery;
}

/**
 * Faces or edges chosen by a {@link TopoQuery} when the feature is built: "every vertical edge", "the edges of the top
 * face", "the rims the hole made". Beside the pick ({@link TopoRef}), which names one by where it was.
 */
export interface TopoSelector {
  kind: "face" | "edge";
  /** What they are. */
  select: TopoQuery;
  /** Human label, e.g. "Vertical edges". */
  label?: string;
}

/** What a feature takes where it needs faces or edges: one picked ({@link TopoRef}) or the ones a query chooses. */
export type TopoTarget = TopoRef | TopoSelector;

/** Whether a target is a query's choice, not a pick. */
export function isTopoSelector(t: TopoTarget | null | undefined): t is TopoSelector {
  return !!t && typeof t === "object" && typeof (t as TopoSelector).select === "object" && (t as TopoSelector).select !== null;
}

// ============================================================================
// References used by features
// ============================================================================

/**
 * WHERE A SKETCH LIVES. Three kinds, and the third is not a plane at all.
 *
 * `datum` and `face` both name a FLAT place with one frame. `unwrap` names an ATLAS: a set of curved
 * faces flattened into one 2D domain, which is what lets a conductor exist on a filleted boss at all
 * (`model/unwrap/`, `docs/architecture/platform/EDA_IN_3D.md` §5.3). It also SUBSUMES "select several planes" — a
 * plane is trivially developable, so a multi-plane selection is an atlas of planar charts, and a
 * trace crossing a bevel is ONE curve in the domain rather than three segments joined at face
 * boundaries.
 *
 * PlaneGCS needs no change for any of them: `SketchPoint` has always held x/y in sketch-plane
 * coordinates, and an unwrapped surface IS such a domain. What differs is only the map used to
 * project geometry in and lift it back out.
 *
 * The domain is carried INLINE rather than by id on purpose. `featureDependencies` reads a feature
 * and nothing else, so a chart's `source` `TopoRef` is a visible dependency edge exactly like every
 * other reference (L2) — an id into a side table would be a reference the graph cannot see.
 */
export type PlaneRef =
  | { type: "datum"; plane: Id }
  | { type: "face"; ref: TopoRef }
  | {
      type: "unwrap";
      /**
       * The atlas `buildUnwrapDomain` made from an `UnwrapDomainSpec` (the unwrap mode builds it; a person or an
       * agent does not write it).
       * @derived
       */
      domain: UnwrapDomain;
    };

export type AxisRef =
  | { type: "datumAxis"; axis: "X" | "Y" | "Z" }
  /** A construction axis: a `datumAxis` feature, by id. */
  | { type: "datum"; axis: Id }
  | { type: "sketchLine"; sketch: Id; segment: Id }
  | { type: "edge"; ref: TopoRef }
  | { type: "points"; a: Vec3; b: Vec3 };

/**
 * A point a construction feature goes through: a corner of a body (a vertex picked), a construction point (a
 * `datumPoint` feature, by id), or a fixed point in model coordinates.
 */
export type PointRef = { type: "vertex"; ref: TopoRef } | { type: "datum"; point: Id } | { type: "at"; at: Vec3 };

/** A profile drawn from a sketch's solved closed regions. */
export interface ProfileRef {
  sketch: Id;
  /**
   * The sketch's closed regions to take: an index into them, or a region's reference (a string built from the ids of
   * its segments, which keeps naming it after an unrelated edit); omit/empty = each outer loop.
   */
  regions?: (number | string)[];
}

/** How a solid feature combines with existing bodies. */
export type BooleanMode = "new" | "add" | "cut" | "intersect";

// ============================================================================
// Assembly — placements + mates over LINKED part files
// ============================================================================

/**
 * A rigid placement of a part in assembly space: a position, an orientation quaternion, and a uniform
 * scale. Mirrors {@link import("./materials").BodyTransform} but is self-contained (no pivot — the part
 * is placed about its own origin) so the pure model has no kernel dependency.
 */
export interface Placement {
  /** Translation in mm. @unit mm @default [0, 0, 0] */
  position: Vec3;
  /**
   * Orientation as a unit quaternion [x, y, z, w]: it turns the part and never scales it. One within 1e-5 of unit
   * length (written to 6 decimals) is read as the rotation it rounds; one further off is refused.
   * @default [0, 0, 0, 1]
   */
  quaternion: [number, number, number, number];
  /** Uniform scale factor (1 = identity). @default 1 */
  scale: number;
  /**
   * Optional per-axis scale applied before {@link scale}. This is primarily used by linked interchange
   * assets (KiCad WRL/STEP model records carry an XYZ scale). It is additive:
   * documents that omit it retain the historic uniform-scale placement.
   */
  scaleXYZ?: Vec3;
}

export function identityPlacement(): Placement {
  return { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 };
}

/** Mate kinds the assembly solver understands — a real 6-DOF set (translational + rotational). */
export type MateKind =
  /** B's origin lies on A's plane through A along the mate axis (signed gap 0). Positional, 1-DOF. */
  | "coincident"
  /** Like coincident but with a signed gap (`offset`, mm) between the mated references. Positional. */
  | "offset"
  /** B's local axis is made PARALLEL to A's local axis. Rotational (orientation only). */
  | "parallel"
  /** B's local axis is made PERPENDICULAR to A's local axis. Rotational. */
  | "perpendicular"
  /** The two component origins are held a fixed Euclidean `distance` (mm) apart. Positional. */
  | "distance"
  /** B's local axis subtends a fixed `angle` (rad) to A's local axis. Rotational. */
  | "angle"
  /** B's local axis is made COLLINEAR with A's (parallel + share a centerline) — the axis-align /
   *  concentric mate for shafts, bores, bolts. Rotational + translational. */
  | "concentric";

/**
 * A constraint between two placed components. References a component by its `ExternalPartRef` feature
 * id and a local axis on that component. The assembly solver relaxes both components' placements
 * (position AND orientation) toward simultaneous satisfaction of every mate with least motion;
 * unsatisfiable mates (missing components) are reported, never silently dropped.
 */
export interface Mate {
  id: Id;
  kind: MateKind;
  /** The reference (heavier / typically fixed) component — feature id of an ExternalPartRef. */
  a: Id;
  /** The dependent (typically moved) component — feature id of an ExternalPartRef. */
  b: Id;
  /** Local axis on component A the mate references. */
  axis: "X" | "Y" | "Z";
  /** Local axis on component B (defaults to `axis` when omitted). */
  axisB?: "X" | "Y" | "Z";
  /** Signed gap (mm) for an `offset` mate (0 for coincident). */
  offset?: number;
  /** Target separation (mm) for a `distance` mate. */
  distance?: number;
  /** Target angle (rad) for an `angle` mate. */
  angle?: number;
}

/** Which face of a plane a planar-mated component sits on. `1` is the normal side, `-1` the far side. */
export type PlanarSide = 1 | -1;

/**
 * A COMPONENT HELD ON A PLANE, and the three parameters that are left.
 *
 * This is a different relation from {@link Mate}, which is component-to-component and 6-DOF and is
 * relaxed numerically. A planar assembly constraint is component-to-PLANE, solved in closed form,
 * and its `(u, v, rotationDeg)` are exactly the decision variables PCB autoplacement optimises. See
 * `model/planar-mate.ts` for the frame convention and why `Mate` was not widened to carry it.
 */
export interface PlanarMate {
  id: Id;
  /** The `externalPart` feature this holds. */
  component: Id;
  /** The datum plane it is held on. A reference, therefore a dependency edge (L2). */
  plane: Id;
  /** In-plane position along the plane's U axis, mm. */
  u: number;
  /** In-plane position along the plane's V axis, mm. */
  v: number;
  /** Spin about the plane normal, DEGREES, counter-clockwise in (U, V). */
  rotationDeg: number;
  side: PlanarSide;
}

/** A pin on one linked circuit-board instance. */
export interface AssemblyElectricalTerminal {
  component: Id;
  ref: string;
  pin: string;
}

/** Mechanical and electrical relations over an ordinary 3D assembly's linked components. */
export interface AssemblyData {
  /** Authored cable connections between exact pins on linked circuit boards. */
  electrical?: {
    connections: { from: AssemblyElectricalTerminal; to: AssemblyElectricalTerminal }[];
  };
  /** Mate/constraint set over the placed components. */
  mates: Mate[];
  /**
   * PLANAR ASSEMBLY CONSTRAINTS — components held on a plane. A PCB's footprints live here: the
   * plane is the copper layer plane, and the mate's three parameters are the only pose anything is
   * allowed to write. See `model/planar-mate.ts`.
   */
  planar?: PlanarMate[];
}

// ============================================================================
// Features
// ============================================================================

interface FeatureBase {
  id: Id;
  name: string;
  suppressed?: boolean;
  /** Populated by rebuild when this feature fails. */
  error?: string;
  /**
   * THE BODY-STATE EDGE — the explicit form of what a timeline used to supply implicitly as
   * "whatever came before".
   *
   * A modifier resolves its edges across the bodies that exist; a boolean fuses/cuts against them; a
   * whole-document `combine` fuses all of them. That read is a real dependency on every feature that
   * produced one, and while the document was a `features` Record plus an `order` array it was stated
   * nowhere — the rebuild simply walked the list and whatever had run had run.
   *
   * It is captured ONCE, at authoring time (`addFeature` → `bodyStateAt`), and never re-derived from
   * a list position afterwards. That is precisely why reordering the left-hand list cannot break a
   * reference: the list is a projection, and a projection has no power over edges.
   *
   * Absent on features that read no body state (a sketch, a datum, a `new` primitive). See
   * `model/feature-graph.ts`.
   */
  consumes?: Id[];
  /**
   * DECLARED BY A CODE PART — set only in memory, on a feature a {@link CodeFeature}'s file declared when the
   * part was opened (`app-3d-design` `model/code-parts.ts`). It holds the code feature as it is stored; a save
   * writes that back in place of every feature it declared, so nothing a file declares is ever written.
   */
  declaredBy?: CodeFeature;
}

/**
 * A PART AUTHORED AS CODE (docs/wave-h.md §3): a `.ts` / `.tsx` / `.js` / `.jsx` / `.py` file, beside the
 * document, that declares features with the CommandAGI SDK (or JSCAD, replicad or CadQuery through its
 * importers). Opening the part runs the file in the sandbox with `inputs` and puts what it declares in this
 * feature's place: the file's result takes this feature's id, so a feature that `consumes` it follows the
 * code part. It is the one feature of its file that is saved.
 */
export interface CodeFeature extends FeatureBase {
  type: "code";
  /** The file, relative to the document. */
  source: string;
  /** What the file runs with (its declared `params` by name). */
  inputs?: Record<string, unknown>;
  /**
   * RUN BY THE LOCAL HOST in the folder's own environment (its `.venv` or uv project), not in the sandbox: the file is a
   * program that writes files (docs/code-sandbox.md § a host code part). Its STEP outputs are this part's bodies, its
   * JSON outputs drive fields through `bind`. Absent: the file declares features in the sandbox.
   */
  host?: HostCode;
}

/** What a host code part writes and reads (`<code host={…}>`; docs/formats.md § a host code part). */
export interface HostCode {
  /**
   * The files the program writes, relative to the document: `.step` (each one body, the first takes the code part's
   * id) and `.json` (values `bind` reads). At least one `.step`. @minItems 1
   */
  outputs: string[];
  /** Other files the program reads, relative to the document: their bytes are part of the cache key. */
  reads?: string[];
  /** Secrets the program is given as environment variables, by name: each must be named by the grant too. */
  secrets?: string[];
  /** The longest the program may run, in seconds (default 300). @minimum 1 @maximum 3600 */
  timeout?: number;
  /** Values of the JSON outputs that drive the document's fields, as a parameter's bindings do. */
  bind?: HostCodeBinding[];
}

/** One value of a host code part's JSON output that drives a field of a feature. */
export interface HostCodeBinding {
  /** The JSON output, as `outputs` names it. */
  output: string;
  /** The value's dot path in that JSON (`boards.front.x`, `poses.0.z`). */
  key: string;
  /** The feature whose field it drives. */
  target: string;
  /** The field's dot path, as a parameter's binding names it (`placement.position.2`). */
  field: string;
}

export interface SketchFeature extends FeatureBase {
  type: "sketch";
  plane: PlaneRef;
  sketch: Sketch;
}

export interface ExtrudeFeature extends FeatureBase {
  type: "extrude";
  /** The sketch regions to extrude. @pick profile */
  profile: ProfileRef;
  /** How far the profile travels from its plane. @unit mm @exclusiveMinimum 0 @default 10 @showIf {"through": false, "upToFace": null} */
  distance: number;
  /** Extrude both directions symmetrically about the sketch plane. @showIf {"through": false, "upToFace": null} */
  symmetric?: boolean;
  /** Reverse the extrude direction. */
  reverse?: boolean;
  /** Second-direction distance (asymmetric two-sided). @unit mm @minimum 0 @showIf {"through": false, "upToFace": null, "symmetric": false} */
  distance2?: number;
  /** Draft angle in radians (0 = none). @unit rad @showIf {"through": false, "upToFace": null} */
  draftAngle?: number;
  /** "Through all": extrude far enough to span every existing body (both ways). @showIf {"upToFace": null} */
  through?: boolean;
  /** "Up to face": extrude until the profile reaches this target face's plane. @pick face @showIf {"through": false} */
  upToFace?: TopoTarget;
  /**
   * A SURFACE, not a solid: the profile's edges (the outer edges of its closed regions, or the sketch's open chain
   * when it has no closed region) are moved along the direction, and the faces they sweep are a body of their own with
   * no inside. A surface is always a new body. @default false
   */
  surface?: boolean;
  /** How the solid combines with the bodies before it. @default "new" @showIf {"surface": [false, null]} */
  operation: BooleanMode;
}

export interface RevolveFeature extends FeatureBase {
  type: "revolve";
  /** The sketch regions to revolve. @pick profile */
  profile: ProfileRef;
  /** The axis it turns about. @pick axis */
  axis: AxisRef;
  /** Angle in radians. @unit rad @exclusiveMinimum 0 @maximum 6.283185307179586 @default 6.283185307179586 */
  angle: number;
  /** Turn the other way. */
  reverse?: boolean;
  /**
   * A SURFACE, not a solid: the profile's edges (the outer edges of its closed regions, or the sketch's open chain)
   * turned about the axis, a body of their own with no inside. A surface is always a new body. @default false
   */
  surface?: boolean;
  /** How the solid combines with the bodies before it. @default "new" @showIf {"surface": [false, null]} */
  operation: BooleanMode;
}

/** A sweep's path given by a `curve` feature: a curve in space. */
export interface CurveRef {
  /** The `curve` feature, by id. */
  curve: Id;
}

/** What a sweep follows: a sketch's open or closed chain on its plane, or a curve in space. */
export type SweepPath = ProfileRef | CurveRef;

export interface SweepFeature extends FeatureBase {
  type: "sweep";
  /** The cross-section that is swept. A region with holes sweeps a hollow solid (a hose, a tube). @pick profile */
  profile: ProfileRef;
  /**
   * What the profile follows: a sketch's open or closed chain on its plane (`{ sketch }`), or a curve in space
   * (`{ curve }`, the id of a `curve` feature). The profile stays where it is drawn and turns with the path: draw it
   * on the curve's own plane (`plane={{ type: "datum", plane: <the curve's id> }}`) to start where the curve starts.
   * @pick sweepPath
   */
  path: SweepPath;
  /**
   * How the profile turns along the path. "minimal": only as much as the path turns, with no roll about it (a
   * rotation-minimizing frame); "frenet": it keeps its place against the path's principal normal (a flat yarn stays
   * flat on a helix's cylinder; not defined where the path is straight); "up": its frame keeps `up` as the binormal
   * (a level path stays level); "guide": its frame points at the `guide` curve. @default "minimal"
   */
  frame?: "minimal" | "frenet" | "up" | "guide";
  /** The direction the profile's frame keeps as its binormal. @default [0, 0, 1] @showIf {"frame": "up"} */
  up?: Vec3;
  /** The `curve` feature the profile's frame points at, by id. @pick curve @showIf {"frame": "guide"} */
  guide?: Id;
  /**
   * How far the profile turns about the path from its start to its end, evenly along its length (a twisted bar, a
   * cable's lay), on top of the frame: "minimal", "frenet" or "up". For a path that is an open, smooth curve. @unit rad
   */
  twist?: number;
  /**
   * A SURFACE, not a solid: the profile's outer edges (or the sketch's open chain) swept along the path, a body of its
   * own with no inside and no end caps. A surface is always a new body. @default false
   */
  surface?: boolean;
  /** How the solid combines with the bodies before it. @default "new" @showIf {"surface": [false, null]} */
  operation: BooleanMode;
}

/**
 * A CURVE IN SPACE: a path that is not drawn on one plane (a hose, a wire lead, a tendon housing, a braid yarn), what
 * a sweep follows (`path={{ curve: <id> }}`) or points its profile at (`guide`). It makes no body. It is also a plane,
 * under its own id: the plane normal to the curve at its start (origin: the start; normal: the curve's direction
 * there; x-axis: `xAxis`), so a profile sketch drawn on it (`plane={{ type: "datum", plane: <id> }}`) starts the sweep
 * where the curve starts.
 */
export interface CurveFeature extends FeatureBase {
  type: "curve";
  /**
   * What the curve is. "spline": a smooth cubic through `points` (C2, interpolated); "polyline": straight lines
   * through `points`, each corner rounded to `bendRadius` (sharp without it); "helix": `turns` turns of `radius` and
   * `pitch` about `axis`. @default "spline"
   */
  kind: "spline" | "polyline" | "helix";
  /** The points it passes through, in order. @unit mm @minItems 2 @showIf {"kind": ["spline", "polyline"]} */
  points?: Vec3[];
  /** The direction it leaves the first point (only the direction counts). @showIf {"kind": "spline"} */
  startTangent?: Vec3;
  /** The direction it arrives at the last point (only the direction counts). @showIf {"kind": "spline"} */
  endTangent?: Vec3;
  /**
   * The directions it passes inner points in (only the direction counts): the spline is cut there into C2 pieces
   * that meet in that direction at one speed (C1). Not for a closed spline. @showIf {"kind": "spline"}
   */
  tangents?: SplineTangent[];
  /**
   * How hard a given tangent holds (build123d's tangent scalars): its speed, in lengths of the chord-length
   * parameter. 1 is the natural spline; more holds the direction longer (a looser end), less lets the curve turn
   * sooner (a tighter one). One number for every given tangent, or one per given tangent in order along the spline:
   * the start's, the inner ones' (by point), the end's. @exclusiveMinimum 0 @default 1 @showIf {"kind": "spline"}
   */
  tangentScale?: number | number[];
  /** Back to the first point: a periodic spline, a closed polyline. @showIf {"kind": ["spline", "polyline"]} */
  closed?: boolean;
  /** The radius each corner of the polyline is rounded to. @unit mm @exclusiveMinimum 0 @showIf {"kind": "polyline"} */
  bendRadius?: number;
  /** Where the helix's axis starts: the helix starts at this height. @unit mm @default [0, 0, 0] @showIf {"kind": "helix"} */
  origin?: Vec3;
  /** The helix's axis: it rises along it. @default [0, 0, 1] @showIf {"kind": "helix"} */
  axis?: Vec3;
  /** The helix's radius (from the axis to the curve). @unit mm @exclusiveMinimum 0 @default 10 @showIf {"kind": "helix"} */
  radius?: number;
  /** How far the helix rises in one turn. @unit mm @exclusiveMinimum 0 @default 5 @showIf {"kind": "helix"} */
  pitch?: number;
  /** How many turns. @exclusiveMinimum 0 @default 3 @showIf {"kind": "helix"} */
  turns?: number;
  /** Right-handed (the default) or left-handed. @default true @showIf {"kind": "helix"} */
  rightHanded?: boolean;
  /** The direction from the axis to where the helix starts. @default [1, 0, 0] @showIf {"kind": "helix"} */
  start?: Vec3;
  /**
   * The x-axis of the curve's start plane (projected onto it): which way a profile drawn there faces. Absent: world z
   * projected onto the plane, or world x where the curve starts along z.
   */
  xAxis?: Vec3;
}

/**
 * A ROD: a wire, a component's lead, a string, a hair, a cable, a flat flex, a spring: an elastic body much longer than
 * it is wide, with a bend that springs back below its yield and sets beyond it (docs/formats.md § a 3D document's rods).
 * It makes no solid body: it is drawn as its section along its points, and the `rod` family of the dynamics simulates
 * it (live in editing with `activation: { rod: "always" }`). Its shape is its rest shape: a permanent bend made in the
 * editor is written back as its points. What it connects (a conductor joining two ports' nets) is read from its ends
 * and its material, not stated on it.
 */
export interface RodFeature extends FeatureBase {
  type: "rod";
  /** Its points at rest, in order (one rod). Absent with `from` and `to`: laid between its two ends with its slack. @unit mm @minItems 2 */
  points?: Vec3[];
  /** Many rods of one material and section (a head of hair, a brush, a harness's strands), each its points at rest. @unit mm */
  strands?: Vec3[][];
  /**
   * What it is made of: a row of the rods tables along the search path (`materials/rods.csv`: a wire, its conductor and
   * insulation and their diameters; it gives the section too), or a grade of the engineering tables with `section`.
   */
  material?: string;
  /** Its cross-section, where its material's row states none: a circle, a tube or a rectangle (a ribbon). @unit mm */
  section?: RodSection;
  /** Where its first end (each strand's first point) is held, and how. Absent: free. */
  from?: RodEnd;
  /** Where its last end (each strand's last point) is held, and how. Absent: free. */
  to?: RodEnd;
  /** Its length, laid between `from` and `to` with no points. @unit mm @exclusiveMinimum 0 */
  length?: number;
  /** Laid between `from` and `to` with no points or length: how much longer than the straight distance it is (0.2: 20 % longer). @minimum 0 @default 0.15 */
  slack?: number;
  /** The section's first axis at its start (a ribbon's width). Absent: across its first edge, toward world z. */
  up?: Vec3;
  /** The distance between its nodes in the simulation. Absent: its length over 24, at least 2 diameters. @unit mm @exclusiveMinimum 0 */
  segment?: number;
  /**
   * Its strands from a file: an OBJ's polylines (its `l` records), in mm, each from its root (its first point, where
   * `from` holds it) to its tip. A path from this file's folder. A head of hair's guide strands.
   */
  file?: string;
  /** Points of it held still where they are (a middle point a force drag let go of with Shift). */
  pins?: RodPin[];
  /**
   * Its strands are guides, each standing for many (a head of hair): they pass through each other (they still meet
   * bodies, cloths and other rods), and each is stepped once a step, which the direct solve keeps within 0.01 mm of
   * its static answer. 800 guides of 8 points then run in the editor. @default false
   */
  guides?: boolean;
}

/** A point of a rod held still: the point `along` its strand from its first point, held at `at`. */
export interface RodPin {
  /** Which strand (its index). @integer @minimum 0 @default 0 */
  strand?: number;
  /** How far along the strand from its first point. @unit mm @minimum 0 */
  along: number;
  /** Where it is held. @unit mm */
  at: Vec3;
}

/** A rod's cross-section. */
export type RodSection = RodRound | RodRibbon;
/** A round section: a solid circle, or a tube with `wall`. */
export interface RodRound {
  /** Its outer diameter. @unit mm @exclusiveMinimum 0 */
  d: number;
  /** A tube's wall. @unit mm @exclusiveMinimum 0 */
  wall?: number;
}
/** A rectangular section: a ribbon, a strip, a flat flex. */
export interface RodRibbon {
  /** Its width, along the section's first axis (`up`). @unit mm @exclusiveMinimum 0 */
  w: number;
  /** Its thickness. @unit mm @exclusiveMinimum 0 */
  h: number;
}
/** How an end is held: soldered to a pad or a joint, crimped, inserted in a socket, or pinned at a point (free to turn). */
export type RodHold = "solder" | "crimp" | "insert" | "pin";
/** Where a rod's end is held. */
export interface RodEnd {
  /**
   * A port: one of this document's (`<port>`; a member of a row of them by its id and number, `a12`), a placed file's
   * (`<placement id>/<port>`) or a placed component's pad (`<placement id>/<pad number>`). The port says how it holds.
   */
  port?: string;
  /** Or a body, by id: the end is held on it where it is drawn (a lead in its part's body, a hair in the scalp). */
  body?: Id;
  /** How a body holds it. @default "solder" */
  hold?: RodHold;
}

/**
 * A PORT: where a rod's end can be held on a body: a pad, a solder joint, a terminal, a socket, a breadboard's row of
 * sockets (`count` of them, named `<id>1` … `<id><count>` along `dir`). `<port>` in code. A socket holds an end coaxial
 * on its axis, no deeper than `depth`, until it is pulled out with more than `retention`.
 */
export interface Port {
  id: string;
  /** The body it is on: it moves with it. Absent: the document's frame. */
  body?: Id;
  /** Where it is: a pad's centre, a socket's mouth (the first of a row). @unit mm */
  at: Vec3;
  /** The direction a rod leaves it (a pad's normal), or, for a socket, into it. @default [0, 0, 1] */
  axis?: Vec3;
  /** How it holds an end. */
  hold: RodHold;
  /** How deep a socket is. @unit mm @exclusiveMinimum 0 */
  depth?: number;
  /**
   * The pull a socket holds an end against: a lead pulled harder over 1/240 s slides out. Absent, 1 N, an estimate for a
   * breadboard's contact, not a reading. @unit N @minimum 0
   */
  retention?: number;
  /** Where the retention was read: a datasheet and its page or table (a ZIF connector's cable holding force), a measurement, or "estimate" with its basis. */
  retentionSource?: string;
  /** How many ports this row is. @integer @minimum 1 @default 1 */
  count?: number;
  /** The distance between two of the row. @unit mm @exclusiveMinimum 0 */
  pitch?: number;
  /** The direction the row runs. @default [1, 0, 0] */
  dir?: Vec3;
  /** A row in groups: one pitch more after each `groups` ports (a breadboard's power rail, in fives). @integer @minimum 1 */
  groups?: number;
  /** The number its first port is called by. @integer @default 1 */
  first?: number;
}

/** A spline's direction at one of its inner points. */
export interface SplineTangent {
  /** Which point, by its index in `points` (not the first or the last: those are `startTangent` and `endTangent`). @integer @minimum 1 */
  at: number;
  /** The direction there (only the direction counts). */
  direction: Vec3;
}

export interface LoftFeature extends FeatureBase {
  type: "loft";
  /** The sections the solid passes through, in order. @pick profile @minItems 2 */
  profiles: ProfileRef[];
  /** Straight faces between the sections instead of a smooth skin. */
  ruled?: boolean;
  /** Join the last section back to the first. */
  closed?: boolean;
  /**
   * A SURFACE, not a solid: a skin through the sections' outer edges (or each sketch's open chain), with no end caps
   * and no inside, a body of its own. A surface is always a new body. @default false
   */
  surface?: boolean;
  /** How the solid combines with the bodies before it. @default "new" @showIf {"surface": [false, null]} */
  operation: BooleanMode;
}

export interface FilletFeature extends FeatureBase {
  type: "fillet";
  /** The edges to round. @pick edge @minItems 1 */
  edges: TopoTarget[];
  /** The radius of the round. @unit mm @exclusiveMinimum 0 @default 2 */
  radius: number;
  /** Optional end radius — when set and ≠ radius, the fillet varies along each edge. @unit mm @exclusiveMinimum 0 */
  radius2?: number;
}

export interface ChamferFeature extends FeatureBase {
  type: "chamfer";
  /** The edges to bevel. @pick edge @minItems 1 */
  edges: TopoTarget[];
  /** The bevel's distance from the edge. @unit mm @exclusiveMinimum 0 @default 2 */
  distance: number;
  /** Second distance for an asymmetric chamfer (measured from the other face). @unit mm @exclusiveMinimum 0 */
  distance2?: number;
}

export interface ShellFeature extends FeatureBase {
  type: "shell";
  /** The faces to open. @pick face */
  faces: TopoTarget[];
  /** The wall thickness. @unit mm @exclusiveMinimum 0 @default 2 */
  thickness: number;
  /** Shell outward instead of inward. */
  outward?: boolean;
}

export interface BoxFeature extends FeatureBase {
  type: "box";
  /** The centre of the box. @unit mm @default [0, 0, 0] */
  center: Vec3;
  /** Its size along X, Y and Z. @unit mm @default [20, 20, 20] */
  size: Vec3;
  /** How the solid combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

export interface ImportFeature extends FeatureBase {
  type: "import";
  /** Source format of the embedded file content: STEP, IGES, or an OpenCASCADE BRep (a FreeCAD document's shape). */
  format: "step" | "iges" | "brep";
  /** Raw STEP/IGES/BRep file content. */
  data: string;
  /** How the imported solid combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/**
 * A LINKED (not embedded) part reference. Unlike {@link ImportFeature} — which copies the foreign
 * STEP/IGES bytes into the document — an `ExternalPartRef` only records *where* to find another Drive
 * file (by id or name) and reloads it on open. This keeps a part reusable across assemblies and lets a
 * part edit propagate to every place it's used. The reference system (`cad/references.ts`) turns these
 * into `FileRef`s (`role:"part"`); the editor resolves + meshes them. Foreign solids carry an
 * `importer` ("step"/"iges") so the resolver knows to run the import path rather than run a `.3d.tsx`.
 */
export interface ExternalPartRef extends FeatureBase {
  type: "externalPart";
  /** Host file id of the linked part, when the host has ids (never the reference's locator). */
  fileId?: string;
  /** The linked part's path relative to this document's folder — what the reference resolves by. */
  path?: string;
  /** Filename of the linked part (fallback locator when no path, or a human label). */
  fileName?: string;
  /**
   * How to interpret the linked file: a 3D document in code (`"3d"`, a `.3d.tsx`, `.3d.py` or `.3d.rs` run), a
   * foreign solid imported via the named importer ("step"/"iges"), or a board converted to a 3D solid on open — a
   * KiCad board ("kicad_pcb") or a board in code, in the language it is written in ("pcb.tsx", "pcb.jsx", "pcb.py",
   * "pcb.rs"; a LIVE link, so board edits re-mesh here). Mirrors `FileRef.importer`.
   *
   * OMITTING IT IS NOT A DEFAULT OF `"3d"` — it means "read it off the filename", and a filename whose
   * extension names no format is an ERROR on this component rather than a guess (`linkedModelFormat` in
   * `model/linked-assets.ts`). Set it explicitly when the name cannot carry the format.
   */
  importer?:
    | "3d"
    | "step"
    | "iges"
    | "wrl"
    | "glb"
    | "gltf"
    | "obj"
    | "stl"
    | "ply"
    | "3mf"
    | "fbx"
    | "dae"
    | "usd"
    | "3dxml"
    | "jt"
    | "kicad_pcb"
    | "pcb.tsx"
    | "pcb.jsx"
    | "pcb.py"
    | "pcb.rs";
  /**
   * One node of the linked file, where the file holds several things a placement may place: for a 3DXML
   * (`importer: "3dxml"`), the ReferenceRep it draws, `<structure file>#<id>` (`Product.3dxml#4`;
   * docs/formats.md § 3DXML); for a JT file (`importer: "jt"`), the shape node it draws, by its object id in the
   * file's scene graph (`49`; docs/formats.md § JT). Absent: the whole file.
   */
  node?: string;
  /**
   * Millimetres represented by one source coordinate for unitless/scene formats. Defaults are
   * format-aware (glTF/VRML standard metres → 1000 mm; OBJ/STL → 1 mm). KiCad WRL adapters set 2.54.
   */
  unitScaleMm?: number;
  /**
   * Where to place the linked part's bodies in this document's space.
   * @default {"position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}
   */
  placement: Placement;
  /**
   * THE COMPONENT THIS BODY BELONGS TO — the placement feature whose footprint owns it.
   *
   * A placed electronic component is ONE thing with TWO kinds of feature: the PLACEMENT (which
   * carries the pads, and is what a planar assembly constraint holds) and its MODEL BODIES (the
   * `.wrl`/`.step` solids a user actually sees). Before this field they were siblings with no
   * relation, and the consequence was the exact failure W7/W8's must-fail control is named after:
   * moving the mate moved the copper and left the body behind, while {@link unheldComponents}
   * reported the document CLEAN because the body had no mate to disagree with.
   *
   * MEASURED on `interf_u.kicad_pcb`: 47 `externalPart` features — 24 placements carrying pads and
   * 23 model bodies carrying none. `holdFootprintsOnLayerPlanes` passed over all 23 with a silent
   * `continue` whose comment said "a mechanical placement holds nothing, by declaration" — and
   * nothing in the data distinguished a mechanical body from a footprint whose authoring failed.
   * This field is that distinction, declared rather than inferred.
   */
  component?: Id;
  /**
   * THIS BODY'S POSE IN ITS COMPONENT'S FRAME. Present exactly when {@link component} is.
   *
   * `placement` on such a body is DERIVED — `applyPlanarMates` recomputes it as
   * `componentPlacement ∘ localPlacement` on every rebuild, the same way a held component's own
   * placement is derived from `(u, v, θ, side)`. So this is the declaration and `placement` is the
   * answer, which is why writing `placement` on a body of a held component snaps back exactly as
   * writing it on the component does.
   */
  localPlacement?: Placement;
  /**
   * THE PADS THIS PLACEMENT PRODUCES, when it is a placed electronic component.
   *
   * Absent on every mechanical part, which is what makes a component placement a terminal producer
   * (band ②) by DECLARATION rather than by type. A part with no footprint produces no pads, so no
   * trace can bind to it — the same law that keeps a mounting hole out of a netlist.
   */
  footprint?: ComponentFootprint;
  /**
   * A placed 3D document: what of it is left out here, each by the id, the name or the part number its own file gives
   * it (`*` matches any text): a body it makes, a file it places (its id names everything placed under it), a fastener
   * stack, an `<item>`. What its file says of a body left out (an `<accept>`, a `<permitted>`, the stacks that hold
   * it) goes with it. An entry that names nothing of the file is an error. One frame in every station, each station
   * with its own deck: `omit={["deck"]}`.
   */
  omit?: string[];
  /**
   * A placed 3D document: where its rods' ends are held here, by the rod's id in its file (a resistor's leads in a
   * breadboard's sockets: `ends={{ leg1: { to: { port: "bb/e12" } } }}`). Each end stated here is held so, over its file's.
   */
  ends?: Record<Id, { from?: RodEnd; to?: RodEnd }>;
  /**
   * A placed 3D document: bodies it makes or files it places, each moved in its file's frame before the placement
   * (a lid opened, a ram lowered), by the id, the name or the part number its own file gives it (a placed file's id
   * moves everything placed under it). What its file says of the body (an `<accept>` or `<permitted>` region, in the
   * body's own frame) moves with it, and so do its spare holes and the fastener stacks that hold only what one move
   * moves. An entry that names nothing of the file is an error.
   */
  moves?: PlacedMove[];
  /**
   * A placed 3D document at other values of its `<parameter>`s, each by its name: a library profile at its cut length
   * (`inputs={{ length: 2830 }}`), a screw at its length. The file is built at those values for this placement alone;
   * a name the file does not declare is an error of the placement.
   */
  inputs?: Record<string, number>;
  /**
   * A placed 3D document's scene comes with it (`<externalPart … scene />`): its bodies, robots, people, policies,
   * agents and systems step here, each id under this placement's (`place-ana`), with its environment when this
   * document declares none (docs/formats.md § a placed file's scene). Only a placement whose importer is `3d`.
   */
  scene?: boolean;
  /** How the linked part's bodies combine with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/** One body of a placed 3D document moved in its file's frame (`<externalPart moves>`). */
export interface PlacedMove {
  /** The body or the placed file, by the id, the name or the part number its own file gives it (`*` matches any text). @pattern \S */
  body: string;
  /** Its move, in the placed file's frame. */
  placement: Placement;
}

export interface CylinderFeature extends FeatureBase {
  type: "cylinder";
  /** The centre of its base, not of the solid (a box's `center` is its middle): it runs `height` from here along `axis`. @unit mm @default [0, 0, 0] */
  center: Vec3;
  /** The direction it rises along. @default [0, 0, 1] */
  axis: Vec3;
  /** @unit mm @exclusiveMinimum 0 @default 10 */
  radius: number;
  /** @unit mm @exclusiveMinimum 0 @default 20 */
  height: number;
  /** How the solid combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

export interface SphereFeature extends FeatureBase {
  type: "sphere";
  /** @unit mm @default [0, 0, 0] */
  center: Vec3;
  /** @unit mm @exclusiveMinimum 0 @default 10 */
  radius: number;
  /** How the solid combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

export interface ConeFeature extends FeatureBase {
  type: "cone";
  /** The centre of its base, not of the solid (a box's `center` is its middle): it runs `height` from here along `axis`. @unit mm @default [0, 0, 0] */
  center: Vec3;
  /** The direction it rises along. @default [0, 0, 1] */
  axis: Vec3;
  /** The radius at the base. @unit mm @minimum 0 @default 10 */
  radius1: number;
  /** The radius at the top (0: a point). @unit mm @minimum 0 @default 0 */
  radius2: number;
  /** @unit mm @exclusiveMinimum 0 @default 20 */
  height: number;
  /** How the solid combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/**
 * A REAL human body: MakeHuman's hm08 basemesh morphed by its macro targets.
 *
 * The document persists only the eleven macro numbers — gender / age / muscle / weight / height /
 * proportions / cupsize / firmness, each 0..1, plus the three-way ethnicity simplex. Geometry is
 * regenerated deterministically during rebuild by `model/makehuman/feature.ts` from the mirrored CC0
 * corpus. It is the ONLY human body the platform has: the parametric `humanBody` proxy it replaced —
 * ellipsoids and tapered segments, with no morph targets, no joints and no skin weights — was deleted
 * rather than kept alongside, because two generators for one artifact is how the worse one survives.
 *
 * Same parameter shape as `packages/applets/human-body`'s `generate` tool, so the agent-facing contract does
 * not change when the Blender VM job goes away.
 */
export interface MakeHumanFeature extends FeatureBase, MacroParameters {
  type: "makeHuman";
  /**
   * Catmull-Clark refinement levels applied to the body surface. Absent or 0 = the control cage itself.
   *
   * NOT a macro parameter, which is why it sits here rather than in `MacroParameters`: it changes how
   * finely the body is sampled, never what shape it is. Off by default because 13,378 quads is the right
   * body to pose and 214,048 is the right body to render — and because refinement adds no anatomy, only
   * somewhere to put it (`model/makehuman/subdivision.ts`). Level 2 is the one that matters: it takes the
   * anterior thorax from 14.67 mm to 3.71 mm median quad edge, under the ~6 mm a 17–20 mm intercostal
   * space needs. Level 1 stops at 7.40 mm and does not reach it.
   *
   * @integer
   * @minimum 0
   * @maximum 3
   */
  subdivision?: number;
}

export interface LinearPatternFeature extends FeatureBase {
  type: "linearPattern";
  /** Features whose bodies are patterned. @pick feature */
  seedFeature: Id;
  /** The direction of the copies. @default [1, 0, 0] */
  direction: Vec3;
  /** The distance between copies. @unit mm @default 20 */
  spacing: number;
  /** How many there are, the original included. @integer @minimum 1 @default 3 */
  count: number;
  /** Optional second direction. */
  direction2?: Vec3;
  /** The distance between copies in the second direction. @unit mm */
  spacing2?: number;
  /** How many there are in the second direction. @integer @minimum 1 */
  count2?: number;
  /**
   * How the copies combine with the bodies they act on. Absent: the repeated feature's own operation. A pattern of a cut
   * cuts only the bodies it consumes (`consumes`; absent: the bodies the repeated feature consumes).
   */
  operation?: BooleanMode;
}

export interface CircularPatternFeature extends FeatureBase {
  type: "circularPattern";
  /** The feature whose bodies are patterned. @pick feature */
  seedFeature: Id;
  /** The axis the copies turn about. @pick axis */
  axis: AxisRef;
  /** How many there are, the original included. @integer @minimum 1 @default 6 */
  count: number;
  /** Total sweep angle in radians (default 2π). @unit rad @exclusiveMinimum 0 @maximum 6.283185307179586 @default 6.283185307179586 */
  angle?: number;
  /**
   * How the copies combine with the bodies they act on. Absent: the repeated feature's own operation. A pattern of a cut
   * cuts only the bodies it consumes (`consumes`; absent: the bodies the repeated feature consumes).
   */
  operation?: BooleanMode;
}

export interface PathPatternFeature extends FeatureBase {
  type: "pathPattern";
  /** The feature whose bodies are patterned. @pick feature */
  seedFeature: Id;
  /**
   * What the copies are placed along, evenly by length from its start: a sketch's open or closed chain (`{ sketch }`),
   * or a curve in space (`{ curve }`, the id of a `curve` feature). @pick sweepPath
   */
  path: SweepPath;
  /** How many copies along the path. @integer @minimum 1 @default 5 */
  count: number;
  /**
   * Turn each copy as the path turns from its start: on a sketch, about the sketch's normal; on a curve in space, by
   * the curve's rotation-minimizing frame (no roll about the path).
   */
  alignToPath?: boolean;
  /**
   * How the copies combine with the bodies they act on. Absent: the repeated feature's own operation. A pattern of a cut
   * cuts only the bodies it consumes (`consumes`; absent: the bodies the repeated feature consumes).
   */
  operation?: BooleanMode;
}

export interface MirrorFeature extends FeatureBase {
  type: "mirror";
  /**
   * Which feature's TOOL to mirror. Absent mirrors the whole body set instead — the two modes the
   * rebuild has always had, said out loud. It used to be a required id that the one body-mirroring
   * caller filled with `""`, so "mirror the bodies" was spelled as "mirror the feature called
   * nothing".
   *
   * @pick feature
   */
  seedFeature?: Id;
  /** The plane it mirrors about. @pick plane */
  plane: PlaneRef;
  /** Keep original in addition to mirror (default true). @default true */
  keepOriginal?: boolean;
}

/**
 * How a construction plane is placed:
 *   offset         `base` moved along its normal (and turned about its x axis by `angle`: a plane at an angle)
 *   midplane       halfway between `base` and `base2` (two parallel planes: between them; two that meet: the plane
 *                  that halves the angle between them)
 *   twoEdges       through two straight edges that lie in one plane (`edge`, `edge2`)
 *   axisPoint      through an axis (`axis`) and a point off it (`point`)
 *   threePoints    through three points (`point`, `point2`, `point3`)
 *   tangent        touching a cylinder, cone or sphere (`face`), at `angle` about its axis from `base`'s normal
 *   alongPath      at right angles to an edge (`edge`), at the fraction `along` of its length
 *   perpendicular  through a straight edge (`edge`), at right angles to `base`
 * Every method then moves the plane `offset` along its own normal.
 */
export type DatumPlaneMethod = "offset" | "midplane" | "twoEdges" | "axisPoint" | "threePoints" | "tangent" | "alongPath" | "perpendicular";

export interface DatumPlaneFeature extends FeatureBase {
  type: "datumPlane";
  /** How the plane is placed. @default "offset" */
  method?: DatumPlaneMethod;
  /**
   * The plane it starts from: the plane offset or turned; the first of a midplane's two; the plane a tangent plane's
   * angle and a perpendicular plane's right angle are measured from; else the plane whose x axis it keeps where it
   * can. @pick datum
   */
  base: Id;
  /** The second plane of a midplane. @pick datum @showIf {"method": "midplane"} */
  base2?: Id;
  /** The edge it goes through (two edges, perpendicular), or is at right angles to (along a path). @pick edge @showIf {"method": ["twoEdges", "alongPath", "perpendicular"]} */
  edge?: TopoRef;
  /** The second edge it goes through. @pick edge @showIf {"method": "twoEdges"} */
  edge2?: TopoRef;
  /** The axis it goes through. @pick axis @showIf {"method": "axisPoint"} */
  axis?: AxisRef;
  /** A point it goes through. @pick point @showIf {"method": ["axisPoint", "threePoints"]} */
  point?: PointRef;
  /** The second point it goes through. @pick point @showIf {"method": "threePoints"} */
  point2?: PointRef;
  /** The third point it goes through. @pick point @showIf {"method": "threePoints"} */
  point3?: PointRef;
  /** The cylinder, cone or sphere it touches. @pick face @showIf {"method": "tangent"} */
  face?: TopoRef;
  /** Where along the edge, as a fraction of its length from its start. @minimum 0 @maximum 1 @default 0.5 @step 0.05 @showIf {"method": "alongPath"} */
  along?: number;
  /** How far the plane is moved along its own normal. @unit mm @default 10 */
  offset: number;
  /**
   * Offset: the base turned about its own x axis (through its origin) by this angle, before the offset, which then
   * runs along the turned normal (a plane at an angle). Tangent: where on the face it touches, turned about the face's
   * axis from the base's normal. @unit rad @minimum -3.141592653589793 @maximum 3.141592653589793 @showIf {"method": [null, "offset", "tangent"]}
   */
  angle?: number;
}

/**
 * How a construction axis is placed:
 *   cylinder       the axis of a cylinder, cone or torus (`face`)
 *   perpendicular  at right angles to a flat face (`face`), through a point (`point`)
 *   twoPlanes      where two planes meet (`plane`, `plane2`)
 *   twoPoints      through two points (`point`, `point2`)
 *   edge           along a straight edge (`edge`)
 */
export type DatumAxisMethod = "cylinder" | "perpendicular" | "twoPlanes" | "twoPoints" | "edge";

/**
 * A CONSTRUCTION AXIS: a line a revolve, a pattern or a coil turns about, or a plane goes through
 * (`axis={{ type: "datum", axis: <id> }}`). It makes no body.
 */
export interface DatumAxisFeature extends FeatureBase {
  type: "datumAxis";
  /** How the axis is placed. @default "edge" */
  method: DatumAxisMethod;
  /** The cylinder, cone or torus whose axis it is; the flat face it is at right angles to. @pick face @showIf {"method": ["cylinder", "perpendicular"]} */
  face?: TopoRef;
  /** The straight edge it lies along. @pick edge @showIf {"method": "edge"} */
  edge?: TopoRef;
  /** The first plane. @pick plane @showIf {"method": "twoPlanes"} */
  plane?: PlaneRef;
  /** The second plane. @pick plane @showIf {"method": "twoPlanes"} */
  plane2?: PlaneRef;
  /** The point it goes through (perpendicular), the first of two points. @pick point @showIf {"method": ["perpendicular", "twoPoints"]} */
  point?: PointRef;
  /** The second point. @pick point @showIf {"method": "twoPoints"} */
  point2?: PointRef;
}

/**
 * How a construction point is placed:
 *   vertex       at a point (`point`: a body's corner, another construction point, or coordinates)
 *   edgePlane    where an edge (`edge`) meets a plane (`plane`); the edge's line where it is straight
 *   threePlanes  where three planes meet (`plane`, `plane2`, `plane3`)
 *   center       at the centre of a circle or an arc (`edge`), or of a sphere (`face`)
 */
export type DatumPointMethod = "vertex" | "edgePlane" | "threePlanes" | "center";

/** A CONSTRUCTION POINT: a point a plane or an axis goes through (`{ type: "datum", point: <id> }`). It makes no body. */
export interface DatumPointFeature extends FeatureBase {
  type: "datumPoint";
  /** How the point is placed. @default "vertex" */
  method: DatumPointMethod;
  /** The point it is at. @pick point @showIf {"method": "vertex"} */
  point?: PointRef;
  /** The edge: the one a plane cuts, or the circle or arc whose centre it is. @pick edge @showIf {"method": ["edgePlane", "center"]} */
  edge?: TopoRef;
  /** The sphere whose centre it is (in place of an edge). @pick face @showIf {"method": "center"} */
  face?: TopoRef;
  /** The (first) plane. @pick plane @showIf {"method": ["edgePlane", "threePlanes"]} */
  plane?: PlaneRef;
  /** The second plane. @pick plane @showIf {"method": "threePlanes"} */
  plane2?: PlaneRef;
  /** The third plane. @pick plane @showIf {"method": "threePlanes"} */
  plane3?: PlaneRef;
}

export interface DraftFeature extends FeatureBase {
  type: "draft";
  /** Faces to taper. @pick face @minItems 1 */
  faces: TopoTarget[];
  /** Draft angle in radians. @unit rad @default 0.08726646259971647 */
  angle: number;
  /** Pull direction (the neutral/parting direction). @default [0, 0, 1] */
  pullDirection: Vec3;
}

export type HoleStyle = "simple" | "counterbore" | "countersink" | "tapped";

export interface HoleFeature extends FeatureBase {
  type: "hole";
  /** Planar face the hole is placed on; the hole goes inward along -normal. @pick face */
  face: TopoTarget;
  /**
   * Where the holes are, in model coordinates: one hole at each point, moved onto the face along its normal. With
   * neither `positions` nor `sketch`, one hole at the face's centre. @unit mm @minItems 1
   */
  positions?: Vec3[];
  /**
   * Where the holes are, as a sketch of points: one hole at each point of it that no segment uses, moved onto the
   * face along its normal. @pick sketch
   */
  sketch?: Id;
  /** @unit mm @exclusiveMinimum 0 @default 6 */
  diameter: number;
  /** @unit mm @exclusiveMinimum 0 @default 10 @showIf {"through": false} */
  depth: number;
  /** Through-all instead of a fixed depth. @default true */
  through?: boolean;
  /** Plain, counterbored, countersunk, or tapped (drilled at the thread's tap drill and threaded). @default "simple" */
  style: HoleStyle;
  /**
   * A tapped hole's thread: an ISO metric coarse thread ("M6") or a Unified one ("1/4-20", "#10-24"), from the shipped
   * tables (`./hole-sizes.ts` tappedHole). It gives `diameter` (the tap drill), the thread's major diameter and its pitch.
   * @pick thread @showIf {"style": "tapped"}
   */
  thread?: string;
  /** How deep the thread goes from the face (default: the whole hole). @unit mm @exclusiveMinimum 0 @showIf {"style": "tapped"} */
  threadDepth?: number;
  /**
   * The thread is cosmetic (the hole is drilled at the tap drill and the thread is drawn and called out, not cut), or
   * modelled (its helix is cut into the wall). @default "cosmetic" @showIf {"style": "tapped"}
   */
  threadKind?: "cosmetic" | "modeled";
  /** Counterbore/countersink head diameter. @unit mm @exclusiveMinimum 0 @default 12 @showIf {"style": ["counterbore", "countersink"]} */
  headDiameter?: number;
  /** Counterbore depth (counterbore only). @unit mm @exclusiveMinimum 0 @default 4 @showIf {"style": "counterbore"} */
  headDepth?: number;
  /**
   * A standard hole by name: a thread and a fit, "M4 close fit", "M4 normal fit", "M4 loose fit", "M4 tap"
   * (`./hole-sizes.ts`; the sizes are the shipped tables of ISO 273 and ISO 2306). It gives `diameter`, and for a
   * counterbore or a countersink the head. Clear it to give a diameter that is not in the table.
   */
  size?: string;
  /**
   * The diameter's tolerance: an ISO 286 class (`{ class: "H7" }`), deviations (`{ upper: 0.02, lower: 0 }`) or basic
   * (`./tolerances.ts`). The drawing's hole callout writes it; a fit check names the hole by its id.
   */
  tolerance?: import("./tolerances").DimensionTolerance;
  /**
   * Spare holes, left empty on purpose (a breadboard's grid, a bolt pattern for an option): the holes check does not
   * ask what fills them. It reads them by `positions` and `diameter`. @default false
   */
  spare?: boolean;
}

export interface TransformFeature extends FeatureBase {
  type: "transform";
  /** The feature whose bodies move. @pick feature */
  seedFeature: Id;
  /** How far they move. @unit mm */
  translate?: Vec3;
  /** The axis they turn about. @pick axis */
  rotateAxis?: AxisRef;
  /** How far they turn about it. @unit rad */
  rotateAngle?: number;
}

/**
 * SHEET-METAL RULES: the sheet's thickness, bend radius, K-factor and bend relief, one element of the part (`<sheetMetal>`).
 * Every sheet-metal feature of the part reads them where it states no value of its own; a part holds at most one.
 * It makes no geometry.
 */
export interface SheetMetalFeature extends FeatureBase {
  type: "sheetMetal";
  /** The sheet's thickness. @unit mm @exclusiveMinimum 0 @default 2 */
  thickness: number;
  /** The inner bend radius. @unit mm @exclusiveMinimum 0 @default 2 */
  bendRadius: number;
  /** Where the neutral fibre lies through the thickness (0 inside, 1 outside): bend allowance = angle × (radius + K × thickness). @minimum 0 @maximum 1 @default 0.44 @step 0.01 */
  kFactor: number;
  /** The relief cut at each end of a bend that does not run the whole edge: none, a rectangle, or a slot with a round end. @default "rectangular" */
  relief: SheetRelief;
  /** The relief's width along the bend; the thickness when omitted. @unit mm @exclusiveMinimum 0 */
  reliefWidth?: number;
  /** How far the relief runs past the bend; the thickness when omitted. @unit mm @minimum 0 */
  reliefDepth?: number;
  /** The relief cut where two flanges' bends meet at a corner of the sheet. @default "none" */
  cornerRelief?: CornerRelief;
  /** The corner relief's size: a square's side, a round's radius, a tear's width; bend radius + thickness when omitted. @unit mm @exclusiveMinimum 0 */
  cornerReliefSize?: number;
  /**
   * The gauge table the sheet's thickness is read from: a material's built-in table (`@commandagi/3d-core/sheet-metal`
   * GAUGES), or `custom`, the rows of `gauges`. With `gauge`, the gauge's row sets the thickness (and the bend radius and
   * K-factor where the row gives them); without, `thickness` holds.
   */
  gaugeTable?: GaugeTable;
  /** The gauge, as its table names it ("16"). */
  gauge?: string;
  /** The rows of a custom gauge table (imported from a CSV: gauge, thickness, bend radius, K-factor). */
  gauges?: SheetGauge[];
}

export type SheetRelief = "none" | "rectangular" | "obround";

/** A corner relief: none, a square, a round hole, or a tear (a narrow round). */
export type CornerRelief = "none" | "square" | "round" | "tear";

export type GaugeTable = "steel" | "stainless" | "aluminium" | "custom";

/** One gauge of a custom table. */
export interface SheetGauge {
  /** Its name ("16", "1/16"). */
  gauge: string;
  /** @unit mm @exclusiveMinimum 0 */
  thickness: number;
  /** @unit mm @exclusiveMinimum 0 */
  bendRadius?: number;
  /** @minimum 0 @maximum 1 */
  kFactor?: number;
}

/**
 * A CORNER'S RELIEF, set on one corner: where the bends of two flanges (by their features' ids) meet, this relief in place of
 * the rules'. It makes no geometry of its own.
 */
export interface SheetCornerFeature extends FeatureBase {
  type: "sheetCorner";
  /** The two flanges whose bends meet at the corner. @pick feature @minItems 2 @maxItems 2 */
  flanges: Id[];
  /** The relief at this corner. @default "round" */
  relief: CornerRelief;
  /** Its size; the rules' (or bend radius + thickness) when omitted. @unit mm @exclusiveMinimum 0 */
  size?: number;
}

/**
 * CONVERT TO SHEET METAL: a thin-walled part (a shelled box, a bent solid) made a sheet-metal part. From the face picked,
 * its wall is the base; each wall joined to the base along a straight edge, by a sharp edge or a cylindrical bend, becomes an
 * edge flange; where two walls meet at a sharp corner, the corner is ripped. The walls must be planar and of one
 * thickness.
 */
export interface SheetConvertFeature extends FeatureBase {
  type: "sheetConvert";
  /** A face of the base wall (its inside or outside). @pick face */
  face: TopoTarget;
  /** The bend radius where a wall meets the base at a sharp edge; the rules' (else the thickness) when omitted. A cylindrical bend keeps its own. @unit mm @exclusiveMinimum 0 */
  bendRadius?: number;
}

/** Where an edge flange's bend sits against the edge it is built on. */
export type FlangePosition = "outside" | "materialInside" | "materialOutside";

/** A BASE FLANGE: the first sheet of a sheet-metal part, a closed sketch profile made as thick as the rules' sheet. */
export interface SheetBaseFeature extends FeatureBase {
  type: "sheetBase";
  /** The closed sketch regions the sheet takes. @pick profile */
  profile: ProfileRef;
  /** The sheet's thickness; the rules' when omitted. @unit mm @exclusiveMinimum 0 */
  thickness?: number;
  /** Make the sheet on the other side of the sketch plane. */
  reverse?: boolean;
}

export interface SheetFlangeFeature extends FeatureBase {
  type: "sheetFlange";
  /** Straight boundary edge to flange from. @pick edge */
  edge: TopoTarget;
  /** Flange wall length (mm). @unit mm @exclusiveMinimum 0 @default 15 */
  length: number;
  /** Bend angle in radians (π/2 = perpendicular wall). @unit rad @exclusiveMinimum 0 @maximum 3.141592653589793 @default 1.5707963267948966 */
  angle: number;
  /** Sheet thickness (mm); auto-derived from the body when omitted. @unit mm @exclusiveMinimum 0 */
  thickness?: number;
  /** Inner bend radius (mm); the rules' when omitted, else the thickness. @unit mm @minimum 0 */
  bendRadius?: number;
  /**
   * Where the bend sits: "outside" adds the bend beyond the edge; "materialInside" sets the edge back so the wall's outer
   * face is where the edge was; "materialOutside" so its inner face is. @default "outside"
   */
  position?: FlangePosition;
  /** How far the flange starts in from the edge's first end. @unit mm @minimum 0 */
  startOffset?: number;
  /** How far the flange stops short of the edge's other end. @unit mm @minimum 0 */
  endOffset?: number;
}

/** A HEM: the sheet's edge bent right back on itself (180°), leaving `gap` between the two layers. */
export interface SheetHemFeature extends FeatureBase {
  type: "sheetHem";
  /** The straight edge to hem; the side of the sheet it is on is the side the hem folds to. @pick edge */
  edge: TopoTarget;
  /** The length of the folded-back layer. @unit mm @exclusiveMinimum 0 @default 8 */
  length: number;
  /** The gap between the sheet and its folded-back layer (twice the hem's inner radius). @unit mm @exclusiveMinimum 0 @default 1 */
  gap: number;
  /** Sheet thickness; the rules' when omitted. @unit mm @exclusiveMinimum 0 */
  thickness?: number;
}

/** A FOLD: a flat sheet bent along a line of a sketch drawn on it; the bend's middle is on the line. */
export interface SheetFoldFeature extends FeatureBase {
  type: "sheetFold";
  /** The sketch whose line the sheet bends along. @pick sketch */
  sketch: Id;
  /** The line of the sketch, by its id; the sketch's first line when omitted. */
  line?: string;
  /** The bend angle. @unit rad @exclusiveMinimum 0 @maximum 3.141592653589793 @default 1.5707963267948966 */
  angle: number;
  /** Inner bend radius; the rules' when omitted. @unit mm @exclusiveMinimum 0 */
  bendRadius?: number;
  /** Move the sheet on the other side of the line. */
  flip?: boolean;
  /** Bend to the other face of the sheet. */
  reverse?: boolean;
}

/**
 * A FORMED FEATURE pressed into a flat sheet along a line of a sketch drawn on its face: a `bead` (a rib: the sheet
 * pushed out into a round-bottomed channel, closed at both ends, which stiffens a panel) or a `louvre` (a lanced vent:
 * the sheet cut along the line and the half on one side pushed out into a hood, open on the line). Its section is a
 * circular arc of chord `width` and height `depth`, the sheet's thickness kept along it; its ends are rounded.
 * A press or a turret punch forms it while the sheet is flat, so it comes before the part's first bend, and the
 * flat pattern carries it.
 */
export interface SheetFormFeature extends FeatureBase {
  type: "sheetForm";
  /** Bead or louvre. @default "bead" */
  kind: SheetFormKind;
  /** The sketch on the sheet's face whose line the form runs along; its plane's normal is the way it rises. @pick sketch */
  sketch: Id;
  /** The line of the sketch, by its id; the sketch's first line when omitted. */
  line?: string;
  /** The form's width across the line, at the face. @unit mm @exclusiveMinimum 0 @default 12 */
  width: number;
  /** How far the form stands out of the face; more than the sheet's thickness. @unit mm @exclusiveMinimum 0 @default 4 */
  depth: number;
  /** The sheet's thickness; the rules' when omitted. @unit mm @exclusiveMinimum 0 */
  thickness?: number;
  /** Rise to the other side of the sketch's plane (the sheet's other face is then the sketch's). */
  reverse?: boolean;
  /** A louvre's hood on the other side of the line. */
  flip?: boolean;
}

export type SheetFormKind = "bead" | "louvre";

/**
 * THE FLAT PATTERN: every base flange, edge flange, hem and fold of the part developed flat (each bend becomes its bend
 * allowance). Suppressed, the part is folded again.
 */
export interface UnfoldFeature extends FeatureBase {
  type: "unfold";
  /** K-factor for bend-allowance (neutral-fibre) computation; the rules' when omitted, else 0.44. @minimum 0 @maximum 1 @widget slider @step 0.01 */
  kFactor?: number;
  /** Only these bends (flange, hem, fold or convert features, by id) are flattened; the rest stay bent. Every bend when omitted. @pick feature */
  bends?: Id[];
}

/** REFOLD: the bends an unfold flattened, bent again, with what was cut across them while they were flat. */
export interface SheetRefoldFeature extends FeatureBase {
  type: "sheetRefold";
  /** The unfold whose bends are bent again. @pick feature */
  unfold: Id;
}

/** A weldment's structural section (`@commandagi/3d-core/weldment` PROFILES holds the standard sizes). */
export type FrameProfile = "squareTube" | "rectTube" | "angle" | "channel" | "roundTube";

/** How a member's end meets another member's side. */
export type FrameJoint = "trim" | "cope" | "butt" | "none";

/** How two frame members meet at a corner of the sketch: cut at the bisector, one butting on the other, or untrimmed. */
export type FrameCorner = "miter" | "butt" | "none";

/** FRAME MEMBERS: a structural section swept along lines of a sketch, one body per line, trimmed where two meet. */
export interface FrameMemberFeature extends FeatureBase {
  type: "frameMember";
  /** The sketch whose lines the members run along (their centre lines). @pick sketch */
  sketch: Id;
  /** The lines, by id; every line of the sketch when omitted. */
  segments?: string[];
  /** The section. @default "squareTube" */
  section: FrameProfile;
  /** The standard size, as the profile library names it (width × height × wall, or diameter × wall). @default "40x40x3" */
  size: string;
  /** How members meet at a shared end. @default "miter" */
  corner: FrameCorner;
  /**
   * How a member's end meets members it does not meet end to end: an end on another member's side (a T), or a corner of
   * three or more members, where the first member and any in line with it run through. `trim`: the end is cut flat at the
   * other's near face; `cope`: the other's outer shape is cut out of the end; `butt`: the end stops at the other's near
   * face without reaching into its corner (square, as cut); `none`: untrimmed. @default "trim"
   */
  joint?: FrameJoint;
  /** The section turned about the member's axis. @unit rad */
  rotate?: number;
}

/** AN END CAP: a plate that closes the open end of a frame member, on its end face. */
export interface EndCapFeature extends FeatureBase {
  type: "endCap";
  /** The member's end face; or name the member below. @pick face */
  face?: TopoTarget;
  /** The frame member feature whose member's end is capped, in place of a picked face. @pick feature */
  member?: Id;
  /** Which of its lines (by id); without one, every free end of the frame (an end no other member reaches) is capped. */
  segment?: string;
  /** Which end of the named line. @default "end" */
  end?: "start" | "end" | "both";
  /** The plate's thickness. @unit mm @exclusiveMinimum 0 @default 3 */
  thickness: number;
  /** Set the plate into the tube's opening, flush with the end, instead of on the end. */
  inside?: boolean;
}

export interface WrapTextFeature extends FeatureBase {
  type: "wrapText";
  /** Cylindrical face to wrap onto. */
  face: TopoTarget;
  /** Baked 2D template (text or any closed regions) in u (circumference) / v. */
  sketch: Sketch;
  /** Radial depth (mm). @unit mm @default 1 */
  depth: number;
  /** Raise the letters, or cut them into the face. @default "emboss" */
  mode: "emboss" | "engrave";
}

export interface DeleteFaceFeature extends FeatureBase {
  type: "deleteFace";
  /** Faces to remove; the body heals around them. @pick face @minItems 1 */
  faces: TopoTarget[];
}

export interface FullRoundFeature extends FeatureBase {
  type: "fullRound";
  /** Narrow strip face to replace with a rolling-ball blend. @pick face */
  face: TopoTarget;
}

export interface DomeFeature extends FeatureBase {
  type: "dome";
  /** Planar face to bulge. @pick face */
  face: TopoTarget;
  /** Apex height along the face normal (negative = inward dimple). @unit mm @default 10 */
  height: number;
  /** Profile-ring count (smoothness). @integer @minimum 2 @maximum 24 @default 6 */
  rings?: number;
}

export interface CopyBodyFeature extends FeatureBase {
  type: "copyBody";
  /** The body to copy: its id, the feature that made it (`base`, `split:2`). @pick body */
  bodyId: string;
  /** Translation applied to the copy (mm). @unit mm */
  translate?: Vec3;
  /** Optional rotation of the copy. @pick axis */
  rotateAxis?: AxisRef;
  /** How far the copy turns about that axis. @unit rad */
  rotateAngle?: number;
  /** Number of copies to lay out along the translation (default 1). @integer @minimum 1 @default 1 */
  count?: number;
}

export interface ThreadFeature extends FeatureBase {
  type: "thread";
  /** Cylindrical face to thread. @pick face */
  face: TopoTarget;
  /** Distance between thread crests (mm). @unit mm @exclusiveMinimum 0 @default 1.5 */
  pitch: number;
  /** Threaded length along the axis (mm). @unit mm @exclusiveMinimum 0 @default 10 */
  length: number;
  /** Radial thread depth (mm). @unit mm @exclusiveMinimum 0 @default 0.9 */
  depth: number;
  /** Internal (tapped hole) vs external (bolt). */
  internal?: boolean;
  /** Right-handed (default) vs left-handed. @default true */
  rightHanded?: boolean;
}

export interface CoilFeature extends FeatureBase {
  type: "coil";
  /** Cross-section profile (a sketch region), offset from the axis. @pick profile */
  profile: ProfileRef;
  /** Axis the coil winds around. @pick axis */
  axis: AxisRef;
  /** Axial advance per turn (mm). @unit mm @exclusiveMinimum 0 @default 8 */
  pitch: number;
  /** Number of revolutions. @exclusiveMinimum 0 @default 5 */
  turns: number;
  /** Right-handed (default) vs left-handed. @default true */
  rightHanded?: boolean;
  /** How the solid combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

export interface CombineFeature extends FeatureBase {
  type: "combine";
  /** Union fuses all bodies; subtract cuts the rest from the first; intersect keeps the overlap. @default "union" */
  operation: "union" | "subtract" | "intersect";
}

export interface OffsetFacesFeature extends FeatureBase {
  type: "offsetFaces";
  /** Faces to push/pull along their normals. @pick face @minItems 1 */
  faces: TopoTarget[];
  /** How far along their normals (negative: inward). @unit mm @default 1 */
  distance: number;
}

export interface ThickenFeature extends FeatureBase {
  type: "thicken";
  /**
   * The bodies to thicken, by id (a surface becomes a solid of this thickness). Absent: every body, each grown (or,
   * negative, shrunk) evenly. @pick body
   */
  bodies?: string[];
  /** How thick, along the surface's normal (negative: the other side); for a solid, the uniform offset. @unit mm @default 1 */
  distance: number;
  /** A surface thickens to both sides of itself, half each way. */
  symmetric?: boolean;
}

/** TRIM A SURFACE: cut a surface body by a plane, a flat face or another surface, and keep one side. */
export interface TrimSurfaceFeature extends FeatureBase {
  type: "trimSurface";
  /** The surface body to trim, by id. @pick body */
  body: string;
  /** What cuts it, when it is a plane: a construction plane, a base plane or a flat face. @pick plane */
  tool?: PlaneRef;
  /** What cuts it, when it is another surface body (in place of `tool`), by id. @pick body */
  toolBody?: string;
  /** Keep the side the tool's normal points to (the other side is kept when false). @default true */
  keepFront?: boolean;
}

/**
 * UNTRIM A SURFACE: fill its openings. With no `edges`, each face's own holes are taken away; with `edges`, each opening
 * whose boundary holds one of them (a loop of open edges, which may run along several faces: a box with no lid) is
 * closed by a face, flat when the loop is, else a filling surface through it.
 */
export interface UntrimSurfaceFeature extends FeatureBase {
  type: "untrimSurface";
  /** The surface body, by id. @pick body */
  body: string;
  /** An open edge of each opening to fill. @pick edge */
  edges?: TopoRef[];
}

/**
 * EXTEND A SURFACE: grow a surface body past its open edges, each face continued along its own surface (the natural
 * extension: a plane stays the plane, a cylinder goes on round, a B-spline goes on as its last span), joined to the
 * body. An edge is a side of its face's parameter rectangle.
 */
export interface ExtendSurfaceFeature extends FeatureBase {
  type: "extendSurface";
  /** The open edges to extend. @pick edge @minItems 1 */
  edges: TopoRef[];
  /** How far each is extended. @unit mm @exclusiveMinimum 0 @default 5 */
  distance: number;
}

/**
 * STITCH SURFACES: join surface bodies that share their edges into one body. When the joined faces close a volume, the
 * body is a solid.
 */
export interface StitchFeature extends FeatureBase {
  type: "stitch";
  /** The surface bodies to join, by id. @pick body @minItems 1 */
  bodies: string[];
  /** How far apart two edges may be and still be joined. @unit mm @exclusiveMinimum 0 @default 0.01 */
  tolerance?: number;
}

/**
 * REPLACE A FACE of a solid by a surface: the faces next to it are continued along their own surfaces to the surface,
 * and the surface closes the body there. The body grows to it or is cut back to it.
 */
export interface ReplaceFaceFeature extends FeatureBase {
  type: "replaceFace";
  /** The face replaced. @pick face */
  face: TopoTarget;
  /** The surface body it is replaced by, by id (it stays a body of its own). @pick body */
  surface: string;
}

/** OFFSET A SURFACE: a new surface body at a distance from a surface body, along its normal. */
export interface OffsetSurfaceFeature extends FeatureBase {
  type: "offsetSurface";
  /** The surface body to offset, by id. @pick body */
  body: string;
  /** How far along its normal (negative: the other way). @unit mm @default 2 */
  distance: number;
}

export interface SplitFeature extends FeatureBase {
  type: "split";
  /** Plane that cuts bodies into separate pieces. @pick plane */
  plane: PlaneRef;
}

export interface ScaleFeature extends FeatureBase {
  type: "scale";
  /**
   * Scales EVERY body in the document. It carried a `seedFeature` that the rebuild never read and
   * the only authoring path (`scaleModel`) filled with `""` — a required field naming nothing,
   * which reads as a promise that a scale can be aimed at one feature's body. It cannot.
   *
   * @exclusiveMinimum 0
   * @default 1
   */
  factor: number;
  /** Scale about this point (defaults to the origin). @unit mm */
  center?: Vec3;
}

export interface RibFeature extends FeatureBase {
  type: "rib";
  /** Sketch feature whose (open or closed) chain defines the rib path. @pick sketch */
  sketch: Id;
  /** Wall thickness (mm). @unit mm @exclusiveMinimum 0 @default 3 */
  thickness: number;
  /** Extrude distance perpendicular to the sketch plane (mm). @unit mm @exclusiveMinimum 0 @default 20 */
  depth: number;
  /** Thicken symmetrically about the path (default true). @default true */
  bothSides?: boolean;
  /** How the solid combines with the bodies before it. @default "add" */
  operation: BooleanMode;
}

/**
 * A subdivision-surface body (Catmull-Clark). Authored in the **sculpt** mode as an editable control
 * cage — a quad mesh you push/pull/subdivide — and committed into the document as a body. The cage is
 * stored verbatim (control points + quad faces); the surface is computed by subdividing `level` times
 * (pure TS subdivision in `cad/model/subdiv.ts`), then meshed for display. Independent of the OCC
 * kernel (which has no native subdivision), so it works everywhere.
 */
export interface SubdivBodyFeature extends FeatureBase {
  type: "subdivBody";
  /** Control-cage vertices (object space, mm). */
  controlPoints: Vec3[];
  /** Quad (or tri) faces as indices into {@link controlPoints}. */
  faces: number[][];
  /** Catmull-Clark subdivision iterations (0 = the raw cage). */
  level: number;
  /** How the resulting solid combines with existing bodies (default "new"). */
  operation?: BooleanMode;
}

/**
 * A generated / imported **triangle-mesh body** — the landing spot for prompt/image → 3D model output
 * (the platform's generative-model router, `deployments/platform/cloudflare/api-worker/src/agent/fal.ts`, which replaced the removed
 * `gen3d` Lambda) and any raw mesh (GLB/OBJ). Unlike a B-rep body it is NOT an OCC solid: the decoded
 * triangles are stored verbatim (like {@link ImportFeature} embeds STEP text) and drawn directly by the
 * viewport, kernel-free — so a generative mesh (often non-manifold, high-poly) renders without a fragile
 * B-rep conversion. It is a first-class doc feature (persists, animates, is paintable), but not yet a
 * CSG operand (booleans/fillets on it are a later "remesh → B-rep" step). Geometry is flat arrays so the
 * document stays plain data.
 */
/** One editable operation over another mesh-producing source node. References are graph edges. */
export interface MeshModifierFeature extends FeatureBase {
  type: "meshModifier";
  input: Id;
  /** Required for shrinkwrap; a dependency, never consumed as the modified output. */
  target?: Id;
  modifier: import("./mesh-modifiers").MeshModifierSpec;
}

export interface MeshBodyFeature extends FeatureBase {
  type: "meshBody";
  /** Original polygon cage. Display indices must be its fan triangulation; modifiers retain it. */
  polygons?: number[][];
  /** Interleaved xyz vertex positions (object space, mm): [x0,y0,z0, x1,y1,z1, …]. */
  positions: number[];
  /** Triangle vertex indices into `positions`/3. */
  indices: number[];
  /** Interleaved xyz vertex normals; recomputed from faces when absent. */
  normals?: number[];
  /** Baked packed 0..1 atlas UVs (parallel to `positions`), when this body was created with a real UV
   *  unwrap already computed (e.g. a sculpt commit, which stores its split geometry + UVs here). Absent ⇒
   *  the rebuild unwraps the geometry on load (see model/meshUnwrap). Makes the body paintable. */
  uv?: number[];
  /** Authored texture coordinates from the imported asset. Kept separate from `uv`, which belongs to
   *  the document's paint atlas and may introduce a different set of seam splits. */
  sourceUv?: number[];
  /** Serializable imported materials, including embedded image/raw/compressed texture payloads. */
  sourceMaterials?: SourceMaterial[];
  /** Contiguous index ranges assigning triangles to entries in `sourceMaterials`. */
  materialGroups?: SourceMaterialGroup[];
  /** Provenance for a generated body — drives ground-truth outcome capture + shows in the feature tree.
   *  `fileName` records the source file for imported bodies (GLB/OBJ/USDA/…). */
  source?: {
    prompt?: string;
    expert?: string;
    generationId?: string;
    fileId?: string;
    fileName?: string;
  };
  /**
   * How a world collides this body: a heightfield grid or the exact triangle mesh. Only a world body has it.
   *
   * A world body is measured geometry an ingest lands in a world document (a terrain tile, a building footprint;
   * `api-worker/src/data/world-document.ts`). Its `positions` are world-space mm in the world's local ENU frame,
   * not object space. The fields named `world…` belong to it; an editor shows none of them and keeps them on save.
   */
  worldCollider?: WorldCollider;
  /** The world body's rest centre (world mm). A heightfield's heights are taken relative to its z. @unit mm */
  worldCenter?: [number, number, number];
  /** The world body's friction coefficient. @minimum 0 */
  worldFriction?: number;
  /** The world body's restitution (0: no bounce, 1: a perfect bounce). @minimum 0 @maximum 1 */
  worldRestitution?: number;
  /** Where the world body came from (the tile, the vertical datum, the ground resolution): open provenance. */
  worldMeta?: Record<string, unknown>;
}

/**
 * The collider of a world body ({@link MeshBodyFeature.worldCollider}).
 *
 * A heightfield carries only its grid dimensions, never its heights: the heights are the body's own `positions`
 * (the terrain mesh is the grid, row-major from the south-west corner), so a second copy could disagree with them.
 */
export type WorldCollider = WorldHeightfieldCollider | WorldTrimeshCollider;

/** A regular grid of heights, read from the body's `positions`. */
export interface WorldHeightfieldCollider {
  type: "heightfield";
  /** Grid columns (west → east). @integer @minimum 2 */
  nx: number;
  /** Grid rows (south → north). @integer @minimum 2 */
  ny: number;
  /** The grid's east–west span. @unit mm @exclusiveMinimum 0 */
  sizeX: number;
  /** The grid's south–north span. @unit mm @exclusiveMinimum 0 */
  sizeY: number;
}

/** The body's exact triangle mesh, as a fixed collider. */
export interface WorldTrimeshCollider {
  type: "trimesh";
}

/**
 * A GENERATE feature — a creative generative model (`@commandagi/core` `GEN_MODELS`) as a re-runnable
 * node in the feature graph. It projects into the op-graph dock as a `gen:<modelId>` GenNode (see
 * ui/model/opgraph-projection): scalar inputs (prompt/enum/…) ride in `params`, wired image/mesh inputs
 * in `refs` (inputKey → upstream featureId), and running it (the dock's async `runNode`) generates an
 * asset that lands as a separate splat/mesh feature (`addSciFeature`) and bakes its `provenance` record here. The
 * generate feature itself produces no geometry — it's the recipe; the landed feature is the result.
 */
export interface GenerateFeature extends FeatureBase {
  type: "generate";
  /** The `GEN_MODELS` model id this node runs (e.g. `image-to-splat.trellis`). */
  modelId: string;
  /** Scalar model inputs (prompt/enum/number/seed) — the wireable image/mesh inputs live in `refs`. */
  params: Record<string, unknown>;
  /** Wired inputs: model input key → upstream feature id (its generated output feeds this model). */
  refs?: Record<string, string>;
  /**
   * The last run's one record: where its output landed (downstream chaining, and what renders) and,
   * when the run supplied them, the model's identity and the input and param digests.
   */
  provenance?: import("@commandagi/document/genmodels").GenNodeRecord;
}

// ============================================================================
// Non-B-rep "reality" primitives — the captured / volumetric / scientific layers
// ============================================================================
//
// These live ALONGSIDE the B-rep solids as first-class document features, but they are KERNEL-FREE (never
// OCC shapes) — decoded to typed arrays at rebuild and drawn directly by the viewport, exactly like
// {@link MeshBodyFeature}. They are the substrate for imported reality: point clouds, gaussian-splat
// volumes, neuronal/vascular skeletons (SWC), and scalar/label voxel volumes (NIfTI/NRRD/DICOM). Geometry
// is stored as plain flat `number[]` so the document stays plain data; large sources are downsampled on import
// (each importer documents its cap) so a document never balloons unboundedly. Positions are in mm.
//
// Design rule (from the layered-scientific-asset model): the splat/volume is the gorgeous *evidence* skin
// over the measured world; truth stays in the typed layers (solids, sketches, segmentations). We import
// reality as a primitive, not pretend it's a solid.

/** A raw point cloud — scan points, SWC point sets, or a splat stripped of covariance. */
export interface PointCloudFeature extends FeatureBase {
  type: "pointCloud";
  /** Interleaved xyz positions (mm): [x0,y0,z0, …]. */
  positions: number[];
  /** Interleaved rgb per-point colors, 0..1 (optional — falls back to a neutral tint). */
  colors?: number[];
  /** Screen-space point size (px) hint. */
  pointSize?: number;
  source?: { format?: string; fileId?: string; fileName?: string };
}

/**
 * A **3D Gaussian-Splat volume** — the headline volumetric primitive: a cloud of anisotropic translucent
 * gaussians (position + per-axis scale + orientation + color/opacity), the representation of choice for
 * photoreal capture (video/scan → navigable scene) and volumetric science visualization. Imported from a
 * gaussian PLY (or `.splat`); the DC spherical-harmonic term is baked to an RGB color on import.
 */
export interface GaussianSplatFeature extends FeatureBase {
  type: "gaussianSplat";
  /** Number of gaussians N. */
  count: number;
  /** Means, 3N (mm). */
  positions: number[];
  /** Per-axis world-space scales, 3N (already exp'd from log-scale on import). */
  scales: number[];
  /** Orientation quaternions, 4N [x,y,z,w] (normalized on import). */
  rotations: number[];
  /** Per-splat RGBA, 4N, 0..1 (SH DC → base color via `0.5 + C0·f_dc`, sigmoid(opacity) → alpha). Kept as
   *  the tier-1 view-independent color; higher SH bands (view-dependent) live in `sh`. */
  colors: number[];
  /**
   * Spherical-harmonic degree of the ORIGINAL asset (0..3). 0 = DC only (color is exact); 1..3 = the
   * `f_rest_*` coefficients are preserved in `sh` for a view-dependent renderer. We keep the real 3DGS
   * parameter model rather than collapsing to rgba — see the g-splat fidelity note.
   */
  shDegree?: 0 | 1 | 2 | 3;
  /**
   * Higher-band SH coefficients (excluding the DC term already baked into `colors.rgb`). Layout: per
   * splat, `restCount = (shDegree+1)² − 1` coefficients, each an RGB triple, interleaved
   * `[s0_c0_r,s0_c0_g,s0_c0_b, s0_c1_r,…]`. Length = N·restCount·3. Absent for degree-0 assets.
   */
  sh?: number[];
  /** Provenance + roundtrip metadata: the exact source format so export/interop decisions stay sane. */
  source?: {
    format?: string;
    fileId?: string;
    fileName?: string;
    shDegree?: number;
    splatCount?: number;
  };
}

/**
 * A **molecular structure** — atoms + bonds (+ optional periodic cell), the substrate for real molecular
 * maps of cells, protein/DNA assemblies, and atomically-precise nano-engineering. Imported from the
 * chemistry/crystallography format zoo (PDB, mmCIF, SDF/MOL, MOL2, XYZ, CIF). Kernel-free; rendered
 * ball-and-stick / space-filling. Positions are in ÅNGSTRÖM (rendered scaled) — molecules live at a
 * different scale than mm 3D, so the viewport scales atoms into view; we keep the true Å coordinates.
 */
export interface MoleculeFeature extends FeatureBase {
  type: "molecule";
  /** Interleaved xyz atom positions (Ångström), 3N. */
  positions: number[];
  /** Per-atom atomic number (1=H, 6=C, 7=N, 8=O, …), N — drives CPK color + covalent radius. */
  elements: number[];
  /** Bonds as flat atom-index pairs [a0,b0, a1,b1, …] (may be empty — inferred by distance on render). */
  bonds: number[];
  /** Optional per-bond order (1/2/3/aromatic=4), length = bonds.length/2. */
  bondOrders?: number[];
  /** Optional per-atom chain id (small int) for multi-chain coloring (proteins/complexes). */
  chains?: number[];
  /** Optional periodic unit cell [a,b,c (Å), α,β,γ (deg)] for crystals. */
  cell?: [number, number, number, number, number, number];
  /**
   * Multi-resolution representation — three INDEPENDENT layers that compose (a molecule can show its
   * bonds, its electron cloud, and its nuclei at once). Each axis defaults to the classic ball-and-stick
   * baseline so an untagged molecule renders exactly as before. See the chemistry app's VISUALIZATION.md
   * for the full view-mode ladder this is the first rung of.
   */
  representation?: MoleculeRepresentation;
  source?: {
    format?: string;
    fileId?: string;
    fileName?: string;
    title?: string;
    atomCount?: number;
  };
}

/** The molecular-scale view layers. Composable — the renderer draws every enabled layer. */
export interface MoleculeRepresentation {
  /** The bond/atom layer. "ball-stick" (default) = covalent-radius balls + sticks; "spacefill" = van der
   *  Waals spheres, no sticks; "wire" = thin sticks + dot atoms; "none" = hide it (for an electron/nucleus
   *  layer standing alone). */
  bonds?: "none" | "wire" | "ball-stick" | "spacefill";
  /** The electron layer. "cloud" = a VOLUMETRIC translucent electron-density field, drawn as gaussian splats
   *  (a soft fuzzy cloud, not a hard isosurface shell — total density has no surface). "none" (default) draws
   *  nothing. (Per-orbital / valence-only clouds are the next rungs — see VISUALIZATION.md.) */
  electron?: "none" | "cloud";
  /** The nucleus layer. "nuclei" = tiny bright points at each atomic center; "none" (default) draws nothing. */
  nucleus?: "none" | "nuclei";
}

/**
 * A **skeleton** — a tree/graph of nodes with radii, the native representation for neuronal & vascular
 * morphology (SWC: soma/axon/dendrite trees) and connectome traces. Rendered as radius-varying tubes.
 */
export interface SkeletonFeature extends FeatureBase {
  type: "skeleton";
  /** Node positions, 3N (mm). */
  positions: number[];
  /** Per-node radius, N (mm). */
  radii?: number[];
  /** Per-node parent index into nodes (-1 = root), N — the SWC/edge tree. */
  parents: number[];
  /** Per-node SWC structure tag (0 undefined, 1 soma, 2 axon, 3 basal dendrite, 4 apical dendrite, …) —
   *  drives per-segment coloring. */
  nodeTypes?: number[];
  source?: { format?: string; fileId?: string; fileName?: string };
}

/**
 * A **scalar/label voxel volume** — CT/MRI/microscopy/segmentation grids (NIfTI/NRRD/DICOM). The field is
 * normalized 0..1 and downsampled to a display-friendly grid on import (large clinical volumes don't fit
 * a JSON doc verbatim). Rendered as three orthogonal MPR slice planes or a marching-cubes isosurface.
 */
export interface VolumeFeature extends FeatureBase {
  type: "volume";
  /** Voxel grid dimensions [nx,ny,nz]. */
  dims: [number, number, number];
  /** Voxel spacing (mm) [sx,sy,sz]. */
  spacing: [number, number, number];
  /** World position (mm) of voxel [0,0,0]'s corner. @unit mm @default [0, 0, 0] */
  origin: Vec3;
  /** Scalar field, length nx·ny·nz, x fastest then y then z, normalized 0..1. */
  data: number[];
  /** How to display it. */
  render?: "slices" | "iso";
  /** Iso threshold (0..1) for the "iso" render. */
  iso?: number;
  /** Named colormap (viridis/gray/hot/…). */
  colormap?: string;
  source?: { format?: string; fileId?: string; fileName?: string; kind?: "scalar" | "label" };
}

/**
 * A **graph / network** — nodes at 3D positions joined by edges. The substrate for a CONNECTOME (nodes =
 * cells/neurons, edges = synapses/contacts): "a Drosophila brain with exact cell mappings", a C. elegans
 * wiring diagram, a protein-interaction net, a pipe/circuit network. Kernel-free; rendered as node spheres
 * + edge lines. Distinct from `skeleton` (a within-cell branching tree) — this is the between-cell wiring.
 */
export interface GraphFeature extends FeatureBase {
  type: "graph";
  /** Node positions, 3N (mm — soma/centroid of each cell). */
  nodePositions: number[];
  /** Optional per-node radius, N. */
  nodeSizes?: number[];
  /** Optional per-node RGB color, 3N (0..1) — e.g. by cell type / region / community. */
  nodeColors?: number[];
  /** Optional per-node group id (small int) for coloring when nodeColors is absent. */
  nodeGroups?: number[];
  /** Edges as flat node-index pairs [a0,b0, a1,b1, …]. */
  edges: number[];
  /** Optional per-edge weight (synapse count / strength), length = edges.length/2. */
  edgeWeights?: number[];
  /** Directed (synaptic in→out) vs undirected. */
  directed?: boolean;
  source?: {
    format?: string;
    fileId?: string;
    fileName?: string;
    title?: string;
    nodeCount?: number;
    edgeCount?: number;
  };
}

// ============================================================================
// PCB CONDUCTORS — band ② terminal producers and band ④ conductors
//
// THE LADDER, and the law that 3D DEPENDS ON 2D and never the reverse:
//
//   0D points → [route: 45/90/any]  → 1D CENTRELINE  ← @commandagi/2d-core/geometry
//             → [offset: a width]   → 2D region      ← @commandagi/2d-core/geometry
//             → [extrude]           → 3D body + copper material + electrical  ← HERE
//
// Nothing below knows about copper; nothing in `packages/domain/2d-core` knows about it either, and
// `scripts/checks/check-graphics-substrate.mjs` rule 5 is what keeps the 0D→1D→2D rungs from being written
// a second time up here. There is NO copper geometry type: a conductor is an ordinary body carrying
// an ordinary {@link MaterialDef} plus {@link ConductorElectrical}.
//
// The four bands, and why ② precedes ③ BY CONSTRUCTION rather than by a rule:
//
//   ① base objects        the board body, datums, the layer planes
//   ② terminal producers  component placements · vias · PLATED holes   (each produces PADS)
//   ③ trace sketches      points → route → 2D path, per plane
//   ④ conductors          extrude → body + copper material + electrical
//
// A trace BINDS its endpoints to pads; a binding is a REFERENCE and a reference is a dependency edge
// (L2), so a trace sketch is a descendant of every producer it terminates on and no ordering rule is
// needed. If you find yourself writing one, the bindings are not real edges and that is the bug.
// ============================================================================

/**
 * WHICH COPPER LAYER a conductor lives on — its name and the datum plane it is drawn in.
 *
 * `plane` is a REFERENCE and therefore an edge: a conductor is a descendant of the plane its sketch
 * was drawn on, which is what makes the layer generator's planes ancestors of everything on them.
 * The layer's THICKNESS is deliberately NOT here — it is `ConductorElectrical.finishedThicknessMm`
 * on the conductor itself, because the cross-section (`app-eda/model/layer-stack.ts`) lives one
 * package up and a number restated in two places is a number that disagrees.
 */
export interface CopperLayerRef {
  /** The layer's name as the design's planar geometry refers to it — `F.Cu`, `In1.Cu`, `M1`. */
  name: string;
  /**
   * The datum plane this layer's sketches are drawn on. A dependency edge.
   *
   * ABSENT when the layer is a CURVED SURFACE rather than a plane — a conductor on a moulded part.
   * The sketch is then mounted on that surface's UNWRAPPED domain (W16), which is carried inline on
   * the sketch's own `PlaneRef` and is the only account of where the copper lies. There is no datum
   * plane to name, and naming one anyway would restate a plane the copper is not in. A BARREL still
   * requires one on every layer it joins — a via joins parallel planes at declared offsets, which is
   * what gives it a length — so `viaPlan` and `terminals.ts` refuse its absence by name.
   */
  plane?: Id;
}

/**
 * THE 0D RUNG, as a reference: an ORDERED run of points inside one sketch.
 *
 * Deliberately shaped like {@link ProfileRef} in its first field, so `featureDependencies`'s existing
 * `path`/`profile` handling already sees the sketch edge. The point ORDER is the authored sequence of
 * the run and is intrinsic to this reference — it is not a presentation order and no UI gesture can
 * change it (contrast `doc.presentation`, which evaluation may never read).
 */
export interface ConductorPathRef {
  sketch: Id;
  /** Sketch point ids, in the order the run passes through them. */
  points: Id[];
  /**
   * THE POINTS AFTER WHICH THE DRAWN CURVE ENDS AND THE NEXT BEGINS — a cut in the DOMAIN.
   *
   * A run is a list of curves. On a datum plane it is always one, and on an unwrapped surface it is
   * one for every run that does not cross a SEAM: a seam is a cut in the flat view that is not a cut
   * on the part, so a conductor crossing it is drawn as two curves whose facing ends land on the same
   * point of the part, and the lift rejoins them there (`model/unwrap/map.ts`).
   *
   * IT CANNOT BE INFERRED, and `map.ts` measured why: in the flat domain the step `[2piR, y] -> [0,
   * y]` and the step `[0, y] -> [2piR, y]` are the same two points, and the first means "stop at the
   * cut and resume on the other side" while the second means "run all the way round the barrel".
   * Guessing gave a flex circuit wrapped once round its barrel a length of 0 mm. So the author says,
   * and this is where they say it. Absent (the usual case) means one curve.
   */
  breakAfter?: Id[];
}

/**
 * A PCB TRACE — the 2D→3D rung. Points → route → centreline → offset → region → extrude.
 *
 * The angle RULE is a property of this OP, not of a drawing tool: changing `rule` RE-ROUTES and the
 * user redraws nothing. A tool that emitted constraints while you drew would leave behind a set that
 * was only correct at the moment of drawing.
 */
export interface PcbTraceFeature extends FeatureBase {
  type: "pcbTrace";
  /** Analytic circular arc through exactly three ordered path points; requires rule any. */
  centreline?: "arc-through-three-points";
  /** The authored points — band ③'s sketch. */
  path: ConductorPathRef;
  /** The copper layer this run is on. */
  layer: CopperLayerRef;
  /** 45 / 90 / any. A PROPERTY of the op. */
  rule: RoutingRule;
  bias?: RouteBias;
  /** Trace width in mm — the 1D→2D offset, an extrusion WITHIN the plane. */
  width: number;
  join?: OffsetJoin;
  cap?: OffsetCap;
  /** The electrical half. σ, finished thickness (which the extrude travels through), surrounding ε_r. */
  conductor: ConductorElectrical;
  /** Overrides the copper preset. Absent means copper. */
  material?: MaterialDef;
  /**
   * WHICH PADS THIS RUN IS BOUND TO — L3. Written only by `bindTraceEndpoint`, which binds or
   * REFUSES; there is no "visually coincident but unbound" state to represent.
   */
  bindings?: TerminalBinding[];
  /** How the copper combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/**
 * A VIA — sketch points into an op, exactly like a trace, and that sameness is the evidence the
 * decomposition is a real structure rather than a convenient one.
 *
 * Being a sketch POINT rather than a bare placement is the entire benefit: `distance`, `midpoint`,
 * `symmetric` and every other {@link import("./sketch/types").ConstraintKind} already apply to it. A
 * separate via-placement type would rebuild all of that, worse.
 *
 * It produces a barrel BODY spanning the planes and a PAD on every layer it touches, so it is an
 * ancestor of SEVERAL sketches at once — which a DAG handles natively and a timeline could only have
 * handled by inventing a linearisation.
 */
export interface GenerateViaFeature extends FeatureBase {
  type: "generateVia";
  /** The placement points. One via per point. */
  at: ConductorPathRef;
  /** Every copper layer the barrel touches, outermost first. Two for a through via, more for a span. */
  layers: CopperLayerRef[];
  /** Finished hole diameter, mm. */
  drillMm: number;
  /** Annular pad diameter on each layer it touches, mm. */
  padDiameterMm: number;
  conductor: ConductorElectrical;
  material?: MaterialDef;
  /** How the copper combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/**
 * A PLATED through-hole — a terminal producer, and a DIFFERENT NODE from the mechanical `hole` it is
 * routinely confused with.
 *
 * The split is the whole point: a plated hole has a pad and belongs in band ②; a mechanical hole is
 * subtractive on the board body only and belongs in band ①. Calling them one thing is how a mounting
 * hole ends up in a netlist. `hole` (see {@link HoleFeature}) stays exactly what it was.
 */
export interface PlatedHoleFeature extends FeatureBase {
  type: "platedHole";
  at: ConductorPathRef;
  layers: CopperLayerRef[];
  drillMm: number;
  padDiameterMm: number;
  conductor: ConductorElectrical;
  material?: MaterialDef;
  /** How the copper combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/**
 * A COPPER POUR — A REGION SWEPT ON A PLANE, and the second special case that disappears.
 *
 * `EdaCopper.zones` rode as VERBATIM KiCad `SList` s-expressions, adopted because "an unfilled
 * outline and a fill result are the same form". That is an EXCHANGE-FORMAT fact and it belongs in the
 * exchange layer; it is not a reason for the document to hold a private geometry format for one
 * domain. A pour is a conductor like any other: a closed boundary in a layer plane, offset to
 * nothing, extruded through the same finished thickness, carrying the same material and the same
 * {@link ConductorElectrical}.
 *
 * The evidence that it is not a special entity is that it shares `PcbTraceFeature`'s FIELD NAMES —
 * `path`, `layer`, `rule`, `conductor`, `bindings` — so `featureDependencies`, `resolveBodyMeta`,
 * `realisedNets` and `buildTraceSolid` needed no arm for it. The ONE thing that differs is that the
 * boundary is the region rather than a centreline to be widened, which is `width`'s absence.
 */
export interface CopperPourFeature extends FeatureBase {
  type: "copperPour";
  /** The closed boundary — band ③'s sketch, the run of points the outline passes through. */
  path: ConductorPathRef;
  /** The copper layer this pour fills. */
  layer: CopperLayerRef;
  /** The angle rule the boundary is routed under — a pour's edge obeys the same rule a trace's does. */
  rule: RoutingRule;
  bias?: RouteBias;
  /** The electrical half. σ, finished thickness (which the extrude travels through), surrounding ε_r. */
  conductor: ConductorElectrical;
  /** Overrides the copper preset. Absent means copper. */
  material?: MaterialDef;
  /**
   * WHICH PADS THIS POUR IS BOUND TO — L3, and the same door a trace uses.
   *
   * A pour that cannot be in a net is not a conductor, and the reference-plane question ("which net
   * pours this layer") is the single most consequential thing a parasitic extraction asks. So a pour
   * binds exactly as a run does, through `bindTraceEndpoint`, and `realisedNets` reads it through the
   * same union.
   */
  bindings?: TerminalBinding[];
  /** How the copper combines with the bodies before it. @default "new" */
  operation: BooleanMode;
}

/**
 * ONE PAD of a component's footprint, in the copper-layer plane's own (u,v) millimetres relative to
 * the placement origin.
 *
 * A component placement is a terminal producer for the same reason a via is — it produces the
 * connection points traces terminate on — and that shared output is what puts them in one band.
 */
export interface FootprintPad {
  /** The pin this pad is, as the part names it: `1`, `A2`, `GND`. */
  terminal: string;
  /** Which copper layer the pad is on. */
  layer: string;
  /** Pad centre in the layer plane's (u,v) mm, relative to the placement origin. */
  at: [number, number];
  /** Pad extent (u,v) in mm. Presentation and clearance; the binding does not read it. */
  size?: [number, number];
}

/** A placed component's footprint — the pads it contributes, and the planes they land on. */
export interface ComponentFootprint {
  /** Footprint library id, when the part came from one (`Resistor_SMD:R_0805_2012Metric`). */
  libId?: string;
  pads: FootprintPad[];
  /** The copper layer planes the pads are projected onto. Each is a dependency edge. */
  layers: CopperLayerRef[];
  /**
   * WHICH SCHEMATIC PART THIS PLACEMENT REALISES — declared, and never matched by name.
   *
   * The ratsnest is the DIFFERENCE between the schematic's authored intent and this document's binding
   * graph (see `model/binding.ts`'s header), and a difference needs a correspondence. Today the two
   * halves are two documents — the net relation is the circuit op-graph and the copper is this 3D document —
   * so the correspondence has to be stated somewhere, and the only alternative to stating it is
   * matching reference designators across the two files. That is the same class of mistake as deriving
   * connectivity from pin-tip coincidence: a convention standing in for a reference, silent when it is
   * wrong, and wrong exactly when two boards share a designator or one is renamed.
   *
   * So this names the circuit part node, opaquely, and a placement that declares none is REFUSED by the
   * ratsnest with that sentence rather than guessed at (`@commandagi/app-eda/model/ratsnest`). It is
   * OPTIONAL because a mechanical placement has no schematic part at all — the same reason `footprint`
   * itself is optional one level up.
   *
   * When the schematic becomes a mode of THIS document (W13), this field's value becomes an ordinary
   * in-document feature id and the cross-document caveat above disappears; the field does not.
   */
  part?: string;
}

/**
 * A BINDING: this conductor is electrically joined to that pad. L3, and L2.
 *
 * Realised connectivity is the connected component of the BINDING graph — structural, exact, stated
 * once, with NO geometric coincidence test anywhere. That is strictly better than a union-find over
 * pin tips, which is geometry deciding electricity, and which shorted every multi-unit symbol in this
 * tree until 2026-09-02 while ERC blamed the user.
 */
export interface TerminalBinding {
  /**
   * WHICH POINT OF THE RUN — by the sketch point's own id, never by its position in
   * {@link ConductorPathRef.points}.
   *
   * This was `endpoint: number`, an array INDEX, while the geometric half of the same fact — the
   * `pad` {@link import("./sketch/types").SketchPin} the bind writes — was keyed on the point id.
   * Nothing reconciled them, and an ordinary path edit pulled them apart: MEASURED — bind endpoint 0
   * of a run, then prepend one point (the mid-route/extend gesture this arc explicitly supports), and
   * `{endpoint: 0}` now names the NEW bare point while the pin still sits on the old one. The run was
   * simultaneously in the netlist and dangling in mid-air, which is the inverse of the state L3
   * exists to prevent, produced silently and reported by nothing.
   *
   * A durable id was available and is what the pin already used; keying one fact two ways is what
   * made the drift possible at all. L1: evaluation reads a NAME, never an array position.
   */
  point: string;
  /** The pad, by its document-unique {@link import("./terminals").PadId}. */
  pad: string;
}

export type Feature =
  | SketchFeature
  | ExtrudeFeature
  | RevolveFeature
  | SweepFeature
  | CurveFeature
  | RodFeature
  | LoftFeature
  | FilletFeature
  | ChamferFeature
  | ShellFeature
  | BoxFeature
  | ImportFeature
  | ExternalPartRef
  | CylinderFeature
  | SphereFeature
  | ConeFeature
  | MakeHumanFeature
  | LinearPatternFeature
  | CircularPatternFeature
  | PathPatternFeature
  | MirrorFeature
  | DatumPlaneFeature
  | DatumAxisFeature
  | DatumPointFeature
  | DraftFeature
  | HoleFeature
  | ThreadFeature
  | RibFeature
  | CoilFeature
  | CombineFeature
  | OffsetFacesFeature
  | ThickenFeature
  | TrimSurfaceFeature
  | UntrimSurfaceFeature
  | ExtendSurfaceFeature
  | StitchFeature
  | ReplaceFaceFeature
  | OffsetSurfaceFeature
  | SplitFeature
  | ScaleFeature
  | DomeFeature
  | WrapTextFeature
  | DeleteFaceFeature
  | FullRoundFeature
  | SheetMetalFeature
  | SheetCornerFeature
  | SheetConvertFeature
  | SheetRefoldFeature
  | SheetBaseFeature
  | SheetFlangeFeature
  | SheetHemFeature
  | SheetFoldFeature
  | SheetFormFeature
  | UnfoldFeature
  | FrameMemberFeature
  | EndCapFeature
  | CopyBodyFeature
  | TransformFeature
  | SubdivBodyFeature
  | MeshBodyFeature
  | MeshModifierFeature
  | PointCloudFeature
  | GaussianSplatFeature
  | SkeletonFeature
  | VolumeFeature
  | MoleculeFeature
  | GraphFeature
  | GenerateFeature
  | PcbTraceFeature
  | CopperPourFeature
  | GenerateViaFeature
  | PlatedHoleFeature
  | CodeFeature;

export type FeatureType = Feature["type"];

/** Kernel-free "reality"/captured primitive feature types (never OCC solids). */
export const EXTRA_FEATURE_TYPES: FeatureType[] = [
  "pointCloud",
  "gaussianSplat",
  "skeleton",
  "volume",
  "molecule",
  "graph",
];

/** Features that create/modify solid bodies (vs. construction-only). */
export const SOLID_FEATURE_TYPES: FeatureType[] = [
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "fillet",
  "chamfer",
  "shell",
  "box",
  "import",
  "externalPart",
  "subdivBody",
  "cylinder",
  "sphere",
  "cone",
  "linearPattern",
  "circularPattern",
  "pathPattern",
  "mirror",
  "draft",
  "hole",
  "thread",
  "rib",
  "coil",
  "combine",
  "offsetFaces",
  "thicken",
  "trimSurface",
  "untrimSurface",
  "extendSurface",
  "stitch",
  "replaceFace",
  "offsetSurface",
  "split",
  "scale",
  "dome",
  "wrapText",
  "deleteFace",
  "fullRound",
  "sheetBase",
  "sheetConvert",
  "sheetRefold",
  "sheetFlange",
  "sheetHem",
  "sheetFold",
  "sheetForm",
  "unfold",
  "frameMember",
  "endCap",
  "copyBody",
  "transform",
  "pcbTrace",
  "generateVia",
  "platedHole",
];

// ============================================================================
// Document
// ============================================================================

/**
 * A 3D document's parameters (`./parameters.ts`): a `ParamBinding.target` addresses a FEATURE id
 * (resolved against `doc.features` by 3D's `applyParameters` in `ui/model/fieldPath.ts`), and a
 * `Parameter` drives one or more of those bindings.
 */
import { type Parameter, type ParamBinding, type ParameterMap } from "./parameters";
export type { Parameter, ParamBinding, ParameterMap };

/**
 * A named band in the left-hand list — a presentation grouping over the DAG, never a constraint on
 * it. This is what lets a PCB show its four bands (base objects → terminal producers → trace
 * sketches → conductors) as bands rather than as an accident of authoring sequence. A group whose
 * members are separated by a real dependency is shown split, because the dependency is the truth.
 */
export interface FeatureGroup {
  id: Id;
  name: string;
  members: Id[];
  collapsed?: boolean;
}

/** The saved arrangement of the left-hand feature list. A VIEW preference; evaluation never reads it. */
export interface FeaturePresentation {
  /** Preferred order. Steers the linearisation; can never make it inadmissible. */
  order?: Id[];
  /** Named bands. Members are kept adjacent where the graph allows. */
  groups?: FeatureGroup[];
  /**
   * THE ROLLBACK MARKER, saved: the part is built up to and with this feature, as it was then, and a feature added goes
   * in after it. The features after it keep their own suppression. Absent: the marker is at the end.
   */
  rollback?: Id;
}

/** A camera that orbits a point: where it looks, how far from it, and the two angles of the orbit. */
export interface ViewCamera {
  /**
   * The point the camera looks at.
   * @unit mm
   */
  target: [number, number, number];
  /**
   * The camera's distance from that point.
   * @unit mm
   * @exclusiveMinimum 0
   */
  radius: number;
  /**
   * The angle about the vertical axis.
   * @unit rad
   */
  theta: number;
  /**
   * The angle down from the vertical axis.
   * @unit rad
   * @minimum 0
   * @maximum 3.141592653589793
   */
  phi: number;
}

/** How a ridden camera stands to what it rides (docs/worlds-and-runs.md § the Matrix's cameras). */
export type RideView = "chase" | "cockpit" | "orbit";

/** What a view's camera rides: applying the view starts the ride; the viewer says so when the thing is not drawn then. */
export interface ViewRide {
  /**
   * What the camera rides: a live or recorded track's id as the viewer's `data-tracks` lists it, a run's aircraft
   * `<aircraft id>@<run id>`, or a body or unit of the document by its feature id or name.
   * @pattern \S
   */
  target: string;
  /** chase: behind and above it; cockpit: at it, looking where it points; orbit: circling it at the chase distance. */
  view: RideView;
}

/** A camera kept under a name (`ThreeDDocument.views`): `<view>` in code. */
export interface NamedView {
  /**
   * The view's key in code.
   * @pattern ^[A-Za-z0-9_.-]+$
   */
  id: string;
  /** The view's name in the Views menu. */
  name: string;
  camera: ViewCamera;
  /** What the camera rides when the view is applied; absent: it rides nothing. */
  ride?: ViewRide;
}

/** The scenes a 3D document can stand in (`ThreeDDocument.backdrop`); "none" is the theme's plain stage. */
export const BACKDROPS = ["none", "studio", "natural", "home", "store", "warehouse", "factory", "space", "grid"] as const;
export type BackdropId = (typeof BACKDROPS)[number];

/**
 * A device definition placed in a design as a unit: the fields a world's unit has (`packages/domain/world/worlds.js`)
 * less those that name one real machine (serial, revision, release, calibration: a world's). `readDesign`
 * (`packages/domain/world/designs.js`) checks it with the world's own unit rules.
 */
export interface PlacedUnit {
  /**
   * The unit's id in the design, as every element of a 3D document is keyed: the unit's uid, `<design address>#<id>`
   * (lower case, digits and `-`, at most 48: `readDesign` holds it to a world's uid rule).
   * @pattern ^[A-Za-z0-9_.-]+$
   */
  id: string;
  /** @pattern \S */
  name: string;
  /** A ref to its device definition (`definition.tsx`), relative to this file, or an address. @pattern \S */
  device: string;
  /** Where it stands in the design's frame. @unit mm @minItems 3 @maxItems 3 */
  position: number[];
  /** Its heading about z. @unit rad */
  rotation: number;
  /** How far its front is raised above level, positive up. @minimum -90 @maximum 90 */
  tilt_deg?: number;
  /** The box it takes, when its definition's model does not say. @unit mm @minItems 3 @maxItems 3 */
  size_mm?: number[];
  /** Its own tuning of its definition's channels, by channel id (a unit adds no channel and changes no transport). */
  channels?: Record<string, unknown>[];
  /** What kind of machine it is, as the views group it (mechanical, ee, bio, aerial, shared …). @pattern \S */
  domain?: string;
  /** `manual`: a person works it (its channels bind no driver); `uncommissioned`: no bench has checked its driver yet. */
  support?: "manual" | "uncommissioned";
  /**
   * The values it runs its definition at, by the definition's `params` (docs/formats.md § factories, a unit's inputs):
   * one machine definition, many units at their own sizes.
   */
  inputs?: Record<string, number | string | boolean>;
}

/**
 * Where a captured place's frame stands on the Earth: its origin (WGS84, the height above the ellipsoid) and the
 * heading of its +y axis.
 */
export interface CaptureGeoPose {
  /** @unit deg @minimum -90 @maximum 90 */
  latDeg: number;
  /** @unit deg @minimum -180 @maximum 180 */
  lonDeg: number;
  /** Above the WGS84 ellipsoid. @unit m */
  heightM: number;
  /** The heading of the frame's +y axis, clockwise from true north (0: its axes are east, north, up). @unit deg */
  headingDeg?: number;
}

/**
 * A captured place drawn in a georeferenced document (the Matrix) as Gaussian splats: `<capture>` in code
 * (docs/worlds-and-runs.md § the Matrix's captured places). It is captured data, never live: the viewer shows its
 * date and source beside it. Geo-core `splats.ts` reads it (`captureSourceOf`, `capturePlacement`, `fileCapture`).
 */
export interface PlacedCapture {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /**
   * A ref to the capture: the `capture.json` of a capture folder (tiled `.spz`, georeferenced by its pipeline), or one
   * splat file, a standard 3DGS `.ply` or a `.spz`, in metres with z up. A path from this file's folder, or an address.
   * @pattern \S
   */
  src: string;
  /** Where its frame stands. One file needs it; a capture folder stands at its own origin, and `at` moves it. */
  at?: CaptureGeoPose;
  /** For one file (a folder's `capture.json` says these itself): the day its photos were taken (ISO, `2017-03-21`). */
  captured?: string;
  /** Where it came from: the published scene's or the photos' page. */
  source?: string;
  /** The licence of the capture and of its photos (an SPDX id: `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC0-1.0` …). */
  licence?: string;
  /** The credit its licence asks for. */
  credit?: string;
  /** The page of terms that was read. */
  terms?: string;
  /** The cameras that took its photos. */
  devices?: string[];
}

/** How a design that places units means to open (a world's view: docs/formats.md § a world's view). */
export interface DesignView {
  camera?: { yaw: number; pitch: number; distance: number; target: number[] };
  quality?: string;
  backdrop?: string;
  walls?: boolean;
  selected?: string;
  [field: string]: unknown;
}

/** The floor space a design's units stand in, in its frame (a world's space): its minimum corner and its size. */
export interface DesignSpace {
  /** @unit mm @minItems 3 @maxItems 3 */
  origin_mm: number[];
  /** @unit mm @minItems 3 @maxItems 3 */
  size_mm: number[];
}

export interface ThreeDDocument {
  id: Id;
  name: string;
  units: "mm";
  planes: Record<Id, DatumPlane>;
  features: Record<Id, Feature>;
  /**
   * HOW THE LEFT-HAND LIST IS ARRANGED — and nothing more. A view preference.
   *
   * This replaces the `order: Id[]` array that used to be the document's spine. The difference is
   * not cosmetic: `order` was READ BY THE REBUILD, which made a total sequence authoritative over a
   * structure that is a DAG, invented an order between independent features, and left a real
   * dependency violation to be discovered by whether the rebuild happened to fail.
   *
   * **Nothing in evaluation may read this field.** `evaluationOrder(doc)` takes `doc.features` and
   * nothing else; a rebuild that consults a saved arrangement is the timeline back again under a new
   * name. The arrangement steers only the choice among features that are ALREADY admissible, so a
   * stale arrangement degrades to "as close to what you asked for as the graph allows" and can never
   * produce a list that lies about the graph.
   *
   * See `model/feature-graph.ts` — `presentationOrder`, `movePresentation`, `presentationBounds`.
   */
  presentation?: FeaturePresentation;
  parameters: ParameterMap;
  /** Per-body metadata (name, visibility, material), keyed by rebuild body id. */
  bodyMeta: Record<string, BodyMeta>;
  /**
   * Public/private standard-part identities keyed by the root feature id of each inserted part. Geometry
   * remains ordinary features; this is the semantic bridge to product BOMs and procurement catalogs.
   */
  standardParts?: Record<Id, MechanicalStandardPartIdentity>;
  /** Generic overlapping semantic tags, hierarchical visibility groups, and partial selection sets. */
  semanticVisibility?: SemanticVisibilityState;
  /**
   * General atmosphere/world boundary conditions in explicit SI units. This is input infrastructure;
   * individual solvers must explicitly document which fields they consume and their validation limits.
   */
  environment?: ThreeDEnvironment;
  /**
   * The scene the editor draws around the model ({@link BackdropId}): a picture only, never an input of a
   * rebuild, a study or a simulation. Written as `<slot name="backdrop" value="warehouse" />`; absent, the
   * viewer's own default shows.
   */
  backdrop?: BackdropId;
  /**
   * THE LIGHT OF AN INTERIOR (`./interior-lighting.ts`): its luminaires, its openings to the sky, the daylight and the
   * camera's exposure, in photometric units. Written as `<slot name="lighting" value={{ … }} />`; a placed document's
   * lighting lights the document that places it. A picture only, never an input of a rebuild.
   */
  lighting?: import("./interior-lighting").InteriorLighting;
  /**
   * Marks this document as an ASSEMBLY: its bodies come (mostly) from linked {@link ExternalPartRef}
   * components rather than in-document feature solids. Optional + defaulted false so every existing
   * single-part document stays a part document, unchanged. The editor opens an assembly doc in the
   * **assembly** mode.
   */
  isAssembly?: boolean;
  /** Named views: cameras kept under a name. The Views menu applies one; the Save view operation adds one. */
  views?: NamedView[];
  /** Authored scene relations over exact source identities, with explicit bounded drivers. */
  sceneConstraints?: import("./scene-constraints").SceneConstraintSpec;
  /** Cross-component mates/constraints (assembly docs only). See {@link AssemblyData}. */
  assembly?: AssemblyData;
  /**
   * ENGINEERING DRAWINGS of this document: sheets of standard views projected from its bodies, with its dimensions
   * and a title block (`./drawing-sheet.ts`). A sheet holds no geometry: it is drawn from the rebuild each time, so
   * it follows the model. `<sheet>` in code.
   */
  drawings?: import("./drawing-sheet").DrawingSheet[];
  /**
   * THE CHECKS THIS DESIGN MUST PASS (`./check-elements.ts`, `./design-checks.ts`): `<check>` in code. The editor
   * runs them after each edit, and `commandagi check` runs them offline.
   */
  checks?: import("./check-elements").DesignCheck[];
  /** Findings accepted on purpose, each in a bounded region of one body and with a reason: `<accept>` in code. */
  accepted?: import("./check-elements").AcceptedFinding[];
  /** Findings a process or a purpose permits, each with a reason: `<permitted>` in code. */
  permitted?: import("./check-elements").PermittedFinding[];
  /** Fastener stacks: the library screws, washers and nuts placed, and what each clamps: `<fastener>` in code. */
  fasteners?: import("./check-elements").FastenerStack[];
  /** Where rods' ends can be held on its bodies (pads, joints, sockets, a breadboard's rows): `<port>` in code. */
  ports?: Port[];
  /** Tactile skins: grids of taxels placed on faces of bodies (`./tactile-skins.ts`): `<tactile>` in code. */
  tactile?: import("./tactile-skins").TactileSkin[];
  /**
   * The product's parts with no geometry here (a cable in the box, foam tape, a board by its `.pcb.tsx`): `<item>` in
   * code. The bill of materials and the logistics checks read them as parts (docs/formats.md § logistics).
   */
  items?: import("./engineering").ProductItem[];
  /** How the product is put together, step by step: `<assemble>` in code. */
  assemblySteps?: import("./engineering").AssemblyStep[];
  /** The data of its library fastener pieces by designation, given once: `<library>` in code. */
  library?: import("./engineering").LibraryData[];
  /** The product as it is sold (its certifications, tariff heading, package): `<product>` in code. */
  products?: import("./engineering").ProductFacts[];
  /**
   * The device definitions this design places as units: `<unit>` in code (docs/formats.md § a 3D document's units).
   * A unit of a design is never real: a run of the design is simulated, and its channels bind to their simulators. Not
   * `units`, which is the document's length unit.
   */
  placements?: PlacedUnit[];
  /** The captured places a georeferenced document draws as Gaussian splats: `<capture>` in code. */
  captures?: PlacedCapture[];
  /**
   * What the simulator steps beside the bodies the document's features make, in the scene format
   * (`packages/domain/world/sim.js`: bodies, constraints, robots, grids, particles, systems, optics, parameters,
   * policies, aircraft, air): `<slot name="scene" value={{ … }} />`. `validateSim` checks it; the 3D compiler merges
   * it with what it compiles.
   */
  scene?: Record<string, unknown>;
  /** What the design is, in a sentence or two (what a world's description said): `<slot name="description" value="…" />`. */
  description?: string;
  /** How a design that places units means to open in the sim editor: `<slot name="view" value={{ … }} />`. */
  view?: DesignView;
  /** The floor space its units stand in: `<slot name="space" value={{ origin_mm, size_mm }} />`. */
  space?: DesignSpace;
  /**
   * THE STAGE GRAPH — what happens to the geometry after the op-tree produced it. An ordinary
   * `@commandagi/document/graph` OpGraph whose nodes bundle features into GROUPS, route each member to
   * a REPRESENTATION LEVEL (b-rep surface / detailed mesh / medial tree / volume / cells / atoms / a
   * lumped state), pass the bundle through ordered SOLVER stages, COUPLE stages that sit at different
   * scales, and terminate at OUTPUT taps (viewport / export / reference).
   *
   * This is where the graph says the things `DynamicsSpec`'s flat binding table cannot: that these
   * bodies travel together, that constraints settle before contact, that the aorta is simulated as a
   * 1D medial tree while the myocardium around it is a tet mesh. Absent ⇒ the document means the graph
   * {@link import("./stage-graph").defaultStageGraph} builds from `dynamics` — one derivation, no
   * competing source of truth. See {@link import("./stage-graph").documentStagePlan}.
   */
  graph?: OpGraph;
  /**
   * Decals/text projected ONTO bodies (authored in the **material** mode). Additive presentation
   * content — rendered over the model, never altering its B-rep. Optional + defaulted so every existing
   * document loads unchanged. See {@link import("./materials").Decal}.
   */
  decals?: Decal[];
  /**
   * Pervasive, optional ANIMATION over this document (NOT a mode): tracks of time-keyed body transforms
   * + named parameters, sampled at a time `t` to drive the preview. Additive + defaulted. See
   * {@link import("./animation").ThreeDAnimation}.
   */
  animation?: ThreeDAnimation;
  /**
   * SKELETAL ANIMATION — ARMATURES (bone hierarchies with a bind pose). Each armature can drive a bound
   * mesh via linear-blend skinning (see {@link skins}) and its bones can be keyframed by the animation
   * timeline (bone tracks) or driven by the dynamics engine as a ragdoll. Additive + optional so every
   * existing document loads unchanged. See {@link import("./rig").Armature}.
   */
  armatures?: Armature[];
  /**
   * SKIN BINDINGS — attach a mesh/subdiv/meshBody's vertices to an armature's bones (linear-blend-skinning
   * weights). Additive + optional. See {@link import("./rig").SkinBinding}.
   */
  skins?: SkinBinding[];
  /**
   * Fabrication OUTPUT links (commandagi extension, NOT cad-x): typed links from this document (or a
   * specific part/body via `partId`) to the files that make it real — a sliced `.gcode`, a `.cam.tsx` CAM
   * project, an exported mesh. 3D stays the COORDINATING source of truth; slicing/CAM live in those
   * downstream files. Additive + optional so every existing document loads unchanged. Resolved via the
   * References system (role "fabrication"). See {@link import("./fabrication").FabricationLink}.
   */
  fabrication?: FabricationLink[];
  /**
   * Parametric optimization spec (commandagi extension): declared tunable parameters + objective targets
   * the optimizer tunes them to satisfy. Additive + optional so every existing document loads unchanged.
   * See {@link import("./targets/opt-graph").OptSpec}.
   */
  optimization?: import("./targets/opt-graph").OptSpec;
  /**
   * ANNOTATIONS — the GD&T / DIMENSIONS & ANNOTATIONS layer (commandagi extension). Linear/radial/angular
   * dimensions, notes/leaders, datum labels, GD&T feature-control frames, and surface-finish symbols,
   * anchored via {@link TopoRef}s so they survive rebuilds. Additive presentation content — rendered OVER
   * the model, never altering its B-rep — so every existing document loads unchanged. See
   * {@link import("./annotations").Annotation}.
   */
  annotations?: Annotation[];
  /**
   * DYNAMICS — the SIMULATION layer over this 3D design (commandagi extension). This is the unification of
   * "3D" and "simulation": a simulation is just this document with dynamics enabled + a runtime that
   * steps it. Additive + optional, so a plain design document has none. See {@link DynamicsSpec}.
   */
  dynamics?: DynamicsSpec;
}

// ============================================================================
// Dynamics — the simulation layer (design + dynamics + runtime = a live world)
// ============================================================================

/**
 * THE DYNAMICS VOCABULARY MOVED to `@commandagi/sim-core`, and this is the re-export.
 *
 * These seven types describe SIMULATION, not CAD, and they were the last 300 lines of this file while
 * referencing only `Vec3` and `Id` from the 1,100 above them. Sixteen kernels, the stage scheduler and
 * the run recorder all name them, and twelve packages were reaching through a 3D CAD application to
 * get at them.
 *
 * Re-exported rather than re-declared, and that distinction has already cost something: while both
 * declarations existed, `DynamicsSpec` gained a `seed` field in the substrate and the copy here did not,
 * so the cloud's simulation host — which imported the CAD copy — could not see it. Two structurally-similar types
 * with one name is a bug factory, not a convenience.
 */
export type {
  DynamicsSolver,
  DynamicsActivation,
  DynamicsSource,
  DynamicsBinding,
  DynamicsJoint,
  DynamicsContact,
  ContactReport,
  JointKind,
  JointReference,
  DynamicsSite,
  DynamicsSpec,
} from "./dynamics.js";

export type {
  PartEngineering,
  PartMass,
  ManufacturingProcess,
  SupplierOffer,
  PriceBreak,
  Alternate,
  MakeSpec,
  Inspection,
  CriticalDimension,
  Compliance,
  Shipping,
  PackagedSize,
  Lifecycle,
  ProductItem,
  AssemblyStep,
  LibraryData,
  ProcessChemical,
  ProductFacts,
  StockMaterial,
} from "./engineering";
export type { DrawingSheet, DrawingViewSpec, DrawingTitle, DrawingSection, DrawingDetail } from "./drawing-sheet";
export type { DesignCheck, AcceptedFinding, PermittedFinding, FastenerStack, FastenerFit, CheckRegion } from "./check-elements";
export type { TactileSkin } from "./tactile-skins";
export type { LinearDimension, RadialDimension, SizeDimension, AngularDimension, Note, DatumFeature, DatumTarget, FeatureControlFrame, SurfaceFinish } from "./annotations";
export type { BodyMaterial, SurfaceTexture } from "./materials";
