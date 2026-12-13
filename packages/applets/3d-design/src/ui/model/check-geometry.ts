/**
 * THE KERNEL'S HALF OF THE DESIGN CHECKS (`@commandagi/3d-core/design-checks` decides; this measures).
 *
 * It measures only what the plan's checks need (`geometryRequests`): the interference report, the round faces of
 * every body (a hole is a concave one, a shaft a convex one), the faces and edges of the bodies an edge check reads,
 * a body against its mirror image, probes along each fastener stack, and the rebuild's tessellation of the bodies a
 * manufacturability check reads. Every answer is plain data.
 */
import { translatedBounds, type BodyInstance } from "./instances";
import type { OccApi, ShapeHandle, FaceCylinderData } from "../kernel/occ/api";
import {
  checkBodies,
  geometryRequests,
  selects,
  sweepRequests,
  type CheckEdge,
  type CheckFace,
  type CheckGeometry,
  type CheckPlan,
  type CylinderFace,
  type ProbeHit,
  type StackProbe,
  type SymmetryMeasure,
} from "@commandagi/3d-core/design-checks";
import { along, fastenerSpecs, type FastenerSpec } from "@commandagi/3d-core/fasteners";
import type { ThreadZone } from "@commandagi/3d-core/interference";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { Vec3 } from "../kernel/geom";
import { interference, sweptInterference } from "./interference";
import { bodyPieces } from "./body-pieces";

interface Built {
  occ: OccApi;
  doc: ThreeDDocument;
  bodies: { id: string; shape: ShapeHandle; featureIds: string[]; instance?: BodyInstance }[];
  threads: ThreadZone[];
  /** Why a fastener stack found no seat, by its id (`./fastener-solids.ts`). */
  unseated?: Record<string, string>;
  /** The rebuild's own tessellation of each body (B-rep face spans in `faceGroups`), when the rebuild made one. */
  meshes?: { id: string; mesh: { positions: ArrayLike<number>; indices: ArrayLike<number>; faceGroups?: ArrayLike<number> } }[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(...a) || 1));
const centre = (b: { min: Vec3; max: Vec3 }): Vec3 => scale(addv(b.min, b.max), 0.5);
type Box = { min: Vec3; max: Vec3 };
const boxesMeet = (a: { min: Vec3; max: Vec3 }, b: { min: Vec3; max: Vec3 }) => [0, 1, 2].every((k) => a.min[k]! <= b.max[k]! && b.min[k]! <= a.max[k]!);

/** A shape's volume when it holds a solid, else 0 (an empty boolean). */
const volume = (occ: OccApi, s: ShapeHandle) => (occ.getSolids(s).length ? occ.getVolume(s) : 0);

/** The outward normal of a face at a point on it. */
function normalAt(occ: OccApi, face: ShapeHandle, p: Vec3): Vec3 {
  const uv = occ.projectPointToFaceUV(face, p);
  return unit(uv ? occ.getFaceNormalAtUV(face, uv.u, uv.v) : occ.faceNormal(face));
}

/** An edge's identity within one body: its midpoint and length, rounded (the face walk hands out fresh handles). */
function edgeKey(occ: OccApi, edge: ShapeHandle): string {
  const m = occ.edgeMidpoint(edge);
  const q = (n: number) => Math.round(n * 1e4) / 1e4;
  return `${q(m[0])},${q(m[1])},${q(m[2])}|${q(occ.edgeLength(edge))}`;
}

/** The round faces of a body, one entry per round surface (faces split along one surface are joined). */
function roundFaces(occ: OccApi, body: string, shape: ShapeHandle): CylinderFace[] {
  const raw: CylinderFace[] = [];
  occ.getFaces(shape).forEach((face, index) => {
    if (String(occ.getFaceType(face)) !== "cylinder") return;
    const g = occ.getFaceGeometryData(face) as FaceCylinderData;
    const dir = unit(g.axisDirection);
    let lo = Infinity, hi = -Infinity;
    for (const e of occ.getEdges(face))
      for (const p of occ.discretizeEdge(e, 16)) {
        const t = dot(sub(p, g.axisPoint), dir);
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
    const length = hi - lo;
    if (!(length > 1e-6) || !(g.radius > 0)) return;
    const p = occ.pointOnFace(face);
    const off = sub(p, g.axisPoint);
    const radial = sub(off, scale(dir, dot(off, dir)));
    raw.push({
      body, faces: [index], point: addv(g.axisPoint, scale(dir, lo)), dir, radius: g.radius, length,
      coverage: Math.min(2 * Math.PI, occ.faceArea(face) / (g.radius * length)), concave: dot(normalAt(occ, face, p), radial) < 0,
    });
  });
  // Faces of one surface over one span (a hole split by its seam into halves) are one round face.
  const out: CylinderFace[] = [];
  for (const c of raw) {
    const same = out.find((o) => {
      if (o.concave !== c.concave || Math.abs(o.radius - c.radius) > 1e-4 || Math.abs(dot(o.dir, c.dir)) < 0.99999) return false;
      const d = sub(c.point, o.point);
      if (Math.hypot(...sub(d, scale(o.dir, dot(d, o.dir)))) > 1e-3) return false;
      const a0 = 0, a1 = o.length, b0 = dot(sub(c.point, o.point), o.dir), b1 = b0 + c.length * dot(c.dir, o.dir);
      const shared = Math.min(a1, Math.max(b0, b1)) - Math.max(a0, Math.min(b0, b1));
      return shared > 0.5 * Math.min(o.length, c.length);
    });
    if (!same) {
      out.push({ ...c });
      continue;
    }
    same.faces.push(...c.faces);
    same.coverage = Math.min(2 * Math.PI, same.coverage + c.coverage);
  }
  return out;
}

/** The faces and the two-face edges of a body. */
function detailOf(occ: OccApi, body: string, shape: ShapeHandle): { faces: CheckFace[]; edges: CheckEdge[] } {
  const faces = occ.getFaces(shape);
  const byKey = new Map<string, { edge: ShapeHandle; faces: number[] }>();
  const checkFaces: CheckFace[] = faces.map((face, index) => {
    let perimeter = 0;
    for (const e of occ.getEdges(face)) {
      perimeter += occ.edgeLength(e);
      const k = edgeKey(occ, e);
      const entry = byKey.get(k) ?? byKey.set(k, { edge: e, faces: [] }).get(k)!;
      if (!entry.faces.includes(index)) entry.faces.push(index);
    }
    return { body, index, type: String(occ.getFaceType(face)), center: occ.faceCenter(face) as Vec3, normal: occ.faceNormal(face) as Vec3, area: occ.faceArea(face), perimeter };
  });
  const edges: CheckEdge[] = [];
  let index = 0;
  for (const { edge, faces: two } of byKey.values()) {
    const i = index++;
    if (two.length !== 2) continue;
    const m = occ.edgeMidpoint(edge) as Vec3;
    const n1 = normalAt(occ, faces[two[0]!]!, m), n2 = normalAt(occ, faces[two[1]!]!, m);
    const angle = (Math.acos(Math.max(-1, Math.min(1, dot(n1, n2)))) * 180) / Math.PI;
    const length = occ.edgeLength(edge);
    let convex: boolean | null = null;
    if (angle >= 0.5) {
      // Just off the edge, along n1 − n2: outside the material at an outside corner, inside it at an inside corner.
      const step = Math.min(0.01, length / 20);
      const probe = occ.makeSphere(addv(m, scale(unit(sub(n1, n2)), step)), step / 100);
      convex = occ.measureDistance(shape, probe) > step / 10;
      occ.freeShape(probe);
    }
    let direction: Vec3 | undefined;
    if (String(occ.getEdgeType(edge)) === "line") {
      const [a, b] = occ.discretizeEdge(edge, 1);
      if (a && b) direction = unit(sub(b as Vec3, a as Vec3));
    }
    edges.push({ body, index: i, midpoint: m, ...(direction ? { direction } : {}), length, angle, convex, faces: [two[0]!, two[1]!] });
  }
  return { faces: checkFaces, edges };
}

function symmetryOf(occ: OccApi, check: string, body: string, shape: ShapeHandle, origin: Vec3, normal: Vec3): SymmetryMeasure {
  const image = occ.mirror(shape, origin, normal);
  const own = occ.getVolume(shape);
  const common = volume(occ, occ.intersect(shape, image));
  const difference = Math.max(0, 2 * (own - common));
  let at: Vec3 | null = null;
  if (difference > 1e-6) {
    const rest = occ.cut(shape, image);
    if (occ.getSolids(rest).length) at = centre(occ.getBoundingBox(rest) as { min: Vec3; max: Vec3 });
  }
  return { check, body, origin, normal, difference, area: occ.getSurfaceArea(shape), at };
}

/** What a stack's probes find: shank and head cores against every other body, the seat, the receiver's share. */
function probeStack(occ: OccApi, spec: FastenerSpec, built: Built, named: ReturnType<typeof checkBodies>, pieces: ReturnType<typeof bodyPieces>): StackProbe {
  const id = spec.stack.id, at = spec.stack.at, axis = spec.axis;
  const own = new Set(spec.pieces.map((p) => p.id));
  const byId = new Map(named.map((n) => [n.id, n]));
  const others = built.bodies.filter((b) => !own.has(b.id) && !byId.get(b.id)?.stack);
  const hits = (probe: ShapeHandle): ProbeHit[] => {
    const box = occ.getBoundingBox(probe) as { min: Vec3; max: Vec3 };
    const out: ProbeHit[] = [];
    for (const b of others) {
      const bounds = byId.get(b.id)!.bounds;
      if (!boxesMeet(box, bounds)) continue;
      const shared = pieces.common(probe, b.shape, [box, bounds]);
      const v = volume(occ, shared);
      if (v > 1e-4) out.push({ body: b.id, volume: v, at: centre(occ.getBoundingBox(shared) as { min: Vec3; max: Vec3 }) });
    }
    return out;
  };
  const shankFrom = spec.shankStart + 0.02;
  const shank = occ.makeCylinder(along(at, axis, shankFrom), axis, 0.38 * spec.d, Math.max(0.01, spec.shankEnd - shankFrom));
  const head = spec.head === "countersunk"
    ? occ.makeCone(along(at, axis, 0.05), axis, spec.headDiameter / 2 - 0.1, Math.max(0.05, spec.headDiameter / 2 - 0.1 - (spec.headHeight - 0.1)), Math.max(0.01, spec.headHeight - 0.1))
    : occ.makeCylinder(along(at, axis, spec.underHead - spec.headHeight + 0.05), axis, (spec.head === "hex" ? (spec.pieces[0]!.solids[0] as { across: number }).across : spec.headDiameter) / 2 - 0.05, Math.max(0.01, spec.headHeight - 0.1));

  // What bears on the first part it clamps (its washer, else its head) and how far from it. Measured from that piece
  // alone (the shank in its clearance hole is nearer the part than a floating head is).
  let seat: StackProbe["seat"] = null;
  const washer = built.bodies.find((b) => b.id === `${id}.washer`);
  const first = built.bodies.find((b) => { const n = byId.get(b.id); return !!n && !n.stack && selects(spec.stack.clamped[0]!, n); });
  if (first) {
    const bearing = washer?.shape ?? (spec.head === "countersunk"
      ? occ.makeCone(along(at, axis, 0), axis, spec.headDiameter / 2, spec.d / 2, spec.headHeight)
      : occ.makeCylinder(along(at, axis, spec.underHead - spec.headHeight), axis, (spec.head === "hex" ? (spec.pieces[0]!.solids[0] as { across: number }).across : spec.headDiameter) / 2, spec.headHeight));
    const why = built.unseated?.[id];
    seat = { body: first.id, distance: occ.measureDistance(bearing, first.shape), piece: washer ? "washer" : "head", ...(why ? { why } : {}) };
  }

  let receiverOutside: number | null = null;
  const screw = built.bodies.find((b) => b.id === id);
  if (screw && spec.stack.receiver) {
    receiverOutside = 0;
    const envelope = occ.makeCylinder(along(at, axis, spec.shankStart - 1), axis, spec.d / 2 + 0.05, spec.shankEnd - spec.shankStart + 2);
    const screwBox = byId.get(screw.id)!.bounds;
    for (const b of others) {
      const n = byId.get(b.id);
      if (!n || !selects(spec.stack.receiver, n) || !boxesMeet(screwBox, n.bounds)) continue;
      const shared = pieces.common(screw.shape, b.shape, [screwBox, n.bounds]);
      if (volume(occ, shared) > 0) receiverOutside += volume(occ, occ.cut(shared, envelope));
    }
  }
  return { stack: id, shank: hits(shank), head: hits(head), seat, receiverOutside };
}

/** Measure what a plan's checks need of a rebuild. */
export function checkGeometry(built: Built, plan: CheckPlan): CheckGeometry {
  const { occ, doc } = built;
  // How long each fact took (`CheckGeometry.ms`), so a report charges each check with what it read.
  const ms: NonNullable<CheckGeometry["ms"]> = {};
  const timed = <T>(fact: keyof typeof ms, f: () => T): T => {
    const t = performance.now();
    try {
      return f();
    } finally {
      ms[fact] = (ms[fact] ?? 0) + performance.now() - t;
    }
  };
  const measured = new Map<ShapeHandle, { volume: number; area: number; bounds: Box }>();
  const bodies = timed("bodies", () => checkBodies(
    doc,
    built.bodies.map((b) => {
      // A body that is its instance has its source's volume, area and box (`./instances.ts`): measured once per source,
      // the box moved when the instance only moves it. The exact box of a body with blends is the dearest fact a check
      // reads of it (an extremum search on each blend's surface: about a quarter of a second), so it is read once.
      const instance = b.instance?.placed === b.shape ? b.instance : null;
      if (!instance) return { id: b.id, featureIds: b.featureIds, volume: occ.getVolume(b.shape), area: occ.getSurfaceArea(b.shape), bounds: occ.getBoundingBox(b.shape) as Box };
      const observed = instance.built?.observation;
      const source = measured.get(instance.source) ?? measured.set(instance.source, observed
        ? { volume: observed.mass.volume, area: observed.mass.surfaceArea, bounds: observed.bounds as Box }
        : { volume: occ.getVolume(instance.source), area: occ.getSurfaceArea(instance.source), bounds: occ.getBoundingBox(instance.source) as Box }).get(instance.source)!;
      return { id: b.id, featureIds: b.featureIds, volume: source.volume, area: source.area, bounds: translatedBounds(source.bounds, instance.matrix) ?? (occ.getBoundingBox(b.shape) as Box) };
    }),
  ));
  const known = new Map(bodies.map((b) => [b.id, { bounds: b.bounds, volume: b.volume }]));
  const req = geometryRequests(plan, bodies);
  const geometry: CheckGeometry = { bodies, interference: null, holes: [], shafts: [], edges: [], faces: [], symmetry: [], stacks: [], ms };
  const pieces = bodyPieces(occ, new Set(built.bodies.map((b) => b.shape)));
  if (req.interference)
    geometry.interference = timed("interference", () => interference(built, req.interference!.clearance === null ? {} : { clearance: req.interference!.clearance, ...(req.interference!.near ? { near: req.interference!.near } : {}) }, pieces, known));
  const sweeps = sweepRequests(doc, plan, bodies);
  if (sweeps.length) geometry.sweeps = sweeps.map((s) => sweptInterference(built, s, pieces, known));
  if (req.cylinders || req.detail.length)
    timed("cylinders", () => {
      for (const b of built.bodies)
        for (const c of roundFaces(occ, b.id, b.shape)) (c.concave ? geometry.holes : geometry.shafts).push(c);
    });
  for (const id of req.detail) {
    const b = built.bodies.find((x) => x.id === id);
    if (!b) continue;
    const d = timed("detail", () => detailOf(occ, b.id, b.shape));
    geometry.faces.push(...d.faces);
    geometry.edges.push(...d.edges);
  }
  for (const s of req.symmetry) {
    const b = built.bodies.find((x) => x.id === s.body);
    if (b) geometry.symmetry.push(timed("symmetry", () => symmetryOf(occ, s.check, b.id, b.shape, s.origin, s.normal)));
  }
  if (req.stacks) timed("stacks", () => { for (const spec of fastenerSpecs(doc.fasteners).specs) geometry.stacks.push(probeStack(occ, spec, built, bodies, pieces)); });
  // The rebuild's own tessellation, so a manufacturability finding names the faces the editor holds. A rebuild that
  // made none sends none, and the check that needs it says so.
  if (req.meshes.length && built.meshes)
    geometry.meshes = timed("meshes", () => built.meshes!
      .filter((m) => req.meshes.includes(m.id))
      .map((m) => ({ body: m.id, positions: m.mesh.positions, indices: m.mesh.indices, ...(m.mesh.faceGroups ? { faceGroups: m.mesh.faceGroups } : {}) })));
  return geometry;
}
