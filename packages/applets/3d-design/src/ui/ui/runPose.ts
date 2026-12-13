// A run's frames over the design: the pose of every body at one frame, as the viewport poses them (pure).
import { solveAssembly, type AssemblyBody } from "@commandagi/3d-core/assembly";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { BodyTransform } from "@commandagi/3d-core/materials";
import type { SceneBodyKind } from "@commandagi/app-3d-design/sim/compile";
import type { RunBodyPose } from "../store/document";

type V3 = [number, number, number];
type Quat = [number, number, number, number];

/** The `body.<scene id>.<column>` columns of a simulation stream's frames (world/sim.js simLayout). */
const BODY_COLUMNS = ["x", "y", "z", "qx", "qy", "qz", "qw"] as const;
/** The joints the assembly solve places from one recorded value (a fixed joint has none: it holds the body as drawn). */
const VALUED = new Set(["revolute", "prismatic", "screw", "cylindrical", "fixed"]);

/** What a run's scene ids mean in this design, and the design the jointed bodies are solved in (Viewport `runDesign`). */
export interface RunDesign {
  /** Each scene body or particle set: the design body, what it became, its rest centre (mm) and, deformable, its rest vertices (mm). */
  bodies: Record<string, { bodyId: string; kind: SceneBodyKind; center: V3; vertices?: ArrayLike<number> }>;
  /** Each scene constraint: the design joint, the body it moves and the body it moves relative to (none: the world). */
  joints?: Record<string, { jointId: string; bodyId: string; relativeTo?: string }>;
  /** The design as drawn, and its rebuild's bodies: the assembly solve places the jointed bodies from the joints' values. */
  doc?: ThreeDDocument;
  assembly?: readonly AssemblyBody[];
}

/** A rigid motion x ↦ q x + t (mm). */
interface Motion {
  q: Quat;
  t: V3;
}
const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qConj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
function qRot(q: Quat, v: V3): V3 {
  const [x, y, z] = v;
  const tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
  return [x + q[3] * tx + q[1] * tz - q[2] * ty, y + q[3] * ty + q[2] * tx - q[0] * tz, z + q[3] * tz + q[0] * ty - q[1] * tx];
}
const apply = (m: Motion, x: V3): V3 => qRot(m.q, x).map((c, i) => c + m.t[i]!) as V3;
/** a after b. */
const compose = (a: Motion, b: Motion): Motion => ({ q: qMul(a.q, b.q), t: apply(a, b.t) });
/** A body's `bodyMeta` transform as x ↦ s q x + c (none: where it is drawn). */
function placementOf(t: BodyTransform | undefined): { q: Quat; c: V3 } {
  if (!t) return { q: [0, 0, 0, 1], c: [0, 0, 0] };
  const s = t.scale || 1;
  const turned = qRot(t.quaternion, t.pivot.map((p) => s * p) as V3);
  return { q: t.quaternion, c: t.position.map((p, i) => p - turned[i]!) as V3 };
}
/** The rigid motion from where `from` places a body to where `to` does (the same scale in both, as a solve keeps it). */
function motionBetween(to: BodyTransform | undefined, from: BodyTransform | undefined): Motion {
  const a = placementOf(to), b = placementOf(from);
  const q = qMul(a.q, qConj(b.q));
  return { q, t: a.c.map((c, i) => c - qRot(q, b.c)[i]!) as V3 };
}

/**
 * Where each body stood at frame `index`, as a translation DELTA from where it stood in the run's first frame (mm) and
 * a quaternion; a deformable body also as its vertices (mm, in the mesh's order). The run records metres in the scene's
 * frame; the first frame is the scene at rest (a launch records step 0 first), which is the rest the viewport poses from.
 *
 * A body a joint moves (revolute, prismatic, screw, cylindrical or fixed) is placed by the assembly solve
 * (`solveAssembly`) with each joint at its home plus the value the frame recorded for it (`joint.<constraint>.q`,
 * `.travel`), then carried by the body its chain hangs from: the world, or a body posed by its own columns. Every other
 * body stands where its own columns say. `joints` is each such joint's value at the frame, as the document states one
 * (radians, or millimetres for a prismatic joint). A body of the run that the design has no body for is named in
 * `unmapped`, and a joint the solve refuses in `refused`, never dropped silently.
 */
export function runPoseAt(
  fields: readonly string[],
  frames: readonly (readonly number[])[],
  index: number,
  design: RunDesign,
): { pose: RunBodyPose[]; unmapped: string[]; t: number; joints: RunJointValue[]; refused?: string } {
  const rest = frames[0];
  const now = frames[Math.min(Math.max(0, Math.floor(index)), frames.length - 1)];
  if (!rest || !now) return { pose: [], unmapped: [], t: 0, joints: [] };
  const column = new Map(fields.map((f, i) => [f, i]));
  const rigidScene = new Set<string>(), particleScene = new Set<string>();
  for (const f of fields) {
    const m = /^body\.(.+)\.x$/.exec(f);
    if (m) rigidScene.add(m[1]!);
    const p = /^part\.(.+)\.count$/.exec(f);
    if (p) particleScene.add(p[1]!);
  }
  const unmapped: string[] = [];
  // Each rigid body's motion since the first frame, by design body (x ↦ q (x − c) + c + d, in mm).
  const rigid = new Map<string, { pose: RunBodyPose; motion: Motion }>();
  for (const id of rigidScene) {
    const meta = design.bodies[id];
    const at = BODY_COLUMNS.map((k) => column.get(`body.${id}.${k}`));
    if (!meta || at.some((c) => c === undefined)) {
      unmapped.push(id);
      continue;
    }
    const [x, y, z, qx, qy, qz, qw] = at as number[];
    const d: V3 = [(now[x!]! - rest[x!]!) * 1000, (now[y!]! - rest[y!]!) * 1000, (now[z!]! - rest[z!]!) * 1000];
    const q: Quat = [now[qx!]!, now[qy!]!, now[qz!]!, now[qw!]!];
    const c = meta.center;
    const turned = qRot(q, c);
    rigid.set(meta.bodyId, {
      pose: { bodyId: meta.bodyId, position: d, quaternion: q },
      motion: { q, t: [c[0] + d[0] - turned[0], c[1] + d[1] - turned[1], c[2] + d[2] - turned[2]] },
    });
  }
  const jointed = jointedPoses(column, now, design, rigid);
  const pose: RunBodyPose[] = [];
  for (const [bodyId, r] of rigid) pose.push(jointed.poses.get(bodyId) ?? r.pose);
  for (const id of particleScene) {
    const meta = design.bodies[id];
    if (meta?.kind === "particles") {
      pose.push({ bodyId: meta.bodyId, position: [0, 0, 0], quaternion: [0, 0, 0, 1], grains: grainsAt(column, now, id) });
      continue;
    }
    if (!meta || (meta.kind !== "soft" && meta.kind !== "cloth") || !meta.vertices) {
      unmapped.push(id);
      continue;
    }
    pose.push({ bodyId: meta.bodyId, position: [0, 0, 0], quaternion: [0, 0, 0, 1], points: deformed(column, rest, now, id, meta.vertices) });
  }
  return { pose, unmapped, t: now[0] ?? 0, joints: jointed.values, ...(jointed.refused ? { refused: jointed.refused } : {}) };
}

/** A granular body's live grains at this frame (mm): the recorded slots up to the frame's count. */
function grainsAt(column: Map<string, number>, now: readonly number[], id: string): Float32Array {
  const alive = now[column.get(`part.${id}.count`) ?? -1] ?? 0;
  const out: number[] = [];
  for (let i = 0; i < alive; i++) {
    const at = column.get(`part.${id}.${i}.x`);
    if (at === undefined) break;
    out.push(now[at]! * 1000, now[at + 1]! * 1000, now[at + 2]! * 1000);
  }
  return Float32Array.from(out);
}

/** A joint's value at one frame of a run, as its document states one. */
export interface RunJointValue {
  jointId: string;
  value: number;
  unit: "rad" | "mm";
}

/** The poses of the bodies the joints move at this frame, solved from the joints' recorded values. */
function jointedPoses(
  column: Map<string, number>,
  now: readonly number[],
  design: RunDesign,
  rigid: Map<string, { pose: RunBodyPose; motion: Motion }>,
): { poses: Map<string, RunBodyPose>; values: RunJointValue[]; refused?: string } {
  const poses = new Map<string, RunBodyPose>();
  const values: RunJointValue[] = [];
  const doc = design.doc;
  const joints = doc?.dynamics?.joints ?? [];
  if (!doc || !design.joints || !joints.length) return { poses, values };
  // Each joint at its home plus what the frame recorded; its limits are left out, as the engine may stand a hair past one.
  const moves = new Map<string, string | undefined>();
  const valued = joints.map((j) => {
    const scene = Object.entries(design.joints!).find(([, m]) => m.jointId === j.id);
    if (!scene || !VALUED.has(j.kind)) return j;
    const [cid, m] = scene;
    if (j.kind === "fixed") {
      moves.set(m.bodyId, m.relativeTo);
      return j;
    }
    const q = now[column.get(`joint.${cid}.q`) ?? -1];
    const travel = j.kind === "cylindrical" ? now[column.get(`joint.${cid}.travel`) ?? -1] : 0;
    if (!Number.isFinite(q) || !Number.isFinite(travel)) return j;
    moves.set(m.bodyId, m.relativeTo);
    const home = (j.home ?? 0) + (j.kind === "prismatic" ? q! * 1000 : q!);
    values.push({ jointId: j.id, value: home, unit: j.kind === "prismatic" ? "mm" : "rad" });
    const { limits: _l, travel: _t, ...free } = j;
    return { ...free, home, ...(j.kind === "cylindrical" ? { homeTravel: (j.homeTravel ?? 0) + travel! * 1000 } : {}) };
  });
  const centre = new Map(Object.values(design.bodies).map((b) => [b.bodyId, b.center]));
  freeJointPoses(column, now, design, rigid, centre, poses, values);
  if (!moves.size) return { poses, values };
  const solved = solveAssembly({ ...doc, dynamics: { ...doc.dynamics, joints: valued } }, { bodies: design.assembly ?? [] });
  if (solved.refused) return { poses, values, refused: solved.refused.message };
  const drawn = (id: string) => doc.bodyMeta?.[id]?.transform;
  const placed = (id: string) => solved.doc.bodyMeta?.[id]?.transform;
  // A jointed body moves as the solve places it relative to where it is drawn, carried by the root its chain hangs
  // from: the world (the solve's placement is the world's), or a body posed by its own columns, which the solve held as
  // drawn (or put elsewhere, when a joint above it moved), so its own motion applies after undoing the solve's.
  const rootOf = (id: string): string | undefined => {
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at !== undefined && moves.has(at) && !seen.has(at)) {
      seen.add(at);
      at = moves.get(at);
    }
    return at;
  };
  const motionOf = (id: string): Motion => {
    const root = rootOf(id);
    const own = motionBetween(placed(id), drawn(id));
    if (root === undefined) return own;
    const carried = compose(rigid.get(root)?.motion ?? { q: [0, 0, 0, 1], t: [0, 0, 0] }, motionBetween(drawn(root), placed(root)));
    return compose(carried, own);
  };
  for (const id of moves.keys()) {
    const c = centre.get(id);
    if (!c) continue;
    const m = motionOf(id);
    const to = apply(m, c);
    poses.set(id, { bodyId: id, position: [to[0] - c[0], to[1] - c[1], to[2] - c[2]], quaternion: m.q });
  }
  return { poses, values };
}

/**
 * The spherical, universal and planar joints, which the assembly solve has no one value for: the body turns about the
 * joint's anchor by the recorded rotation (a planar joint also slides by the recorded offset), carried by the body it is
 * relative to. The run's first frame is the design as drawn, so the recorded values are the motion from it.
 */
function freeJointPoses(
  column: Map<string, number>,
  now: readonly number[],
  design: RunDesign,
  rigid: Map<string, { pose: RunBodyPose; motion: Motion }>,
  centre: Map<string, V3>,
  poses: Map<string, RunBodyPose>,
  values: RunJointValue[],
): void {
  const free = (design.doc?.dynamics?.joints ?? []).filter((j) => j.kind === "spherical" || j.kind === "universal" || j.kind === "planar");
  const todo = free.flatMap((j) => {
    const entry = Object.entries(design.joints ?? {}).find(([, m]) => m.jointId === j.id);
    return entry ? [{ j, cid: entry[0], m: entry[1] }] : [];
  });
  const motionOfBody = (id: string | undefined): Motion | null => {
    const identity: Motion = { q: [0, 0, 0, 1], t: [0, 0, 0] };
    if (id === undefined) return identity;
    const p = poses.get(id) ?? rigid.get(id)?.pose;
    const c = centre.get(id);
    if (!p) return todo.some((x) => x.m.bodyId === id) ? null : identity;
    if (!c) return identity;
    const turned = qRot(p.quaternion, c);
    return { q: p.quaternion, t: [c[0] + p.position[0] - turned[0], c[1] + p.position[1] - turned[1], c[2] + p.position[2] - turned[2]] };
  };
  const pending = [...todo];
  while (pending.length) {
    const before = pending.length;
    for (const x of [...pending]) {
      const { j, cid, m } = x;
      const c = centre.get(m.bodyId);
      const parent = motionOfBody(m.relativeTo);
      const col = (k: string) => now[column.get(`joint.${cid}.${k}`) ?? -1]!;
      if (!c) {
        pending.splice(pending.indexOf(x), 1);
        continue;
      }
      if (!parent) continue; // waits for the body it is relative to
      if (!Number.isFinite(col(j.kind === "planar" ? "x" : "qw"))) {
        pending.splice(pending.indexOf(x), 1); // not known: the body stays where its columns put it
        continue;
      }
      let q: Quat, slide: V3 = [0, 0, 0], value: number;
      if (j.kind === "planar") {
        const turn = col("turn"), a = normalised((j.axis ?? [0, 0, 1]) as V3), s = Math.sin(turn / 2);
        q = [a[0] * s, a[1] * s, a[2] * s, Math.cos(turn / 2)];
        slide = [col("x") * 1000, col("y") * 1000, col("z") * 1000];
        value = turn;
      } else {
        q = [col("qx"), col("qy"), col("qz"), col("qw")];
        value = 2 * Math.acos(Math.min(1, Math.abs(q[3])));
      }
      const anchor = j.anchor as V3, turnedAnchor = qRot(q, anchor);
      const own: Motion = { q, t: [anchor[0] - turnedAnchor[0] + slide[0], anchor[1] - turnedAnchor[1] + slide[1], anchor[2] - turnedAnchor[2] + slide[2]] };
      const mo = compose(parent, own), to = apply(mo, c);
      poses.set(m.bodyId, { bodyId: m.bodyId, position: [to[0] - c[0], to[1] - c[1], to[2] - c[2]], quaternion: mo.q });
      values.push({ jointId: j.id, value, unit: "rad" });
      pending.splice(pending.indexOf(x), 1);
    }
    if (pending.length === before) break;
  }
}
const normalised = (v: V3): V3 => {
  const n = Math.hypot(...v) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

/**
 * A deformable body's vertices at this frame (mm): each vertex moved as its recorded particle moved since the first
 * frame. A body recorded every n-th vertex (`record: { every: n }`) moves each vertex as the nearest recorded one.
 */
function deformed(
  column: Map<string, number>,
  rest: readonly number[],
  now: readonly number[],
  id: string,
  vertices: ArrayLike<number>,
): Float32Array {
  const n = vertices.length / 3;
  let slots = 0;
  while (column.has(`part.${id}.${slots}.x`)) slots++;
  const every = slots ? Math.ceil(n / slots) : 1;
  const sample = nearestSamples(vertices, every);
  const out = new Float32Array(vertices.length);
  for (let i = 0; i < n; i++) {
    const at = column.get(`part.${id}.${sample[i]}.x`);
    for (let d = 0; d < 3; d++) out[3 * i + d] = vertices[3 * i + d]! + (at === undefined ? 0 : (now[at + d]! - rest[at + d]!) * 1000);
  }
  return out;
}
/** For each vertex, the recorded slot (every `every`-th vertex) nearest it at rest. */
function nearestSamples(v: ArrayLike<number>, every: number): Int32Array {
  const n = v.length / 3, out = new Int32Array(n);
  if (every === 1) {
    for (let i = 0; i < n; i++) out[i] = i;
    return out;
  }
  for (let i = 0; i < n; i++) {
    let best = 0, bestD = Infinity;
    for (let k = 0; k * every < n; k++) {
      const j = k * every, dx = v[3 * i]! - v[3 * j]!, dy = v[3 * i + 1]! - v[3 * j + 1]!, dz = v[3 * i + 2]! - v[3 * j + 2]!;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) [best, bestD] = [k, d];
    }
    out[i] = best;
  }
  return out;
}
