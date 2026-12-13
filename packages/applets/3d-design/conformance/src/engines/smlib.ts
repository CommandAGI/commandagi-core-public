// SMLib behind the Geometry boundary, through smlibwasm's API (the smlibpy API for JavaScript). One adapter for
// every SMLib build: npm's @classcad/smlibwasm 0.3.0, and CommandAGI's fork (packages/kernels/smlib-fork), whose
// build.mjs writes a drop-in smlibwasm.{mjs,wasm}. A fork build runs as a copy of the npm package with its wasm/
// folder replaced, so the JavaScript layer is the same and only the kernel differs.
//
// Bodies, faces, edges and vertices are numbers in a table of this engine (`read`), so the 3D editor's rebuild,
// which speaks in OCCT's numeric handles, builds a document on SMLib unchanged (`model/geometry.ts`).
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { MeshData } from "../../../src/ui/kernel/occ/api";
import type { Edge2D, Loop2D, Region2D } from "../../../src/ui/model/sketch/loops";
import { knotVectorFor } from "../../../src/ui/model/sketch/nurbs";
import { ellipseParam } from "../../../src/ui/model/sketch/ellipse";
import { pathPolyline } from "../../../src/ui/model/path";
import { checkCurve, curveStart, polylineSegments, profileCells, sampleCurve, splineOf, tubeRefusal } from "../../../src/ui/model/space-curve";
import {
  type Answer,
  type Body,
  type BrepRead,
  type EntityInfo,
  type Frame,
  type Geometry,
  type History,
  type Measure,
  type Op,
  type OpName,
  type Profile,
  type Refusal,
  type Selector,
  type SpaceCurve,
  type Success,
  type Tessellation,
  type Tolerance,
  type Vec3,
  DEFAULT_TOLERANCE,
  isRefusal,
  opInputs,
  pickEntities,
  refusalOf,
  refuse,
  select,
  supportKey,
} from "../../../src/ui/model/geometry";

const require = createRequire(import.meta.url);
type Lib = any;
type Obj = any;

const SUPPORTS: (OpName | "fillet:G2" | "fillet:G3" | "sweep:space")[] = [
  "box", "cylinder", "cone", "sphere", "extrude", "revolve", "sweep", "sweep:space", "loft", "compound",
  "fuse", "cut", "intersect",
  "fillet", "fillet:G2", "fillet:G3", "chamfer", "shell", "draft", "offset", "removeFaces",
  "flange", "unfold",
  "translate", "rotate", "mirror", "scale",
];

const v3 = (v: any): Vec3 => [v.x, v.y, v.z];
const DEG = 180 / Math.PI;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => scl(a, 1 / Math.hypot(...a));
const onPlane = (f: Frame, p: readonly [number, number] | number[]): Vec3 => add(f.origin, add(scl(f.u, p[0]!), scl(f.v, p[1]!)));
const inPlane = (f: Frame, d: readonly [number, number] | number[]): Vec3 => add(scl(f.u, d[0]!), scl(f.v, d[1]!));

/**
 * A planar path offset so that it starts at `c`, keeping its tangents: every edge moved sideways (in the plane) by
 * c's distance from the start along the start's left normal, the whole chain lifted by c's height over the plane.
 * The edges come back in walking order, each one walked from its start to its end.
 */
export function offsetChain(path: { frame: Frame; loop: Loop2D }, c: Vec3): { frame: Frame; loop: Loop2D } {
  const f = path.frame;
  type P = [number, number];
  const ends = (e: Edge2D): [P, P] =>
    e.type === "line" ? [e.a, e.b] : e.type === "arc" ? [e.start, e.end] : e.type === "spline" ? [e.pts[0]!, e.pts[e.pts.length - 1]!] : [[0, 0], [0, 0]];
  const near = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-7 * Math.max(1, Math.hypot(...a));
  // Walking order: each edge with whether it is walked backwards.
  const walk: { e: Edge2D; back: boolean }[] = [];
  const rest = [...path.loop];
  const first = rest.shift()!;
  const second = rest[0];
  const firstBack = !!second && !ends(second).some((p) => near(p, ends(first)[1])) && ends(second).some((p) => near(p, ends(first)[0]));
  walk.push({ e: first, back: firstBack });
  let at = ends(first)[firstBack ? 0 : 1];
  while (rest.length) {
    const i = rest.findIndex((e) => ends(e).some((p) => near(p, at)));
    if (i < 0) throw refuse("not_supported", "a sweep path whose edges do not join end to end");
    const e = rest.splice(i, 1)[0]!;
    const back = !near(ends(e)[0], at);
    walk.push({ e, back });
    at = ends(e)[back ? 0 : 1];
  }
  const [s0, s1] = ends(first);
  const start = firstBack ? s1 : s0;
  // The tangent at the start, walked forward.
  const e0 = first;
  let t: P;
  if (e0.type === "line") t = firstBack ? [e0.a[0] - e0.b[0], e0.a[1] - e0.b[1]] : [e0.b[0] - e0.a[0], e0.b[1] - e0.a[1]];
  else if (e0.type === "arc") {
    const r: P = [start[0] - e0.center[0], start[1] - e0.center[1]];
    t = firstBack ? [r[1], -r[0]] : [-r[1], r[0]]; // counter-clockwise forward, clockwise walked back
  } else throw refuse("not_supported", `a sweep path starting with a ${e0.type}`);
  const tl = Math.hypot(...t);
  const left: P = [-t[1] / tl, t[0] / tl];
  const rel = sub(c, f.origin);
  const c2: P = [dot(rel, f.u), dot(rel, f.v)];
  const side = (c2[0] - start[0]) * left[0] + (c2[1] - start[1]) * left[1];
  const lift = dot(rel, f.n);
  const out: Loop2D = walk.map(({ e, back }) => {
    if (e.type === "line") {
      const d: P = [e.b[0] - e.a[0], e.b[1] - e.a[1]];
      const l = Math.hypot(...d) * (back ? -1 : 1);
      const n: P = [-d[1] / l, d[0] / l];
      return { type: "line", a: [e.a[0] + side * n[0], e.a[1] + side * n[1]], b: [e.b[0] + side * n[0], e.b[1] + side * n[1]] };
    }
    if (e.type === "arc") {
      // Walked counter-clockwise the centre is on the left, so a left offset shrinks the radius.
      const r = Math.hypot(e.start[0] - e.center[0], e.start[1] - e.center[1]);
      const k = (r + (back ? side : -side)) / r;
      const moved = (p: P): P => [e.center[0] + (p[0] - e.center[0]) * k, e.center[1] + (p[1] - e.center[1]) * k];
      return { type: "arc", center: e.center, start: moved(e.start), end: moved(e.end) };
    }
    if (Math.abs(side) > 1e-12) throw refuse("not_supported", `a sweep path with a ${e.type}, offset from the profile`);
    return e;
  });
  // The lift moves the whole chain along the plane's normal: the frame's origin moves.
  return { frame: { ...f, origin: add(f.origin, scl(f.n, lift)) }, loop: out };
}

/** The package folder to import: npm's, or a copy of it carrying another build's wasm/. */
function packageDir(wasmDir?: string): { dir: string; build: string } {
  const npm = dirname(require.resolve("@classcad/smlibwasm/package.json"));
  const version = JSON.parse(readFileSync(join(npm, "package.json"), "utf8")).version as string;
  if (!wasmDir) {
    const sha = createHash("sha256").update(readFileSync(join(npm, "wasm/smlibwasm.wasm"))).digest("hex");
    return { dir: npm, build: `smlibwasm ${version} (npm; wasm ${sha.slice(0, 12)})` };
  }
  const wasm = readFileSync(join(wasmDir, "smlibwasm.wasm"));
  const sha = createHash("sha256").update(wasm).digest("hex");
  const dir = join(tmpdir(), `smlibwasm-${sha.slice(0, 16)}`);
  if (!existsSync(join(dir, "dist/index.js"))) {
    mkdirSync(dir, { recursive: true });
    cpSync(npm, dir, { recursive: true });
    cpSync(join(wasmDir, "smlibwasm.wasm"), join(dir, "wasm/smlibwasm.wasm"));
    cpSync(join(wasmDir, "smlibwasm.mjs"), join(dir, "wasm/smlibwasm.mjs"));
  }
  return { dir, build: `smlibwasm ${version} API on wasm ${sha.slice(0, 12)} (${wasmDir})` };
}

export async function smlibEngine(name = "smlib", wasmDir?: string): Promise<SmlibGeometry> {
  const { dir, build } = packageDir(wasmDir);
  // The module neither exports its heap nor its memory: the memory is caught as the module is instantiated.
  const memories: WebAssembly.Memory[] = [];
  const instantiate = WebAssembly.instantiate;
  const watched = async (...a: unknown[]) => {
    const r: any = await (instantiate as any).apply(WebAssembly, a);
    const imports = a[1] as Record<string, Record<string, unknown>> | undefined;
    for (const v of [...Object.values((r.instance ?? r).exports ?? {}), ...Object.values(imports?.env ?? {})])
      if (v instanceof WebAssembly.Memory) memories.push(v);
    return r;
  };
  (WebAssembly as any).instantiate = watched;
  let index, shapes, kernel;
  try {
    index = await import(pathToFileURL(join(dir, "dist/index.js")).href);
    shapes = await import(pathToFileURL(join(dir, "dist/shapes.js")).href);
    kernel = await import(pathToFileURL(join(dir, "dist/kernel.js")).href);
  } finally {
    (WebAssembly as any).instantiate = instantiate;
  }
  const lib: Lib = {
    ...index,
    // An exact NURBS edge from poles, knots and weights: smlibwasm's own constructor of its Bezier (not exported).
    _nurbsEdge: (poles: number[][], knots: number[], degree: number, weights: number[] | null) =>
      shapes.Edge._fromCurve(shapes._canonicalCurve(poles, knots, degree, weights)),
    // The public wrapper always moves the profile's centre. The kernel can leave it where it was drawn.
    _sweepAtProfile: name.startsWith("smlib-fork") ? (face: Obj, edge: Obj) => {
      const curves = face.wires().flatMap((wire: Obj) => wire._copyCurves());
      const path = edge._copyCurve();
      try {
        return shapes.Part._wrap(kernel.kernelCall("sweep", () => kernel.ext.curve_sweep(curves, path, true, false, false, false, null, null)));
      } finally {
        kernel.ext.delete_curve(path);
        for (const curve of curves) kernel.ext.delete_curve(curve);
      }
    } : undefined,
  };
  lib.setWarningHandler(() => {});
  return new SmlibGeometry(lib, name, build, () => memories[0]?.buffer.byteLength ?? Number.NaN);
}

/** A part's volume integrated to 1e-10 relative (smlibwasm's default is 1e-7, coarser than the suite compares). */
const volumeOf = (p: Obj): number => (typeof p._measured === "function" ? Number(p._measured(1e-10).volume) : p.volume);

const FACE_TYPES = new Set(["plane", "cylinder", "cone", "sphere", "torus"]);

/** SMLib's reads in OCCT's terms, over a table of numbered parts, faces, edges and vertices. */
class SmlibRead implements BrepRead {
  private readonly table = new Map<number, Obj>();
  private next = 1;

  constructor(private readonly s: Lib) {}

  put(o: Obj): number {
    const h = this.next++;
    this.table.set(h, o);
    return h;
  }

  get(h: number): Obj {
    const o = this.table.get(h);
    if (o === undefined) throw new Error(`no SMLib entity ${h}`);
    return o;
  }

  private list(h: number, of: (o: Obj) => Iterable<Obj>): number[] {
    return [...of(this.get(h))].map((x) => this.put(x));
  }

  getSolids(h: number): number[] {
    const o = this.get(h);
    if (typeof o.solids !== "function") return [];
    try {
      return [...o.solids()].map((x: Obj) => this.put(x));
    } catch {
      return [];
    }
  }
  getFaces(h: number): number[] {
    return this.list(h, (o) => o.faces());
  }
  getEdges(h: number): number[] {
    return this.list(h, (o) => o.edges());
  }
  getVertices(h: number): number[] {
    return this.list(h, (o) => o.vertices());
  }
  getBounds(h: number): { min: Vec3; max: Vec3 } {
    const bb = this.get(h).bbox();
    return { min: v3(bb.min), max: v3(bb.max) };
  }
  getBoundingBox(h: number): { min: Vec3; max: Vec3 } {
    return this.getBounds(h);
  }
  getVolume(h: number): number {
    return volumeOf(this.get(h));
  }
  getSurfaceArea(h: number): number {
    return this.get(h).area;
  }
  faceCenter(f: number): Vec3 {
    return v3(this.get(f).center());
  }
  faceNormal(f: number): Vec3 {
    return v3(this.get(f).normalAt());
  }
  faceArea(f: number): number {
    return this.get(f).area;
  }
  pointOnFace(f: number): Vec3 {
    return v3(this.get(f).interiorPoint());
  }
  getFaceType(f: number): any {
    const t = String(this.get(f).geomType).toLowerCase();
    return FACE_TYPES.has(t) ? t : t.includes("spline") || t.includes("nurbs") ? "spline" : "other";
  }
  getFaceGeometryData(f: number): any {
    const face = this.get(f);
    const type = this.getFaceType(f);
    if (type === "plane") {
      const p = face.plane;
      return { type, origin: v3(p.origin), normal: v3(p.zDir), uDirection: v3(p.xDir), vDirection: v3(p.yDir) };
    }
    if (type === "cylinder") return { type, axisPoint: v3(face.axis.origin), axisDirection: v3(face.axis.direction), radius: face.radius };
    if (type === "sphere") return { type, center: v3(face.axis?.origin ?? face.center()), radius: face.radius };
    return { type: "other" };
  }
  edgeMidpoint(e: number): Vec3 {
    return v3(this.get(e).pointAt(0.5));
  }
  edgeLength(e: number): number {
    return this.get(e).length;
  }
  getEdgeType(e: number): any {
    const edge = this.get(e);
    const t = String(edge.geomType).toLowerCase();
    if (t === "circle") return edge.isClosed ? "circle" : "arc";
    if (t === "line" || t === "ellipse") return t;
    return t.includes("spline") || t.includes("nurbs") ? "spline" : "other";
  }
  getEdgeGeometryData(e: number): any {
    const edge = this.get(e);
    const type = this.getEdgeType(e);
    if (type === "line") return { type, start: v3(edge.start), end: v3(edge.end), direction: v3(edge.direction) };
    if (type === "circle") return { type, center: v3(edge.arcCenter), normal: v3(edge.normal), radius: edge.radius };
    if (type === "arc") {
      const [a, b] = [v3(edge.start), v3(edge.end)];
      const c = v3(edge.arcCenter);
      const angle = edge.length / edge.radius;
      return { type, center: c, normal: v3(edge.normal), radius: edge.radius, start: a, end: b, angle };
    }
    return { type: "other" };
  }
  discretizeEdge(e: number, segments: number): Vec3[] {
    const edge = this.get(e);
    return Array.from({ length: segments + 1 }, (_, i) => v3(edge.pointAt(i / segments)));
  }
  vertexPosition(v: number): Vec3 {
    return v3(this.get(v).point);
  }
  distanceToBoundary(h: number, p: Vec3): number {
    const o = this.get(h);
    if (typeof o.closestPoint === "function") return Math.hypot(...sub(v3(o.closestPoint(p)), p));
    return o.distanceTo(p);
  }
  mesh(h: number, deflection: number, angularDeflection = 0.5): MeshData {
    const m = this.get(h).mesh(deflection, angularDeflection * DEG);
    const positions = Float32Array.from(m.vertices);
    const indices = Uint32Array.from(m.triangles);
    const normals = new Float32Array(positions.length);
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
      const p = (i: number): Vec3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
      const n = cross(sub(p(b), p(a)), sub(p(c), p(a)));
      for (const i of [a, b, c]) for (let k = 0; k < 3; k++) normals[3 * i + k] += n[k]!;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const l = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!) || 1;
      for (let k = 0; k < 3; k++) normals[i + k] /= l;
    }
    return { positions, normals, indices };
  }
  checkShape(h: number): boolean {
    try {
      return this.get(h).isValid() === true;
    } catch {
      return false;
    }
  }
  freeShape(h: number): void {
    const o = this.table.get(h);
    this.table.delete(h);
    try {
      o?.dispose?.();
    } catch {
      // already freed
    }
  }
}

export class SmlibGeometry implements Geometry {
  readonly supports = new Set<ReturnType<typeof supportKey>>(SUPPORTS);
  readonly read: SmlibRead;

  constructor(
    private readonly s: Lib,
    readonly engine: string,
    readonly build: string,
    /** The kernel's WebAssembly memory in bytes (it grows and never shrinks). */
    readonly memoryBytes: () => number = () => Number.NaN,
  ) {
    this.read = new SmlibRead(s);
  }

  private body(p: Obj): Body {
    return { engine: this.engine, handle: this.read.put(p) };
  }

  private p(b: Body): Obj {
    if (b.engine !== this.engine) throw new Error(`a body of ${b.engine} given to ${this.engine}`);
    return this.read.get(b.handle as number);
  }

  private edgeInfo(e: any): EntityInfo {
    const bb = e.bbox();
    const kind = String(e.geomType).toLowerCase();
    const point = v3(e.pointAt(0.5));
    return {
      point,
      bounds: { min: v3(bb.min), max: v3(bb.max) },
      kind,
      direction: kind === "line" ? v3(e.direction) : undefined,
      samples: [v3(e.pointAt(0)), point, v3(e.pointAt(1))],
    };
  }

  private faceInfo(f: any): EntityInfo {
    const bb = f.bbox();
    const kind = String(f.geomType).toLowerCase();
    const point = v3(f.center());
    return {
      point,
      samples: [point],
      bounds: { min: v3(bb.min), max: v3(bb.max) },
      kind,
      direction: kind === "plane" ? v3(f.normalAt()) : undefined,
    };
  }

  private pick(sel: Selector, items: () => any[], info: (x: any) => EntityInfo, tol: Tolerance): any[] {
    const given = pickEntities(sel);
    if (given) return given.map((h) => this.read.get(h));
    const all = items();
    const r = select(sel, all.map(info), tol);
    if (isRefusal(r)) throw r;
    return r.map((i) => all[i]);
  }

  private oneEdge(sel: Selector, part: Obj, tol: Tolerance, what: string): Obj {
    const picked = this.pick(sel, () => [...part.edges()], (e) => this.edgeInfo(e), tol);
    if (picked.length !== 1) throw refuse("ambiguous_reference", `${what} takes one edge, and ${picked.length} are named`, [sel]);
    return picked[0];
  }

  /** A part placed with its local z along `axis` and its local origin at `at`. */
  private place(part: Obj, at: Vec3, axis: Vec3): Obj {
    const s = this.s;
    const z = axis[0] === 0 && axis[1] === 0 && axis[2] > 0;
    if (z) return at.some((c) => c !== 0) ? s.Pos(...at).mul(part) : part;
    return part.moved(new s.Location(new s.Plane(at, null, axis)));
  }

  /** One sketch edge on its plane as an SMLib edge; what SMLib cannot hold exactly is refused. */
  private edge(f: Frame, e: Edge2D): Obj {
    const s = this.s;
    switch (e.type) {
      case "line":
        return s.Line(onPlane(f, e.a), onPlane(f, e.b));
      case "arc": {
        // Counter-clockwise about the plane's normal from start to end, as every engine reads an arc.
        const a0 = Math.atan2(e.start[1] - e.center[1], e.start[0] - e.center[0]);
        const a1 = Math.atan2(e.end[1] - e.center[1], e.end[0] - e.center[0]);
        let sweep = a1 - a0;
        while (sweep <= 1e-12) sweep += 2 * Math.PI;
        const r = Math.hypot(e.start[0] - e.center[0], e.start[1] - e.center[1]);
        const mid = a0 + sweep / 2;
        return s.ThreePointArc(onPlane(f, e.start), onPlane(f, [e.center[0] + r * Math.cos(mid), e.center[1] + r * Math.sin(mid)]), onPlane(f, e.end));
      }
      // smlibwasm takes a circle's and an ellipse's centre in the plane's own coordinates: the plane is put there.
      case "circle":
        return s.CenterArc([0, 0, 0], e.radius, 0, 360, new s.Plane(onPlane(f, e.center), f.u, f.n));
      case "ellipse":
        return s.EllipticalArc([0, 0, 0], e.frame.a, e.frame.b, 0, 360, new s.Plane(onPlane(f, e.frame.center), inPlane(f, e.frame.majorDir), f.n));
      case "ellipseArc": {
        // The ellipse's own parameters, as OCCT is given them (`ops/build.ts`), in degrees.
        const t0 = ellipseParam(e.frame, e.start);
        let t1 = ellipseParam(e.frame, e.end);
        if (t1 <= t0) t1 += 2 * Math.PI;
        return s.EllipticalArc([0, 0, 0], e.frame.a, e.frame.b, t0 * DEG, t1 * DEG, new s.Plane(onPlane(f, e.frame.center), inPlane(f, e.frame.majorDir), f.n));
      }
      case "spline": {
        if (!e.nurbs) return s.Spline(e.pts.map((p) => onPlane(f, p)));
        // An authored NURBS goes through as itself, as it does to OCCT (`ops/build.ts`).
        const { poles, spec } = e.nurbs;
        if (spec.periodic) throw refuse("not_supported", `${this.engine}: a periodic NURBS sketch edge`);
        const kv = knotVectorFor(spec, poles.length);
        const knots = kv.knots.flatMap((k, i) => new Array<number>(kv.mults[i]!).fill(k));
        return s._nurbsEdge(poles.map((p) => onPlane(f, p)), knots, spec.degree, spec.weights ?? null);
      }
      default:
        throw refuse("not_supported", `${this.engine}: a sketch edge of type ${(e as Edge2D).type}`);
    }
  }

  private wire(f: Frame, loop: Loop2D): Obj {
    return new this.s.Wire(loop.map((e) => this.edge(f, e)));
  }

  private regionFace(f: Frame, r: Region2D): Obj {
    return this.s.makeFace(this.wire(f, r.outer), ...r.holes.map((h) => this.wire(f, h)));
  }

  private faces(profile: Profile): Obj[] {
    return profile.regions.map((r) => this.regionFace(profile.frame, r));
  }

  /** A curve in space as one SMLib wire: the same exact curve OCCT is given (`space-curve.ts`). */
  private spaceWire(c: SpaceCurve): Obj {
    const s = this.s;
    checkCurve(c);
    if (c.kind === "spline") {
      const spec = splineOf(c);
      const knots = spec.knots.flatMap((k, i) => new Array<number>(spec.multiplicities[i]!).fill(k));
      return new s.Wire([s._nurbsEdge(spec.poles, knots, spec.degree, null)]);
    }
    if (c.kind === "polyline")
      return new s.Wire(
        polylineSegments(c.points, c.bendRadius, !!c.closed).map((g) => {
          if (g.type === "line") return s.Line(g.a, g.b);
          // The arc's middle: its start turned half its angle about its normal (Rodrigues; the normal is across it).
          const r = sub(g.start, g.center), h = g.angle / 2;
          const mid = add(g.center, add(scl(r, Math.cos(h)), scl(cross(g.normal, r), Math.sin(h))));
          return s.ThreePointArc(g.start, mid, g.end);
        }),
      );
    // smlibwasm's helix starts where it likes: turned about its axis until it starts where ours does.
    const axis = unit(c.axis);
    const helix = s.Helix(c.pitch, c.turns * c.pitch, c.radius, { center: c.origin, direction: axis, leftHanded: c.rightHanded === false });
    const want = curveStart(c).point;
    const radial = (p: Vec3) => {
      const d = sub(p, c.origin);
      return unit(sub(d, scl(axis, dot(d, axis))));
    };
    const from = radial(v3(helix.start)), to = radial(want);
    const angle = Math.atan2(dot(cross(from, to), axis), dot(from, to)) * DEG;
    return new s.Wire([Math.abs(angle) > 1e-9 ? helix.rotate(new s.Axis(c.origin, axis), angle) : helix]);
  }

  /**
   * A sweep along a curve in space: held to the same tube rule as OCCT's, then smlibwasm's sweep without turning the
   * profile to the path (`orient: false`). The fork preserves an open single-edge sweep's profile position.
   * Other builds and multi-edge paths use the wrapper, which recentres the profile. Other frames and twist are
   * refused; a wrapper sweep also refuses an offset profile.
   */
  private sweepInSpace(op: Extract<Op, { op: "sweep" }>, curve: SpaceCurve): Obj {
    if ((op.frame !== undefined && op.frame !== "minimal") || op.twist)
      throw refuse("not_supported", `${this.engine}: a sweep along a curve in space in the minimal frame only, with no twist`);
    const start = curveStart(curve).point;
    const outline = op.profile.regions.flatMap((r) => [r.outer, ...r.holes]).flatMap((loop) => pathPolyline(loop).map((p) => onPlane(op.profile.frame, p)));
    const reach = Math.max(0, ...outline.map((p) => Math.hypot(...sub(p, start))));
    const sampled = sampleCurve(curve, reach / 4);
    const crossing = tubeRefusal(sampled, outline, "minimal", 0, profileCells(op.profile));
    if (crossing) throw crossing;
    const path = this.spaceWire(curve);
    const edges = [...path.edges()];
    return this.fuseAll(
      this.faces(op.profile).map((f) => {
        if (this.s._sweepAtProfile && edges.length === 1 && !edges[0].isClosed) return this.s._sweepAtProfile(f, edges[0]);
        const centre = v3(f.bbox().center);
        if (Math.hypot(...sub(centre, start)) > 1e-6 * Math.max(1, reach))
          throw refuse("not_supported", `${this.engine}: its sweep moves the profile's centre onto the path's start; this profile is centred ${Math.hypot(...sub(centre, start)).toPrecision(3)} from it`);
        return this.s.sweep(f, path, { orient: false, ...(sampled.pieces.length > 1 ? { sharpCorners: true } : {}) });
      }),
    );
  }

  private fuseAll(parts: Obj[]): Obj {
    if (parts.length === 0) throw refuse("empty_reference", "the profile has no closed region");
    return parts.length === 1 ? parts[0] : parts[0].fuse(...parts.slice(1));
  }

  /**
   * The sheet's rim at `edge`: the edge's ends, the sheet face's normal N (the larger face at the edge), the outward
   * direction W (in the sheet's plane, away from its centre) and the thickness t (the part's extent along N).
   */
  private rim(part: Obj, edge: Obj, thickness?: number) {
    const P0 = v3(edge.start);
    const P1 = v3(edge.end);
    const faces = [...edge.faces()].filter((x: Obj) => [...part.faces()].some((y: Obj) => y.equals(x)));
    const sheet = (faces.length ? faces : [...edge.faces()]).reduce((a: Obj, b: Obj) => (b.area > a.area ? b : a));
    const N = unit(v3(sheet.normalAt(edge.center())));
    let t = thickness ?? 0;
    if (!t) {
      const bb = part.bbox();
      const [lo, hi] = [v3(bb.min), v3(bb.max)];
      const ds = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => dot([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]], N));
      t = Math.max(...ds) - Math.min(...ds);
    }
    const D = unit(sub(P1, P0));
    let W = unit(cross(N, D));
    if (dot(W, sub(scl(add(P0, P1), 0.5), v3(part.center()))) < 0) W = scl(W, -1);
    return { P0, P1, N, W, t };
  }

  private exec(op: Op, inputs: Readonly<Record<string, Body>>, tol: Tolerance): Obj {
    const s = this.s;
    const get = (id: string) => this.p(inputs[id]!);
    const MIN = [s.Align.CENTER, s.Align.CENTER, s.Align.MIN];
    const Z: Vec3 = [0, 0, 1];
    switch (op.op) {
      case "box":
        return this.place(s.Box(op.size[0], op.size[1], op.size[2], { align: [s.Align.CENTER, s.Align.CENTER, s.Align.CENTER] }), op.center ?? [0, 0, 0], Z);
      case "cylinder":
        return this.place(s.Cylinder(op.radius, op.height, { align: MIN }), op.at ?? [0, 0, 0], op.axis ?? Z);
      case "cone":
        return this.place(s.Cone(op.radius1, op.radius2, op.height, { align: MIN }), op.at ?? [0, 0, 0], op.axis ?? Z);
      case "sphere":
        return this.place(s.Sphere(op.radius), op.at ?? [0, 0, 0], Z);
      case "extrude": {
        const parts: Obj[] = [];
        for (let face of this.faces(op.profile)) {
          if (op.offset !== undefined) face = face.translate(scl(op.direction, op.offset));
          parts.push(s.extrude(face, op.distance, { direction: op.direction }));
          if (op.back !== undefined && op.back > 0) parts.push(s.extrude(face, op.back, { direction: scl(op.direction, -1) }));
        }
        return this.fuseAll(parts);
      }
      case "revolve":
        return this.fuseAll(this.faces(op.profile).map((f) => s.revolve(f, new s.Axis(op.axisOrigin, op.axisDir), op.angle * DEG)));
      case "sweep": {
        const chain = op.path;
        if (!("frame" in chain)) return this.sweepInSpace(op, chain.curve);
        if ((op.frame !== undefined && op.frame !== "minimal") || op.twist)
          throw refuse("not_supported", `${this.engine}: a sweep along a sketch's chain turns the profile in the minimal frame only`);
        // smlibwasm's sweep moves the centre of the profile's bounding box onto the path's start. Swept along the
        // path offset to start at that centre instead, the profile stays where it is drawn, as our sweep means.
        return this.fuseAll(
          this.faces(op.profile).map((f) => {
            const path = offsetChain(chain, v3(f.bbox().center));
            return s.sweep(f, this.wire(path.frame, path.loop), { orient: false });
          }),
        );
      }
      case "loft":
        return s.loft(op.sections.map((x) => this.regionFace(x.frame, x.region)), { ruled: !!op.ruled });
      case "compound":
        // smlibwasm holds no compound of solids; as a cut's tool set their union removes the same material.
        return this.fuseAll(op.bodies.map(get));
      case "fuse":
        return get(op.bodies[0]!).fuse(...op.bodies.slice(1).map(get));
      case "cut":
        return get(op.body).cut(...op.tools.map(get));
      case "intersect":
        return get(op.bodies[0]!).intersect(...op.bodies.slice(1).map(get));
      case "fillet": {
        const p = get(op.body);
        const edges = this.pick(op.edges, () => [...p.edges()], (e) => this.edgeInfo(e), tol);
        // "G1" is the circular round (OCCT's fillet); smlibwasm's own "G1" is a tangent blend of another section.
        const continuity = op.continuity && op.continuity !== "G1" ? op.continuity : null;
        const radius = op.radius2 !== undefined ? { start: op.radius, end: op.radius2 } : op.radius;
        return p.fillet(edges, radius, { continuity });
      }
      case "chamfer": {
        if (op.distance2 !== undefined) throw refuse("not_supported", `${this.engine} has no two-distance chamfer`);
        const p = get(op.body);
        return p.chamfer(this.pick(op.edges, () => [...p.edges()], (e) => this.edgeInfo(e), tol), op.distance);
      }
      case "shell": {
        const p = get(op.body);
        const openings = op.openings === null ? null : this.pick(op.openings, () => [...p.faces()], (f) => this.faceInfo(f), tol);
        return op.thickness < 0 ? p.shell(-op.thickness, openings, { outward: true }) : p.shell(op.thickness, openings);
      }
      case "draft": {
        const p = get(op.body);
        const faces = this.pick(op.faces, () => [...p.faces()], (f) => this.faceInfo(f), tol);
        return p.draft(faces, op.angle * DEG, new s.Plane(op.neutral, null, op.pull));
      }
      case "offset":
        // smlibwasm's offset moves the faces and extends them to meet (sharp edges), which is not the offset
        // (every point at the distance, convex edges rounded): refused rather than answered with another shape.
        throw refuse("not_supported", `${this.engine}: smlibwasm's offset gives sharp edges, not the exact offset`);
      case "removeFaces": {
        const p = get(op.body);
        return p.removeFaces(this.pick(op.faces, () => [...p.faces()], (f) => this.faceInfo(f), tol));
      }
      case "flange": {
        if ((op.position && op.position !== "outside") || op.startOffset || op.endOffset || op.corners?.length)
          throw refuse("not_supported", `${this.engine}: a flange set back or short of the edge's ends is not built here`);
        const p = get(op.body);
        const e = this.oneEdge(op.edge, p, tol, "a flange");
        const { t } = this.rim(p, e, op.thickness);
        const r = op.bendRadius ?? t;
        // Our `length` is the straight wall after the bend; SMLib's is measured from the virtual sharp, which lies
        // (r + t)·tan(angle/2) beyond the bend's end along the wall.
        const length = op.length + (r + t) * Math.tan(op.angle / 2);
        return p.flange(e, length, { angle: op.angle * DEG, radius: r });
      }
      case "unfold": {
        // SMLib unrolls every bend of a bent sheet itself: fold the last flange onto the body it grows from, and
        // unfold that. The flat sheet and the earlier flanges are already in it.
        const last = op.flanges[op.flanges.length - 1];
        if (!last) throw refuse("empty_reference", "an unfold names no flange");
        if (op.flanges.some((f) => "line" in f)) throw refuse("not_supported", `${this.engine}: a fold is not unfolded here`);
        if (op.flanges.some((f) => f.flat !== undefined)) throw refuse("not_supported", `${this.engine}: chosen bends are not unfolded here`);
        if (op.flanges.some((f) => !("line" in f) && f.corners?.length)) throw refuse("not_supported", `${this.engine}: a corner relief is not cut here`);
        if ("line" in last) throw refuse("not_supported", `${this.engine}: a fold is not unfolded here`);
        const { on, name: _name, ...flange } = last;
        return this.exec({ op: "flange", body: on, ...flange }, inputs, tol).unfold({ kFactor: op.kFactor });
      }
      case "translate":
        return get(op.body).translate(op.by);
      case "rotate":
        return get(op.body).rotate(new s.Axis(op.axisOrigin, op.axisDir), op.angle * DEG);
      case "mirror":
        return get(op.body).mirror(new s.Plane(op.planeOrigin, null, op.planeNormal));
      case "scale":
        return get(op.body).scale(op.factor, op.center);
    }
  }

  run(op: Op, inputs: Readonly<Record<string, Body>>, tol: Tolerance = DEFAULT_TOLERANCE): Answer {
    if (!this.supports.has(supportKey(op))) return refuse("not_supported", `${this.engine} has no ${supportKey(op)}`);
    for (const id of opInputs(op)) if (!inputs[id]) return refuse("kernel_error", `no input body named ${id}`);
    try {
      const part = this.exec(op, inputs, tol);
      if (!part || typeof part.solids !== "function" || part.solids().length === 0) return refuse("invalid_result", `${op.op} gave no solid`);
      return { body: this.body(part) };
    } catch (e) {
      return isRefusal(e) ? e : refusalOf(e, op);
    }
  }

  runWithHistory(): (Success & { history: History }) | Refusal {
    return refuse("not_supported", `${this.engine}: smlibwasm keeps no face history`);
  }

  exportStep(bodies: Body[]): string | Refusal {
    try {
      return this.s.toStep(bodies.map((b) => this.p(b)));
    } catch (e) {
      return refuse("kernel_error", e instanceof Error ? e.message : String(e));
    }
  }

  importStep(text: string): Body[] | Refusal {
    try {
      const read = this.s.fromStep(text);
      const parts = Array.isArray(read) ? read : [read];
      const solids = parts.flatMap((p: Obj) => (typeof p?.solids === "function" ? [...p.solids()] : []));
      if (solids.length === 0) return refuse("invalid_result", "the STEP file holds no solid");
      return solids.map((p: Obj) => this.body(p));
    } catch (e) {
      return refuse("kernel_error", e instanceof Error ? e.message : String(e));
    }
  }

  measure(b: Body): Measure {
    const p = this.p(b);
    const num = (f: () => number) => {
      try {
        const v = f();
        return Number.isFinite(v) ? v : null;
      } catch {
        return null;
      }
    };
    const safe = <T>(f: () => T): T | null => {
      try {
        return f();
      } catch {
        return null;
      }
    };
    return {
      volume: num(() => volumeOf(p)),
      area: num(() => p.area),
      centroid: safe(() => v3(p.center())),
      bounds: safe(() => {
        const bb = p.bbox();
        return { min: v3(bb.min), max: v3(bb.max) };
      }),
      solids: safe(() => p.solids().length) ?? 0,
      faces: safe(() => p.faces().length) ?? 0,
      edges: safe(() => p.edges().length) ?? 0,
      vertices: safe(() => p.vertices().length) ?? 0,
    };
  }

  tessellate(b: Body, linear: number, angular = 0.1): Tessellation {
    const m = this.p(b).mesh(linear, angular * DEG);
    return { positions: m.vertices, triangles: m.triangles };
  }

  count(b: Body, kind: "edges" | "faces", sel: Selector): number | Refusal {
    const p = this.p(b);
    const items = kind === "edges" ? [...p.edges()].map((e) => this.edgeInfo(e)) : [...p.faces()].map((f) => this.faceInfo(f));
    const r = select(sel, items);
    return isRefusal(r) ? r : r.length;
  }

  kernelValid(b: Body): boolean {
    return this.read.checkShape(b.handle as number);
  }

  free(b: Body): void {
    this.read.freeShape(b.handle as number);
  }
}
