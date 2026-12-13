/**
 * INTERFERENCE AND CLEARANCE BETWEEN THE BODIES OF A DOCUMENT (docs/formats.md § interference and clearance).
 *
 * The question a designer asks of an assembly before it is made: which parts occupy the same space, and which are
 * nearer than they may be. One call answers it for every pair of bodies. This module holds what the answer is (plain
 * data) and the one rule that needs no kernel; the kernel's half is `app-3d-design` `ui/model/interference.ts`.
 *
 * ── A THREAD IN A TAPPED HOLE IS NOT A CLASH, AND ONLY A DECLARED THREAD SAYS SO ─────────────────────────────────
 * A screw is drawn at its major diameter and its hole at the tap drill's, so the two share a ring of volume by
 * design. Nothing in the two solids tells that ring from a shaft forced through a plate. The document does: a
 * `thread` feature on the hole (`internal`) or on the screw. So a pair's shared volume is an ENGAGEMENT when all of it
 * lies in the zone of a thread of either body: the ring between the thread's crest and its root, over its threaded
 * length. Any shared volume outside every such ring is a CLASH. A screw longer than its thread, a pin in a plain
 * hole, a screw one size too large: each is a clash, with the volume that lies outside.
 *
 * Pure: no kernel, no DOM.
 */
import type { Vec3 } from "./observation";

/** Where a `thread` feature cut: a helix about an axis, in model coordinates. */
export interface ThreadZone {
  /** The body it cut (the feature that made it, or a placed part's id). */
  body: string;
  /** The thread feature (`<placed part>/<feature>` for a part's own thread). */
  feature: string;
  /** Where the thread starts, on its axis. */
  axisPoint: Vec3;
  /** The way it runs, unit length. */
  axisDir: Vec3;
  /** The radius of the face it was cut in: a tapped hole's bore, a screw's major radius. @unit mm */
  radius: number;
  /** How far the groove goes radially: outward from a hole's bore, inward from a screw's surface. @unit mm */
  depth: number;
  /** @unit mm */
  pitch: number;
  /** The threaded length along the axis. @unit mm */
  length: number;
  /** A tapped hole (true) or a screw (false). */
  internal: boolean;
}

/** The inner and outer radius of the ring a thread occupies: bore to root for a hole, root to crest for a screw. */
export function threadRing(zone: ThreadZone): { inner: number; outer: number } {
  return zone.internal ? { inner: zone.radius, outer: zone.radius + zone.depth } : { inner: Math.max(0, zone.radius - zone.depth), outer: zone.radius };
}

function rotate(q: readonly [number, number, number, number], v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const len = Math.hypot(x, y, z, w) || 1;
  const [qx, qy, qz, qw] = [x / len, y / len, z / len, w / len];
  // v + 2w(q × v) + 2 q × (q × v)
  const cx = qy * v[2] - qz * v[1], cy = qz * v[0] - qx * v[2], cz = qx * v[1] - qy * v[0];
  return [
    v[0] + 2 * (qw * cx + qy * cz - qz * cy),
    v[1] + 2 * (qw * cy + qz * cx - qx * cz),
    v[2] + 2 * (qw * cz + qx * cy - qy * cx),
  ];
}

/** A thread zone moved as its body is placed: about the pivot, scaled, turned, then moved (a body's placement). */
export function moveThreadZone(
  zone: ThreadZone,
  t: { position: readonly number[]; quaternion: readonly number[]; scale?: number; pivot?: readonly number[] },
): ThreadZone {
  const s = t.scale && Math.abs(t.scale - 1) > 1e-9 ? t.scale : 1;
  const pivot = t.pivot ?? [0, 0, 0];
  const q = t.quaternion as unknown as [number, number, number, number];
  const p = rotate(q, [(zone.axisPoint[0] - pivot[0]!) * s, (zone.axisPoint[1] - pivot[1]!) * s, (zone.axisPoint[2] - pivot[2]!) * s]);
  return {
    ...zone,
    axisPoint: [p[0] + t.position[0]!, p[1] + t.position[1]!, p[2] + t.position[2]!],
    axisDir: rotate(q, zone.axisDir),
    radius: zone.radius * s,
    depth: zone.depth * s,
    pitch: zone.pitch * s,
    length: zone.length * s,
  };
}

/** A hole feature's cut moved as its body is placed, as `moveThreadZone` moves a thread. */
export function moveHoleCut<H extends { centres: Vec3[]; axis: Vec3; diameter: number; depth?: number; headDiameter?: number; headDepth?: number }>(
  hole: H,
  t: { position: readonly number[]; quaternion: readonly number[]; scale?: number; pivot?: readonly number[] },
): H {
  const s = t.scale && Math.abs(t.scale - 1) > 1e-9 ? t.scale : 1;
  const pivot = t.pivot ?? [0, 0, 0];
  const q = t.quaternion as unknown as [number, number, number, number];
  const at = (c: Vec3): Vec3 => {
    const p = rotate(q, [(c[0] - pivot[0]!) * s, (c[1] - pivot[1]!) * s, (c[2] - pivot[2]!) * s]);
    return [p[0] + t.position[0]!, p[1] + t.position[1]!, p[2] + t.position[2]!];
  };
  return {
    ...hole,
    centres: hole.centres.map(at),
    axis: rotate(q, hole.axis),
    diameter: hole.diameter * s,
    ...(hole.depth !== undefined ? { depth: hole.depth * s } : {}),
    ...(hole.headDiameter !== undefined ? { headDiameter: hole.headDiameter * s } : {}),
    ...(hole.headDepth !== undefined ? { headDepth: hole.headDepth * s } : {}),
  };
}

/** One body of the report: its id in the build, the part it is, its exact volume. */
export interface InterferenceBody {
  id: string;
  name: string;
  /** @unit mm³ */
  volume: number;
}

/** The two bodies of a pair, by id and by part name. */
export interface BodyPair {
  a: { id: string; name: string };
  b: { id: string; name: string };
}

/** Two bodies that occupy the same space where no thread explains it. */
export interface Clash extends BodyPair {
  /** All the volume the two share. @unit mm³ */
  volume: number;
  /** The part of it outside every thread of the two: the whole of it when neither has a thread. @unit mm³ */
  outsideThreads: number;
  /** The box the shared volume lies in, in model coordinates. */
  bounds: { min: Vec3; max: Vec3 };
}

/** Two bodies whose shared volume all lies in a declared thread: a screw in its tapped hole. */
export interface Engagement extends BodyPair {
  /** The volume the two share. @unit mm³ */
  volume: number;
  /** The thread features that hold it. */
  threads: string[];
}

/** Two bodies that share no volume and are nearer than the clearance asked for. Distance 0: they touch. */
export interface CloseApproach extends BodyPair {
  /** @unit mm */
  distance: number;
  /** The nearest point of each. */
  points: { a: Vec3; b: Vec3 };
}

/** Two bodies whose distance the kernel could not compute: the pair is not measured, and says why. */
export interface UnmeasuredPair extends BodyPair {
  reason: string;
}

export interface InterferenceReport {
  bodies: InterferenceBody[];
  clashes: Clash[];
  engagements: Engagement[];
  /** Empty when no clearance was asked for. */
  close: CloseApproach[];
  /** Pairs within the clearance's reach whose distance the kernel could not compute. */
  unmeasured: UnmeasuredPair[];
  /** The clearance asked for, or null: only shared volume was looked for. @unit mm */
  clearance: number | null;
  /** How many pairs were compared (every pair of the bodies). */
  pairs: number;
}

/** A shared volume below this is two faces that coincide, not two parts that overlap. @unit mm³ */
export const SHARED_VOLUME_FLOOR = 1e-6;
