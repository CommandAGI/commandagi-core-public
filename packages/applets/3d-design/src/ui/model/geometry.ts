/**
 * THE GEOMETRY BOUNDARY: the typed operations every exact kernel answers (docs/geometry-conformance.md).
 *
 * The cut sits between feature evaluation and the kernel. An operation is plain data, so it can be logged,
 * replayed, sent and diffed; bodies are values (an operation never changes its inputs); a request the kernel
 * cannot honour comes back as a `Refusal` with a code, never as "success" with a broken body. OCCT
 * (`geometry-occ.ts`) and SMLib (the conformance suite's engines) stand behind the same interface, and the
 * conformance suite holds every one of them to the same fixtures.
 *
 * The 3D editor's rebuild (`rebuild.ts`, `evalFeature`) makes its solids through `run`, and reads what it needs to
 * resolve picks and selectors through `read`, so any engine behind this interface can build a `.3d.tsx`. A feature
 * that still calls the OCCT API directly fails by name on another engine (`occFromRead`).
 */
import type { Frame, Vec3 } from "../kernel/geom";
import type { OccApi } from "../kernel/occ/api";
import type { Loop2D, Region2D } from "./sketch/loops";
import type { FlatBend } from "./sheet-unfold";

export type { Frame, Vec3 };

/** Linear (model units) and angular (radians) tolerance. Explicit on every call. */
export interface Tolerance {
  linear: number;
  angular: number;
}

export const DEFAULT_TOLERANCE: Tolerance = { linear: 1e-6, angular: 1e-9 };

/**
 * Names edges or faces of ONE input body by geometry, never by a kernel's index (indices differ between
 * kernels and between runs). `near` names exactly one entity and is refused as `ambiguous_reference` when two
 * are about as near; the others name a set, and an empty set is refused too.
 */
export type Selector =
  | { by: "all" }
  /** The one entity whose midpoint (edge) or centre (face) is nearest. */
  | { by: "near"; point: Vec3 }
  /** Every entity whose bounding box lies inside [min, max]. */
  | { by: "within"; min: Vec3; max: Vec3 }
  /** Straight edges parallel to `axis` (faces: planar faces whose normal is parallel). */
  | { by: "parallel"; axis: Vec3 }
  /** Edges that are circles or arcs (faces: cylinders). */
  | { by: "round" }
  /**
   * Entities lying on the cylinder of `radius` about the axis through `origin` along `axis` (z-axis sectors are
   * measured from +x, in degrees). With `sectors`, only those inside one of them. A straight edge along the
   * cylinder counts only on a sector's boundary: inside a sector it is a seam line, not an edge of the model.
   */
  | { by: "onCylinder"; origin: Vec3; axis: Vec3; radius: number; sectors?: { from: number; to: number }[] }
  | { by: "and"; of: Selector[] }
  | { by: "or"; of: Selector[] }
  /**
   * Entities the engine's own `read` listed for this body in this process (a pick or a selector the caller resolved
   * itself). Valid only for that body value and that engine; never stored, never sent to another engine.
   */
  | { by: "entities"; ids: number[] };

/**
 * Regions of one planar sketch on a plane: what extrude, revolve and sweep take. The 2D edges (lines, arcs, circles,
 * splines, ellipses) are in the frame's (u, v); each region is an outline and its holes.
 */
export interface Profile {
  frame: Frame;
  regions: Region2D[];
}

/** One open or closed chain of 2D edges on a plane: a sweep's path. */
export interface PlanarPath {
  frame: Frame;
  loop: Loop2D;
}

/**
 * A curve in space (a `curve` feature, `@commandagi/3d-core/types` CurveFeature): a sweep's path or its guide.
 * spline: interpolated through `points` (C2), with optional end tangents and tangents at inner points (directions
 * only; the spline is C1 at an inner tangent), each held at speed `tangentScale` (one for all, or one each); polyline: lines through `points`,
 * each corner an arc of `bendRadius` when given; helix: `turns` turns starting at `origin + start·radius`.
 */
export type SpaceCurve =
  | {
      kind: "spline";
      points: Vec3[];
      startTangent?: Vec3;
      endTangent?: Vec3;
      tangents?: { at: number; direction: Vec3 }[];
      tangentScale?: number | number[];
      closed?: boolean;
    }
  | { kind: "polyline"; points: Vec3[]; bendRadius?: number; closed?: boolean }
  | {
      kind: "helix";
      origin: Vec3;
      axis: Vec3;
      radius: number;
      pitch: number;
      turns: number;
      rightHanded?: boolean;
      start?: Vec3;
    };

/** A sweep's path that is a curve in space. */
export interface SpacePath {
  curve: SpaceCurve;
}

/**
 * How a sweep turns its profile along the path (BRepOffsetAPI_MakePipeShell's modes). "minimal": a
 * rotation-minimizing frame (OCCT's corrected Frenet); "frenet": the path's Frenet frame; `up`: the binormal stays
 * `up`; `guide`: the frame points at the guide curve.
 */
export type SweepFrame = "minimal" | "frenet" | { up: Vec3 } | { guide: SpaceCurve };

export const isSpacePath = (p: PlanarPath | SpacePath): p is SpacePath => "curve" in p;

export type Continuity = "G1" | "G2" | "G3";

/**
 * A sheet-metal flange: a wall of `length` bent by `angle` (radians) off one straight edge of a sheet's rim, inner
 * bend radius `bendRadius`.
 */
export interface Flange {
  edge: Selector;
  length: number;
  angle: number;
  thickness?: number;
  bendRadius?: number;
  /** Where the bend sits against the edge (default "outside": beyond it). */
  position?: "outside" | "materialInside" | "materialOutside";
  /** How far the flange starts in from the edge's first end, and stops short of its other. */
  startOffset?: number;
  endOffset?: number;
  /** The relief at an end of the bend that stops short of the edge's end, where the bend is set back into the sheet. */
  relief?: { kind: "none" | "rectangular" | "obround"; width: number; depth: number };
  /** Corner reliefs cut where this flange's bend meets an earlier one's (`model/sheet-unfold.ts` CornerCut). */
  corners?: { kind: "square" | "round" | "tear"; point: Vec3; inward: [Vec3, Vec3]; size: number }[];
}

/**
 * A sheet-metal fold: the sheet bent by `angle` along the line `line` (on one of its faces), the bend zone's middle on
 * the line, inner radius `bendRadius`; the far side of the line (left of the line seen from the face, or right with
 * `flip`) moves, toward the face's normal (or away with `reverse`).
 */
export interface Fold {
  line: [Vec3, Vec3];
  angle: number;
  bendRadius: number;
  thickness?: number;
  flip?: boolean;
  reverse?: boolean;
  /** Given outright (a refold): the side that moves, the side it bends to, and the stretch along the line that bends. */
  toward?: Vec3;
  side?: Vec3;
  span?: [number, number];
}

/**
 * The operations (docs/research/cad-kernels.md § design (a)). Bodies are named by their ids in `inputs`. A combine
 * with more than two bodies is one n-ary boolean, not a chain of binary ones.
 */
export type Op =
  // make
  | { op: "box"; size: Vec3; center?: Vec3 } // `center` is the box's centre (default the origin)
  | { op: "cylinder"; radius: number; height: number; at?: Vec3; axis?: Vec3 } // `at` is the centre of the base
  | { op: "cone"; radius1: number; radius2: number; height: number; at?: Vec3; axis?: Vec3 } // radius1 at the base
  | { op: "sphere"; radius: number; at?: Vec3 }
  /**
   * Each region swept `distance` along `direction` (a unit vector), the solids fused. `offset` first moves the
   * profile along `direction`; `back` also sweeps it that far the other way.
   */
  | { op: "extrude"; profile: Profile; direction: Vec3; distance: number; offset?: number; back?: number }
  | { op: "revolve"; profile: Profile; axisOrigin: Vec3; axisDir: Vec3; angle: number }
  /**
   * Each region swept along the path, the solids fused; a region's holes sweep hollows. A path in space is refused as
   * `self_intersection` where the profile reaches farther from it than its radius of curvature, or than half its
   * distance to another part of itself; `twist` (radians, start to end) turns the profile on top of the frame
   * ("minimal", "frenet" or `up`) and needs an open, smooth path in space.
   */
  | { op: "sweep"; profile: Profile; path: PlanarPath | SpacePath; frame?: SweepFrame; twist?: number }
  /**
   * Each region screwed about the axis: turned `height / pitch` turns while it rises `height` along `axisDir`
   * (right-handed unless `rightHanded` is false), the solids fused. A thread's groove is a V in a plane through the
   * axis, screwed. Its volume is turns · 2π · ∫ r dA (r: the distance from the axis).
   */
  | { op: "screw"; profile: Profile; axisOrigin: Vec3; axisDir: Vec3; pitch: number; height: number; rightHanded?: boolean }
  /** The body less each region screwed as `screw` screws it: a thread's groove cut. */
  | { op: "screwCut"; body: string; profile: Profile; axisOrigin: Vec3; axisDir: Vec3; pitch: number; height: number; rightHanded?: boolean }
  /** A solid through the sections in order (each one region on its own plane). */
  | { op: "loft"; sections: { frame: Frame; region: Region2D }[]; ruled?: boolean; closed?: boolean }
  /** Several bodies held as one, unfused (a set of tools for one cut). */
  | { op: "compound"; bodies: string[] }
  // combine (the first body, then each tool)
  | { op: "fuse"; bodies: string[] }
  | { op: "cut"; body: string; tools: string[] }
  | { op: "intersect"; bodies: string[] }
  // finish
  | { op: "fillet"; body: string; edges: Selector; radius: number; radius2?: number; continuity?: Continuity }
  | { op: "chamfer"; body: string; edges: Selector; distance: number; distance2?: number }
  | { op: "shell"; body: string; thickness: number; openings: Selector | null }
  /** The faces turned by `angle` (radians) about where they meet the neutral plane (through `neutral`, normal `pull`). */
  | { op: "draft"; body: string; faces: Selector; pull: Vec3; neutral: Vec3; angle: number }
  /** Every face moved `distance` along its normal (a thickened body). */
  | { op: "offset"; body: string; distance: number }
  /** The named faces pushed (positive) or pulled (negative) along their normals. */
  | { op: "offsetFaces"; body: string; faces: Selector; distance: number }
  // tier 1: remove faces (a fillet, a boss) and heal the gap the way the neighbours extend
  | { op: "removeFaces"; body: string; faces: Selector }
  // sheet metal: a sheet is a thin plate; `edge` names one edge of its rim
  /** The sheet with a flange of `length` bent `angle` (radians) off the edge, inner bend radius `bendRadius`. */
  | ({ op: "flange"; body: string } & Flange)
  /** The sheet folded along a line (k-factor `kFactor` gives the bend zone's flat width). */
  | ({ op: "fold"; body: string; kFactor: number } & Fold)
  /**
   * The flat pattern of a sheet-metal part (k-factor `kFactor`): `body` is the flat sheet; each flange (or fold, the
   * items with `line`), in the order it was built, acts on the input `on`, the sheet as the steps before it folded
   * it. `name` is the step's name in a refusal.
   */
  | { op: "unfold"; body: string; flanges: ((Flange | Fold) & { on: string; name?: string; flat?: boolean })[]; kFactor: number }
  /** The bends an unfold flattened (`model/sheet-unfold.ts` FlatBend, in the unfolded body's coordinates), bent again. */
  | { op: "refold"; body: string; bends: FlatBend[] }
  // move
  | { op: "translate"; body: string; by: Vec3 }
  | { op: "rotate"; body: string; axisOrigin: Vec3; axisDir: Vec3; angle: number }
  | { op: "mirror"; body: string; planeOrigin: Vec3; planeNormal: Vec3 }
  | { op: "scale"; body: string; center: Vec3; factor: number };

export type OpName = Op["op"];

export type RefusalCode =
  | "radius_too_large"
  | "self_intersection"
  | "ambiguous_reference"
  | "empty_reference"
  | "not_supported"
  | "no_solution"
  | "invalid_result"
  | "kernel_error";

/** A request the kernel did not honour. `entities` names what it is about, as selectors or points. */
export interface Refusal {
  refused: true;
  code: RefusalCode;
  message: string;
  entities?: unknown[];
  /** The kernel's own error, when it threw one: a caller that reports kernel errors in its own words reads it. */
  cause?: unknown;
}

export const isRefusal = (x: unknown): x is Refusal => !!x && typeof x === "object" && (x as Refusal).refused === true;

/** What a kernel says about one body. Numbers it could not compute are null, never 0. */
export interface Measure {
  volume: number | null;
  area: number | null;
  centroid: Vec3 | null;
  bounds: { min: Vec3; max: Vec3 } | null;
  solids: number;
  faces: number;
  edges: number;
  vertices: number;
}

/** A triangle mesh of a body: positions (xyz triples) and triangles (index triples). */
export interface Tessellation {
  positions: Float64Array | Float32Array | number[];
  triangles: Uint32Array | number[];
}

/** One body, opaque: only the engine that made it can read it. */
export interface Body {
  readonly engine: string;
  readonly handle: unknown;
}

export interface Success {
  refused?: false;
  body: Body;
  /** The tolerance the kernel achieved, when it reports one. */
  achieved?: Partial<Tolerance>;
}

export type Answer = Success | Refusal;

/**
 * Where each face of a result came from, as far as the kernel says. Faces are numbered in the order of the
 * engine's `read.getFaces`. `kept`: the input face itself, unchanged; `modified`: an input face changed by the
 * operation (`from` is null when several input faces were modified and the kernel does not say which this is);
 * `generated`: a face the operation made (a fillet's round, an extrusion's side); `unknown`: the kernel does not say
 * whether the face is a modified input face or a new one.
 */
export interface History {
  faces: { how: "kept" | "modified" | "generated" | "unknown"; from: { input: string; face: number } | null }[];
  /** Input faces that are not in the result. */
  deleted: { input: string; face: number }[];
}

/** The reads of a body a caller needs to resolve picks and selectors, with the OCCT API's names and handles. */
export type BrepRead = Pick<
  OccApi,
  | "getSolids"
  | "getFaces"
  | "getEdges"
  | "getVertices"
  | "getBounds"
  | "getBoundingBox"
  | "getVolume"
  | "getSurfaceArea"
  | "faceCenter"
  | "faceNormal"
  | "faceArea"
  | "pointOnFace"
  | "getFaceType"
  | "getFaceGeometryData"
  | "edgeMidpoint"
  | "edgeLength"
  | "getEdgeType"
  | "getEdgeGeometryData"
  | "discretizeEdge"
  | "vertexPosition"
  | "distanceToBoundary"
  | "mesh"
  | "checkShape"
  | "freeShape"
>;

export const BREP_READS: readonly (keyof BrepRead)[] = [
  "getSolids", "getFaces", "getEdges", "getVertices", "getBounds", "getBoundingBox", "getVolume", "getSurfaceArea",
  "faceCenter", "faceNormal", "faceArea", "pointOnFace", "getFaceType", "getFaceGeometryData",
  "edgeMidpoint", "edgeLength", "getEdgeType", "getEdgeGeometryData", "discretizeEdge", "vertexPosition",
  "distanceToBoundary", "mesh", "checkShape", "freeShape",
];

/** What every kernel behind the boundary implements. */
export interface Geometry {
  /** Name and build of the engine, e.g. `OCCT 8.0.1 (occt-wasm 5.7.1)`; part of every manifest. */
  readonly engine: string;
  readonly build: string;
  /** The operations it answers at all; any other is refused as `not_supported` without a call. */
  readonly supports: ReadonlySet<SupportKey>;
  run(op: Op, inputs: Readonly<Record<string, Body>>, tol?: Tolerance): Answer;
  /** `run`, with where each face of the result came from; `not_supported` when the kernel keeps no history. */
  runWithHistory(op: Op, inputs: Readonly<Record<string, Body>>, tol?: Tolerance): (Success & { history: History }) | Refusal;
  /** The bodies as one STEP AP214 file (millimetres). */
  exportStep(bodies: Body[]): string | Refusal;
  /** The solids of a STEP file, one body each. */
  importStep(text: string): Body[] | Refusal;
  /**
   * The engine's reads, over numeric handles: a body's handle is `Body.handle`, and faces, edges and vertices get
   * handles from `getFaces`, `getEdges`, `getVertices`. The OCCT engine's are OCCT's own.
   */
  readonly read: BrepRead;
  measure(body: Body): Measure;
  /** Triangles within `linear` of the exact surface, neighbouring normals within `angular` radians (default 0.1). */
  tessellate(body: Body, linear: number, angular?: number): Tessellation;
  /** The kernel's own validity verdict. The conformance suite never trusts it alone. */
  kernelValid(body: Body): boolean;
  /** How many edges or faces of the body a selector names (a Refusal when it names none or is ambiguous). */
  count(body: Body, kind: "edges" | "faces", sel: Selector): number | Refusal;
  /** Frees what the engine holds for this body. */
  free(body: Body): void;
  /**
   * A body equal to `body` that no later operation changes: what the feature cache keeps and hands back
   * (`./rebuild.ts`). OCCT's booleans and fillets change their argument's topology in place, so its engine answers the
   * body's twin (`OccApi.twinShape`). A rebuild on an engine without it keeps no cache.
   */
  keep?(body: Body): Body;
}

/** The inputs an operation names, in order. */
export function opInputs(op: Op): string[] {
  switch (op.op) {
    case "fuse":
    case "intersect":
    case "compound":
      return op.bodies;
    case "cut":
      return [op.body, ...op.tools];
    case "unfold":
      return [op.body, ...op.flanges.map((f) => f.on)];
    case "fillet":
    case "chamfer":
    case "shell":
    case "draft":
    case "offset":
    case "offsetFaces":
    case "removeFaces":
    case "flange":
    case "fold":
    case "refold":
    case "translate":
    case "rotate":
    case "mirror":
    case "scale":
    case "screwCut":
      return [op.body];
    default:
      return [];
  }
}

/**
 * An `OccApi` for a caller written against OCCT's API (the rebuild's selection and its features that are not
 * behind the boundary yet), over an engine's reads. Any other method fails by name, so a feature that needs OCCT
 * itself is refused on another engine instead of running half.
 */
export function occFromRead(g: Geometry): OccApi {
  const reads = new Set<string>(BREP_READS);
  return new Proxy({} as OccApi, {
    get(_, name) {
      if (typeof name !== "string") return undefined;
      if (reads.has(name)) return (g.read as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!.bind(g.read);
      // Probes for optional methods (`occ.describeError?.(…)`) find nothing rather than a refusal.
      if (name === "describeError" || name === "then") return undefined;
      return () => {
        throw new Error(`the ${g.engine} engine has no ${name}: this feature does not go through the Geometry boundary yet`);
      };
    },
  });
}

/**
 * What an engine must support to answer `op`: its name, or a variant some engines lack (`fillet:G2` for a G2 fillet;
 * `sweep:space` for a sweep along a curve in space, with a frame other than "minimal", or with a twist).
 */
export type SupportKey = OpName | `fillet:${Continuity}` | "sweep:space";

export function supportKey(op: Op): SupportKey {
  if (op.op === "sweep" && (isSpacePath(op.path) || (op.frame !== undefined && op.frame !== "minimal") || op.twist)) return "sweep:space";
  return op.op === "fillet" && op.continuity && op.continuity !== "G1" ? `fillet:${op.continuity}` : op.op;
}

// ── selection, shared by the engines ──────────────────────────────────────────────────────────────────

/** What an engine tells the selector about one edge or face. */
export interface EntityInfo {
  /** Midpoint of an edge, centre of a face. */
  point: Vec3;
  bounds: { min: Vec3; max: Vec3 };
  /** Edge: "line" | "circle" | other; face: "plane" | "cylinder" | other. */
  kind: string;
  /** Edge: its direction when straight; face: its normal when planar. */
  direction?: Vec3;
  /** Edge: its start, middle and end points; face: its centre. */
  samples: Vec3[];
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const parallel = (a: Vec3, b: Vec3, tol: number) => {
  const na = Math.hypot(...a);
  const nb = Math.hypot(...b);
  if (na === 0 || nb === 0) return false;
  const c = Math.abs((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (na * nb));
  return c > 1 - tol;
};

/** Indices of the entities a selector names, or a Refusal. Pure: the engines give it `EntityInfo`s. */
export function select(sel: Selector, items: EntityInfo[], tol: Tolerance = DEFAULT_TOLERANCE): number[] | Refusal {
  const pick = (s: Selector): number[] | Refusal => {
    switch (s.by) {
      case "all":
        return items.map((_, i) => i);
      case "entities":
        // Handles, not geometry: the engine takes them as they are (`pickEntities`), never through this listing.
        return refuse("not_supported", "an entities selector is resolved by the engine that listed the entities", [s]);
      case "near": {
        const ranked = items.map((it, i) => ({ i, d: dist(it.point, s.point) })).sort((a, b) => a.d - b.d);
        if (ranked.length === 0) return refuse("empty_reference", "the body has no such entity", [s]);
        // Two entities about as near as each other: refuse rather than guess (docs/research/cad-kernels.md § weaknesses 2).
        if (ranked.length > 1 && ranked[1]!.d - ranked[0]!.d <= Math.max(1e-3, 0.25 * ranked[0]!.d))
          return refuse("ambiguous_reference", `two entities lie about as near ${JSON.stringify(s.point)}`, [s]);
        return [ranked[0]!.i];
      }
      case "within": {
        const e = Math.max(tol.linear, 1e-7);
        return items.flatMap((it, i) =>
          [0, 1, 2].every((k) => it.bounds.min[k]! >= s.min[k]! - e && it.bounds.max[k]! <= s.max[k]! + e) ? [i] : [],
        );
      }
      case "parallel":
        return items.flatMap((it, i) => (it.direction && parallel(it.direction, s.axis, 1e-9) ? [i] : []));
      case "round":
        return items.flatMap((it, i) => (it.kind === "circle" || it.kind === "cylinder" ? [i] : []));
      case "onCylinder":
        return items.flatMap((it, i) => (onCylinder(s, it) ? [i] : []));
      case "and": {
        const parts: number[][] = [];
        for (const sub of s.of) {
          const r = pick(sub);
          if (isRefusal(r)) return r;
          parts.push(r);
        }
        const common = parts.length ? parts[0]!.filter((x) => parts.every((p) => p.includes(x))) : [];
        return [...new Set(common)].sort((a, b) => a - b);
      }
      case "or": {
        const acc = new Set<number>();
        for (const sub of s.of) {
          const r = pick(sub);
          if (isRefusal(r)) return r;
          r.forEach((x) => acc.add(x));
        }
        return [...acc].sort((a, b) => a - b);
      }
    }
  };
  const r = pick(sel);
  if (!isRefusal(r) && r.length === 0) return refuse("empty_reference", "the selector names nothing on this body", [sel]);
  return r;
}

function onCylinder(s: Extract<Selector, { by: "onCylinder" }>, it: EntityInfo): boolean {
  const n = Math.hypot(...s.axis);
  const z: Vec3 = [s.axis[0] / n, s.axis[1] / n, s.axis[2] / n];
  // A frame about the axis: x is world x projected off the axis (world y when the axis is x).
  const ref: Vec3 = Math.abs(z[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const d0 = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2];
  const xr: Vec3 = [ref[0] - d0 * z[0], ref[1] - d0 * z[1], ref[2] - d0 * z[2]];
  const xn = Math.hypot(...xr);
  const x: Vec3 = [xr[0] / xn, xr[1] / xn, xr[2] / xn];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const angles: number[] = [];
  for (const p of it.samples) {
    const r: Vec3 = [p[0] - s.origin[0], p[1] - s.origin[1], p[2] - s.origin[2]];
    const u = r[0] * x[0] + r[1] * x[1] + r[2] * x[2];
    const v = r[0] * y[0] + r[1] * y[1] + r[2] * y[2];
    if (Math.abs(Math.hypot(u, v) - s.radius) > 1e-4 * Math.max(1, s.radius)) return false;
    angles.push((((Math.atan2(v, u) * 180) / Math.PI) % 360 + 360) % 360);
  }
  if (!s.sectors) return true;
  const within = (a: number, sec: { from: number; to: number }, e: number) => {
    const span = (((sec.to - sec.from) % 360) + 360) % 360;
    const off = (((a - sec.from) % 360) + 360) % 360;
    return off <= span + e || off >= 360 - e;
  };
  const onBoundary = (a: number, sec: { from: number; to: number }) =>
    [sec.from, sec.to].some((b) => Math.abs(((a - b + 540) % 360) - 180) <= 1e-3);
  const straight = Math.max(...angles) - Math.min(...angles) < 1e-6;
  return s.sectors.some((sec) =>
    straight ? angles.every((a) => onBoundary(a, sec)) : angles.every((a) => within(a, sec, 1e-4)),
  );
}

/** The handles an `entities` selector names, or null for a selector chosen by geometry. */
export function pickEntities(sel: Selector): number[] | null {
  if (sel.by !== "entities") return null;
  if (sel.ids.length === 0) throw refuse("empty_reference", "the selector names nothing on this body", [sel]);
  return sel.ids;
}

export function refuse(code: RefusalCode, message: string, entities?: unknown[]): Refusal {
  return { refused: true, code, message, ...(entities ? { entities } : {}) };
}

/** A kernel's error text, sorted into a refusal code. Every engine uses the same words. */
export function refusalOf(error: unknown, op: Op): Refusal {
  const message = error instanceof Error ? error.message : String(error);
  const text = message.toLowerCase();
  const code: RefusalCode =
    /radius|too large|smaller value|overlap|does not fit|would overlap/.test(text) && (op.op === "fillet" || op.op === "chamfer")
      ? "radius_too_large"
      : /self.?intersect/.test(text)
        ? "self_intersection"
        : /not supported|not available|unsupported/.test(text)
          ? "not_supported"
          : "kernel_error";
  return { ...refuse(code, message), cause: error };
}
