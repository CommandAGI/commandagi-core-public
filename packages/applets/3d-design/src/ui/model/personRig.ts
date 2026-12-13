/**
 * A placed person's rig as an armature of the 3D app's rigging tools (docs/formats.md § a person in the scene, "Its
 * rig in the rigging tools"). A person is a robot of the file's scene slot (./personPlacement); its rig is its
 * definition's links, one bone per link, each at the joint where the person's look puts it (world/sim-bodies.js
 * lookFrames: the point the sim's lowering anchors that joint at). The armature is derived, never written: the
 * definition and the placement are its source, so it is named by the person's id and its bones by `<id>/<node>`. A
 * pose of it is what the rigging tools write of any armature (bone tracks of the file's animation), held to the
 * turns its joints declare (the joint's axis and its further turns `dofs`, each in its range); its skin follows the
 * pose through the bodies each bone moves (world/sim-mesh.js poseSkinned, posed by `personBodyPoser`).
 */
import type { Vec3 } from "@commandagi/3d-core/kernel/geom";
import { boneBindLocalFrame, type Armature, type Bone, type BonePose, type Mat4 } from "@commandagi/3d-core/rig";
import { bodyId, floatingDynamics, lookFrames, resolveLook } from "@commandagi/world/sim-bodies.js";

/** One turn a joint allows: about `axis` (world, unit), between `min` and `max` radians from where it rests. */
export interface PersonTurn {
  name: string;
  axis: Vec3;
  min: number;
  max: number;
}

export interface PersonRig {
  /** The person's id in the scene: its armature's id too. */
  id: string;
  armature: Armature;
  /** Bone id → its joint's turns; null: the floating base, which turns and moves freely; []: a joint that does not turn. */
  turns: Record<string, PersonTurn[] | null>;
  /** Bone id → the scene body it moves (its link's own body), absent for a link that a body above carries. */
  bodies: Record<string, string>;
}

/** A scene robot as the scene slot declares it. */
export interface PersonEntry {
  id: string;
  device: string;
  at?: number[];
  yaw?: number;
  look?: unknown;
}

interface Link {
  node: string;
  parent?: string;
  joint?: { name?: string; axis?: number[]; origin_mm: number[]; home?: number; dofs?: { name: string; axis: number[] }[] };
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The rig of a scene robot whose definition is a person's (its base floats and it declares a look), or null. Bone
 * heads are where the look's body puts each joint, in the document's frame (mm), the robot placed at `at` (metres)
 * and turned by `yaw` as the compile places its bodies.
 */
export function personRig(entry: PersonEntry, definition: unknown): PersonRig | null {
  const dyn = floatingDynamics(definition);
  if (!dyn?.look) return null;
  const links = ((definition as { links?: Link[] }).links ?? []);
  const byNode = new Map(links.map((l) => [l.node, l]));
  const look = resolveLook(dyn, entry.look, `robot ${entry.id}`, entry.id);
  const F = lookFrames(definition, look);
  const own = new Map(((dyn.bodies ?? []) as { node: string; com_mm: number[] }[]).map((b) => [b.node, b]));
  const yaw = entry.yaw ?? 0, c = Math.cos(yaw), s = Math.sin(yaw), at0 = (entry.at ?? [0, 0, 0]) as Vec3;
  const turn = (p: Vec3): Vec3 => [c * p[0] - s * p[1], s * p[0] + c * p[1], p[2]];
  const placed = (p: Vec3): Vec3 => scale(add(at0, turn(p)), 1000).map(r3) as Vec3;
  // Where each link's joint is for this look (model frame, metres): as the sim's lowering anchors its constraint.
  const jointAt = (l: Link): Vec3 => {
    if (l.joint && l.parent !== undefined) return F.point(l.parent, l.joint.origin_mm.map((v) => v / 1000)) as Vec3;
    const com = own.get(l.node)?.com_mm;
    return F.point(l.node, (com ?? [0, 0, 0]).map((v) => v / 1000)) as Vec3;
  };
  const range = (name: string | undefined, home = 0): [number, number] | null => {
    const dj = name ? (dyn.joints?.[name] as { range_rad?: number[]; continuous?: boolean } | undefined) : undefined;
    if (!dj) return null;
    if (dj.continuous) return [-Math.PI, Math.PI];
    const h = (home * Math.PI) / 180;
    return [(dj.range_rad?.[0] ?? 0) - h, (dj.range_rad?.[1] ?? 0) - h];
  };
  const boneOf = (node: string) => `${entry.id}/${node}`;
  const bones: Bone[] = [], turns: PersonRig["turns"] = {}, bodies: PersonRig["bodies"] = {};
  for (const l of links) {
    const head = jointAt(l);
    const kid = links.find((k) => k.parent === l.node && k.joint);
    const com = own.get(l.node)?.com_mm;
    // A bone ends at its first child's joint; a segment that ends nowhere (a hand, a foot, the head) twice as far as its centre.
    const tail = kid ? jointAt(kid) : com ? add(head, scale(sub(F.point(l.node, com.map((v) => v / 1000)) as Vec3, head), 2)) : add(head, [0, 0, 0.1]);
    const id = boneOf(l.node);
    bones.push({ id, name: l.node, ...(l.parent !== undefined && byNode.has(l.parent) ? { parent: boneOf(l.parent) } : {}), head: placed(head), tail: placed(tail) });
    if (own.has(l.node)) bodies[id] = bodyId(entry.id, l.node);
    if (l.parent === undefined || !byNode.has(l.parent)) {
      turns[id] = null;
      continue;
    }
    const j = l.joint, list: PersonTurn[] = [];
    const main = j?.axis && range(j.name, j.home);
    if (j?.axis && main) list.push({ name: j.name!, axis: unit(turn(j.axis as Vec3)), min: main[0], max: main[1] });
    for (const d of j?.dofs ?? []) {
      const r = range(d.name);
      if (r) list.push({ name: d.name, axis: unit(turn(d.axis as Vec3)), min: r[0], max: r[1] });
    }
    turns[id] = list;
  }
  return { id: entry.id, armature: { id: entry.id, name: entry.id, bones }, turns, bodies };
}

// ── 3×3 rotations, row-major ────────────────────────────────────────────────────────────────────────────────────────
type M3 = number[];
const DEG = Math.PI / 180;
const mul = (a: M3, b: M3): M3 => [0, 1, 2].flatMap((r) => [0, 1, 2].map((k) => a[3 * r]! * b[k]! + a[3 * r + 1]! * b[3 + k]! + a[3 * r + 2]! * b[6 + k]!));
const tr = (a: M3): M3 => [a[0]!, a[3]!, a[6]!, a[1]!, a[4]!, a[7]!, a[2]!, a[5]!, a[8]!];
/** Columns x, y, z → the matrix with them as columns. */
const cols = (x: Vec3, y: Vec3, z: Vec3): M3 => [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
/** Euler XYZ (radians), R = Rx · Ry · Rz: the rigging tools' convention (3d-core/rig.ts). */
function euler(rx: number, ry: number, rz: number): M3 {
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  return cols([cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz], [-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz], [sy, -sx * cy, cx * cy]);
}
function eulerOf(m: M3): [number, number, number] {
  const ry = Math.asin(Math.max(-1, Math.min(1, m[2]!)));
  if (Math.abs(m[2]!) < 0.9999999) return [Math.atan2(-m[5]!, m[8]!), ry, Math.atan2(-m[1]!, m[0]!)];
  return [Math.atan2(m[7]!, m[4]!), ry, 0];
}
/** A turn of `angle` radians about the unit `axis`. */
function rodrigues(axis: Vec3, angle: number): M3 {
  const [x, y, z] = axis, C = Math.cos(angle), S = Math.sin(angle), t = 1 - C;
  return [t * x * x + C, t * x * y - S * z, t * x * z + S * y, t * x * y + S * z, t * y * y + C, t * y * z - S * x, t * x * z - S * y, t * y * z + S * x, t * z * z + C];
}
const bindRotation = (bone: Bone): M3 => {
  const f = boneBindLocalFrame(bone);
  return cols([f[0]!, f[1]!, f[2]!], [f[4]!, f[5]!, f[6]!], [f[8]!, f[9]!, f[10]!]);
};

/**
 * A bone's pose held to its joint: its turn (the bone-local Euler XYZ of the rigging tools, degrees) as successive turns
 * about the joint's axis and its further turns, each kept in its range; an axis the joint lacks does not turn. A
 * jointed bone does not slide (no `pos`); the floating base turns and moves freely. A bone of no person passes as given.
 */
export function clampPersonPose(rig: PersonRig, boneId: string, pose: BonePose): BonePose {
  const turns = rig.turns[boneId];
  if (turns === undefined || turns === null) return pose;
  const bone = rig.armature.bones.find((b) => b.id === boneId);
  if (!bone || !turns.length) return { rot: [0, 0, 0] };
  const rot = pose.rot ?? [0, 0, 0];
  // The bone's turn in the document's axes (about its head, from where it rests on its parent).
  const B = bindRotation(bone), world = mul(mul(B, euler(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG)), tr(B));
  if (turns.length === 1) {
    // A hinge keeps the part of the turn about its axis (the twist of a swing-twist split), held to its range.
    const { min, max, axis } = turns[0]!, q = quatOf(world), along = q[0]! * axis[0] + q[1]! * axis[1] + q[2]! * axis[2];
    const angle = Math.max(min, Math.min(max, 2 * Math.atan2(along, q[3]!)));
    const wrapped = angle > Math.PI ? angle - 2 * Math.PI : angle;
    const held = rodrigues(axis, wrapped);
    return { rot: eulerOf(mul(mul(tr(B), held), B)).map((a) => Math.round((a / DEG) * 1e4) / 1e4 + 0) as [number, number, number] };
  }
  // The joint's axes as a right-handed frame: its axis, its first further turn made square to it, and their cross.
  const e1 = turns[0]!.axis;
  let e2: Vec3;
  if (turns[1]) e2 = unit(sub(turns[1].axis, scale(e1, dot(turns[1].axis, e1))));
  else e2 = unit(cross(e1, Math.abs(e1[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const e3 = cross(e1, e2), A = cols(e1, e2, e3);
  const sign3 = turns[2] && dot(turns[2].axis, e3) < 0 ? -1 : 1;
  const limits: [number, number][] = [
    [turns[0]!.min, turns[0]!.max],
    turns[1] ? [turns[1].min, turns[1].max] : [0, 0],
    turns[2] ? (sign3 > 0 ? [turns[2].min, turns[2].max] : [-turns[2].max, -turns[2].min]) : [0, 0],
  ];
  // A turn has two sets of angles (the second past a quarter turn about the middle axis): the one its ranges keep most of.
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const [x, y, z] = eulerOf(mul(mul(tr(A), world), A));
  const outside = (set: number[]) => set.reduce((t, a, i) => t + Math.max(0, limits[i]![0] - a, a - limits[i]![1]), 0);
  const sets = [[x, y, z], [wrap(x + Math.PI), wrap(Math.PI - y), wrap(z + Math.PI)]];
  const best = outside(sets[1]!) < outside(sets[0]!) ? sets[1]! : sets[0]!;
  const angles = best.map((a, i) => Math.max(limits[i]![0], Math.min(limits[i]![1], a)));
  const held = mul(mul(A, euler(angles[0]!, angles[1]!, angles[2]!)), tr(A));
  const local = eulerOf(mul(mul(tr(B), held), B)).map((a) => Math.round((a / DEG) * 1e4) / 1e4 + 0) as [number, number, number];
  return { rot: local };
}

/** Every bone of a pose held to its joint (`clampPersonPose`); bones the rig lacks are left out. */
export function clampPersonArmaturePose(rig: PersonRig, pose: Record<string, BonePose>): Record<string, BonePose> {
  const out: Record<string, BonePose> = {};
  for (const [id, p] of Object.entries(pose)) if (id in rig.turns) out[id] = clampPersonPose(rig, id, p);
  return out;
}

/** A body's pose: position (metres) and quaternion [x, y, z, w]. */
export interface BodyPose {
  p: number[];
  q: number[];
}

function quatOf(m: M3): number[] {
  const t = m[0]! + m[4]! + m[8]!;
  let x, y, z, w;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    w = s / 4; x = (m[7]! - m[5]!) / s; y = (m[2]! - m[6]!) / s; z = (m[3]! - m[1]!) / s;
  } else if (m[0]! > m[4]! && m[0]! > m[8]!) {
    const s = Math.sqrt(1 + m[0]! - m[4]! - m[8]!) * 2;
    w = (m[7]! - m[5]!) / s; x = s / 4; y = (m[1]! + m[3]!) / s; z = (m[2]! + m[6]!) / s;
  } else if (m[4]! > m[8]!) {
    const s = Math.sqrt(1 + m[4]! - m[0]! - m[8]!) * 2;
    w = (m[2]! - m[6]!) / s; x = (m[1]! + m[3]!) / s; y = s / 4; z = (m[5]! + m[7]!) / s;
  } else {
    const s = Math.sqrt(1 + m[8]! - m[0]! - m[4]!) * 2;
    w = (m[3]! - m[1]!) / s; x = (m[2]! + m[6]!) / s; y = (m[5]! + m[7]!) / s; z = s / 4;
  }
  return [x, y, z, w];
}
const qmul = (a: number[], b: number[]) => [
  a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
  a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
  a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
  a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];

/**
 * What poses the person's bodies from its bones: `matrices` the rigging tools' skinning matrices of its armature
 * (3d-core/rig.ts skinMatrices, mm, index-aligned to its bones). → (body id, its starting pose) → where the pose puts
 * that body, or null for a body no bone of the rig moves. world/sim-mesh.js poseSkinned takes it as `poseOf`.
 */
export function personBodyPoser(rig: PersonRig, matrices: Mat4[]): (body: string, start: BodyPose) => BodyPose | null {
  const index = new Map<string, number>();
  rig.armature.bones.forEach((b, i) => {
    const body = rig.bodies[b.id];
    if (body) index.set(body, i);
  });
  return (body, start) => {
    const i = index.get(body), M = i === undefined ? null : matrices[i];
    if (!M) return null;
    const p = start.p.map((v) => v * 1000);
    const R = [M[0]!, M[4]!, M[8]!, M[1]!, M[5]!, M[9]!, M[2]!, M[6]!, M[10]!];
    return {
      p: [0, 1, 2].map((r) => (R[3 * r]! * p[0]! + R[3 * r + 1]! * p[1]! + R[3 * r + 2]! * p[2]! + M[12 + r]!) / 1000),
      q: qmul(quatOf(R), start.q),
    };
  };
}
