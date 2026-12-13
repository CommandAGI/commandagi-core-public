/**
 * The OCC API over OCCT 8 (occt-wasm 5.7.1, a trimmed build; docs/research/cad-kernels.md).
 *
 * occt-wasm is a C++ facade: about 170 operations on shape handles in an arena, not OCCT's classes. What it does not
 * hand over — the frame of a circle, a plane's axes, a control net — is read from the shape's BRep text, which the
 * facade writes at full precision (`./brep.ts`); what it cannot build directly (an edge on a surface by its pcurve, an
 * arc or an ellipse in a chosen frame, a rational Bezier) is written as BRep text and read in. A handle here is the
 * facade's own arena id.
 */
import type { OcctKernel, ShapeHandle as OcctHandle, Vec3 as OcctVec3 } from "occt-wasm";
import type { Vec3 } from "../geom";
import { unsignedPointers } from "./unsignedPointers";
import type { UnwrapSurface } from "@commandagi/3d-core/unwrap/surface";
import { IDENTITY34, inverse34, type StepProduct } from "@commandagi/3d-core/step-structure";
import type {
  OccApi,
  ShapeHandle,
  FaceHandle,
  EdgeHandle,
  VertexHandle,
  MeshData,
  ProjectionResult,
  ProjectedEdge2D,
  EdgeType,
  EdgeGeometryData,
  FaceType,
  FaceGeometryData,
  NurbsCurveSpec,
  SheetBend,
  MassProperties,
  EvolveOp,
  Evolution,
} from "./api";
import { NativeCleanupError } from "./lifetime";
import {
  basisCurve,
  basisSurface,
  edgeCurveOf,
  faceSurfaceOf,
  writeBrep,
  type Curve3,
  type EdgeSpec,
  type Surface,
} from "./brep";
import { faceVolume } from "./volume";
import { extensionStrip, type Side } from "./extend";
import { planarFaceCounts, triangulatePlanarFace } from "./planar-mesh";
import { alignSections, skinPatches, type SkinEdge } from "./skin";

/**
 * STEP and IGES file texts (each keyed by its format and text) → their root shapes as BRep text, oldest first, for
 * every kernel of the process (`translated`).
 */
const TRANSLATED = new Map<string, string[]>();
/**
 * STEP and IGES files given as bytes (a placed file as read: `LoadedPart` `solid`) → their root shapes as BRep text, by
 * the array and its format. The bytes are not decoded into a string to be a key: a STEP file may be tens of megabytes.
 */
const TRANSLATED_BYTES = new WeakMap<Uint8Array, Partial<Record<"step" | "iges", string[]>>>();
/**
 * The IGES methods of our occt-wasm build (scripts/workbench/occt-wasm/iges.cpp), which occt-wasm 5.7.1's wrapper
 * types do not list: one handle per transferred root, and one IGES model of every shape given. Like every `std::string`
 * the module takes, `data` may be bytes.
 */
interface IgesKernel {
  importIges(data: string | Uint8Array): { size(): number; get(i: number): number; delete(): void };
  exportIges(ids: unknown): string;
}

/** The mass method of our occt-wasm build (scripts/workbench/occt-wasm/mass.cpp), which occt-wasm 5.7.1's types do not list. */
interface MassKernel {
  massProperties(id: number): { size(): number; get(i: number): number; delete(): void };
}

/** The twin method of our occt-wasm build (scripts/workbench/occt-wasm/twin.cpp), which occt-wasm 5.7.1's types do not list. */
interface TwinKernel {
  twin(id: number): number;
}

/** The characters of file and BRep text kept, at most. */
const TRANSLATED_CHARS = 64_000_000;
let translatedChars = 0;

/**
 * Text as the inside of a STEP string (ISO 10303-21 § 6.4.3): an apostrophe and a backslash doubled, and every
 * character outside printable ASCII as its UTF-16 code units in a `\X2\…\X0\` run.
 */
export function stepString(text: string): string {
  let out = "";
  let wide = "";
  const flush = () => {
    if (wide) out += `\\X2\\${wide}\\X0\\`;
    wide = "";
  };
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 && code <= 126) {
      flush();
      out += text[i] === "'" ? "''" : text[i] === "\\" ? "\\\\" : text[i];
    } else wide += code.toString(16).toUpperCase().padStart(4, "0");
  }
  flush();
  return out;
}

// ── vector helpers ──────────────────────────────────────────────────────────────────────────────────────────────

const v3 = (p: Vec3): OcctVec3 => ({ x: p[0], y: p[1], z: p[2] });
const a3 = (p: OcctVec3): Vec3 => [p.x, p.y, p.z];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3, what = "direction"): Vec3 => {
  const l = len(a);
  if (!(l > 1e-12)) throw new Error(`degenerate ${what}`);
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** `x` made perpendicular to the unit `n` and unit length (the X direction of a frame whose axis is `n`). */
const perpendicular = (x: Vec3, n: Vec3, what: string): Vec3 => unit(sub(x, scl(n, dot(x, n))), what);

/** A 3×4 row-major placement: rotate about the origin by `axis`/`angle`, then move by `t`. */
function placement(axis: Vec3, angle: number, t: Vec3): number[] {
  const [x, y, z] = axis;
  const c = Math.cos(angle), s = Math.sin(angle), C = 1 - c;
  return [
    c + x * x * C, x * y * C - z * s, x * z * C + y * s, t[0],
    y * x * C + z * s, c + y * y * C, y * z * C - x * s, t[1],
    z * x * C - y * s, z * y * C + x * s, c + z * z * C, t[2],
  ];
}

/** The surfaces OCCT's volume integration is exact on. */
const ANALYTIC = new Set(["plane", "cylinder", "cone", "sphere", "torus"]);

/** The bound of OCCT's shape hashes in face histories (one below 2^31). */
const HASH_BOUND = 2147483647;

/**
 * A planar face of more edges than this is triangulated by `planar-mesh.ts`, not by OpenCascade's mesher, whose time
 * grows with the square of a planar face's boundary points (a 400-hole face: 2 s; 1136 holes: 14 s).
 */
const MANY_EDGES = 32;

/** One face's mesh: its own vertices, and its triangles' indices into them. */
interface FaceMesh {
  positions: Float32Array;
  normals: Float32Array;
  uv: Float32Array;
  indices: Uint32Array;
}

/**
 * The mesh with every -0 written as 0, in place. A coordinate's or a normal's sign of zero means nothing, and it differs
 * with how the shape was made: a body read from binary BRep (`../../model/frontier.ts`) and the same body built here
 * meshed alike but for the signs of some zero normals. Without them, one shape is one mesh to the byte.
 */
function unsignedZeros(m: MeshData): MeshData {
  for (const a of [m.positions, m.normals]) for (let i = 0; i < a.length; i++) if (a[i] === 0) a[i] = 0;
  return m;
}

/**
 * The triangles of OpenCascade's mesh less those with two corners at one point, each face group's span moved to match.
 * A face with a degenerated edge (the corner patch of a fillet that closes to a point, where a round meets a smaller
 * corner) is meshed with that edge's two ends as two nodes at one point, and a triangle on the edge has no area. It is
 * no part of the surface, but a reader that joins equal points (a slicer, the print check) reads its edges as used
 * three times: a closed body read as open (the 2.5 mm round on a gripper finger, 2026-11-24).
 */
function withoutPointTriangles(positions: Float32Array, indices: Uint32Array, groups: { start: number; count: number }[]): Uint32Array {
  const same = (a: number, b: number) =>
    a === b || (positions[a * 3] === positions[b * 3] && positions[a * 3 + 1] === positions[b * 3 + 1] && positions[a * 3 + 2] === positions[b * 3 + 2]);
  const point = (t: number) => same(indices[t]!, indices[t + 1]!) || same(indices[t + 1]!, indices[t + 2]!) || same(indices[t]!, indices[t + 2]!);
  let any = false;
  for (let t = 0; t + 2 < indices.length && !any; t += 3) any = point(t);
  if (!any) return indices;
  const out = new Uint32Array(indices.length);
  let at = 0;
  for (const g of groups) {
    const start = at;
    for (let t = g.start; t < g.start + g.count; t += 3) {
      if (point(t)) continue;
      out[at++] = indices[t]!, out[at++] = indices[t + 1]!, out[at++] = indices[t + 2]!;
    }
    g.start = start;
    g.count = at - start;
  }
  return out.slice(0, at);
}

/** Faces' meshes as one, a face group each, in their order. */
function joinFaces(parts: FaceMesh[]): MeshData {
  let vertices = 0, indexCount = 0;
  for (const p of parts) {
    vertices += p.positions.length / 3;
    indexCount += p.indices.length;
  }
  const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3), uv = new Float32Array(vertices * 2);
  const indices = new Uint32Array(indexCount);
  const faceGroups: NonNullable<MeshData["faceGroups"]> = [];
  let v = 0, at = 0;
  for (const p of parts) {
    const count = p.positions.length / 3;
    positions.set(p.positions, v * 3);
    normals.set(p.normals, v * 3);
    uv.set(p.uv, v * 2);
    for (let i = 0; i < p.indices.length; i++) indices[at + i] = p.indices[i]! + v;
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (let i = 0; i < count; i++) {
      const u = p.uv[i * 2]!, w = p.uv[i * 2 + 1]!;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (w < vMin) vMin = w;
      if (w > vMax) vMax = w;
    }
    if (!(uMin <= uMax)) uMin = uMax = vMin = vMax = 0;
    faceGroups.push({ start: at, count: p.indices.length, vStart: v, vCount: count, uMin, uMax, vMin, vMax });
    v += count;
    at += p.indices.length;
  }
  return { positions, normals, indices, uv, faceGroups };
}

/** The operations that make shapes on the way to the one they answer. */
const MADE = [
  "makeFaceWithHoles", "makeCircleWire", "makeBSplineWire", "makeNurbsWire", "makeEllipseWire", "makeBox", "makeCylinder",
  "makeSphere", "makeCone", "sweep", "sweepWithOptions", "sweepFramed", "loft", "loftWithOptions", "fillet", "filletVariable", "chamfer",
  "chamferTwoDist", "sheetFlange", "unifyFaces", "sheetFlatTab", "fullRoundFillet", "dome", "draft", "thicken", "offsetFaces",
  "makeSurfacePatch", "makeHelixWire", "sewShapes",
] as const satisfies readonly (keyof OccApi)[];

/**
 * The OCC API over one occt-wasm kernel.
 */
export class OccApiImpl implements OccApi {
  private readonly k: OcctKernel;

  constructor(kernel: OcctKernel) {
    this.k = kernel;
    unsignedPointers(kernel.getRawModule() as unknown as Record<string, unknown>);
    // The operations that build their answer through shapes of their own release those shapes (`made`).
    for (const name of MADE) {
      const operation = this[name] as (...args: unknown[]) => ShapeHandle;
      (this as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => this.made(() => operation.apply(this, args));
    }
  }

  /** How many shapes the kernel's arena holds (a leak check). */
  shapeCount(): number {
    return this.k.getRawKernel().getShapeCount();
  }

  /** The id the next shape gets: the shapes made between two checkpoints are the ids from the first up to the second. */
  checkpoint(): number {
    return this.k.checkpoint();
  }

  /** Release the shapes with ids `[from, to)`; one already released stays so. */
  releaseRange(from: number, to: number): void {
    for (let id = from; id < to; id++) this.freeShape(id as ShapeHandle);
  }

  /** The kernel's WebAssembly memory, in bytes (it grows and never shrinks). */
  memoryBytes(): number {
    return (this.k.getRawModule() as unknown as { HEAP32: Int32Array }).HEAP32.buffer.byteLength;
  }

  private h(handle: ShapeHandle): OcctHandle {
    return handle as OcctHandle;
  }

  private hs(handles: readonly ShapeHandle[]): OcctHandle[] {
    return handles as OcctHandle[];
  }

  // occt-wasm's facade catches OCCT's Standard_Failure and throws an OcctError ("<op>: <reason>", its `code` a class
  // such as CONSTRUCTION_FAILED). Matched by name, not by class: this file imports occt-wasm's types only.
  describeError(error: unknown): string | null {
    if (!(error instanceof Error) || error.name !== "OcctError") return null;
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? `${error.message} [${code}]` : error.message;
  }

  faceHash(face: FaceHandle): number {
    return this.k.hashCode(this.h(face), HASH_BOUND);
  }

  isSame(a: ShapeHandle, b: ShapeHandle): boolean {
    return this.k.isSame(this.h(a), this.h(b));
  }

  evolve(op: EvolveOp, inputFaces: FaceHandle[]): Evolution {
    const hashes = inputFaces.map((f) => this.faceHash(f));
    const k = this.k;
    const data = (() => {
      switch (op.op) {
        case "fuse":
          return k.fuseWithHistory(this.h(op.a), this.h(op.b), hashes, HASH_BOUND);
        case "cut":
          return k.cutWithHistory(this.h(op.a), this.h(op.b), hashes, HASH_BOUND);
        case "intersect":
          return k.intersectWithHistory(this.h(op.a), this.h(op.b), hashes, HASH_BOUND);
        case "fillet":
          return k.filletWithHistory(this.h(op.solid), this.hs(op.edges), op.radius, hashes, HASH_BOUND);
        case "chamfer":
          return k.chamferWithHistory(this.h(op.solid), this.hs(op.edges), op.distance, hashes, HASH_BOUND);
        case "shell":
          return k.shellWithHistory(this.h(op.solid), this.hs(op.faces), op.thickness, 1e-6, hashes, HASH_BOUND);
        case "offset":
          return k.offsetWithHistory(this.h(op.solid), op.distance, 1e-6, hashes, HASH_BOUND);
        case "translate":
          return k.translateWithHistory(this.h(op.shape), op.by[0], op.by[1], op.by[2], hashes, HASH_BOUND);
        case "rotate":
          return k.rotateWithHistory(this.h(op.shape), { point: v3(op.origin), direction: v3(op.dir) }, op.angle, hashes, HASH_BOUND);
        case "mirror":
          return k.mirrorWithHistory(this.h(op.shape), v3(op.origin), v3(op.normal), hashes, HASH_BOUND);
        case "scale":
          return k.scaleWithHistory(this.h(op.shape), v3(op.center), op.factor, hashes, HASH_BOUND);
      }
    })();
    if (op.op === "shell") this.validateShell(op.solid, data.result as ShapeHandle, op.thickness, op.faces.length === 0);
    const by = (list: number[]) => inputFaces.filter((_, i) => list.includes(hashes[i]!));
    return { result: data.result as ShapeHandle, modified: by(data.modified), deleted: by(data.deleted), generated: data.generated };
  }

  withTemporaryShapes<T>(operation: () => T): T {
    const mark = this.k.checkpoint();
    let failure: unknown;
    let failed = false;
    try {
      const result = operation();
      if (result && typeof (result as { then?: unknown }).then === "function")
        throw new Error("Native lifetime scopes must be synchronous");
      return result;
    } catch (error) {
      failed = true;
      failure = error;
      throw error;
    } finally {
      try {
        this.k.releaseSince(mark);
      } catch (error) {
        if (failed) throw new NativeCleanupError([failure, error], "OCC operation and shape cleanup failed", { cause: failure });
        throw new NativeCleanupError([error], "Failed to release OCC shape handles");
      }
    }
  }

  /**
   * Run work whose result holds no handle, releasing every shape it made: by its ids, since `releaseSince` walks the
   * whole store, and a mesh, which runs here once per body, makes a few shapes in a store of thousands.
   */
  private scratch<T>(work: () => T): T {
    const mark = this.k.checkpoint();
    try {
      return work();
    } finally {
      const end = this.k.checkpoint();
      for (let id = mark; id < end; id++) this.k.release(id as OcctHandle);
    }
  }

  /**
   * A face's or an edge's BRep text, written from a copy without the mesh. Written as it is, the text holds the
   * triangulation of every face its edges bound: after a rebuild one hole's face carries the whole plate's mesh
   * (4.8 MB on a 400-hole plate), and reading every hole made the holes check quadratic (docs/research/cad-kernels.md § 2026-10-21).
   */
  private brepAlone(shape: OcctHandle): string {
    return this.scratch(() => this.k.toBREP(this.k.copy(shape)));
  }

  /**
   * Run work that makes one shape, releasing every other shape it made on the way (the facade keeps every shape it
   * hands out until it is released). Shapes the caller passed in are older than the work and stay.
   */
  private made(work: () => ShapeHandle): ShapeHandle {
    const mark = this.k.checkpoint();
    let result: ShapeHandle;
    try {
      result = work();
    } catch (error) {
      this.k.releaseSince(mark);
      throw error;
    }
    const end = this.k.checkpoint();
    for (let id = mark; id < end; id++) if (id !== result) this.k.release(id as OcctHandle);
    return result;
  }

  /** The one shape a BRep text describes. */
  private fromBrep(text: string): ShapeHandle {
    return this.k.fromBREP(text);
  }

  // ============================================================================
  // Wire/Face Creation
  // ============================================================================

  makePolygon(points: Vec3[]): ShapeHandle {
    // As BRepBuilderAPI_MakePolygon: a point equal to the one before it is skipped, and the polygon is closed.
    const pts: Vec3[] = [];
    for (const p of points) if (!pts.length || len(sub(p, pts[pts.length - 1]!)) > 1e-7) pts.push(p);
    if (pts.length > 2 && len(sub(pts[0]!, pts[pts.length - 1]!)) <= 1e-7) pts.pop();
    if (pts.length < 2) throw new Error("Failed to create polygon");
    return this.fromBrep(this.polygonBrep(pts));
  }

  /** A closed polygon wire of straight edges, each a `Geom_Line` over [0, length], as BRep text. */
  private polygonBrep(pts: Vec3[]): string {
    const edges: EdgeSpec[] = pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      const d = sub(q, p);
      return { curve: { kind: "line", p, d: unit(d, "polygon edge") }, first: 0, last: len(d), from: i, to: (i + 1) % pts.length };
    });
    return writeBrep({ vertices: pts, edges, wires: [edges.map((_, i) => i)] });
  }

  makeWire(edges: ShapeHandle[]): ShapeHandle {
    return this.k.makeWire(this.hs(edges));
  }

  makeFace(wire: ShapeHandle): ShapeHandle {
    return this.k.makeFace(this.h(wire));
  }

  makeFaceWithHoles(outerWire: ShapeHandle, innerWires: ShapeHandle[]): ShapeHandle {
    // A HOLE'S WIRE RUNS AGAINST THE OUTER WIRE. `MakeFace::Add` takes a wire as it is wound and does not check it.
    // A sketch's loops are all built the same way round, so a hole added as it came bounded the wrong side of its
    // curve: the face's area was the outline PLUS the holes. Each hole is added the way round that takes area away.
    let face = this.k.makeFace(this.h(outerWire));
    for (const inner of innerWires) {
      const before = this.k.getSurfaceArea(face);
      let cut: OcctHandle | null = null;
      for (const candidate of [this.h(inner), this.k.reverseShape(this.h(inner))]) {
        let made: OcctHandle;
        try {
          made = this.k.addHolesInFace(face, [candidate]);
        } catch {
          continue;
        }
        if (this.k.getSurfaceArea(made) < before) {
          cut = made;
          break;
        }
      }
      if (cut === null) throw new Error("Failed to cut a hole in the face: the inner wire takes no area from it");
      face = cut;
    }
    return face;
  }

  makeCircleWire(center: Vec3, normal: Vec3, radius: number): ShapeHandle {
    return this.k.makeWire([this.k.makeCircleEdge(v3(center), v3(normal), radius)]);
  }

  makeArcEdge(center: Vec3, start: Vec3, end: Vec3, normal: Vec3): ShapeHandle {
    // The circle through `start` about `center`, counter-clockwise about `normal`, from `start` to `end`. Its frame's
    // X direction is the start, so the arc runs over [0, angle].
    const n = unit(normal, "arc normal");
    const radius = len(sub(start, center));
    if (!(radius > 1e-9)) throw new Error("Failed to create arc edge: its start is its center");
    const x = perpendicular(sub(start, center), n, "arc start");
    const y = cross(n, x);
    const e = sub(end, center);
    let angle = Math.atan2(dot(e, y), dot(e, x));
    if (angle <= 1e-12) angle += 2 * Math.PI;
    const closed = len(sub(end, start)) <= 1e-7;
    if (closed) angle = 2 * Math.PI;
    const curve: Curve3 = { kind: "circle", p: center, n, x, y, r: radius };
    const endPoint = add(center, add(scl(x, radius * Math.cos(angle)), scl(y, radius * Math.sin(angle))));
    const vertices = closed ? [add(center, scl(x, radius))] : [add(center, scl(x, radius)), endPoint];
    return this.fromBrep(writeBrep({ vertices, edges: [{ curve, first: 0, last: angle, from: 0, to: closed ? 0 : 1 }] }));
  }

  makeLineEdge(start: Vec3, end: Vec3): ShapeHandle {
    return this.k.makeLineEdge(v3(start), v3(end));
  }

  /**
   * A single B-spline EDGE fitted through `points` (GeomAPI_PointsToBSpline: degree 3 to 8, C2, tolerance 1e-3). A fit
   * that cannot be done is a throw, never a polygon: a caller that asked for a smooth edge and silently received a
   * faceted one has no way to tell.
   */
  makeBSplineEdge(points: Vec3[], closed?: boolean): ShapeHandle {
    if (points.length < 2) throw new Error("B-spline requires at least 2 points");
    const all = closed ? [...points, points[0]!] : points;
    // Consecutive duplicates make the fit singular. They arise routinely from a tessellated sketch spline whose
    // control points coincide.
    const pts = all.filter((p, i) => i === 0 || len(sub(p, all[i - 1]!)) > 1e-9);
    if (pts.length < 2) throw new Error("B-spline points are degenerate");
    return this.k.approximatePoints(pts.map(v3), 1e-3);
  }

  makeBSplineWire(points: Vec3[], closed?: boolean): ShapeHandle {
    return this.k.makeWire([this.h(this.makeBSplineEdge(points, closed))]);
  }

  /**
   * Validate a {@link NurbsCurveSpec} in the terms the caller wrote it in: OCCT's own refusal of a malformed knot
   * vector names no rule.
   */
  private checkNurbs(spec: NurbsCurveSpec): void {
    const { poles, weights, knots, multiplicities, degree } = spec;
    const periodic = !!spec.periodic;
    if (!Number.isInteger(degree) || degree < 1) throw new Error(`NURBS degree must be a positive integer, got ${degree}`);
    if (poles.length < degree + 1)
      throw new Error(`NURBS of degree ${degree} needs at least ${degree + 1} poles, got ${poles.length}`);
    if (knots.length !== multiplicities.length)
      throw new Error(`NURBS knots (${knots.length}) and multiplicities (${multiplicities.length}) must be the same length`);
    if (knots.length < 2) throw new Error("NURBS needs at least 2 distinct knots");
    for (let i = 1; i < knots.length; i++)
      if (!(knots[i]! > knots[i - 1]!)) throw new Error(`NURBS knots must be strictly ascending (knot ${i} = ${knots[i]})`);
    for (const m of multiplicities)
      if (!Number.isInteger(m) || m < 1) throw new Error(`NURBS multiplicity must be a positive integer, got ${m}`);
    const sum = multiplicities.reduce((a, b) => a + b, 0);
    if (periodic) {
      const inner = sum - multiplicities[multiplicities.length - 1]!;
      if (inner !== poles.length)
        throw new Error(`periodic NURBS: multiplicities excluding the last must sum to the pole count (${inner} vs ${poles.length})`);
    } else {
      if (sum !== poles.length + degree + 1)
        throw new Error(`clamped NURBS: multiplicities must sum to poles + degree + 1 (${sum} vs ${poles.length + degree + 1})`);
      if (multiplicities[0]! > degree + 1 || multiplicities[multiplicities.length - 1]! > degree + 1)
        throw new Error(`clamped NURBS: end multiplicities may not exceed degree + 1 (${degree + 1})`);
    }
    if (weights) {
      if (weights.length !== poles.length) throw new Error(`NURBS weights (${weights.length}) must match poles (${poles.length})`);
      for (const w of weights) if (!(w > 0) || !Number.isFinite(w)) throw new Error(`NURBS weights must be finite and > 0, got ${w}`);
    }
  }

  makeNurbsEdge(spec: NurbsCurveSpec): ShapeHandle {
    this.checkNurbs(spec);
    return this.k.makeBSplineEdge(
      spec.poles.flat(),
      spec.weights ?? [],
      spec.knots,
      spec.multiplicities,
      spec.degree,
      !!spec.periodic,
    );
  }

  makeNurbsWire(spec: NurbsCurveSpec): ShapeHandle {
    return this.k.makeWire([this.h(this.makeNurbsEdge(spec))]);
  }

  makeBezierEdge(poles: Vec3[], weights?: number[]): ShapeHandle {
    if (poles.length < 2) throw new Error("Bezier requires at least 2 poles");
    if (weights && weights.length !== poles.length)
      throw new Error(`Bezier weights (${weights.length}) must match poles (${poles.length})`);
    if (!weights) return this.k.makeBezierEdge(poles.map(v3));
    for (const w of weights) if (!(w > 0) || !Number.isFinite(w)) throw new Error(`Bezier weights must be finite and > 0, got ${w}`);
    const curve: Curve3 = { kind: "bezier", degree: poles.length - 1, poles, weights };
    return this.fromBrep(
      writeBrep({ vertices: [poles[0]!, poles[poles.length - 1]!], edges: [{ curve, first: 0, last: 1, from: 0, to: 1 }] }),
    );
  }

  /**
   * The ellipse in the frame asked for. OCCT requires majorRadius >= minorRadius, so a minor radius larger than the
   * major one turns the reference direction a quarter turn about the normal and swaps them: the ellipse drawn is the
   * one asked for.
   */
  makeEllipseEdge(
    center: Vec3,
    normal: Vec3,
    majorAxis: Vec3,
    majorRadius: number,
    minorRadius: number,
    startAngle?: number,
    endAngle?: number,
  ): ShapeHandle {
    if (!(majorRadius > 0) || !(minorRadius > 0))
      throw new Error(`ellipse radii must be > 0, got major=${majorRadius} minor=${minorRadius}`);
    const n = unit(normal, "ellipse normal");
    let a = majorRadius;
    let b = minorRadius;
    let axis = majorAxis;
    if (b > a) {
      a = minorRadius;
      b = majorRadius;
      axis = cross(n, majorAxis);
    }
    const x = perpendicular(axis, n, "ellipse major axis");
    const y = cross(n, x);
    const curve: Curve3 = { kind: "ellipse", p: center, n, x, y, r1: a, r2: b };
    const at = (t: number) => add(center, add(scl(x, a * Math.cos(t)), scl(y, b * Math.sin(t))));
    const trimmed = startAngle != null && endAngle != null;
    if (!trimmed)
      return this.fromBrep(writeBrep({ vertices: [at(0)], edges: [{ curve, first: 0, last: 2 * Math.PI, from: 0, to: 0 }] }));
    return this.fromBrep(
      writeBrep({ vertices: [at(startAngle), at(endAngle)], edges: [{ curve, first: startAngle, last: endAngle, from: 0, to: 1 }] }),
    );
  }

  makeEllipseWire(center: Vec3, normal: Vec3, majorAxis: Vec3, majorRadius: number, minorRadius: number): ShapeHandle {
    return this.k.makeWire([this.h(this.makeEllipseEdge(center, normal, majorAxis, majorRadius, minorRadius))]);
  }

  // ============================================================================
  // Primitive Solids
  // ============================================================================

  makeBox(center: Vec3, dimensions: Vec3): ShapeHandle {
    const [width, depth, height] = dimensions;
    const box = this.k.makeBox(width, depth, height);
    const offset: Vec3 = [center[0] - width / 2, center[1] - depth / 2, center[2] - height / 2];
    if (Math.abs(offset[0]) > 1e-9 || Math.abs(offset[1]) > 1e-9 || Math.abs(offset[2]) > 1e-9)
      return this.k.translate(box, offset[0], offset[1], offset[2]);
    return box;
  }

  /**
   * A primitive built about +Z at the origin, turned onto `axis` about its own origin and THEN moved to `center`
   * (T · R): a primitive about a non-+Z axis lands at `center`, not at R·center.
   */
  private placeOnAxis(shape: OcctHandle, center: Vec3, axis: Vec3): OcctHandle {
    const [ax, ay, az] = axis;
    const isZ = Math.abs(ax) < 1e-6 && Math.abs(ay) < 1e-6 && Math.abs(az - 1) < 1e-6;
    const moved = Math.abs(center[0]) > 1e-9 || Math.abs(center[1]) > 1e-9 || Math.abs(center[2]) > 1e-9;
    if (isZ && !moved) return shape;
    if (isZ) return this.k.translate(shape, center[0], center[1], center[2]);
    const target = unit(axis, "axis");
    const turn = cross([0, 0, 1], target);
    const angle = Math.acos(Math.max(-1, Math.min(1, target[2])));
    const about: Vec3 = len(turn) < 1e-6 ? [1, 0, 0] : unit(turn);
    return this.k.transform(shape, placement(about, angle, center));
  }

  makeCylinder(center: Vec3, axis: Vec3, radius: number, height: number): ShapeHandle {
    return this.placeOnAxis(this.k.makeCylinder(radius, height), center, axis);
  }

  makeSphere(center: Vec3, radius: number): ShapeHandle {
    const sphere = this.k.makeSphere(radius);
    if (Math.abs(center[0]) > 1e-9 || Math.abs(center[1]) > 1e-9 || Math.abs(center[2]) > 1e-9)
      return this.k.translate(sphere, center[0], center[1], center[2]);
    return sphere;
  }

  makeCone(center: Vec3, axis: Vec3, radius1: number, radius2: number, height: number): ShapeHandle {
    return this.placeOnAxis(this.k.makeCone(radius1, radius2, height), center, axis);
  }

  // ============================================================================
  // Transform Operations
  // ============================================================================

  translate(shape: ShapeHandle, vector: Vec3): ShapeHandle {
    return this.k.translate(this.h(shape), vector[0], vector[1], vector[2]);
  }

  rotate(shape: ShapeHandle, axisOrigin: Vec3, axisDir: Vec3, angleRad: number): ShapeHandle {
    return this.k.rotate(this.h(shape), { point: v3(axisOrigin), direction: v3(axisDir) }, angleRad);
  }

  scale(shape: ShapeHandle, center: Vec3, factor: number): ShapeHandle {
    return this.k.scale(this.h(shape), v3(center), factor);
  }

  located(shape: ShapeHandle, motion: readonly number[]): ShapeHandle {
    return this.k.located(this.h(shape), [...motion]);
  }

  mirror(shape: ShapeHandle, planeOrigin: Vec3, planeNormal: Vec3): ShapeHandle {
    return this.k.mirror(this.h(shape), v3(planeOrigin), v3(planeNormal));
  }

  // ============================================================================
  // Primary Operations
  // ============================================================================

  extrude(face: ShapeHandle, direction: Vec3, depth: number): ShapeHandle {
    return this.k.extrude(this.h(face), direction[0] * depth, direction[1] * depth, direction[2] * depth);
  }

  revolve(face: ShapeHandle, axisOrigin: Vec3, axisDir: Vec3, angleRad: number): ShapeHandle {
    return this.k.revolve(this.h(face), { point: v3(axisOrigin), direction: v3(axisDir) }, angleRad);
  }

  /** A path as a wire (an edge is wrapped in one). */
  private asWire(path: ShapeHandle): OcctHandle {
    return this.k.getShapeType(this.h(path)) === "edge" ? this.k.makeWire([this.h(path)]) : this.h(path);
  }

  /** A profile as a wire: a face's outer wire, an edge wrapped in one. */
  private profileWire(profile: ShapeHandle): OcctHandle | null {
    const type = this.k.getShapeType(this.h(profile));
    if (type === "wire") return this.h(profile);
    if (type === "face") return this.k.outerWire(this.h(profile));
    if (type === "edge") return this.k.makeWire([this.h(profile)]);
    if (type === "vertex") return this.h(profile);
    return null;
  }

  sweep(profile: ShapeHandle, path: ShapeHandle): ShapeHandle {
    return this.k.pipe(this.h(profile), this.asWire(path));
  }

  sweepWithOptions(
    profile: ShapeHandle,
    path: ShapeHandle,
    options?: { solid?: boolean; transition?: "transformed" | "right" | "round"; trihedron?: "fixed" | "frenet" },
  ): ShapeHandle {
    const type = this.k.getShapeType(this.h(profile));
    if (type !== "wire" && type !== "face") throw new Error("Profile must be a wire or face");
    const wire = this.profileWire(profile)!;
    const transition = options?.transition === "right" ? 1 : options?.transition === "round" ? 2 : 0;
    // The pipe shell's trihedron is corrected Frenet (its default), and its profile ends are capped into a solid.
    // SweepMode.Frenet (1) follows the path's own trihedron: a helix's is the screw motion.
    const swept =
      options?.trihedron === "frenet"
        ? this.k.sweepOriented(wire, this.asWire(path), 1)
        : this.k.sweep(wire, this.asWire(path), transition);
    if (options?.solid === false) {
      const shells = this.k.getSubShapes(swept, "shell");
      if (shells.length === 1) return shells[0]!;
    }
    return swept;
  }

  sweepFramed(
    face: ShapeHandle,
    spine: ShapeHandle,
    frame: { mode: "minimal" | "frenet" | "up" | "guide"; up?: Vec3; guide?: ShapeHandle },
    corners?: "mitre",
  ): ShapeHandle {
    if (this.k.getShapeType(this.h(face)) !== "face") throw new Error("a framed sweep takes a profile face");
    // occt-wasm's SweepMode, by value: Fixed (corrected Frenet) 0, Frenet 1, FixedUp 2, Auxiliary 3. The enum is not
    // imported, so this module stays free of occt-wasm at run time.
    const mode = { minimal: 0, frenet: 1, up: 2, guide: 3 }[frame.mode];
    if (frame.mode === "up" && !frame.up) throw new Error('a sweep with frame "up" needs its up direction');
    if (frame.mode === "guide" && frame.guide === undefined) throw new Error('a sweep with frame "guide" needs its guide curve');
    const spineWire = this.asWire(spine);
    const guide = frame.guide === undefined ? undefined : this.asWire(frame.guide);
    const one = (wire: OcctHandle) =>
      this.k.sweepFull(wire, spineWire, {
        mode: mode as never,
        up: v3(frame.up ?? [0, 0, 1]),
        ...(guide === undefined ? {} : { auxSpine: guide }),
        // TransitionMode.RightCorner (1): the default (Transformed) answers a sharp corner with a body OCCT's own
        // checker rejects, or with a valid one of the wrong volume (2026-10-23, F52).
        ...(corners === "mitre" ? { transitionMode: 1 as never } : {}),
      });
    const outer = this.k.outerWire(this.h(face));
    const holes = this.k.getSubShapes(this.h(face), "wire").filter((w) => !this.k.isSame(w, outer));
    // The pipe shell sweeps one wire at a time: a hole of the profile is swept along the same spine in the same frame
    // and cut out.
    let solid = one(outer);
    for (const hole of holes) solid = this.k.cut(solid, one(hole));
    return solid;
  }

  /** Loft through wires, with a vertex allowed at either end (BRepOffsetAPI_ThruSections). */
  private thruSections(profiles: ShapeHandle[], solid: boolean, ruled: boolean): ShapeHandle {
    const wires: OcctHandle[] = [];
    let start = 0 as OcctHandle;
    let end = 0 as OcctHandle;
    profiles.forEach((profile, i) => {
      const type = this.k.getShapeType(this.h(profile));
      if (type === "vertex") {
        if (i === 0) start = this.h(profile);
        else if (i === profiles.length - 1) end = this.h(profile);
        else throw new Error("a loft takes a vertex only as its first or last section");
        return;
      }
      const wire = this.profileWire(profile);
      if (wire !== null) wires.push(wire);
    });
    if (start || end) return this.k.loftWithVertices(wires, solid, ruled, start, end);
    return this.k.loft(wires, solid, ruled);
  }

  /**
   * A solid skin through sections of lines and arcs (`./skin.ts`): one B-spline face per edge, written as BRep text with
   * its four boundary edges as lines in its (u, v) square, the two end faces given (`caps`), all sewn into one solid.
   */
  skin(sections: SkinEdge[][], caps: [ShapeHandle, ShapeHandle]): ShapeHandle {
    const faces: OcctHandle[] = skinPatches(alignSections(sections)).map((p) => {
      const ring: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
      const edges = ring.map(([a0, a1], i) => {
        const [c0, c1] = ring[(i + 1) % 4]!;
        return { pcurve: { p: [a0, a1] as [number, number], d: [c0 - a0, c1 - a1] as [number, number] }, surface: 0, first: 0, last: 1, from: i, to: (i + 1) % 4 };
      });
      const surface: Surface = { kind: "bspline", uDegree: p.uDegree, vDegree: p.vDegree, uPeriodic: false, vPeriodic: false, poles: p.poles, weights: p.weights, uKnots: p.uKnots, uMultiplicities: p.uMultiplicities, vKnots: p.vKnots, vMultiplicities: p.vMultiplicities };
      const face = this.fromBrep(writeBrep({ surfaces: [surface], vertices: p.corners, edges, wires: [[0, 1, 2, 3]], face: { surface: 0, wires: [0] } }));
      for (const wire of this.k.getSubShapes(this.h(face), "wire")) this.k.getRawKernel().buildCurves3d(wire);
      return this.h(face);
    });
    const solid = this.sewShapes([...faces, ...caps.map((c) => this.h(c))] as ShapeHandle[], 1e-5);
    if (solid === null || this.k.getShapeType(this.h(solid)) !== "solid") throw new Error("the skin's faces do not close into a solid");
    return solid;
  }

  loft(profiles: ShapeHandle[]): ShapeHandle {
    return this.thruSections(profiles, true, false);
  }

  loftWithOptions(
    profiles: ShapeHandle[],
    options?: { solid?: boolean; ruled?: boolean; closed?: boolean; guides?: ShapeHandle[] },
  ): ShapeHandle {
    // A closed loft connects the last profile back to the first: the first section again at the end.
    const sections = options?.closed && profiles.length > 2 ? [...profiles, profiles[0]!] : profiles;
    return this.thruSections(sections, options?.solid ?? true, options?.ruled ?? false);
  }

  // ============================================================================
  // Boolean Operations
  // ============================================================================

  fuse(a: ShapeHandle, b: ShapeHandle): ShapeHandle {
    return this.checkedFuse([this.h(a), this.h(b)], this.k.fuse(this.h(a), this.h(b)));
  }

  /**
   * A union OCCT's exact boolean got wrong, made again with a fuzzy tolerance. Where a tool's face grazes a spline face
   * (a plate whose corner stands on a superellipse floor's edge), the general fuse misses the near-tangent section and
   * answers with no error: the operands left as two overlapping solids, the body's own solid dented (a servo pedestal
   * of the base tray lost, docs/next § 32, 2026-11-23). A union's solids never overlap, and it holds at least the
   * largest operand's volume and at most their sum, so a result that breaks either is that failure: it is made again
   * with OCCT's fuzzy value, 0.01 µm then 0.1 µm, and refused when both fail.
   */
  private checkedFuse(shapes: OcctHandle[], made: OcctHandle): OcctHandle {
    // A union of one solid is not judged: the failure leaves two, and a body's volumes cost an integration each.
    if (this.k.subShapeCount(made, "solid") < 2) return made;
    const volumes = shapes.map((x) => (this.k.subShapeCount(x, "solid") > 0 ? this.getVolume(x as ShapeHandle) : 0));
    const least = Math.max(...volumes), most = volumes.reduce((a, b) => a + b, 0);
    const wrong = (r: OcctHandle) => {
      if (this.k.subShapeCount(r, "solid") < 2) return false;
      const v = this.getVolume(r as ShapeHandle);
      return (least > 0 && (v < least * (1 - 1e-6) || v > most * (1 + 1e-6))) || this.overlappingSolids(r);
    };
    if (!wrong(made)) return made;
    for (const fuzzyValue of [1e-5, 1e-4]) {
      const again = this.k.booleanOp(0 as never, [shapes[0]!], shapes.slice(1), { fuzzyValue }).result;
      if (!wrong(again)) return again;
    }
    throw new Error("the union left the bodies as overlapping solids, with and without a fuzzy tolerance: move the tool off the face it grazes");
  }

  /** Whether two solids of the shape share volume, or one has none (the marks of a union that failed). */
  private overlappingSolids(shape: OcctHandle): boolean {
    const solids = this.k.getSubShapes(shape, "solid");
    if (solids.length < 2) return false;
    const boxes = solids.map((x) => this.k.getBoundingBox(x));
    const volumes = solids.map((x) => this.getVolume(x as ShapeHandle));
    if (volumes.some((v) => !(v > 0))) return true;
    for (let i = 0; i < solids.length; i++)
      for (let j = i + 1; j < solids.length; j++) {
        const a = boxes[i]!, b = boxes[j]!;
        if (a.xmax <= b.xmin || b.xmax <= a.xmin || a.ymax <= b.ymin || b.ymax <= a.ymin || a.zmax <= b.zmin || b.zmax <= a.zmin) continue;
        const shared = this.k.getVolume(this.k.common(solids[i]!, solids[j]!));
        if (shared > 1e-6 * Math.min(volumes[i]!, volumes[j]!)) return true;
      }
    return false;
  }

  cut(a: ShapeHandle, b: ShapeHandle): ShapeHandle {
    return this.k.cut(this.h(a), this.h(b));
  }

  intersect(a: ShapeHandle, b: ShapeHandle): ShapeHandle {
    return this.k.common(this.h(a), this.h(b));
  }

  boolean(operation: "union" | "subtract" | "intersect", a: ShapeHandle, b: ShapeHandle): ShapeHandle {
    switch (operation) {
      case "union":
        return this.fuse(a, b);
      case "subtract":
        return this.cut(a, b);
      case "intersect":
        return this.intersect(a, b);
    }
  }

  fuseMultiple(shapes: ShapeHandle[]): ShapeHandle {
    if (shapes.length === 0) throw new Error("Cannot fuse empty array of shapes");
    // One builder for all the shapes: a builder per shape intersects each tool with a result that has grown by every
    // tool before it (121 prisms: 5.3 s that way, 0.1 s in one builder).
    const all = this.hs(shapes);
    return this.checkedFuse(all, this.k.fuseAll(all));
  }

  cutMultiple(a: ShapeHandle, tools: ShapeHandle[]): ShapeHandle {
    return this.k.cutAll(this.h(a), this.hs(tools));
  }

  makeCompound(shapes: ShapeHandle[]): ShapeHandle {
    return this.k.makeCompound(this.hs(shapes));
  }

  // ============================================================================
  // Modification Operations
  // ============================================================================

  /**
   * Apply a dress-up operation, which the kernel makes on one solid, to the solids of `shape` that own `edges`. A
   * compound (what a boolean answers) keeps its other children as they were.
   */
  private perSolid(shape: ShapeHandle, edges: ShapeHandle[], op: (solid: OcctHandle, edges: OcctHandle[]) => OcctHandle): ShapeHandle {
    const type = this.k.getShapeType(this.h(shape));
    if (type === "solid") return op(this.h(shape), this.hs(edges));
    const solids = this.k.getSubShapes(this.h(shape), "solid");
    if (solids.length === 0) throw new Error(`the shape is a ${type} with no solid to dress`);
    if (solids.length === 1 && type === "compound" && this.k.iterShapes(this.h(shape)).length === 1)
      return op(solids[0]!, this.hs(edges));
    const owned = solids.map((solid) => {
      const own = this.k.getSubShapes(solid, "edge");
      return this.hs(edges).filter((e) => own.some((o) => this.k.isSame(o, e)));
    });
    const missing = this.hs(edges).filter((e) => !owned.some((list) => list.includes(e)));
    if (missing.length) throw new Error(`${missing.length} of the edges are on no solid of the shape`);
    const result = solids.map((solid, i) => (owned[i]!.length ? op(solid, owned[i]!) : solid));
    return this.k.makeCompound(result);
  }

  fillet(shape: ShapeHandle, edges: EdgeHandle[], radius: number): ShapeHandle {
    return this.perSolid(shape, edges, (solid, own) => this.k.fillet(solid, own, radius));
  }

  /**
   * An edge of `shape` that is `edge`, or (after an operation made a new shape) the one whose curve runs where it ran.
   * The kernel's variable fillet and two-distance chamfer take one edge per call, so a list is applied in turn.
   */
  private sameEdge(shape: OcctHandle, edge: OcctHandle, mid: Vec3, length: number): OcctHandle {
    const edges = this.k.getSubShapes(shape, "edge");
    const same = edges.find((e) => this.k.isSame(e, edge));
    if (same !== undefined) return same;
    let best: OcctHandle | null = null;
    let bestScore = Infinity;
    for (const e of edges) {
      const score = len(sub(this.edgeMidpoint(e), mid)) + Math.abs(this.k.getLength(e) - length);
      if (score < bestScore) {
        bestScore = score;
        best = e;
      }
    }
    if (best === null || bestScore > 1e-6) throw new Error("an edge of the selection did not survive the operation on the edge before it");
    return best;
  }

  /** `op` applied to each edge in turn, each found again on the shape the one before it made. */
  private edgeByEdge(shape: ShapeHandle, edges: EdgeHandle[], op: (solid: OcctHandle, edge: OcctHandle) => OcctHandle): ShapeHandle {
    const marks = edges.map((e) => ({ edge: this.h(e), mid: this.edgeMidpoint(e), length: this.k.getLength(this.h(e)) }));
    let current = this.h(shape);
    for (const mark of marks) {
      const edge = this.sameEdge(current, mark.edge, mark.mid, mark.length);
      current = this.h(this.perSolid(current, [edge], (solid, own) => op(solid, own[0]!)));
    }
    return current;
  }

  filletVariable(shape: ShapeHandle, edges: EdgeHandle[], radius1: number, radius2: number): ShapeHandle {
    return this.edgeByEdge(shape, edges, (solid, edge) => this.k.filletVariable(solid, edge, radius1, radius2));
  }

  chamfer(shape: ShapeHandle, edges: EdgeHandle[], distance: number): ShapeHandle {
    return this.perSolid(shape, edges, (solid, own) => this.k.chamfer(solid, own, distance));
  }

  chamferTwoDist(shape: ShapeHandle, edges: EdgeHandle[], distance1: number, distance2: number): ShapeHandle {
    // distance1 is measured from the first face of the solid that holds the edge, distance2 from the other.
    return this.edgeByEdge(shape, edges, (solid, edge) => this.k.chamferAsymmetric(solid, edge, distance1, distance2));
  }

  /** The faces of `shape` that hold `edge`. */
  private facesOf(shape: OcctHandle, edge: OcctHandle): OcctHandle[] {
    return this.k.getSubShapes(shape, "face").filter((f) => this.k.getSubShapes(f, "edge").some((e) => this.k.isSame(e, edge)));
  }

  /** The frame of a sheet at a straight edge: the edge's ends, the sheet face's normal, the thickness, outward. */
  private sheetFrame(shape: ShapeHandle, edge: EdgeHandle, thickness: number | undefined, what: string) {
    const [P0, P1] = this.edgeEnds(edge);
    if (len(sub(P1, P0)) < 1e-6) throw new Error(`${what}: degenerate edge`);
    const D = unit(sub(P1, P0));
    // Adjacent faces of the edge; the largest-area one is the sheet face, another one the rim.
    const faces = this.facesOf(this.h(shape), this.h(edge)).map((f) => ({ f, area: this.k.getSurfaceArea(f) }));
    faces.sort((a, b) => b.area - a.area);
    if (faces.length === 0) throw new Error(`${what}: edge not on a face`);
    const N = unit(this.faceNormal(faces[0]!.f));
    // Sheet thickness, when not supplied: the rim face's extent along N. The body's extent along N is the thickness
    // of a flat sheet only; on a folded part (a flange on a flange) it is the height of the walls.
    const extent = (points: Vec3[]) => {
      const d = points.map((p) => dot(p, N));
      return Math.max(...d) - Math.min(...d);
    };
    let t = thickness ?? 0;
    if (!t && faces[1]) t = extent(this.getVertices(faces[1].f as ShapeHandle).map((v) => this.vertexPosition(v)));
    if (!t) {
      const { min, max } = this.getBounds(shape);
      t = extent([min[0], max[0]].flatMap((x) => [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z): Vec3 => [x, y, z]))));
    }
    if (t < 1e-6) t = 1;
    // Outward in-plane direction (away from the body centroid).
    let W = unit(cross(N, D));
    const midE = scl(add(P0, P1), 0.5);
    if (dot(W, sub(midE, this.getCenterOfMass(shape))) < 0) W = scl(W, -1);
    return { P0, P1, D, N, W, t };
  }

  /** The rim of a sheet at a straight edge: its frame and the rim face (edge × thickness). */
  private sheetRim(shape: ShapeHandle, edge: EdgeHandle, thickness: number | undefined, what: string) {
    const { P0, P1, D, N, W, t } = this.sheetFrame(shape, edge, thickness, what);
    const rimFace = this.makeFace(this.makePolygon([P0, P1, add(P1, scl(N, -t)), add(P0, scl(N, -t))]));
    return { P0, D, N, W, t, rimFace };
  }

  /** The inner bend radius a flange uses. */
  private static bendRadius(t: number, bendRadius: number | undefined): number {
    const r = bendRadius ?? t;
    return r < 1e-3 ? Math.max(0.5, t) : r;
  }

  sheetBend(shape: ShapeHandle, edge: EdgeHandle, angleRad: number, thickness?: number, bendRadius?: number): SheetBend {
    const { P0, P1, D, N, W, t } = this.sheetFrame(shape, edge, thickness, "bend");
    const radius = OccApiImpl.bendRadius(t, bendRadius);
    // The hinge axis lies +N·r off the edge; signed so the wall tilts toward +N (as `sheetFlange` builds it).
    return { start: P0, end: P1, normal: N, origin: add(P0, scl(N, radius)), axis: D, angle: dot(cross(D, W), N) >= 0 ? angleRad : -angleRad, outward: W, thickness: t, radius };
  }

  unifyFaces(shape: ShapeHandle): ShapeHandle {
    return this.k.unifySameDomain(this.h(shape));
  }

  /** The start and end points of an edge's curve. */
  private edgeEnds(edge: EdgeHandle): [Vec3, Vec3] {
    const { first, last } = this.k.curveParameters(this.h(edge));
    return [a3(this.k.curvePointAtParam(this.h(edge), first)), a3(this.k.curvePointAtParam(this.h(edge), last))];
  }

  sheetFlange(shape: ShapeHandle, edge: EdgeHandle, length: number, angleRad: number, thickness?: number, bendRadius?: number): ShapeHandle {
    const { P0, D, N, W, t, rimFace } = this.sheetRim(shape, edge, thickness, "flange");
    const r = OccApiImpl.bendRadius(t, bendRadius);
    // Bend: revolve the rim face about the hinge axis (offset +N*r from the edge) by the bend angle — a partial-tube
    // solid whose start face mates with the sheet rim. Signed so the wall tilts toward +N.
    const O = add(P0, scl(N, r));
    const bendAng = dot(cross(D, W), N) >= 0 ? angleRad : -angleRad;
    const bend = this.revolve(rimFace, O, D, bendAng);
    // Wall: the bend's end face is the rim rotated by the same angle about O; extruded along the bent direction.
    const Wbent = add(scl(W, Math.cos(angleRad)), scl(N, Math.sin(angleRad)));
    const wall = this.extrude(this.rotate(rimFace, O, D, bendAng), Wbent, length);
    return this.fuse(bend, wall);
  }

  sheetFlatTab(shape: ShapeHandle, edge: EdgeHandle, length: number, thickness?: number): ShapeHandle {
    // A flat (coplanar) extension off a sheet edge — the unfolded form of a flange.
    const { W, rimFace } = this.sheetRim(shape, edge, thickness, "flat tab");
    return this.extrude(rimFace, W, length);
  }

  fullRoundFillet(shape: ShapeHandle, face: FaceHandle): ShapeHandle {
    const edges = this.getEdges(face);
    if (edges.length < 2) throw new Error("full-round fillet needs a strip face");
    // The two longest edges are the strip's rails; their midpoint distance is the strip width, so a radius of half
    // that makes the two blends meet.
    const ranked = edges.map((e) => ({ e, len: this.edgeLength(e), mid: this.edgeMidpoint(e) })).sort((a, b) => b.len - a.len);
    const [r1, r2] = ranked as [(typeof ranked)[0], (typeof ranked)[0]];
    const W = len(sub(r1.mid, r2.mid));
    if (W < 1e-6) throw new Error("full-round fillet: degenerate strip width");
    // Exactly half-width makes the two blends meet tangentially, which the kernel rejects; a sub-permille nudge yields
    // a clean full round.
    return this.fillet(shape, [r1.e, r2.e], (W / 2) * (1 - 1e-3));
  }

  removeFaces(shape: ShapeHandle, faces: FaceHandle[]): ShapeHandle {
    return this.k.defeature(this.h(shape), this.hs(faces), 0);
  }

  dome(face: FaceHandle, height: number, rings = 6): ShapeHandle {
    const center = this.faceCenter(face);
    const n = this.faceNormal(face); // unit, outward
    // A dome's boundary is sampled into a polygon, and the loft through the rings INSCRIBES the semi-ellipsoid the
    // profile law describes, by (n / 2π) · sin(2π / n) for a circular face sampled at n points: 64 per edge.
    const SEGS = 64;
    const pts: Vec3[] = [];
    for (const edge of this.k.getSubShapes(this.k.outerWire(this.h(face)), "edge")) {
      try {
        const { first, last } = this.k.curveParameters(edge);
        // Omit the last sample so shared end-vertices aren't duplicated.
        for (let i = 0; i < SEGS; i++) pts.push(a3(this.k.curvePointAtParam(edge, first + ((last - first) * i) / SEGS)));
      } catch {
        /* skip non-sampleable edge */
      }
    }
    if (pts.length < 3) throw new Error("dome: could not sample face boundary");
    // In-plane basis to order the boundary by azimuth around the centroid.
    const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = unit(cross(ref, n));
    const v = cross(n, u);
    const azimuth = (p: Vec3) => Math.atan2(dot(sub(p, center), v), dot(sub(p, center), u));
    pts.sort((a, b) => azimuth(a) - azimuth(b));
    const K = Math.max(2, Math.round(rings));
    // Profile rings follow a quarter-circle (cos/sin) up to a 2% apex ring, which the loft caps into a near-pointed dome.
    const ringAt = (t: number, scale: number): Vec3[] => {
      const rise = height * Math.sin((t * Math.PI) / 2);
      return pts.map((p) => add(add(center, scl(sub(p, center), scale)), scl(n, rise)));
    };
    const wires = [this.makePolygon(pts)];
    for (let k = 1; k < K; k++) {
      const t = k / K;
      wires.push(this.makePolygon(ringAt(t, Math.cos((t * Math.PI) / 2))));
    }
    wires.push(this.makePolygon(ringAt(1, 0.02)));
    return this.k.loft(this.hs(wires), true, false);
  }

  shell(shape: ShapeHandle, facesToRemove: FaceHandle[], thickness: number): ShapeHandle {
    // `OccApi.shell` means "hollow out, leaving a wall this thick": the kernel offsets by −thickness (inward), with
    // arc joins, as BRepOffsetAPI_MakeThickSolid::MakeThickSolidByJoin.
    const out = this.k.shell(this.h(shape), this.hs(facesToRemove), thickness, 1e-6);
    this.validateShell(shape, out, thickness, facesToRemove.length === 0);
    return out;
  }

  private validateShell(shape: ShapeHandle, out: ShapeHandle, thickness: number, closed: boolean): void {
    // F09 returns a smaller body which fails OCCT's own geometry checks.
    if (!this.checkShape(out)) {
      this.k.release(this.h(out));
      throw new Error("Shell operation failed: kernel returned an invalid body");
    }
    // A closed cavity adds an inner boundary; an offset core alone is not a hollow body.
    if (closed && this.k.getSubShapes(this.h(out), "shell").length <= this.k.getSubShapes(this.h(shape), "shell").length) {
      this.k.release(this.h(out));
      throw new Error("Shell operation failed: closed shell has no enclosed cavity");
    }
    // OCCT 8 answers a wall thicker than the part with the part itself (geometry conformance F24): a shell that
    // removed no material is refused, never passed on as a hollowed part.
    const before = this.getVolume(shape);
    if (before > 0 && this.getVolume(out) >= before * (1 - 1e-9)) {
      this.k.release(this.h(out));
      throw new Error(`Shell operation failed: a wall of ${thickness} leaves no cavity in this part`);
    }
  }

  // ============================================================================
  // Draft, Split, Thicken, OffsetFaces
  // ============================================================================

  /**
   * Draft each face about the neutral plane. The kernel drafts one face per call about the XY plane through the
   * origin, so the shape is moved to put the neutral plane there, drafted face by face (each face found again by its
   * surface on the shape the face before it made), and moved back.
   */
  draft(
    shape: ShapeHandle,
    faces: FaceHandle[],
    neutralNormal: Vec3,
    neutralOrigin: Vec3,
    angleRad: number,
    pullDirection: Vec3,
  ): ShapeHandle {
    const n = unit(neutralNormal, "neutral plane normal");
    const turn = cross(n, [0, 0, 1]);
    const angle = Math.acos(Math.max(-1, Math.min(1, n[2])));
    const about: Vec3 = len(turn) < 1e-9 ? [1, 0, 0] : unit(turn);
    // M moves the neutral plane onto XY through the origin: translate by −origin, then rotate n onto +Z.
    const rotation = placement(about, angle, [0, 0, 0]);
    const moved = (p: Vec3): Vec3 => [
      rotation[0]! * p[0] + rotation[1]! * p[1] + rotation[2]! * p[2],
      rotation[4]! * p[0] + rotation[5]! * p[1] + rotation[6]! * p[2],
      rotation[8]! * p[0] + rotation[9]! * p[1] + rotation[10]! * p[2],
    ];
    const shift = moved(scl(neutralOrigin, -1));
    const M = [...rotation.slice(0, 3), shift[0], ...rotation.slice(4, 7), shift[1], ...rotation.slice(8, 11), shift[2]];
    const back = placement(about, -angle, neutralOrigin);
    const identity = angle < 1e-15 && len(neutralOrigin) < 1e-15;
    const pull = moved(pullDirection);
    const marks = faces.map((f) => {
      const g = this.getFaceGeometryData(f);
      return { face: this.h(f), center: add(moved(this.faceCenter(f)), shift), plane: g.type === "plane" ? g : null };
    });
    let current = identity ? this.h(shape) : this.k.transform(this.h(shape), M);
    for (const mark of marks) {
      const face = this.sameFaceAfterMove(current, mark, identity, moved);
      current = this.k.draft(current, face, angleRad, v3(pull));
    }
    return identity ? current : this.k.transform(current, back);
  }

  /** The face of `shape` lying where `mark` lay (its plane, nearest its centre). */
  private sameFaceAfterMove(
    shape: OcctHandle,
    mark: { face: OcctHandle; center: Vec3; plane: { origin: Vec3; normal: Vec3 } | null },
    identity: boolean,
    moved: (p: Vec3) => Vec3,
  ): OcctHandle {
    const faces = this.k.getSubShapes(shape, "face");
    if (identity) {
      const same = faces.find((f) => this.k.isSame(f, mark.face));
      if (same !== undefined) return same;
    }
    let best: OcctHandle | null = null;
    let bestScore = Infinity;
    for (const f of faces) {
      const center = this.faceCenter(f);
      if (mark.plane) {
        const g = this.getFaceGeometryData(f);
        if (g.type !== "plane") continue;
        const n0 = unit(moved(mark.plane.normal));
        if (Math.abs(Math.abs(dot(g.normal, n0)) - 1) > 1e-9) continue;
        if (Math.abs(dot(sub(center, mark.center), n0)) > 1e-6) continue;
      }
      const score = len(sub(center, mark.center));
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
    }
    if (best === null) throw new Error("Draft operation failed: a face to draft was not found after the face drafted before it");
    return best;
  }

  offsetShape(shape: ShapeHandle, distance: number): ShapeHandle {
    return this.k.offset(this.h(shape), distance, 1e-6);
  }

  split(shape: ShapeHandle, tool: ShapeHandle): ShapeHandle {
    return this.k.split(this.h(shape), [this.h(tool)]);
  }

  getSolids(shape: ShapeHandle): ShapeHandle[] {
    return this.k.getSubShapes(this.h(shape), "solid");
  }

  checkShape(shape: ShapeHandle): boolean {
    // occt-wasm's isValid is BRepCheck_Analyzer with its geometry checks.
    return this.k.isValid(this.h(shape));
  }

  getFaceInfo(face: FaceHandle): { center: Vec3; normal: Vec3; area: number } {
    return { center: this.faceCenter(face), normal: this.faceNormal(face), area: this.faceArea(face) };
  }

  /**
   * Thicken a surface into a solid: the material lies on the side the face's normal points AWAY from (a planar face
   * at z = 0 with normal +Z thickens into z ∈ [−t, 0]), `thickness1` on that side and `thickness2` on the other.
   */
  thicken(shape: ShapeHandle, thickness1: number, thickness2: number): ShapeHandle {
    const total = thickness1 + thickness2;
    if (!(Math.abs(total) > 0)) throw new Error("Thicken: total thickness is zero");
    // Two-sided: move the surface to the far side first, as an OFFSET (a curved surface has no single normal to
    // translate along), then thicken across the whole span.
    let base = this.h(shape);
    if (thickness2 !== 0) base = this.k.offset(base, -thickness2, 1e-6);
    const solid = this.k.thicken(base, -total, 1e-6);
    // BRepOffset's thickening gives a solid whose shell can face inward; a body measures positive.
    return this.positive(solid);
  }

  /** The solid, turned outside out when it measures negative. */
  private positive(shape: OcctHandle): OcctHandle {
    try {
      if (this.k.getVolume(shape) < 0) return this.k.reverseShape(shape);
    } catch {
      /* a shape with no volume stays as it is */
    }
    return shape;
  }

  offsetFaces(shape: ShapeHandle, faces: FaceHandle[], distance: number): ShapeHandle {
    // PUSH/PULL the named faces along their own normals. Positive adds material, negative removes it. A planar
    // face's offset is exactly a prism: sweep the face along its normal and fuse it, or against it and cut. A curved
    // face throws rather than silently getting something else.
    if (Math.abs(distance) < 1e-12) throw new Error("offsetFaces: distance is zero");
    const prisms: ShapeHandle[] = [];
    for (const fh of faces) {
      const info = this.getFaceGeometryData(fh);
      if (info.type !== "plane")
        throw new Error(`offsetFaces: only planar faces can be offset here, and this one is a ${info.type}`);
      const n = this.faceNormal(fh);
      prisms.push(this.extrude(fh, distance > 0 ? n : scl(n, -1), Math.abs(distance)));
    }
    let acc = shape;
    for (const prism of prisms) acc = distance > 0 ? this.fuse(acc, prism) : this.cut(acc, prism);
    // The prism's walls are coplanar with the body's, so the boolean leaves each side face split in two along the
    // face's outline; every TopoRef matches on centre/normal/AREA, so the faces are unified again.
    return this.k.unifySameDomain(this.h(acc));
  }

  // ============================================================================
  // Topology Queries
  // ============================================================================

  getFaces(shape: ShapeHandle): FaceHandle[] {
    return this.k.getSubShapes(this.h(shape), "face");
  }

  getEdges(shape: ShapeHandle): EdgeHandle[] {
    return this.k.getSubShapes(this.h(shape), "edge");
  }

  getVertices(shape: ShapeHandle): VertexHandle[] {
    return this.k.getSubShapes(this.h(shape), "vertex");
  }

  getBounds(shape: ShapeHandle): { min: Vec3; max: Vec3 } {
    return this.getBoundingBox(shape);
  }

  getTopLevelShapes(shape: ShapeHandle): ShapeHandle[] {
    return this.k.getShapeType(this.h(shape)) === "compound" ? this.k.iterShapes(this.h(shape)) : [shape];
  }

  // ============================================================================
  // Geometry Queries
  // ============================================================================

  faceCenter(face: FaceHandle): Vec3 {
    return a3(this.k.getSurfaceCenterOfMass(this.h(face)));
  }

  faceNormal(face: FaceHandle): Vec3 {
    const b = this.k.uvBounds(this.h(face));
    return a3(this.k.surfaceNormal(this.h(face), (b.uMin + b.uMax) / 2, (b.vMin + b.vMax) / 2));
  }

  faceArea(face: FaceHandle): number {
    return this.k.getSurfaceArea(this.h(face));
  }

  edgeMidpoint(edge: EdgeHandle): Vec3 {
    const { first, last } = this.k.curveParameters(this.h(edge));
    return a3(this.k.curvePointAtParam(this.h(edge), (first + last) / 2));
  }

  edgeLength(edge: EdgeHandle): number {
    return this.k.getLength(this.h(edge));
  }

  vertexPosition(vertex: VertexHandle): Vec3 {
    return a3(this.k.vertexPosition(this.h(vertex)));
  }

  // ============================================================================
  // Edge Type Detection
  // ============================================================================

  getEdgeType(edge: EdgeHandle): EdgeType {
    try {
      switch (this.k.curveType(this.h(edge))) {
        case "line":
          return "line";
        case "circle": {
          const { first, last } = this.k.curveParameters(this.h(edge));
          return Math.abs(last - first - 2 * Math.PI) < 1e-6 ? "circle" : "arc";
        }
        case "ellipse":
          return "ellipse";
        case "bspline":
          return "spline";
        case "bezier":
          return "bezier";
        case "hyperbola":
          return "hyperbola";
        case "parabola":
          return "parabola";
        case "offset":
        case "other":
          return "other";
        default:
          return "unknown";
      }
    } catch {
      return "unknown";
    }
  }

  /** The edge's 3D curve (trimming taken off) and range, from its BRep text; null for an edge with none. */
  private edgeCurve(edge: EdgeHandle) {
    const read = edgeCurveOf(this.brepAlone(this.h(edge)));
    return read && { ...read, curve: basisCurve(read.curve) };
  }

  getEdgeGeometryData(edge: EdgeHandle): EdgeGeometryData {
    try {
      const read = this.edgeCurve(edge);
      if (!read) return { type: "other", points: this.discretizeEdge(edge, 32) };
      const { curve, first, last } = read;
      const at = (t: number) => a3(this.k.curvePointAtParam(this.h(edge), t));
      switch (curve.kind) {
        case "line":
          return { type: "line", start: at(first), end: at(last), direction: curve.d };
        case "circle": {
          if (Math.abs(last - first - 2 * Math.PI) < 1e-6)
            return { type: "circle", center: curve.p, normal: curve.n, radius: curve.r };
          return { type: "arc", center: curve.p, normal: curve.n, radius: curve.r, start: at(first), end: at(last), angle: last - first };
        }
        case "ellipse":
          return {
            type: "ellipse", center: curve.p, normal: curve.n, majorAxis: curve.x, minorAxis: curve.y,
            majorRadius: curve.r1, minorRadius: curve.r2, start: at(first), end: at(last),
            closed: Math.abs(last - first - 2 * Math.PI) < 1e-9, first, last,
          };
        case "hyperbola":
          return {
            type: "hyperbola", center: curve.p, normal: curve.n, majorAxis: curve.x, minorAxis: curve.y,
            majorRadius: curve.r1, minorRadius: curve.r2, start: at(first), end: at(last), first, last,
          };
        case "parabola":
          return {
            type: "parabola", vertex: curve.p, normal: curve.n, axis: curve.x, focal: curve.focal,
            start: at(first), end: at(last), first, last,
          };
        // THE WHOLE CURVE, not a summary of it: poles without the knot vector do not determine a curve, and poles
        // without the weights are a DIFFERENT curve whenever the spline is rational.
        case "bspline": {
          const rational = !!curve.weights;
          const closed = len(sub(curve.poles[0]!, curve.poles[curve.poles.length - 1]!)) <= 1e-7 || curve.periodic;
          return {
            type: "spline", degree: curve.degree, poles: curve.poles, weights: curve.weights, knots: curve.knots,
            multiplicities: curve.multiplicities, periodic: curve.periodic, rational, closed, first, last,
          };
        }
        case "bezier":
          return { type: "bezier", degree: curve.degree, poles: curve.poles, weights: curve.weights, rational: !!curve.weights, first, last };
        // An offset curve has no closed form to hand back. A polyline of where it actually goes is the honest answer.
        default:
          return { type: "other", points: this.discretizeEdge(edge, 32) };
      }
    } catch {
      return { type: "unknown" };
    }
  }

  discretizeEdge(edge: EdgeHandle, segments: number): Vec3[] {
    const n = Math.max(1, Math.round(segments));
    try {
      const { first, last } = this.k.curveParameters(this.h(edge));
      const pts: Vec3[] = [];
      for (let i = 0; i <= n; i++) pts.push(a3(this.k.curvePointAtParam(this.h(edge), first + ((last - first) * i) / n)));
      return pts;
    } catch {
      return [];
    }
  }

  // ============================================================================
  // Face Type Detection
  // ============================================================================

  getFaceType(face: FaceHandle): FaceType {
    try {
      switch (this.k.surfaceType(this.h(face))) {
        case "plane":
          return "plane";
        case "cylinder":
          return "cylinder";
        case "cone":
          return "cone";
        case "sphere":
          return "sphere";
        case "torus":
          return "torus";
        case "bspline":
          return "spline";
        case "bezier":
          return "bezier";
        case "revolution":
          return "revolution";
        case "extrusion":
          return "extrusion";
        case "offset":
          return "offset";
        case "other":
          return "other";
        default:
          return "unknown";
      }
    } catch {
      return "unknown";
    }
  }

  /** The face's surface (trimming taken off), placed in the world, from its BRep text. */
  private faceSurface(face: FaceHandle): Surface {
    return basisSurface(faceSurfaceOf(this.brepAlone(this.h(face))).surface);
  }

  getFaceGeometryData(face: FaceHandle): FaceGeometryData {
    try {
      const s = this.faceSurface(face);
      switch (s.kind) {
        case "plane":
          return { type: "plane", origin: s.p, normal: s.n, uDirection: s.x, vDirection: s.y };
        case "cylinder":
          return { type: "cylinder", axisPoint: s.p, axisDirection: s.n, radius: s.r };
        case "cone":
          return { type: "cone", apex: add(s.p, scl(s.n, -s.r / Math.tan(s.angle))), axisDirection: s.n, halfAngle: s.angle };
        case "sphere":
          return { type: "sphere", center: s.p, radius: s.r };
        case "torus":
          return { type: "torus", center: s.p, axisDirection: s.n, majorRadius: s.r1, minorRadius: s.r2 };
        // THE CONTROL NET, not just its dimensions: the one thing in the b-rep nothing could inspect otherwise.
        case "bspline": {
          const rational = !!s.weights;
          const nu = s.poles.length;
          const nv = s.poles[0]?.length ?? 0;
          const same = (a: Vec3, b: Vec3) => len(sub(a, b)) <= 1e-7;
          return {
            type: "spline", degreeU: s.uDegree, degreeV: s.vDegree, polesU: nu, polesV: nv,
            closedU: s.uPeriodic || s.poles[0]!.every((p, j) => same(p, s.poles[nu - 1]![j]!)),
            closedV: s.vPeriodic || s.poles.every((row) => same(row[0]!, row[nv - 1]!)),
            poles: s.poles, weights: s.weights, uKnots: s.uKnots, uMultiplicities: s.uMultiplicities,
            vKnots: s.vKnots, vMultiplicities: s.vMultiplicities, rational, periodicU: s.uPeriodic, periodicV: s.vPeriodic,
          };
        }
        default:
          return { type: "unknown" };
      }
    } catch {
      return { type: "unknown" };
    }
  }

  // ============================================================================
  // Face UV Parameter Methods
  // ============================================================================

  getFaceNormalAtUV(face: FaceHandle, u: number, v: number): Vec3 {
    try {
      const n = a3(this.k.surfaceNormal(this.h(face), u, v));
      const l = len(n);
      return l < 1e-9 ? [0, 0, 1] : [n[0] / l, n[1] / l, n[2] / l];
    } catch {
      return [0, 0, 1];
    }
  }

  projectPointToFaceUV(face: FaceHandle, point: Vec3): { u: number; v: number } | null {
    try {
      const { u, v } = this.k.uvFromPoint(this.h(face), v3(point));
      const back = a3(this.k.pointOnSurface(this.h(face), u, v));
      // A point too far from the surface has no projection worth reporting.
      if (len(sub(back, point)) > 10.0) return null;
      return { u, v };
    } catch {
      return null;
    }
  }

  evaluateFaceAtUV(face: FaceHandle, u: number, v: number): Vec3 {
    try {
      return a3(this.k.pointOnSurface(this.h(face), u, v));
    } catch {
      return [0, 0, 0];
    }
  }

  // ============================================================================
  // Meshing
  // ============================================================================

  /**
   * The shape's triangles, face by face in the shape's face order. OpenCascade's mesher is quadratic in a planar
   * face's boundary points, so a planar face of many edges (a hole field) is triangulated here from the polylines the
   * mesher gave its edges when it meshed the other faces (`planar-mesh.ts`): the same points, so the faces still meet
   * vertex to vertex. A face that triangulation refuses is left to the mesher.
   *
   * The mesher meshes a copy of the shape, so the shape keeps no triangulation: OpenCascade's mesher keeps a face's
   * triangulation when it is fine enough, so a shape meshed for an STL (0.05 mm) gave the next observe (0.1 mm) the STL's
   * triangles, and a body that shares faces with a meshed one (the feature cache's, `../../model/feature-cache.ts`) gave
   * other triangles than the same body built fresh. The mesh is a function of the geometry and the deflections alone.
   */
  mesh(shape: ShapeHandle, deflection: number, angularDeflection = deflection * 2): MeshData {
    return unsignedZeros(this.scratch(() => {
      const own = this.k.copy(this.h(shape));
      const faces = this.k.getSubShapes(own, "face");
      const many = new Set(faces.filter((f) => this.k.surfaceType(f) === "plane" && this.k.getSubShapes(f, "edge").length > MANY_EDGES));
      if (!many.size) return this.tessellated(own, deflection, angularDeflection).mesh;
      const others = faces.filter((f) => !many.has(f));
      // The mesher first, on every other face: it gives the edges their polylines.
      const meshed = others.length ? this.tessellated(this.k.makeCompound(others), deflection, angularDeflection) : null;
      const groupOf = new Map<number, number>();
      meshed?.hashes.forEach((hash, g) => groupOf.set(hash, g));
      const parts: FaceMesh[] = [];
      for (const face of faces) {
        if (many.has(face)) {
          const own = this.planarFaceMesh(face, deflection);
          if (own) parts.push(own);
          else {
            const alone = this.tessellated(face, deflection, angularDeflection);
            if (alone.mesh.faceGroups!.length) parts.push(this.faceMeshOf(alone, 0));
          }
          continue;
        }
        const g = groupOf.get(this.k.hashCode(face, HASH_BOUND));
        if (meshed && g !== undefined) parts.push(this.faceMeshOf(meshed, g));
      }
      return joinFaces(parts);
    }));
  }

  /** A planar face's triangles from its edges' polylines, or null when its boundary does not triangulate. */
  private planarFaceMesh(face: OcctHandle, deflection: number): FaceMesh | null {
    const module = this.k.getRawModule() as unknown as { HEAPF32: Float32Array; HEAP32: Int32Array };
    // Source 1: each edge's polyline from the mesh of a face beside it, else from its curve.
    const raw = this.k.getRawKernel().wireframe(face, deflection, 1) as unknown as {
      pointCount: number;
      edgeGroupCount: number;
      getPointsPtr(): number;
      getEdgeGroupsPtr(): number;
      delete(): void;
    };
    let edges: Float32Array[];
    try {
      const points = new Float32Array(module.HEAPF32.buffer.slice(raw.getPointsPtr(), raw.getPointsPtr() + raw.pointCount * 4));
      const groups = new Int32Array(module.HEAP32.buffer.slice(raw.getEdgeGroupsPtr(), raw.getEdgeGroupsPtr() + raw.edgeGroupCount * 4));
      edges = [];
      for (let g = 0; g + 2 < groups.length; g += 3) edges.push(points.subarray(groups[g]!, groups[g]! + groups[g + 1]!));
    } finally {
      raw.delete();
    }
    let normal: Vec3;
    let triangles: { positions: Float32Array; indices: Uint32Array };
    try {
      const b = this.k.uvBounds(face);
      normal = unit(a3(this.k.surfaceNormal(face, (b.uMin + b.uMax) / 2, (b.vMin + b.vMax) / 2)), "face normal");
      triangles = triangulatePlanarFace(edges, normal);
      planarFaceCounts.triangulated++;
    } catch {
      planarFaceCounts.refused++;
      return null;
    }
    const { positions, indices } = triangles;
    const count = positions.length / 3;
    const normals = new Float32Array(positions.length);
    for (let i = 0; i < count; i++) normals.set(normal, i * 3);
    // A plane's parameters are affine in the point: three points give them all.
    const o: Vec3 = [positions[0]!, positions[1]!, positions[2]!];
    const x = perpendicular(Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], normal, "plane direction");
    const y = cross(normal, x);
    const uvAt = (p: Vec3) => {
      const at = this.k.uvFromPoint(face, v3(p));
      return [at.u, at.v];
    };
    const [u0, v0] = uvAt(o), [ux, vx] = uvAt(add(o, x)), [uy, vy] = uvAt(add(o, y));
    const uv = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const d = sub([positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!], o);
      const s = dot(d, x), t = dot(d, y);
      uv[i * 2] = u0! + (ux! - u0!) * s + (uy! - u0!) * t;
      uv[i * 2 + 1] = v0! + (vx! - v0!) * s + (vy! - v0!) * t;
    }
    return { positions, normals, uv, indices };
  }

  /** Face group `g` of a tessellation as a face of its own (indices from 0). */
  private faceMeshOf(t: { mesh: MeshData }, g: number): FaceMesh {
    const group = t.mesh.faceGroups![g]!;
    const v0 = group.vStart!, v1 = v0 + group.vCount!;
    const indices = t.mesh.indices.slice(group.start, group.start + group.count);
    for (let i = 0; i < indices.length; i++) indices[i] = indices[i]! - v0;
    return {
      positions: t.mesh.positions.subarray(v0 * 3, v1 * 3),
      normals: t.mesh.normals.subarray(v0 * 3, v1 * 3),
      uv: t.mesh.uv!.subarray(v0 * 2, v1 * 2),
      indices,
    };
  }

  /** OpenCascade's mesh of a shape (BRepMesh), with each face group's shape hash. */
  private tessellated(shape: OcctHandle, deflection: number, angularDeflection: number): { mesh: MeshData; hashes: number[] } {
    const module = this.k.getRawModule() as unknown as {
      HEAPF32: Float32Array;
      HEAPU32: Uint32Array;
      HEAP32: Int32Array;
    };
    const raw = this.k.getRawKernel().tessellate(shape, deflection, angularDeflection) as unknown as {
      positionCount: number;
      normalCount: number;
      uvCount: number;
      indexCount: number;
      faceGroupCount: number;
      getPositionsPtr(): number;
      getNormalsPtr(): number;
      getUvsPtr(): number;
      getIndicesPtr(): number;
      getFaceGroupsPtr(): number;
      delete(): void;
    };
    try {
      const f32 = (ptr: number, n: number) => new Float32Array(module.HEAPF32.buffer.slice(ptr, ptr + n * 4));
      const positions = f32(raw.getPositionsPtr(), raw.positionCount);
      const normals = f32(raw.getNormalsPtr(), raw.normalCount);
      const uv = f32(raw.getUvsPtr(), raw.uvCount);
      const meshed = new Uint32Array(module.HEAPU32.buffer.slice(raw.getIndicesPtr(), raw.getIndicesPtr() + raw.indexCount * 4));
      const groups = new Int32Array(module.HEAP32.buffer.slice(raw.getFaceGroupsPtr(), raw.getFaceGroupsPtr() + raw.faceGroupCount * 4));
      const vertexCount = positions.length / 3;
      // Per face: its span of `indices` (index-array units), its vertex range and its UV box. A face's vertices are
      // one run, in face order, so a face's run starts at its lowest index and ends where the next face's starts.
      const spans: { start: number; count: number; vStart: number }[] = [];
      for (let g = 0; g + 2 < groups.length; g += 3) {
        const start = groups[g]!;
        const count = groups[g + 1]!;
        let low = Infinity;
        for (let i = start; i < start + count; i++) low = Math.min(low, meshed[i]!);
        spans.push({ start, count, vStart: Number.isFinite(low) ? low : spans.length ? spans[spans.length - 1]!.vStart : 0 });
      }
      const faceGroups = spans.map((s, i) => {
        const vEnd = i + 1 < spans.length ? spans[i + 1]!.vStart : vertexCount;
        let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
        for (let j = s.vStart; j < vEnd; j++) {
          const u = uv[j * 2]!, v = uv[j * 2 + 1]!;
          if (u < uMin) uMin = u;
          if (u > uMax) uMax = u;
          if (v < vMin) vMin = v;
          if (v > vMax) vMax = v;
        }
        if (!(uMin <= uMax)) uMin = uMax = vMin = vMax = 0;
        return { start: s.start, count: s.count, vStart: s.vStart, vCount: vEnd - s.vStart, uMin, uMax, vMin, vMax };
      });
      const indices = withoutPointTriangles(positions, meshed, faceGroups);
      const hashes: number[] = [];
      for (let g = 2; g < groups.length; g += 3) hashes.push(groups[g]!);
      return { mesh: { positions, normals, indices, uv, faceGroups }, hashes };
    } finally {
      raw.delete();
    }
  }

  pointOnFace(face: FaceHandle): Vec3 {
    const mesh = this.mesh(face, 0.25);
    const p = mesh.positions, ix = mesh.indices;
    let best: Vec3 | null = null, bestArea = -1;
    for (let i = 0; i + 2 < ix.length; i += 3) {
      const a = ix[i]! * 3, b = ix[i + 1]! * 3, c = ix[i + 2]! * 3;
      const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
      const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
      const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      if (area > bestArea) {
        bestArea = area;
        best = [(p[a]! + p[b]! + p[c]!) / 3, (p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3, (p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3];
      }
    }
    if (!best) throw new Error("the face has no tessellation to take a point from");
    // On a curved face a triangle's centre is a chord's sag off the surface.
    const uv = this.projectPointToFaceUV(face, best);
    return uv ? this.evaluateFaceAtUV(face, uv.u, uv.v) : best;
  }

  // ============================================================================
  // Import/Export
  // ============================================================================

  /**
   * A STEP or IGES file's shapes as BRep text, one per root (a STEP file of several parts holds several; an assembly
   * is one), read once per process for each file text, or once per array of bytes (a rebuild reads its imports on each
   * edit).
   */
  private translated(format: "step" | "iges", fileContent: string | Uint8Array): string[] {
    if (typeof fileContent !== "string") {
      const held = TRANSLATED_BYTES.get(fileContent)?.[format];
      if (held !== undefined) return held;
      const breps = this.readFile(format, fileContent);
      if (breps.length) TRANSLATED_BYTES.set(fileContent, { ...TRANSLATED_BYTES.get(fileContent), [format]: breps });
      return breps;
    }
    const key = `${format}:${fileContent}`;
    const kept = TRANSLATED.get(key);
    if (kept !== undefined) {
      TRANSLATED.delete(key);
      TRANSLATED.set(key, kept);
      return kept;
    }
    const breps = this.readFile(format, fileContent);
    // A read that imported nothing is not kept: the next rebuild reads the file again.
    if (!breps.length) return breps;
    translatedChars += key.length + breps.reduce((n, b) => n + b.length, 0);
    for (const [text, held] of TRANSLATED) {
      if (translatedChars <= TRANSLATED_CHARS) break;
      TRANSLATED.delete(text);
      translatedChars -= text.length + held.reduce((n, b) => n + b.length, 0);
    }
    TRANSLATED.set(key, breps);
    return breps;
  }

  /** Read a STEP or IGES file (its text, or its bytes as they are) → its roots as BRep text; empty on error. */
  private readFile(format: "step" | "iges", fileContent: string | Uint8Array): string[] {
    try {
      return this.scratch(() => {
        if (format === "iges") {
          const raw = this.k.getRawKernel() as unknown as IgesKernel;
          const ids = raw.importIges(fileContent);
          try {
            return Array.from({ length: ids.size() }, (_, i) => this.k.toBREP(ids.get(i) as OcctHandle));
          } finally {
            ids.delete();
          }
        }
        // One read, by the XCAF reader, whose roots are the file's parts. The plain reader answers one shape (a compound
        // when the file has several roots, or when its one root is one), so telling them apart took a second, XCAF read
        // of the whole file: half of a large file's translate (EXO-142 of the exocortex helmet, 19 MB: 2.6 s + 2.4 s).
        // The one read's BRep text is the two reads' to the byte, on every STEP file of this repository and the
        // helmet's (eval/scripts/sources.test.ts). The module takes a `std::string` from bytes as they are.
        const doc = this.k.importXCAFFromSTEP(fileContent as string);
        try {
          return doc.getRoots().flatMap((label) => {
            const root = doc.getLabelInfo(label).shapeHandle;
            return root === null ? [] : [this.k.toBREP(root)];
          });
        } finally {
          doc.close();
        }
      });
    } catch (error) {
      console.error(`[OCC] ${format.toUpperCase()} import failed:`, error);
      return [];
    }
  }

  translateFile(format: "step" | "iges", fileContent: string): string[] {
    return this.translated(format, fileContent);
  }

  importSTEP(fileContent: string | Uint8Array): ShapeHandle[] {
    return this.translated("step", fileContent).flatMap((brep) => this.importBREP(brep));
  }

  importIGES(fileContent: string | Uint8Array): ShapeHandle[] {
    return this.translated("iges", fileContent).flatMap((brep) => this.importBREP(brep));
  }

  exportIGES(shapes: ShapeHandle[]): string | null {
    if (shapes.length === 0) {
      console.warn("[OCC] No shapes to export to IGES");
      return null;
    }
    const module = this.k.getRawModule() as unknown as { VectorUint32: new () => { push_back(id: number): void; delete(): void } };
    const ids = new module.VectorUint32();
    try {
      for (const shape of shapes) ids.push_back(this.h(shape));
      return (this.k.getRawKernel() as unknown as IgesKernel).exportIges(ids);
    } catch (error) {
      console.error("[OCC] IGES export failed:", error);
      return null;
    } finally {
      ids.delete();
    }
  }

  exportBREPBinary(shape: ShapeHandle): Uint8Array | null {
    try {
      return this.k.toBREPBinary(this.h(shape));
    } catch (error) {
      console.error("[OCC] binary BRep export failed:", error);
      return null;
    }
  }

  importBREPBinary(bytes: Uint8Array): ShapeHandle[] {
    try {
      return [this.k.fromBREPBinary(bytes)];
    } catch (error) {
      console.error("[OCC] binary BRep import failed:", error);
      return [];
    }
  }

  importBREP(fileContent: string): ShapeHandle[] {
    try {
      return [this.k.fromBREP(fileContent)];
    } catch (error) {
      console.error("[OCC] BRep import failed:", error);
      return [];
    }
  }

  exportBREP(shape: ShapeHandle): string | null {
    try {
      return this.brepAlone(this.h(shape));
    } catch (error) {
      console.error("[OCC] BRep export failed:", error);
      return null;
    }
  }

  exportSTEP(shapes: ShapeHandle[], asCompound: boolean = true): string | null {
    if (shapes.length === 0) {
      console.warn("[OCC] No shapes to export to STEP");
      return null;
    }
    try {
      return this.scratch(() => this.k.exportStep(shapes.length === 1 ? this.h(shapes[0]!) : this.k.makeCompound(this.hs(shapes))));
    } catch (error) {
      console.error("[OCC] STEP export failed:", error);
      return null;
    }
  }

  exportShapeToSTEP(shape: ShapeHandle): string | null {
    return this.exportSTEP([shape], false);
  }

  /**
   * STEP WITH PRODUCTS: each product written once, in its own frame, and each use of it an occurrence (AP242
   * `NEXT_ASSEMBLY_USAGE_OCCURRENCE`) with its name and placement (`@commandagi/3d-core/step-structure`).
   *
   * The XCAF document makes a compound an assembly, one component per child, and makes one label of a shape however
   * often it is placed (`XCAFDoc_ShapeTool` finds a shape by its TShape). So a product is one shape: a part its body
   * moved into its own frame (one copy), an assembly the compound of its occurrences, each the product's shape located
   * where it is used. The labels then are walked in the order the compounds were made and named.
   *
   * The plain writer names every product "Open CASCADE STEP translator", and changes a name on its way to the file (a
   * space becomes "_", a letter outside ASCII is lost). So each label carries a token, replaced in the written text by
   * the name as STEP writes a string. A part number replaces the id the writer gives its PRODUCT (the name again):
   * `PRODUCT('<part number>','<name>',…)`, as AP242 and AP214 hold a product's id. An occurrence's id replaces the
   * counter the writer gives its `NEXT_ASSEMBLY_USAGE_OCCURRENCE`.
   */
  exportStepProducts(root: StepProduct, shapeOf: (body: string) => ShapeHandle): string | null {
    const doc = this.k.createXCAFDocument();
    try {
      return this.scratch(() => {
        const written: string[] = [];
        const ids = new Map<number, string>();
        const token = (text: string, id?: string) => {
          const i = written.push(text) - 1;
          if (id) ids.set(i, id);
          return `CAGINAME${String(i).padStart(5, "0")}`;
        };
        const made = new Map<StepProduct, OcctHandle>();
        const shapeOfProduct = (p: StepProduct): OcctHandle => {
          let shape = made.get(p);
          if (shape === undefined) {
            if (p.kind === "part") {
              // A body that is a compound of one shape is that shape: the document would make the compound an assembly.
              const body = this.h(shapeOf(p.body));
              const children = this.k.getShapeType(body) === "compound" ? this.k.iterShapes(body) : [];
              const one = children.length === 1 ? children[0]! : body;
              shape = p.frame.every((v, i) => v === IDENTITY34[i]) ? one : this.k.transform(one, inverse34(p.frame));
            } else shape = this.k.makeCompound(p.children.map((o) => this.k.located(shapeOfProduct(o.product), o.location)));
            made.set(p, shape);
          }
          return shape;
        };
        const nameProduct = (label: number, p: StepProduct) => {
          doc.setName(label as never, token(p.name, p.partNumber));
          if (p.kind === "assembly") {
            doc.getChildren(label as never).forEach((component, i) => {
              const o = p.children[i]!;
              doc.setName(component, token(o.name, o.id));
              const referred = doc.getReferredLabel(component);
              if (referred !== null) nameProduct(referred, o.product);
            });
          } else if (doc.getLabelInfo(label as never).isAssembly) {
            // A part of several solids: the document made it an assembly of them, each named after the part.
            doc.getChildren(label as never).forEach((component, i) => {
              doc.setName(component, token(`${p.name} ${i + 1}`));
              const referred = doc.getReferredLabel(component);
              if (referred !== null) doc.setName(referred, token(`${p.name} ${i + 1}`));
            });
          }
        };
        const top = shapeOfProduct(root);
        nameProduct(doc.addShape(top, { assembly: root.kind === "assembly" }), root);
        const text = doc.exportSTEP().replace(/(PRODUCT|NEXT_ASSEMBLY_USAGE_OCCURRENCE)\('(?:CAGINAME(\d{5})|[^']*)','CAGINAME(\d{5})'/g, (whole, entity, own, named) => {
          const id = ids.get(Number(entity === "PRODUCT" ? own : named));
          return id === undefined ? whole : `${entity}('${stepString(id)}','CAGINAME${named}'`;
        });
        return text.replace(/CAGINAME(\d{5})/g, (_, i) => stepString(written[Number(i)]!));
      });
    } catch (error) {
      console.error("[OCC] STEP export with products failed:", error);
      return null;
    } finally {
      doc.close();
    }
  }

  // ============================================================================
  // 2D Projection (for Drawing Views)
  // ============================================================================

  /**
   * The view with hidden lines removed (HLRBRep): edges the shape hides from a camera on the `viewDir` side are
   * "hidden", its silhouettes "outline", the rest "visible". Where hidden-line removal fails, every edge is projected
   * and drawn visible.
   */
  projectTo2D(shape: ShapeHandle, viewDir: Vec3, upDir: Vec3, scale: number = 1.0): ProjectionResult {
    const vd = this.normalize(viewDir);
    const right = cross(this.normalize(upDir), vd);
    return this.scratch(() => {
      let hlr: ReturnType<OcctKernel["projectEdges"]>;
      try {
        hlr = this.k.projectEdges(this.h(shape), v3([0, 0, 0]), v3(vd), v3(right));
      } catch {
        return this.projectEdges(this.k.getSubShapes(this.h(shape), "edge"), viewDir, upDir, scale, "visible");
      }
      // The projected edges lie in the view plane: x along `right`, y along vd × right, z = 0.
      const groups: [OcctHandle, ProjectedEdge2D["type"]][] = [
        [hlr.visibleSharp, "visible"], [hlr.visibleSmooth, "visible"], [hlr.visibleOutline, "outline"],
        [hlr.hiddenSharp, "hidden"], [hlr.hiddenSmooth, "hidden"], [hlr.hiddenOutline, "hidden"],
      ];
      // A kind of line the view has none of comes back as no shape (0).
      const parts = groups.map(([compound, type]) =>
        this.projectEdges(compound ? this.k.getSubShapes(compound, "edge") : [], [0, 0, 1], [0, 1, 0], scale, type),
      );
      const edges = parts.flatMap((p) => p.edges);
      if (edges.length === 0) return { edges, boundingBox: { min: [0, 0], max: [0, 0] } };
      const box = parts.filter((p) => p.edges.length).map((p) => p.boundingBox);
      return {
        edges,
        boundingBox: {
          min: [Math.min(...box.map((b) => b.min[0])), Math.min(...box.map((b) => b.min[1]))],
          max: [Math.max(...box.map((b) => b.max[0])), Math.max(...box.map((b) => b.max[1]))],
        },
      };
    });
  }

  private projectEdges(
    edges: OcctHandle[],
    viewDir: Vec3,
    upDir: Vec3,
    scale: number,
    type: ProjectedEdge2D["type"],
  ): ProjectionResult {
    const vd = this.normalize(viewDir);
    const up = this.normalize(upDir);
    const right = cross(up, vd);
    const correctedUp = cross(vd, right);
    const out: ProjectedEdge2D[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const edge of edges) {
      const points: [number, number][] = [];
      try {
        const { first, last } = this.k.curveParameters(edge);
        const numSegments = Math.max(2, Math.min(50, Math.ceil((last - first) * 10)));
        for (let i = 0; i <= numSegments; i++) {
          const p = a3(this.k.curvePointAtParam(edge, first + (i / numSegments) * (last - first)));
          const x2d = dot(p, right) * scale;
          const y2d = dot(p, correctedUp) * scale;
          points.push([x2d, y2d]);
          minX = Math.min(minX, x2d);
          minY = Math.min(minY, y2d);
          maxX = Math.max(maxX, x2d);
          maxY = Math.max(maxY, y2d);
        }
      } catch (e) {
        console.warn("[OCC] Failed to project edge:", e);
      }
      if (points.length > 0) out.push({ type, points });
    }
    return {
      edges: out,
      boundingBox: {
        min: [minX === Infinity ? 0 : minX, minY === Infinity ? 0 : minY],
        max: [maxX === -Infinity ? 0 : maxX, maxY === -Infinity ? 0 : maxY],
      },
    };
  }

  private normalize(v: Vec3): Vec3 {
    const l = len(v);
    return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
  }

  projectSection(
    shape: ShapeHandle,
    planeOrigin: Vec3,
    planeNormal: Vec3,
    viewDir: Vec3,
    upDir: Vec3,
    scale: number = 1.0,
  ): ProjectionResult {
    try {
      const section = this.scratch(() => {
        const cut = this.k.sectionPlane(this.h(shape), v3(planeOrigin), v3(planeNormal));
        return this.projectEdges(this.k.getSubShapes(cut, "edge"), viewDir, upDir, scale, "section");
      });
      const visible = this.projectTo2D(shape, viewDir, upDir, scale);
      return {
        edges: [...section.edges, ...visible.edges],
        boundingBox: {
          min: [Math.min(section.boundingBox.min[0], visible.boundingBox.min[0]), Math.min(section.boundingBox.min[1], visible.boundingBox.min[1])],
          max: [Math.max(section.boundingBox.max[0], visible.boundingBox.max[0]), Math.max(section.boundingBox.max[1], visible.boundingBox.max[1])],
        },
      };
    } catch (err) {
      console.error("[OCC] Section projection failed:", err);
      return this.projectTo2D(shape, viewDir, upDir, scale);
    }
  }

  sectionEdges(shape: ShapeHandle, planeOrigin: Vec3, planeNormal: Vec3): EdgeHandle[] {
    const cut = this.k.sectionPlane(this.h(shape), v3(planeOrigin), v3(planeNormal));
    const edges = this.k.getSubShapes(cut, "edge") as unknown as EdgeHandle[];
    this.k.release(cut);
    return edges;
  }

  // ============================================================================
  // Surface Modeling Operations
  // ============================================================================

  pipeSurface(wire: ShapeHandle, spine: ShapeHandle): ShapeHandle {
    return this.k.pipe(this.h(wire), this.asWire(spine));
  }

  /**
   * The face continued past `edge` by `distance` along itself: a face of its own on the same surface (or, past a
   * B-spline's last knot, on the exact continuation of its last span; `./extend.ts`), sharing the edge. The edge is a
   * side of the face's parameter rectangle; `distance` is measured along the surface from the edge's middle.
   */
  extensionFace(face: FaceHandle, edge: EdgeHandle, distance: number): ShapeHandle {
    if (!(distance > 0)) throw new Error("extend: the distance is more than 0");
    const f = this.h(face);
    const b = this.k.uvBounds(f);
    const uvs = this.discretizeEdge(edge, 9).map((p) => this.k.uvFromPoint(f, v3(p)));
    const spanU = Math.max(1e-9, b.uMax - b.uMin), spanV = Math.max(1e-9, b.vMax - b.vMin);
    const on = (key: "u" | "v", at: number, span: number) => uvs.every((q) => Math.abs(q[key] - at) <= 1e-5 * Math.max(1, span) + 1e-7);
    const side: Side | undefined = on("u", b.uMax, spanU) ? "uMax" : on("u", b.uMin, spanU) ? "uMin" : on("v", b.vMax, spanV) ? "vMax" : on("v", b.vMin, spanV) ? "vMin" : undefined;
    if (!side) throw new Error("extend: the edge is not a side of the surface's parameter rectangle (a trimmed edge): it has no one direction to continue in");
    const alongU = side === "uMin" || side === "uMax";
    const others = uvs.map((q) => (alongU ? q.v : q.u));
    const other: [number, number] = [Math.min(...others), Math.max(...others)];
    const sign = side === "uMax" || side === "vMax" ? 1 : -1;
    const at = alongU ? (sign > 0 ? b.uMax : b.uMin) : sign > 0 ? b.vMax : b.vMin;
    const mid = (other[0] + other[1]) / 2;
    const P = (t: number): Vec3 => a3(alongU ? this.k.pointOnSurface(f, at + sign * t, mid) : this.k.pointOnSurface(f, mid, at + sign * t));
    // The parameter that goes `distance` along the surface from the edge's middle (the surface continued as OCCT
    // evaluates it past its bounds: its last span's polynomial).
    const lengthTo = (t: number) => {
      let total = 0, prev = P(0);
      for (let i = 1; i <= 64; i++) {
        const q = P((t * i) / 64);
        total += len(sub(q, prev));
        prev = q;
      }
      return total;
    };
    const h = 1e-4 * (alongU ? spanU : spanV);
    let delta = distance / Math.max(1e-12, len(sub(P(h), P(0))) / h);
    for (let i = 0; i < 6; i++) delta *= distance / Math.max(1e-12, lengthTo(delta));
    const strip = extensionStrip(this.faceSurface(face), side, b, delta, other);
    const [u0, u1, v0, v1] = strip.rect;
    const corner = (u: number, v: number) => {
      const [ou, ov] = strip.toOriginal(u, v);
      return a3(this.k.pointOnSurface(f, ou, ov));
    };
    const ring: [number, number][] = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    const edges = ring.map(([a0, a1], i) => {
      const [c0, c1] = ring[(i + 1) % 4]!;
      const span = Math.hypot(c0 - a0, c1 - a1);
      return { pcurve: { p: [a0, a1] as [number, number], d: [(c0 - a0) / span, (c1 - a1) / span] as [number, number] }, surface: 0, first: 0, last: span, from: i, to: (i + 1) % 4 };
    });
    const made = this.fromBrep(writeBrep({ surfaces: [strip.surface], vertices: ring.map(([u, v]) => corner(u, v)), edges, wires: [[0, 1, 2, 3]], face: { surface: 0, wires: [0] } }));
    for (const wire of this.k.getSubShapes(this.h(made), "wire")) this.k.getRawKernel().buildCurves3d(wire);
    return made;
  }

  fillWire(wire: ShapeHandle): ShapeHandle {
    return this.k.makeNonPlanarFace(this.h(wire));
  }

  sideOf(point: Vec3, surface: ShapeHandle): number {
    let best: { d: number; face: OcctHandle } | null = null;
    const vertex = this.k.makeVertex(point[0], point[1], point[2]);
    for (const face of this.k.getSubShapes(this.h(surface), "face")) {
      const d = this.k.distanceBetween(vertex, face);
      if (!best || d < best.d) best = { d, face };
    }
    if (!best) throw new Error("the surface has no face");
    const near = this.getClosestPoints(vertex as ShapeHandle, best.face as ShapeHandle).point2;
    const uv = this.projectPointToFaceUV(best.face as FaceHandle, near);
    const n = uv ? this.getFaceNormalAtUV(best.face as FaceHandle, uv.u, uv.v) : this.faceNormal(best.face as FaceHandle);
    // The face's own orientation turns its surface's normal.
    const turned = this.k.shapeOrientation(best.face) === "reversed" ? -1 : 1;
    return dot(sub(point, near), n) * turned;
  }

  openEdges(shape: ShapeHandle): EdgeHandle[] {
    // Each wire's own edges, as the wire holds them: a seam is there twice (once each way), an inner edge once in each
    // of its two faces. The hash is the edge's, whatever its orientation.
    const count = new Map<number, { n: number; edge: OcctHandle }>();
    for (const face of this.k.getSubShapes(this.h(shape), "face"))
      for (const wire of this.k.getSubShapes(face, "wire"))
        for (const edge of this.k.iterShapes(wire)) {
          const key = this.k.hashCode(edge, 2147483647);
          const had = count.get(key);
          count.set(key, { n: (had?.n ?? 0) + 1, edge: had?.edge ?? edge });
        }
    return [...count.values()].filter((c) => c.n === 1).map((c) => c.edge as EdgeHandle);
  }

  overFace(face: FaceHandle, point: Vec3): boolean {
    const { u, v } = this.k.uvFromPoint(this.h(face), v3(point));
    return this.k.classifyPointOnFace(this.h(face), u, v) !== "out";
  }

  distanceToPoint(shape: ShapeHandle, point: Vec3): number {
    return this.k.distanceBetween(this.k.makeVertex(point[0], point[1], point[2]), this.h(shape));
  }

  untrimFaces(shape: ShapeHandle): ShapeHandle {
    const faces = this.k.getSubShapes(this.h(shape), "face");
    const filled = faces.map((f) => {
      const holes = this.k.getSubShapes(f, "wire").length - 1;
      return holes > 0 ? this.k.removeHolesFromFace(f, Array.from({ length: holes }, (_, i) => i)) : f;
    });
    return filled.length === 1 ? filled[0]! : this.k.sew(filled, 1e-3);
  }

  sewShapes(shapes: ShapeHandle[], tolerance = 0.001): ShapeHandle | null {
    if (shapes.length === 0) return null;
    let sewn: OcctHandle;
    try {
      sewn = this.k.sew(this.hs(shapes), tolerance);
    } catch {
      return null;
    }
    // A CLOSED shell is a body; an open one is a surface. A bag of quads that failed to close still sews into a valid
    // SHELL with no volume, so the test is the volume itself: only a closed shell bounds any.
    // One face sews into itself, a face: a shell given whole (a revolved sphere is one face) is that shell.
    let shell: OcctHandle | null = this.k.getShapeType(sewn) === "shell" ? sewn : null;
    if (!shell && this.k.getShapeType(sewn) === "face" && shapes.length === 1) shell = this.k.getSubShapes(this.h(shapes[0]!), "shell")[0] ?? null;
    if (shell !== null) {
      try {
        const solid = this.k.makeSolid(shell);
        if (this.k.getVolume(solid) > 0) return solid;
        // A closed shell that faces inward (a revolved sphere's) is a valid solid turned inside out: turned back, it
        // bounds its volume. An open shell is no valid solid (BRepCheck: not closed), whatever its signed volume.
        if (this.k.isValid(solid)) return this.k.reverseShape(solid);
        if (shell !== sewn) return this.k.getSubShapes(this.h(shapes[0]!), "shell")[0]!;
      } catch {
        /* an open shell stays a shell */
      }
    }
    return sewn;
  }

  /**
   * A FACE ON ANY OF THE FIVE ELEMENTARY SURFACES, bounded by rings in that surface's own (u,v): each boundary edge a
   * straight line in parameter space (a pcurve), its 3D curve built from it. OCCT's parameterization of the five
   * agrees with `model/unwrap/surface.ts`'s exactly (plane `P + uX + vY`; cylinder `R(cos u X + sin u Y) + vN`; cone
   * `(R + v sin a)(cos u X + sin u Y) + v cos a N`; sphere `R cos v (cos u X + sin u Y) + R sin v N`; torus
   * `(Rmaj + Rmin cos v)(cos u X + sin u Y) + Rmin sin v N`), so a (u,v) computed in the model tier means the same
   * point here.
   */
  makeSurfacePatch(
    surface: UnwrapSurface,
    outer: ReadonlyArray<[number, number]>,
    holes: ReadonlyArray<ReadonlyArray<[number, number]>>,
    side: 1 | -1,
  ): ShapeHandle {
    if (outer.length < 3) throw new Error("a surface patch needs at least 3 boundary points");
    const N = unit(surface.axis, "surface patch axis");
    const X = perpendicular(surface.xAxis, N, "surface patch reference direction");
    const Y = cross(N, X);
    const P = surface.origin;
    let geometry: Surface;
    let at: (u: number, v: number) => Vec3;
    const ring = (r: number, u: number): Vec3 => add(scl(X, r * Math.cos(u)), scl(Y, r * Math.sin(u)));
    switch (surface.kind) {
      case "plane":
        geometry = { kind: "plane", p: P, n: N, x: X, y: Y };
        at = (u, v) => add(P, add(scl(X, u), scl(Y, v)));
        break;
      case "cylinder":
        if (!(surface.radius > 0)) throw new Error("a cylindrical patch's radius must be positive");
        geometry = { kind: "cylinder", p: P, n: N, x: X, y: Y, r: surface.radius };
        at = (u, v) => add(P, add(ring(surface.radius, u), scl(N, v)));
        break;
      case "cone": {
        const { radius, halfAngle } = surface;
        geometry = { kind: "cone", p: P, n: N, x: X, y: Y, r: radius, angle: halfAngle };
        at = (u, v) => add(P, add(ring(radius + v * Math.sin(halfAngle), u), scl(N, v * Math.cos(halfAngle))));
        break;
      }
      case "sphere":
        if (!(surface.radius > 0)) throw new Error("a spherical patch's radius must be positive");
        geometry = { kind: "sphere", p: P, n: N, x: X, y: Y, r: surface.radius };
        at = (u, v) => add(P, add(ring(surface.radius * Math.cos(v), u), scl(N, surface.radius * Math.sin(v))));
        break;
      case "torus": {
        const { majorRadius, minorRadius } = surface;
        geometry = { kind: "torus", p: P, n: N, x: X, y: Y, r1: majorRadius, r2: minorRadius };
        at = (u, v) => add(P, add(ring(majorRadius + minorRadius * Math.cos(v), u), scl(N, minorRadius * Math.sin(v))));
        break;
      }
      default:
        throw new Error(`a surface patch cannot be built on a ${(surface as { kind: string }).kind}`);
    }
    const vertices: Vec3[] = [];
    const edges: EdgeSpec[] = [];
    const wires: number[][] = [];
    const loopOf = (loop: ReadonlyArray<[number, number]>) => {
      // A repeated point (an explicitly closed polyline) adds no edge; the closing edge back to the first is implied.
      const pts = loop.filter((p, i) => {
        const q = loop[(i + 1) % loop.length]!;
        return Math.hypot(q[0] - p[0], q[1] - p[1]) >= 1e-12;
      });
      const first = vertices.length;
      for (const [u, v] of pts) vertices.push(at(u, v));
      const wire: number[] = [];
      pts.forEach((a, i) => {
        const b = pts[(i + 1) % pts.length]!;
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
        edges.push({
          pcurve: { p: [a[0], a[1]], d: [(b[0] - a[0]) / span, (b[1] - a[1]) / span] },
          surface: 0, first: 0, last: span, from: first + i, to: first + ((i + 1) % pts.length),
        });
        wire.push(edges.length - 1);
      });
      wires.push(wire);
    };
    loopOf(outer);
    for (const hole of holes) {
      if (hole.length < 3) throw new Error("a hole in a surface patch needs at least 3 points");
      loopOf(hole);
    }
    const face = this.fromBrep(writeBrep({ surfaces: [geometry], vertices, edges, wires, face: { surface: 0, wires: wires.map((_, i) => i) } }));
    // The edges carry only their pcurves until their 3D curves are built.
    for (const wire of this.k.getSubShapes(this.h(face), "wire")) this.k.getRawKernel().buildCurves3d(wire);
    // ORIENT FOR THE THICKENING: `thicken(f, t, 0)` grows the solid on the side the face's normal points AWAY from, so
    // a caller asking for material on the +normal side gets the REVERSED face.
    return side > 0 ? this.k.reverseShape(this.h(face)) : face;
  }

  /**
   * A TRUE helix: one analytic edge, a straight line in the (angle, along-surface) parameter space of a cylinder — or
   * of a cone when the helix tapers. A polyline spine mitres the section at every vertex and self-intersects for a
   * profile the spine passes through (a thread's groove, a spring's wire).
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
  ): ShapeHandle {
    if (!(pitch > 0)) throw new Error("helix pitch must be positive");
    if (!(height > 0)) throw new Error("helix height must be positive");
    if (!(radius > 0)) throw new Error("helix radius must be positive");
    const N = unit(axisDir, "helix axis");
    // The reference direction fixes WHERE angle 0 is, and callers depend on it: a swept profile sits at a known point
    // on the helix.
    const planar = sub(refDir, scl(N, dot(refDir, N)));
    if (len(planar) < 1e-9) throw new Error("helix reference direction is parallel to the axis");
    const X = unit(planar);
    const taper = taperAngleRad ?? 0;
    const cosTaper = Math.cos(taper);
    if (Math.abs(cosTaper) < 1e-9) throw new Error("helix taper angle must be under 90 degrees");
    if (taper === 0) {
      // The kernel's helix starts on its frame's own X direction; it is turned about the axis onto `refDir`.
      const wire = this.k.makeHelixWireHanded(v3(axisOrigin), v3(N), pitch, height, radius, !rightHanded);
      const [edge] = this.k.getSubShapes(wire, "edge");
      const { first } = this.k.curveParameters(edge!);
      const start = unit(sub(a3(this.k.curvePointAtParam(edge!, first)), axisOrigin), "helix start");
      const turn = Math.atan2(dot(cross(start, X), N), dot(start, X));
      return Math.abs(turn) < 1e-15 ? wire : this.k.rotate(wire, { point: v3(axisOrigin), direction: v3(N) }, turn);
    }
    // On a cone the surface parameter v is the distance along the SLANT, so a pitch per turn is pitch / cos(taper) of
    // v per turn. The pcurve is parameterized by length in (u, v): one turn is hypot(2π, vPerTurn) of it.
    const vPerTurn = pitch / cosTaper;
    const du = rightHanded ? 2 * Math.PI : -2 * Math.PI;
    const perTurn = Math.hypot(du, vPerTurn);
    const turns = height / pitch;
    const Y = cross(N, X);
    const at = (u: number, v: number) =>
      add(axisOrigin, add(add(scl(X, (radius + v * Math.sin(taper)) * Math.cos(u)), scl(Y, (radius + v * Math.sin(taper)) * Math.sin(u))), scl(N, v * cosTaper)));
    const brep = writeBrep({
      surfaces: [{ kind: "cone", p: axisOrigin, n: N, x: X, y: Y, r: radius, angle: taper }],
      vertices: [at(0, 0), at(du * turns, vPerTurn * turns)],
      edges: [{ pcurve: { p: [0, 0], d: [du / perTurn, vPerTurn / perTurn] }, surface: 0, first: 0, last: turns * perTurn, from: 0, to: 1 }],
      wires: [[0]],
    });
    const wire = this.fromBrep(brep);
    // The edge carries only a pcurve until this runs; a sweep needs the 3D curve.
    this.k.getRawKernel().buildCurves3d(this.h(wire));
    return wire;
  }

  // ============================================================================
  // Memory Management
  // ============================================================================

  freeShape(shape: ShapeHandle): void {
    try {
      this.k.release(this.h(shape));
    } catch {
      /* already released */
    }
  }

  twinShape(shape: ShapeHandle): ShapeHandle {
    return (this.k.getRawKernel() as unknown as TwinKernel).twin(this.h(shape)) as OcctHandle;
  }

  // ============================================================================
  // Measurement Operations
  // ============================================================================

  measureDistance(shape1: ShapeHandle, shape2: ShapeHandle): number {
    return this.k.distanceBetween(this.h(shape1), this.h(shape2));
  }

  measureAngle(face1: FaceHandle, face2: FaceHandle): number {
    return Math.acos(Math.max(-1, Math.min(1, dot(this.faceNormal(face1), this.faceNormal(face2)))));
  }

  measureRadius(shape: ShapeHandle): number {
    const type = this.k.getShapeType(this.h(shape));
    const ofEdge = (edge: OcctHandle): number | null => {
      const read = this.edgeCurve(edge);
      return read && read.curve.kind === "circle" ? read.curve.r : null;
    };
    const ofFace = (face: OcctHandle, torus: boolean): number | null => {
      const s = this.faceSurface(face);
      if (s.kind === "cylinder" || s.kind === "sphere" || s.kind === "cone") return s.r;
      if (torus && s.kind === "torus") return s.r2;
      return null;
    };
    if (type === "edge") {
      const r = ofEdge(this.h(shape));
      if (r === null) throw new Error("Edge is not circular - cannot measure radius");
      return r;
    }
    if (type === "face") {
      const r = ofFace(this.h(shape), true);
      if (r === null) throw new Error("Face is not a surface of revolution - cannot measure radius");
      return r;
    }
    // For solids/compounds, search faces for a cylindrical/spherical/conical surface, then edges for a circle.
    return this.scratch(() => {
      for (const face of this.k.getSubShapes(this.h(shape), "face")) {
        try {
          const r = ofFace(face, false);
          if (r !== null) return r;
        } catch {
          /* skip this face */
        }
      }
      for (const edge of this.k.getSubShapes(this.h(shape), "edge")) {
        try {
          const r = ofEdge(edge);
          if (r !== null) return r;
        } catch {
          /* skip this edge */
        }
      }
      throw new Error("Shape has no circular, cylindrical, spherical, or conical geometry");
    });
  }

  /**
   * Exact volume. BRepGProp::VolumeProperties integrates each face with a fixed-order Gauss rule chosen from its
   * surface's degree: exact for planes and the four elementary surfaces, and not for a rational or freeform face (a
   * rational-quadratic circle of radius 20 extruded 3 mm measured 3781.278 against π r² h = 3769.911, +0.302%; the
   * number a mass and a material cost are derived from). So a body with a face on any other surface is integrated
   * here instead, adaptively, from its exact geometry (`./volume.ts`); a face that cannot be leaves the kernel's value.
   */
  getVolume(shape: ShapeHandle): number {
    return this.exactVolume(shape, () => this.k.getVolume(this.h(shape)));
  }

  /** The volume `getVolume` says: the kernel's (`kernelVolume`) when every face is analytic or one cannot be integrated here. */
  private exactVolume(shape: ShapeHandle, kernelVolume: () => number): number {
    return this.scratch(() => {
      const faces = this.k.getSubShapes(this.h(shape), "face");
      if (faces.every((face) => ANALYTIC.has(this.k.surfaceType(face)))) return kernelVolume();
      let total = 0;
      for (const face of faces) {
        const part = faceVolume(this.brepAlone(face), this.k.uvBounds(face).uMin);
        if (part === null) return kernelVolume();
        total += part;
      }
      return total;
    });
  }

  /**
   * What `getVolume`, `getSurfaceArea`, `getCenterOfMass` and `getInertia` say, from one kernel call: the kernel's
   * volume, centre of mass and inertia come from one `VolumeProperties` (each of the three calls runs it again) and the
   * area and a shell's centre from one `SurfaceProperties` (scripts/workbench/occt-wasm/mass.cpp). Two integrations
   * instead of four, and the same numbers to the bit (conformance/src/mass.test.ts).
   */
  getMassProperties(shape: ShapeHandle): MassProperties {
    const h = this.h(shape);
    const raw = (this.k.getRawKernel() as unknown as MassKernel).massProperties(h);
    let p: number[];
    try {
      p = Array.from({ length: raw.size() }, (_, i) => raw.get(i));
    } finally {
      raw.delete();
    }
    const solid = this.k.subShapeCount(h, "solid") > 0;
    const centerOfMass: Vec3 = solid
      ? [p[1]!, p[2]!, p[3]!]
      : this.k.subShapeCount(h, "face") > 0
        ? [p[14]!, p[15]!, p[16]!]
        : a3(this.k.getLinearCenterOfMass(h));
    return {
      volume: this.exactVolume(shape, () => p[0]!),
      surfaceArea: p[13]!,
      centerOfMass,
      ...(solid ? { inertia: p.slice(4, 13) } : { inertia: null, noInertia: "only a solid has a matrix of inertia" }),
    };
  }

  getSurfaceArea(shape: ShapeHandle): number {
    return this.k.getSurfaceArea(this.h(shape));
  }

  /**
   * The exact box: `BRepBndLib::AddOptimal` on the surfaces, not on a triangulation and not padded by tolerance. The
   * loose box bounds a B-spline by its control net, which lies outside the surface (24% too wide on a lofted part).
   */
  getBoundingBox(shape: ShapeHandle): { min: Vec3; max: Vec3 } {
    const b = this.k.getBoundingBox(this.h(shape), { precise: true, useTriangulation: false });
    return { min: [b.xmin, b.ymin, b.zmin], max: [b.xmax, b.ymax, b.zmax] };
  }

  /**
   * The centre of mass by what the shape CONTAINS, not by its top-level type: a compound of solids (every multi-body
   * document) is a volume, a compound of faces an area, and only a shape of edges a length.
   */
  getCenterOfMass(shape: ShapeHandle): Vec3 {
    if (this.k.subShapeCount(this.h(shape), "solid") > 0) return a3(this.k.getCenterOfMass(this.h(shape)));
    if (this.k.subShapeCount(this.h(shape), "face") > 0) return a3(this.k.getSurfaceCenterOfMass(this.h(shape)));
    return a3(this.k.getLinearCenterOfMass(this.h(shape)));
  }

  /** The solid's matrix of inertia about its centre of mass at unit density (`BRepGProp::VolumeProperties`). */
  getInertia(shape: ShapeHandle): number[] {
    if (this.k.subShapeCount(this.h(shape), "solid") === 0) throw new Error("only a solid has a matrix of inertia");
    return [...this.k.getInertia(this.h(shape))];
  }

  /**
   * The two points that realise the distance between two shapes. The kernel gives the distance; the points are found
   * on the sub-shapes that realise it: a vertex and its projection onto the other shape's nearest face, edge or
   * vertex, else edges or faces by alternating projection.
   */
  getClosestPoints(shape1: ShapeHandle, shape2: ShapeHandle): { point1: Vec3; point2: Vec3 } {
    return this.scratch(() => {
      const a = this.h(shape1), b = this.h(shape2);
      const d = this.k.distanceBetween(a, b);
      const near = (x: number) => Math.abs(x - d) <= 1e-7 * Math.max(1, d);
      const parts = (s: OcctHandle) => ({
        vertices: this.k.getSubShapes(s, "vertex"),
        edges: this.k.getSubShapes(s, "edge"),
        faces: this.k.getSubShapes(s, "face"),
      });
      const A = parts(a), B = parts(b);
      // The point of `target` nearest `p`, found on whichever of its sub-shapes is at the distance from p.
      const nearestOn = (p: Vec3, target: ReturnType<typeof parts>, within: number): Vec3 | null => {
        const vertex = this.k.makeVertex(p[0], p[1], p[2]);
        const atDistance = (s: OcctHandle) => Math.abs(this.k.distanceBetween(vertex, s) - within) <= 1e-7 * Math.max(1, within);
        for (const v of target.vertices) if (atDistance(v)) return a3(this.k.vertexPosition(v));
        for (const e of target.edges)
          if (atDistance(e)) {
            const q = this.k.projectPointOnEdge(e, v3(p)).point;
            return a3(q);
          }
        for (const f of target.faces) if (atDistance(f)) return a3(this.k.projectPointOnFace(f, v3(p)));
        return null;
      };
      for (const v of A.vertices) {
        if (!near(this.k.distanceBetween(v, b))) continue;
        const p1 = a3(this.k.vertexPosition(v));
        const p2 = nearestOn(p1, B, d);
        if (p2) return { point1: p1, point2: p2 };
      }
      for (const v of B.vertices) {
        if (!near(this.k.distanceBetween(v, a))) continue;
        const p2 = a3(this.k.vertexPosition(v));
        const p1 = nearestOn(p2, A, d);
        if (p1) return { point1: p1, point2: p2 };
      }
      // No vertex realises it: an edge or a face of A does. Alternate projections from its middle until they settle.
      const candidates: { project: (p: Vec3) => Vec3; start: Vec3 }[] = [];
      for (const e of A.edges)
        if (near(this.k.distanceBetween(e, b)))
          candidates.push({ project: (p) => a3(this.k.projectPointOnEdge(e, v3(p)).point), start: this.edgeMidpoint(e) });
      for (const f of A.faces)
        if (near(this.k.distanceBetween(f, b)))
          candidates.push({ project: (p) => a3(this.k.projectPointOnFace(f, v3(p))), start: this.faceCenter(f) });
      for (const c of candidates) {
        let p1 = c.start;
        let p2: Vec3 | null = null;
        for (let i = 0; i < 64; i++) {
          const within = this.k.distanceBetween(this.k.makeVertex(p1[0], p1[1], p1[2]), b);
          p2 = nearestOn(p1, B, within);
          if (!p2) break;
          const next = c.project(p2);
          if (len(sub(next, p1)) <= 1e-10 * Math.max(1, d)) break;
          p1 = next;
        }
        if (p2 && Math.abs(len(sub(p2, p1)) - d) <= 1e-6 * Math.max(1, d)) return { point1: p1, point2: p2 };
      }
      throw new Error("Could not find closest points");
    });
  }

  distanceToBoundary(shape: ShapeHandle, point: Vec3): number {
    return this.scratch(() => {
      const vertex = this.k.makeVertex(point[0], point[1], point[2]);
      let min = Infinity;
      for (const face of this.k.getSubShapes(this.h(shape), "face")) {
        try {
          min = Math.min(min, this.k.distanceBetween(vertex, face));
        } catch {
          continue;
        }
        if (min < 1e-9) break;
      }
      return min;
    });
  }

  measureLength(shape: ShapeHandle): number {
    return this.k.getLength(this.h(shape));
  }
}
