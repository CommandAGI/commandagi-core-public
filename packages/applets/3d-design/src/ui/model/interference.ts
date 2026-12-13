/**
 * THE KERNEL'S HALF OF THE INTERFERENCE AND CLEARANCE QUERY (`@commandagi/3d-core/interference` says what it means).
 *
 * Every pair of a rebuild's bodies is compared, exactly: the volume the two share is their boolean intersection's,
 * and the distance between two that share none is the kernel's minimum distance. A pair whose boxes are farther apart
 * than the clearance is answered from the boxes, without the boolean. A body of many faces meets the others through its
 * pieces near them (`./body-pieces.ts`).
 */
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import { bodyName } from "@commandagi/3d-core/body-names";
import {
  SHARED_VOLUME_FLOOR,
  moveThreadZone,
  threadRing,
  type InterferenceReport,
  type ThreadZone,
} from "@commandagi/3d-core/interference";
import { boxGap, boxMoved, rigidAxisAngle, rigidPlacement, runSweep, type Rigid, type SweepMeasure, type SweepRequest } from "@commandagi/3d-core/joint-sweep";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { bodyPieces } from "./body-pieces";

export interface InterferenceOptions {
  /** Also report pairs that share no volume and are nearer than this. Left out: only shared volume. @unit mm */
  clearance?: number;
  /** Compare only these bodies (by id). Left out: every body. */
  bodies?: string[];
  /** Measure the distance only of pairs with one of these bodies (by id). Left out: of every pair. */
  near?: string[];
}

interface Built {
  occ: OccApi;
  doc: ThreeDDocument;
  bodies: { id: string; shape: ShapeHandle; featureIds: string[] }[];
  threads: ThreadZone[];
}

/** The ring a thread occupies, as a solid: a little wider and longer than the thread, so its faces lie on no part's. */
function ringSolid(occ: OccApi, zone: ThreadZone): ShapeHandle {
  const slack = 0.01;
  const { inner, outer } = threadRing(zone);
  const start = V.sub(zone.axisPoint, V.scale(zone.axisDir, zone.pitch));
  const length = zone.length + 2 * zone.pitch;
  const tube = occ.makeCylinder(start, zone.axisDir, outer + slack, length);
  return inner - slack > 1e-6 ? occ.cut(tube, occ.makeCylinder(start, zone.axisDir, inner - slack, length)) : tube;
}

const volumeOf = (occ: OccApi, shape: ShapeHandle) => (occ.getSolids(shape).length ? occ.getVolume(shape) : 0);

type Box = { min: Vec3; max: Vec3 };
type Placed = { id: string; shape: ShapeHandle; box: Box };

/** What one pair is: apart, sharing volume (in a thread or not), near (with `clearance`), or not measured. */
type PairMeasure =
  | { kind: "apart" }
  | { kind: "shared"; volume: number; outsideThreads: number; threads: string[]; bounds: Box }
  | { kind: "near"; distance: number; points: { a: Vec3; b: Vec3 } }
  | { kind: "unmeasured"; reason: string };

/**
 * One pair, exactly: the volume the two share and the part of it outside the threads of either, else (with a
 * clearance, and `distance`) the distance between them when it is within the clearance. A pair whose boxes are farther
 * apart than the clearance is answered from the boxes.
 */
function measurePair(occ: OccApi, a: Placed, b: Placed, threads: readonly ThreadZone[], clearance: number | null, distance: boolean, pieces: ReturnType<typeof bodyPieces>): PairMeasure {
  const gap = boxGap(a.box, b.box);
  if (gap > (clearance ?? 0)) return { kind: "apart" };
  const shared = gap > 0 ? null : pieces.common(a.shape, b.shape, [a.box, b.box]);
  const volume = shared === null ? 0 : volumeOf(occ, shared);
  if (shared !== null && volume > SHARED_VOLUME_FLOOR) {
    const zones = threads.filter((z) => z.body === a.id || z.body === b.id);
    let outside = shared;
    for (const zone of zones) outside = occ.cut(outside, ringSolid(occ, zone));
    const outsideThreads = zones.length ? volumeOf(occ, outside) : volume;
    return { kind: "shared", volume, outsideThreads, threads: zones.map((z) => z.feature), bounds: occ.getBoundingBox(shared) as Box };
  }
  if (clearance === null || !distance) return { kind: "apart" };
  // A pair the kernel cannot measure (two faces a few micrometres from coincident) is that pair's answer, not the
  // whole report's.
  try {
    const d = occ.measureDistance(a.shape, b.shape);
    if (d > clearance) return { kind: "apart" };
    const nearest = occ.getClosestPoints(a.shape, b.shape);
    return { kind: "near", distance: d, points: { a: nearest.point1, b: nearest.point2 } };
  } catch (e) {
    return { kind: "unmeasured", reason: e instanceof Error ? e.message : String(e) };
  }
}

/** What a caller measured of each body already (`./check-geometry.ts`), by its id: the exact box and the volume. */
export type KnownBodies = ReadonlyMap<string, { bounds: Box; volume: number }>;

/**
 * Every pair of bodies that shares volume (a clash, or an engagement in a thread) or is nearer than the clearance.
 * `pieces`: the run's cut bodies, when the caller also intersects them. `known`: each body's exact box and volume, when
 * the caller has them (the kernel's exact box of a body with blends costs about a quarter of a second).
 */
export function interference(built: Built, options: InterferenceOptions = {}, pieces = bodyPieces(built.occ), known?: KnownBodies): InterferenceReport {
  const { occ, doc } = built;
  const clearance = options.clearance ?? null;
  if (clearance !== null && !(Number.isFinite(clearance) && clearance >= 0)) throw new Error("clearance is a distance in millimetres, 0 or more");
  const unknown = (options.bodies ?? []).filter((id) => !built.bodies.some((b) => b.id === id));
  if (unknown.length) throw new Error(`no such body: ${unknown.join(", ")} (the build has ${built.bodies.map((b) => b.id).join(", ") || "none"})`);
  const bodies = (options.bodies ? built.bodies.filter((b) => options.bodies!.includes(b.id)) : built.bodies).map((b) => ({
    ...b,
    name: bodyName(doc, b),
    box: known?.get(b.id)?.bounds ?? (occ.getBoundingBox(b.shape) as { min: Vec3; max: Vec3 }),
  }));
  const report: InterferenceReport = {
    bodies: bodies.map((b) => ({ id: b.id, name: b.name, volume: known?.get(b.id)?.volume ?? occ.getVolume(b.shape) })),
    clashes: [],
    engagements: [],
    close: [],
    unmeasured: [],
    clearance,
    pairs: 0,
  };
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i]!, b = bodies[j]!;
      report.pairs++;
      const pair = { a: { id: a.id, name: a.name }, b: { id: b.id, name: b.name } };
      const m = measurePair(occ, a, b, built.threads, clearance, !options.near || options.near.includes(a.id) || options.near.includes(b.id), pieces);
      if (m.kind === "shared") {
        if (m.threads.length && m.outsideThreads <= SHARED_VOLUME_FLOOR) report.engagements.push({ ...pair, volume: m.volume, threads: m.threads });
        else report.clashes.push({ ...pair, volume: m.volume, outsideThreads: m.outsideThreads, bounds: m.bounds });
      } else if (m.kind === "near") report.close.push({ ...pair, distance: m.distance, points: m.points });
      else if (m.kind === "unmeasured") report.unmeasured.push({ ...pair, reason: m.reason });
    }
  }
  return report;
}

/**
 * One swept check (`@commandagi/3d-core/joint-sweep` runs it): the kernel's half measures a pair at a pose. A body
 * moved to a pose is made once per motion; the still bodies keep their pieces.
 */
export function sweptInterference(built: Built, req: SweepRequest, pieces = bodyPieces(built.occ), known?: KnownBodies): SweepMeasure {
  const { occ, doc } = built;
  const byId = new Map(built.bodies.map((b) => [b.id, b]));
  const boxes = new Map(built.bodies.map((b) => [b.id, known?.get(b.id)?.bounds ?? (occ.getBoundingBox(b.shape) as Box)]));
  const names = new Map(built.bodies.map((b) => [b.id, bodyName(doc, b)]));
  const near = "near" in req.judge ? req.judge.near : null;
  const still = (m: Rigid) => m.r[0] === 1 && m.r[4] === 1 && m.r[8] === 1 && m.t.every((v) => v === 0);
  const made = new Map<string, Placed>();
  const placed = (id: string, m: Rigid): Placed => {
    if (still(m)) return { id, shape: byId.get(id)!.shape, box: boxes.get(id)! };
    const key = `${id}|${m.r.map((v) => v.toFixed(12)).join(",")}|${m.t.map((v) => v.toFixed(9)).join(",")}`;
    let p = made.get(key);
    if (p) return p;
    const { axis, angle } = rigidAxisAngle(m);
    const turned = angle > 1e-12 ? occ.rotate(byId.get(id)!.shape, [0, 0, 0], axis, angle) : byId.get(id)!.shape;
    const shape = occ.translate(turned, m.t);
    // The moved source box conservatively bounds the rotated shape without paying BRepBndLib::AddOptimal at every pose.
    p = { id, shape, box: boxMoved(boxes.get(id)!, m) };
    // A long sweep makes many poses: keep the newest several hundred.
    if (made.size > 1200) made.delete(made.keys().next().value!);
    made.set(key, p);
    return p;
  };
  const threadsAt = (a: string, b: string, ma: Rigid, mb: Rigid) =>
    built.threads
      .filter((z) => z.body === a || z.body === b)
      .map((z) => (z.body === a && !still(ma) ? moveThreadZone(z, rigidPlacement(ma)) : z.body === b && !still(mb) ? moveThreadZone(z, rigidPlacement(mb)) : z));
  // What a measure says when the pair is not in the state: its distance, where the kernel computed it.
  const out = (r: ReturnType<typeof measurePair>) => (r.kind === "near" ? { kind: "out" as const, distance: r.distance } : r.kind === "shared" ? { kind: "out" as const, distance: 0 } : { kind: "out" as const });
  return runSweep(req, boxes, names, {
    judge(a, b, ma, mb) {
      const r = measurePair(occ, placed(a, ma), placed(b, mb), threadsAt(a, b, ma, mb), near, near !== null, pieces);
      if (r.kind === "unmeasured") return { kind: "unmeasured", reason: r.reason };
      if ("clash" in req.judge) return r.kind === "shared" && r.outsideThreads > req.judge.clash ? { kind: "in", sample: { volume: r.volume, outsideThreads: r.outsideThreads, bounds: r.bounds } } : out(r);
      return r.kind === "near" && r.distance > 1e-6 && r.distance < req.judge.near ? { kind: "in", sample: { distance: r.distance, points: r.points } } : out(r);
    },
    distance(a, b, ma, mb) {
      try {
        return occ.measureDistance(placed(a, ma).shape, placed(b, mb).shape);
      } catch {
        return null;
      }
    },
  });
}
