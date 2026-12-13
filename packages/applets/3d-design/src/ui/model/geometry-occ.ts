/**
 * OCCT behind the Geometry boundary (`geometry.ts`), over today's OccApi: no change in OCCT's behaviour, only
 * value semantics, selection by geometry and refusals with codes. The engine the 3D editor's rebuild builds with,
 * and the reference engine of the geometry conformance suite (docs/geometry-conformance.md).
 *
 * Each operation makes the same OccApi calls, in the same order, that the rebuild made before it went through this
 * boundary: a document rebuilds to the same bits.
 */
import { V } from "../kernel/geom";
import type { EvolveOp, OccApi, ShapeHandle } from "../kernel/occ/api";
import {
  type Answer,
  type Body,
  type BrepRead,
  type EntityInfo,
  type Geometry,
  type History,
  type Measure,
  type Op,
  type OpName,
  type SupportKey,
  type Profile,
  type Refusal,
  type Selector,
  type Success,
  type SpaceCurve,
  type SweepFrame,
  type Tessellation,
  type Tolerance,
  type Frame,
  type Vec3,
  DEFAULT_TOLERANCE,
  isRefusal,
  isSpacePath,
  opInputs,
  pickEntities,
  refusalOf,
  refuse,
  select,
  supportKey,
} from "./geometry";
import { buildRegionFace, buildWire } from "./ops/build";
import type { SkinEdge } from "../kernel/occ/skin";
import type { Vec2 } from "../kernel/geom";
import type { Region2D } from "./sketch/loops";
import { curveStart, curveWire, profileCells, sampleCurve, splineSpec, tubeRefusal, twistGuidePoints } from "./space-curve";
import { developSheet, flangeSheet, foldSheet, refoldSheet, rememberDeveloped, type SheetStep } from "./sheet-unfold";

const SUPPORTS: SupportKey[] = [
  "box", "cylinder", "cone", "sphere", "extrude", "revolve", "sweep", "sweep:space", "screw", "screwCut", "loft", "compound",
  "fuse", "cut", "intersect",
  "fillet", "chamfer", "shell", "draft", "offset", "offsetFaces", "removeFaces",
  "flange", "fold", "refold", "unfold",
  "translate", "rotate", "mirror", "scale",
];

type Handle = ShapeHandle;

/** Several kernel copies of one edge or vertex (the face walk visits shared ones again) count once. */
function dedupe<T>(items: T[], key: (t: T) => number[], tol: number): T[] {
  const kept: { item: T; k: number[] }[] = [];
  for (const item of items) {
    const k = key(item);
    if (!kept.some((x) => x.k.every((v, i) => Math.abs(v - k[i]!) <= tol))) kept.push({ item, k });
  }
  return kept.map((x) => x.item);
}

/** A frame turned by `angle` about the axis through `foot` along `n`, then moved by `lift`. */
function turnFrame(f: Frame, foot: Vec3, n: Vec3, angle: number, lift: Vec3): Frame {
  const c = Math.cos(angle), s = Math.sin(angle);
  const turn = (d: Vec3): Vec3 => V.add(V.add(V.scale(d, c), V.scale(V.cross(n, d), s)), V.scale(n, V.dot(n, d) * (1 - c)));
  return { origin: V.add(V.add(foot, turn(V.sub(f.origin, foot))), lift), u: turn(f.u), v: turn(f.v), n: turn(f.n) };
}

export class OccGeometry implements Geometry {
  readonly engine: string;
  readonly build: string;
  readonly supports = new Set<ReturnType<typeof supportKey>>(SUPPORTS);
  readonly read: BrepRead;

  constructor(
    private readonly occ: OccApi,
    names: { engine: string; build: string } = { engine: "occt", build: "OCCT 8.0.1" },
  ) {
    this.engine = names.engine;
    this.build = names.build;
    this.read = occ;
  }

  private body(h: Handle): Body {
    return { engine: this.engine, handle: h };
  }

  private h(b: Body): Handle {
    if (b.engine !== this.engine) throw new Error(`a body of ${b.engine} given to ${this.engine}`);
    return b.handle as Handle;
  }

  private edgesOf(shape: Handle): { handle: number; info: EntityInfo }[] {
    const all = this.occ.getEdges(shape).map((e) => {
      const pts = this.occ.discretizeEdge(e, 16);
      const min: Vec3 = [Infinity, Infinity, Infinity];
      const max: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const p of pts) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, p[k]!); max[k] = Math.max(max[k]!, p[k]!); }
      const type = this.occ.getEdgeType(e);
      const kind = type === "arc" ? "circle" : type;
      const a = pts[0]!, b = pts[pts.length - 1]!;
      const direction: Vec3 | undefined = kind === "line" ? [b[0] - a[0], b[1] - a[1], b[2] - a[2]] : undefined;
      const point = this.occ.edgeMidpoint(e);
      return { handle: e, info: { point, bounds: { min, max }, kind, direction, samples: [a, point, b] }, length: this.occ.edgeLength(e) };
    });
    return dedupe(all, (x) => [...x.info.point, ...x.info.bounds.min, ...x.info.bounds.max, x.length], 1e-9);
  }

  private facesOf(shape: Handle): { handle: number; info: EntityInfo }[] {
    return this.occ.getFaces(shape).map((f) => {
      const kind = this.occ.getFaceType(f);
      const point = this.occ.faceCenter(f);
      return {
        handle: f,
        info: {
          point,
          samples: [point],
          bounds: this.occ.getBoundingBox(f),
          kind,
          direction: kind === "plane" ? this.occ.faceNormal(f) : undefined,
        },
      };
    });
  }

  private pick(sel: Selector, list: () => { handle: number; info: EntityInfo }[], tol: Tolerance): number[] {
    const given = pickEntities(sel);
    if (given) return given;
    const items = list();
    const r = select(sel, items.map((x) => x.info), tol);
    if (isRefusal(r)) throw r;
    return r.map((i) => items[i]!.handle);
  }

  private one(sel: Selector, list: () => { handle: number; info: EntityInfo }[], tol: Tolerance, what: string): number {
    const picked = this.pick(sel, list, tol);
    if (picked.length !== 1) throw refuse("ambiguous_reference", `${what} takes one edge, and ${picked.length} are named`, [sel]);
    return picked[0]!;
  }

  /** One face per region of the profile, built the way every sketch profile is built. */
  private faces(profile: Profile): Handle[] {
    return profile.regions.map((r) => buildRegionFace(this.occ, profile.frame, r));
  }

  /**
   * A sweep. Along a sketch's chain with the minimal frame and no twist it is OCCT's MakePipe, as it always was. Along
   * a curve in space, the profile is held to the tube rule first (`tubeRefusal`), and then swept in the frame asked
   * for, mitred at sharp corners; a twist is a guide curve that winds about the path in that frame.
   */
  private sweep(op: Extract<Op, { op: "sweep" }>): Handle {
    const o = this.occ;
    const frame = op.frame ?? "minimal";
    const faces = this.faces(op.profile);
    if (!isSpacePath(op.path)) {
      if (op.twist) throw refuse("not_supported", "a twist needs a path that is a curve in space (a curve feature)");
      const spine = buildWire(o, op.path.frame, op.path.loop);
      if (frame === "minimal") return this.fuseAll(faces.map((f) => o.sweep(f, spine)));
      return this.fuseAll(faces.map((f) => o.sweepFramed(f, spine, this.frameOf(frame))));
    }
    const made = this.sweepInSpace(op, op.path.curve, frame, faces);
    // OCCT answers some pipes it could not build with a body its own checker rejects: that is not a solid.
    if (!o.checkShape(made)) throw refuse("invalid_result", "the swept solid is not valid (OCCT's checker rejects it)");
    return made;
  }

  private sweepInSpace(op: Extract<Op, { op: "sweep" }>, curve: SpaceCurve, frame: SweepFrame, faces: Handle[]): Handle {
    const o = this.occ;
    const spine = curveWire(o, curve);
    const start = curveStart(curve).point;
    const outline: Vec3[] = [];
    for (const f of faces) for (const e of o.getEdges(f)) outline.push(...o.discretizeEdge(e, 64));
    const reach = Math.max(0, ...outline.map((p) => V.len(V.sub(p, start))));
    const sampled = sampleCurve(curve, reach / 4);
    const tubeFrame = typeof frame === "object" ? ("up" in frame ? { up: frame.up } : "guide") : frame;
    const crossing = tubeRefusal(sampled, outline, tubeFrame, op.twist ?? 0, profileCells(op.profile));
    if (crossing) throw crossing;
    // A path with sharp corners (a polyline with no bend radius) is swept mitred.
    const corners = sampled.pieces.length > 1 ? ("mitre" as const) : undefined;
    if (op.twist) {
      // A twist is a guide wound about the path in the sweep's frame: OCCT's pipe shell has no rotation law, and a
      // guide already names the frame, so a guide frame takes no twist.
      if (typeof frame === "object" && "guide" in frame)
        throw refuse("not_supported", "a twist turns the profile on top of the minimal, Frenet or up frame; a guide curve already says how it turns");
      if (sampled.closed) throw refuse("not_supported", "a twist needs an open path: a closed one would not meet itself turned");
      if (sampled.pieces.length > 1) throw refuse("not_supported", "a twist needs a smooth path: round the polyline's corners (bendRadius)");
      const points = twistGuidePoints(sampled, op.twist, Math.max(reach, sampled.length * 1e-3), 240, frame === "minimal" || frame === "frenet" ? frame : { up: frame.up });
      const guide = o.makeWire([o.makeNurbsEdge(splineSpec(points))]);
      return this.fuseAll(faces.map((f) => o.sweepFramed(f, spine, { mode: "guide", guide })));
    }
    if (frame === "minimal" && !corners) return this.fuseAll(faces.map((f) => o.sweep(f, spine)));
    return this.fuseAll(faces.map((f) => o.sweepFramed(f, spine, this.frameOf(frame), corners)));
  }

  private frameOf(frame: SweepFrame): Parameters<OccApi["sweepFramed"]>[2] {
    if (frame === "minimal" || frame === "frenet") return { mode: frame };
    if ("up" in frame) {
      if (!(V.len(frame.up) > 1e-12)) throw refuse("no_solution", "a sweep's up direction has no length");
      return { mode: "up", up: V.normalize(frame.up) };
    }
    return { mode: "guide", guide: curveWire(this.occ, frame.guide) };
  }

  private fuseAll(shapes: Handle[]): Handle {
    if (shapes.length === 0) throw refuse("empty_reference", "the profile has no closed region");
    return shapes.length === 1 ? shapes[0]! : this.occ.fuseMultiple(shapes);
  }

  private exec(op: Op, inputs: Readonly<Record<string, Body>>, tol: Tolerance): Handle {
    const o = this.occ;
    const get = (id: string) => {
      const b = inputs[id];
      if (!b) throw refuse("kernel_error", `no input body named ${id}`);
      return this.h(b);
    };
    const Z: Vec3 = [0, 0, 1];
    switch (op.op) {
      case "box":
        return o.makeBox(op.center ?? [0, 0, 0], op.size);
      case "cylinder":
        return o.makeCylinder(op.at ?? [0, 0, 0], op.axis ?? Z, op.radius, op.height);
      case "cone":
        return o.makeCone(op.at ?? [0, 0, 0], op.axis ?? Z, op.radius1, op.radius2, op.height);
      case "sphere":
        return o.makeSphere(op.at ?? [0, 0, 0], op.radius);
      case "extrude": {
        const solids: Handle[] = [];
        for (let face of this.faces(op.profile)) {
          if (op.offset !== undefined) face = o.translate(face, V.scale(op.direction, op.offset));
          solids.push(o.extrude(face, op.direction, op.distance));
          if (op.back !== undefined && op.back > 0) solids.push(o.extrude(face, V.negate(op.direction), op.back));
        }
        return this.fuseAll(solids);
      }
      case "revolve":
        return this.fuseAll(this.faces(op.profile).map((f) => o.revolve(f, op.axisOrigin, op.axisDir, op.angle)));
      case "sweep":
        return this.sweep(op);
      case "screw":
        return this.fuseAll(this.screwTurns(op, op.height));
      case "screwCut": {
        // One cut per turn, in order: OCCT's boolean of one long helical sweep, and of the turns as one compound or
        // as several tools of one boolean, removes nothing at some starts and gives no error (F45, F46).
        let body = get(op.body);
        for (const turn of this.screwTurns(op, op.pitch)) body = o.cut(body, turn);
        return body;
      }
      case "loft": {
        const loops = !op.ruled && !op.closed && op.sections.length >= 3 && o.skin ? skinLoops(op.sections) : null;
        if (loops) {
          const first = op.sections[0]!, last = op.sections[op.sections.length - 1]!;
          return o.skin!(loops, [buildRegionFace(o, first.frame, first.region), buildRegionFace(o, last.frame, last.region)]);
        }
        return o.loftWithOptions(
          op.sections.map((s) => buildRegionFace(o, s.frame, s.region)),
          { solid: true, ruled: op.ruled, closed: op.closed },
        );
      }
      case "compound":
        return o.makeCompound(op.bodies.map(get));
      case "fuse":
        if (op.bodies.length === 1) return get(op.bodies[0]!);
        return op.bodies.length === 2 ? o.fuse(get(op.bodies[0]!), get(op.bodies[1]!)) : o.fuseMultiple(op.bodies.map(get));
      case "cut":
        return op.tools.length === 1 ? o.cut(get(op.body), get(op.tools[0]!)) : o.cutMultiple(get(op.body), op.tools.map(get));
      case "intersect":
        return op.bodies.slice(1).reduce((acc, id) => o.intersect(acc, get(id)), get(op.bodies[0]!));
      case "fillet": {
        const s = get(op.body);
        const edges = this.pick(op.edges, () => this.edgesOf(s), tol);
        return op.radius2 !== undefined ? o.filletVariable(s, edges, op.radius, op.radius2) : o.fillet(s, edges, op.radius);
      }
      case "chamfer": {
        const s = get(op.body);
        const edges = this.pick(op.edges, () => this.edgesOf(s), tol);
        return op.distance2 !== undefined ? o.chamferTwoDist(s, edges, op.distance, op.distance2) : o.chamfer(s, edges, op.distance);
      }
      case "shell": {
        const s = get(op.body);
        if (op.openings === null) {
          // A closed shell: the body less its inward offset.
          return o.cut(s, o.offsetShape(s, -op.thickness));
        }
        return o.shell(s, this.pick(op.openings, () => this.facesOf(s), tol), op.thickness);
      }
      case "draft": {
        const s = get(op.body);
        return o.draft(s, this.pick(op.faces, () => this.facesOf(s), tol), op.pull, op.neutral, op.angle, op.pull);
      }
      case "offset":
        return o.offsetShape(get(op.body), op.distance);
      case "offsetFaces": {
        const s = get(op.body);
        return o.offsetFaces(s, this.pick(op.faces, () => this.facesOf(s), tol), op.distance);
      }
      case "removeFaces": {
        const s = get(op.body);
        return o.removeFaces(s, this.pick(op.faces, () => this.facesOf(s), tol));
      }
      case "flange": {
        const s = get(op.body);
        const e = this.one(op.edge, () => this.edgesOf(s), tol, "a flange");
        return flangeSheet(o, s, e, op);
      }
      case "fold":
        return foldSheet(o, get(op.body), { ...op, line: op.line });
      case "refold":
        return refoldSheet(o, get(op.body), op.bends);
      case "unfold": {
        // Each step's edge is resolved on the folded body it was built on, as the step itself resolved it.
        const steps: SheetStep[] = op.flanges.map((f, i) => {
          const body = get(f.on);
          const name = f.name ?? `bend ${i + 1}`;
          const flat = f.flat === undefined ? {} : { flat: f.flat };
          if ("line" in f) return { kind: "fold", name, body, spec: { ...f, kFactor: op.kFactor }, ...flat };
          return { kind: "flange", name, body, edge: this.one(f.edge, () => this.edgesOf(body), tol, "a flange"), spec: f, ...flat };
        });
        const developed = developSheet(o, get(op.body), steps, op.kFactor);
        rememberDeveloped(developed);
        return developed.shape;
      }
      case "translate":
        return o.translate(get(op.body), op.by);
      case "rotate":
        return o.rotate(get(op.body), op.axisOrigin, op.axisDir, op.angle);
      case "mirror":
        return o.mirror(get(op.body), op.planeOrigin, op.planeNormal);
      case "scale":
        return o.scale(get(op.body), op.center, op.factor);
    }
  }

  /**
   * A screw's solids, each at most `each` high: the profile swept along a helix through its frame's origin with the
   * helix's own (Frenet) trihedron, which is the screw motion, so the profile turns with it wherever it lies.
   */
  private screwTurns(op: Extract<Op, { op: "screw" | "screwCut" }>, each: number): Handle[] {
    const o = this.occ;
    const n = V.normalize(op.axisDir);
    const radial = V.sub(op.profile.frame.origin, V.add(op.axisOrigin, V.scale(n, V.dot(V.sub(op.profile.frame.origin, op.axisOrigin), n))));
    const radius = V.len(radial);
    if (!(radius > 1e-9)) throw refuse("not_supported", "a screw whose profile frame lies on its axis");
    const foot = V.sub(op.profile.frame.origin, radial);
    const turns: Handle[] = [];
    for (let done = 0; done < op.height - 1e-9; done += each) {
      const rise = Math.min(each, op.height - done);
      const lift = V.scale(n, done);
      // A whole number of turns brings the profile back to its angle; any other `each` turns it as well.
      const angle = ((op.rightHanded === false ? -1 : 1) * 2 * Math.PI * done) / op.pitch;
      const frame = turnFrame(op.profile.frame, foot, n, angle, lift);
      const helix = o.makeHelixWire(V.add(foot, lift), n, V.sub(frame.origin, V.add(foot, lift)), radius, op.pitch, rise, op.rightHanded !== false, 0);
      turns.push(this.fuseAll(this.faces({ ...op.profile, frame }).map((f) => o.sweepWithOptions(f, helix, { trihedron: "frenet" }))));
    }
    return turns;
  }

  run(op: Op, inputs: Readonly<Record<string, Body>>, tol: Tolerance = DEFAULT_TOLERANCE): Answer {
    if (!this.supports.has(supportKey(op))) return refuse("not_supported", `${this.engine} has no ${supportKey(op)}`);
    for (const id of opInputs(op)) if (!inputs[id]) return refuse("kernel_error", `no input body named ${id}`);
    let shape: Handle;
    try {
      shape = this.exec(op, inputs, tol);
    } catch (e) {
      return isRefusal(e) ? e : refusalOf(e, op);
    }
    // A result with no solid in it is not a body: say so instead of handing it on.
    if (this.occ.getSolids(shape).length === 0) return refuse("invalid_result", `${op.op} gave no solid`);
    return { body: this.body(shape) };
  }

  /** The operation as one OCCT call that keeps face history, or null when OCCT keeps none for it. */
  private evolveOp(op: Op, inputs: Readonly<Record<string, Body>>, tol: Tolerance): EvolveOp | null {
    const get = (id: string) => this.h(inputs[id]!);
    switch (op.op) {
      case "fuse":
      case "intersect":
        return op.bodies.length === 2 ? { op: op.op, a: get(op.bodies[0]!), b: get(op.bodies[1]!) } : null;
      case "cut":
        return op.tools.length === 1 ? { op: "cut", a: get(op.body), b: get(op.tools[0]!) } : null;
      case "fillet": {
        if (op.radius2 !== undefined || (op.continuity && op.continuity !== "G1")) return null;
        const s = get(op.body);
        return { op: "fillet", solid: s, edges: this.pick(op.edges, () => this.edgesOf(s), tol), radius: op.radius };
      }
      case "chamfer": {
        if (op.distance2 !== undefined) return null;
        const s = get(op.body);
        return { op: "chamfer", solid: s, edges: this.pick(op.edges, () => this.edgesOf(s), tol), distance: op.distance };
      }
      case "shell": {
        if (op.openings === null) return null;
        const s = get(op.body);
        return { op: "shell", solid: s, faces: this.pick(op.openings, () => this.facesOf(s), tol), thickness: op.thickness };
      }
      case "offset":
        return { op: "offset", solid: get(op.body), distance: op.distance };
      case "translate":
        return { op: "translate", shape: get(op.body), by: op.by };
      case "rotate":
        return { op: "rotate", shape: get(op.body), origin: op.axisOrigin, dir: op.axisDir, angle: op.angle };
      case "mirror":
        return { op: "mirror", shape: get(op.body), origin: op.planeOrigin, normal: op.planeNormal };
      case "scale":
        return { op: "scale", shape: get(op.body), center: op.center, factor: op.factor };
      default:
        return null;
    }
  }

  runWithHistory(op: Op, inputs: Readonly<Record<string, Body>>, tol: Tolerance = DEFAULT_TOLERANCE): (Success & { history: History }) | Refusal {
    const o = this.occ;
    if (!o.evolve || !o.faceHash || !o.isSame) return refuse("not_supported", `${this.engine} keeps no face history here`);
    if (!this.supports.has(supportKey(op))) return refuse("not_supported", `${this.engine} has no ${supportKey(op)}`);
    for (const id of opInputs(op)) if (!inputs[id]) return refuse("kernel_error", `no input body named ${id}`);
    const names = [...new Set(opInputs(op))];
    const given = names.map((input) => ({ input, faces: o.getFaces(this.h(inputs[input]!)) }));
    let evolution;
    try {
      const e = this.evolveOp(op, inputs, tol);
      if (!e) return refuse("not_supported", `${this.engine} keeps no face history for this ${supportKey(op)}`);
      evolution = o.evolve(e, given.flatMap((g) => g.faces));
    } catch (e) {
      return isRefusal(e) ? e : refusalOf(e, op);
    }
    const shape = evolution.result;
    if (o.getSolids(shape).length === 0) return refuse("invalid_result", `${op.op} gave no solid`);
    const where = (face: number) => {
      for (const g of given) {
        const i = g.faces.findIndex((f) => o.isSame!(f, face));
        if (i >= 0) return { input: g.input, face: i };
      }
      return null;
    };
    const modified = evolution.modified.map(where).filter((x): x is { input: string; face: number } => !!x);
    const generated = new Set(evolution.generated);
    const out = o.getFaces(shape);
    const kept = out.map(where);
    // occt-wasm reports the faces made from input FACES only (not a fillet's round, made from an edge), and which
    // input faces were modified but not which result face each became. When the faces neither kept nor reported as
    // generated are exactly as many as the modified inputs, each is one of them; otherwise it says too little.
    const rest = out.filter((f, i) => !kept[i] && !generated.has(o.faceHash!(f))).length;
    const faces = out.map((f, i): History["faces"][number] => {
      if (kept[i]) return { how: "kept", from: kept[i]! };
      if (generated.has(o.faceHash!(f))) return { how: "generated", from: null };
      if (rest === modified.length) return { how: "modified", from: modified.length === 1 ? modified[0]! : null };
      return { how: "unknown", from: null };
    });
    const deleted = evolution.deleted.map(where).filter((x): x is { input: string; face: number } => !!x);
    return { body: this.body(shape), history: { faces, deleted } };
  }

  exportStep(bodies: Body[]): string | Refusal {
    try {
      const text = this.occ.exportSTEP(bodies.map((b) => this.h(b)));
      return text ?? refuse("kernel_error", "the STEP writer wrote nothing");
    } catch (e) {
      return refuse("kernel_error", e instanceof Error ? e.message : String(e));
    }
  }

  importStep(text: string): Body[] | Refusal {
    try {
      const solids = this.occ.importSTEP(text).flatMap((s) => this.occ.getSolids(s));
      if (solids.length === 0) return refuse("invalid_result", "the STEP file holds no solid");
      return solids.map((s) => this.body(s));
    } catch (e) {
      return refuse("kernel_error", e instanceof Error ? e.message : String(e));
    }
  }

  measure(b: Body): Measure {
    const s = this.h(b);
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
    const vertices = dedupe(this.occ.getVertices(s).map((v) => this.occ.vertexPosition(v)), (p) => p, 1e-9);
    return {
      volume: num(() => this.occ.getVolume(s)),
      area: num(() => this.occ.getSurfaceArea(s)),
      centroid: safe(() => this.occ.getCenterOfMass(s)),
      bounds: safe(() => this.occ.getBoundingBox(s)),
      solids: this.occ.getSolids(s).length,
      faces: this.occ.getFaces(s).length,
      edges: this.edgesOf(s).length,
      vertices: vertices.length,
    };
  }

  tessellate(b: Body, linear: number, angular = 0.1): Tessellation {
    const m = this.occ.mesh(this.h(b), linear, angular);
    return { positions: m.positions, triangles: m.indices };
  }

  count(b: Body, kind: "edges" | "faces", sel: Selector): number | Refusal {
    const s = this.h(b);
    const r = select(sel, (kind === "edges" ? this.edgesOf(s) : this.facesOf(s)).map((x) => x.info));
    return isRefusal(r) ? r : r.length;
  }

  kernelValid(b: Body): boolean {
    try {
      return this.occ.checkShape(this.h(b));
    } catch {
      return false;
    }
  }

  free(b: Body): void {
    this.occ.freeShape(this.h(b));
  }

  keep(b: Body): Body {
    return this.body(this.occ.twinShape(this.h(b)));
  }
}

/**
 * The sections of a loft as loops of 3D lines and arcs walked end to end, when every section is one such loop (no hole)
 * and all have as many edges: what the skin takes (`../kernel/occ/skin.ts`). Null otherwise: OpenCascade's loft makes
 * those sections compatible itself.
 */
export function skinLoops(sections: readonly { frame: Frame; region: Region2D }[]): SkinEdge[][] | null {
  const loops: SkinEdge[][] = [];
  for (const { frame, region } of sections) {
    if (region.holes.length || !region.outer.length) return null;
    const P = (p: Vec2) => V.add(frame.origin, V.add(V.scale(frame.u, p[0]), V.scale(frame.v, p[1])));
    const normal = V.cross(frame.u, frame.v);
    const outer = region.outer;
    if (outer.length === 1 && outer[0]!.type === "circle") {
      const c = outer[0]!;
      const at: Vec2 = [c.center[0] + c.radius, c.center[1]];
      loops.push([{ kind: "arc", center: P(c.center), start: P(at), end: P(at), normal, ccw: true, full: true }]);
      continue;
    }
    if (outer.some((e) => e.type !== "line" && e.type !== "arc")) return null;
    const ends = (e: (typeof outer)[number]): [Vec2, Vec2] => (e.type === "line" ? [e.a, e.b] : e.type === "arc" ? [e.start, e.end] : [[0, 0], [0, 0]]);
    const near = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
    // Each edge keeps its own direction (an arc runs counter-clockwise): walk them end to end.
    let at: Vec2 | null = null;
    if (outer.length > 1) {
      const [a0, b0] = ends(outer[0]!), [a1, b1] = ends(outer[1]!);
      at = near(b0, a1) || near(b0, b1) ? a0 : b0;
    }
    const loop: SkinEdge[] = [];
    for (const e of outer) {
      const [a, b] = ends(e);
      const forward = at === null || near(a, at);
      if (at !== null && !forward && !near(b, at)) return null;
      const [from, to] = forward ? [a, b] : [b, a];
      if (e.type === "line") loop.push({ kind: "line", a: P(from), b: P(to) });
      else if (e.type === "arc") loop.push({ kind: "arc", center: P(e.center), start: P(from), end: P(to), normal, ccw: forward });
      at = to;
    }
    loops.push(loop);
  }
  return loops.every((l) => l.length === loops[0]!.length) ? loops : null;
}
