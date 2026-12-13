/**
 * A CHECK OVER THE RANGES OF ONE OR MORE JOINTS (docs/formats.md § design checks, `sweep`). A press ram, a lid, a
 * gantry, a fold linkage: the pose the document draws is one value of each joint, and a clash at another pose is the
 * one that matters.
 *
 * `<check kind="interference" sweep={{ joints: ["X", "Z"] }} />` moves the joints over a grid of their values, each
 * over its `limits`. A joint moves its `a` and every body jointed to it, relative to its `b`; a joint of the sweep that
 * another of its joints carries moves in the frame that carries it. The joints that are not swept stay as drawn,
 * except in a CLOSED LINKAGE: a joint whose `a` is already carried by another chain (a four-bar's coupler, the VTOL's
 * rod on the panel's horn) closes a loop, and at each pose the loop's other joints are solved so that it closes. A
 * pose at which it cannot close, or closes only with a joint beyond its limits, is unreachable, and said.
 *
 * A HELD JOINT is not swept and not as drawn: the sweep's `with` names its value, or a joint that moves `requires` it
 * (a lift that moves only with its lid open). It keeps that value at every pose; the bodies it moves are judged there
 * against the swept ones (IC1-22, PCBC-24). A value outside its limits, or outside what a moving joint requires, is
 * refused, never clamped.
 *
 * Each pair whose relative pose the sweep changes is judged at each pose of the grid over the joints that move it
 * (the others do not change it). Between poses the kernel proves the pair apart where it can: two poses whose
 * distances add up to more than any point of the two bodies can move between them hold no contact between them, and
 * a cell that cannot be proved so is split, to the sweep's resolution and within a budget. A cell left unproved is
 * said, so a pass never claims more than was checked. Where a pair starts or stops clashing between two grid values,
 * the value is found by bisection.
 *
 * Pure: no kernel, no DOM. `./design-checks.ts` resolves a check's sweep and judges what the kernel measured; the
 * kernel's half (`app-3d-design` `ui/model/interference.ts`) measures a pair at a pose.
 */
import type { JointSweep } from "./check-elements";
import type { DynamicsJoint, JointKind } from "./dynamics";
import type { BodyPair } from "./interference";
import type { Vec3 } from "./kernel/geom";

// ── rigid motions ────────────────────────────────────────────────────────────────────────────────────────────────

/** A rigid motion of model space: p ↦ r·p + t, `r` a rotation (row-major 3 × 3). */
export interface Rigid {
  r: number[];
  t: Vec3;
}
export const IDENTITY: Rigid = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export function applyRigid(m: Rigid, p: readonly number[]): Vec3 {
  const r = m.r;
  return [r[0]! * p[0]! + r[1]! * p[1]! + r[2]! * p[2]! + m.t[0], r[3]! * p[0]! + r[4]! * p[1]! + r[5]! * p[2]! + m.t[1], r[6]! * p[0]! + r[7]! * p[1]! + r[8]! * p[2]! + m.t[2]];
}
function rotateBy(m: Rigid, v: readonly number[]): Vec3 {
  const r = m.r;
  return [r[0]! * v[0]! + r[1]! * v[1]! + r[2]! * v[2]!, r[3]! * v[0]! + r[4]! * v[1]! + r[5]! * v[2]!, r[6]! * v[0]! + r[7]! * v[1]! + r[8]! * v[2]!];
}
/** `a` after `b`: p ↦ a(b(p)). */
export function composeRigid(a: Rigid, b: Rigid): Rigid {
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = a.r[i * 3]! * b.r[j]! + a.r[i * 3 + 1]! * b.r[3 + j]! + a.r[i * 3 + 2]! * b.r[6 + j]!;
  return { r, t: applyRigid(a, b.t) };
}
export function invertRigid(m: Rigid): Rigid {
  const r = [m.r[0]!, m.r[3]!, m.r[6]!, m.r[1]!, m.r[4]!, m.r[7]!, m.r[2]!, m.r[5]!, m.r[8]!];
  const t = rotateBy({ r, t: [0, 0, 0] }, m.t);
  return { r, t: [-t[0], -t[1], -t[2]] };
}
/** The rotation of `m` as a unit axis and an angle (rad, 0..π); the axis is +Z for no turn. */
export function rigidAxisAngle(m: Rigid): { axis: Vec3; angle: number } {
  const r = m.r;
  const c = Math.max(-1, Math.min(1, (r[0]! + r[4]! + r[8]! - 1) / 2));
  const angle = Math.acos(c);
  if (angle < 1e-12) return { axis: [0, 0, 1], angle: 0 };
  let axis: Vec3 = [r[7]! - r[5]!, r[2]! - r[6]!, r[3]! - r[1]!];
  let n = Math.hypot(...axis);
  if (n < 1e-9) {
    // A half turn: the axis is the column of r + I with the largest norm.
    const cols: Vec3[] = [[r[0]! + 1, r[3]!, r[6]!], [r[1]!, r[4]! + 1, r[7]!], [r[2]!, r[5]!, r[8]! + 1]];
    axis = cols.reduce((x, y) => (Math.hypot(...y) > Math.hypot(...x) ? y : x));
    n = Math.hypot(...axis);
  }
  return { axis: [axis[0] / n, axis[1] / n, axis[2] / n], angle };
}
/** The placement form `moveThreadZone` takes. */
export function rigidPlacement(m: Rigid): { position: Vec3; quaternion: [number, number, number, number]; pivot: Vec3 } {
  const { axis, angle } = rigidAxisAngle(m);
  const s = Math.sin(angle / 2);
  return { position: m.t, quaternion: [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)], pivot: [0, 0, 0] };
}
function rotation(axis: Vec3, angle: number): number[] {
  const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), k = 1 - c;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
}
/** A turn by `angle` about the line through `anchor` along unit `axis`. */
function turnAbout(anchor: Vec3, axis: Vec3, angle: number): Rigid {
  const r = rotation(axis, angle);
  const ra = rotateBy({ r, t: [0, 0, 0] }, anchor);
  return { r, t: [anchor[0] - ra[0], anchor[1] - ra[1], anchor[2] - ra[2]] };
}
const slide = (v: Vec3, d: number): Rigid => ({ r: IDENTITY.r, t: [v[0] * d, v[1] * d, v[2] * d] });

/** A box moved by `m`: the box of its eight corners moved (it holds the moved body). */
export function boxMoved(box: Box, m: Rigid): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const p = applyRigid(m, [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]]);
    for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, p[k]!), (max[k] = Math.max(max[k]!, p[k]!)));
  }
  return { min, max };
}
export type Box = { min: Vec3; max: Vec3 };
/** How far apart two boxes are along the axis that separates them most; 0 when they overlap or touch. */
export function boxGap(a: Box, b: Box): number {
  let gap = 0;
  for (let k = 0; k < 3; k++) gap = Math.max(gap, a.min[k]! - b.max[k]!, b.min[k]! - a.max[k]!);
  return gap;
}

// ── the joints as a linkage ──────────────────────────────────────────────────────────────────────────────────────

/**
 * One joint of the linkage and the motion it allows, as offsets from the pose the document draws. Its degrees of
 * freedom, in order: prismatic [slide], revolute and screw [turn], cylindrical [turn, slide], planar [slide along u,
 * slide along w, turn], spherical [the three components of a rotation vector], fixed none.
 */
export interface Link {
  id: string;
  kind: JointKind;
  anchor: Vec3;
  axis: Vec3;
  /** Two unit directions square to `axis` and to each other (a planar joint's plane). */
  u: Vec3;
  w: Vec3;
  /** A screw's advance per turn. @unit mm */
  pitch: number;
  /** The body this joint's motion is relative to (its `b`), or null for the world. */
  base: string | null;
  /** Each degree of freedom's value as drawn, and its limits (null: none). */
  home: number[];
  limits: ([number, number] | null)[];
  units: ("mm" | "rad")[];
}
const DOFS: Partial<Record<JointKind, number>> = { fixed: 0, prismatic: 1, revolute: 1, screw: 1, cylindrical: 2, planar: 3, spherical: 3 };

/** The motion of a link's moving side at offsets `d` from its drawn pose, in model space as drawn. */
export function linkMotion(l: Link, d: readonly number[]): Rigid {
  switch (l.kind) {
    case "prismatic": return slide(l.axis, d[0]!);
    case "revolute": return turnAbout(l.anchor, l.axis, d[0]!);
    case "screw": return composeRigid(slide(l.axis, (l.pitch * d[0]!) / (2 * Math.PI)), turnAbout(l.anchor, l.axis, d[0]!));
    case "cylindrical": return composeRigid(slide(l.axis, d[1]!), turnAbout(l.anchor, l.axis, d[0]!));
    case "planar": return composeRigid(slide([l.u[0] * d[0]! + l.w[0] * d[1]!, l.u[1] * d[0]! + l.w[1] * d[1]!, l.u[2] * d[0]! + l.w[2] * d[1]!], 1), turnAbout(l.anchor, l.axis, d[2]!));
    case "spherical": {
      const n = Math.hypot(d[0]!, d[1]!, d[2]!);
      return n < 1e-15 ? IDENTITY : turnAbout(l.anchor, [d[0]! / n, d[1]! / n, d[2]! / n], n);
    }
    default: return IDENTITY;
  }
}

/** One grid axis of a sweep: a degree of freedom of a swept joint, over its values. */
export interface SweepAxis {
  /** The joint's id, or `<id>:slide` for a cylindrical joint's slide. */
  name: string;
  link: number;
  dof: number;
  unit: "mm" | "rad";
  /** The joint values judged, ascending, both limits included. */
  values: number[];
  /** How finely a value is found between two judged ones: 0.1 mm, or 0.1°. */
  resolution: number;
}

/** What the kernel measures for one swept check. */
export interface SweepRequest {
  check: string;
  /** The swept joints, as the check names them. */
  joints: string[];
  axes: SweepAxis[];
  links: Link[];
  /** Each body that a joint attaches: the link that moves it (null: carried rigidly, a fastener's piece) and its parent body. */
  parent: Record<string, { link: number | null; of: string | null }>;
  /** The joints that close a loop: their `a` is carried by another chain. */
  closures: { link: number; a: string; b: string | null }[];
  /** The degrees of freedom solved at each pose so that the loops close. */
  passive: { link: number; dof: number }[];
  /** The rebuild's ids of the bodies the sweep moves. */
  moving: string[];
  /**
   * The joints held at a value for the whole sweep (its `with`, and what a moving joint `requires`), and the bodies
   * they move from as drawn that the sweep does not move.
   */
  held: { joint: string; link: number; dof: number; value: number }[];
  posed: string[];
  /**
   * The state a pair is in at a pose: `clash`, a shared volume outside threads above this (mm³); `near`, a distance
   * above 0 and below this (mm), with no shared volume.
   */
  judge: { clash: number } | { near: number };
  /** With `near`: only pairs with one of these bodies are measured. Null: every pair. */
  near: string[] | null;
  /** How many poses the grid holds. */
  poses: number;
}

/** The values a sweep judges over [lo, hi], or why it cannot. */
export function sweepValues(lo: number, hi: number, n: number): number[] | string {
  if (!(n >= 2)) return hi > lo ? `a sweep judges 2 values or more, not ${n}` : `its limits [${lo}, ${hi}] hold one value`;
  if (n > MAX_SAMPLES) return `the step gives ${n} values, more than ${MAX_SAMPLES}`;
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? hi : lo + ((hi - lo) * i) / (n - 1)));
}

/** How finely the value where a pair starts or stops clashing is found: 0.1 mm, or 0.1°. */
export const SWEEP_RESOLUTION = { mm: 0.1, rad: Math.PI / 1800 } as const;
/** The values a sweep judges along a joint when it names neither `samples` nor `step`. */
export const SWEEP_SAMPLES = 11;
const MAX_SAMPLES = 1000;
/** The most poses one check's grid may hold. */
export const SWEEP_MAX_POSES = 20000;
/** The most kernel measures (a pair at a new pose, an exact distance) one check spends proving cells clear between poses. */
export const SWEEP_PROOF_BUDGET = 64;
/** The most poses one check adds while it proves cells clear between poses (a closed linkage's are solved each). */
export const SWEEP_PROOF_POSES = 2000;
/** Two bodies nearer than this at every corner of a cell are in contact there: a contact is not refined. @unit mm */
const CONTACT = 1e-3;
const CLOSE_TOLERANCE = 1e-6;
/** A solved joint this near its limit is at it: the solver closes a loop to about 1e-6, and a limit is often written to 6 places. */
const LIMIT_SLACK = 1e-5;

const unit = (v: readonly number[]): Vec3 => {
  const n = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
  return [v[0]! / n, v[1]! / n, v[2]! / n];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function squareTo(n: Vec3): [Vec3, Vec3] {
  const u = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [u, cross(n, u)];
}

/** A joint value as a person reads it: mm, or degrees. */
export function jointValueText(u: "mm" | "rad", value: number, digits = 1): string {
  const n = u === "rad" ? (value * 180) / Math.PI : value;
  const t = `${Number(n.toFixed(digits))}`;
  return u === "rad" ? `${t}°` : `${t} mm`;
}

function linkOf(j: DynamicsJoint, base: string | null): Link | string {
  const dofs = DOFS[j.kind];
  if (dofs === undefined) return `${j.id} is a ${j.kind} joint, which names one axis of two: a sweep cannot move or solve it`;
  const axis = unit(j.axis ?? [0, 0, 1]);
  const [u, w] = squareTo(axis);
  const turnLimits = j.limits ? ([Math.min(...j.limits), Math.max(...j.limits)] as [number, number]) : null;
  const travel = j.travel ? ([Math.min(...j.travel), Math.max(...j.travel)] as [number, number]) : null;
  const by: Record<string, Pick<Link, "home" | "limits" | "units">> = {
    fixed: { home: [], limits: [], units: [] },
    prismatic: { home: [j.home ?? 0], limits: [turnLimits], units: ["mm"] },
    revolute: { home: [j.home ?? 0], limits: [turnLimits], units: ["rad"] },
    screw: { home: [j.home ?? 0], limits: [turnLimits], units: ["rad"] },
    cylindrical: { home: [j.home ?? 0, j.homeTravel ?? 0], limits: [turnLimits, travel], units: ["rad", "mm"] },
    planar: { home: [0, 0, j.home ?? 0], limits: [null, null, turnLimits], units: ["mm", "mm", "rad"] },
    spherical: { home: [0, 0, 0], limits: [null, null, null], units: ["rad", "rad", "rad"] },
  };
  return { id: j.id, kind: j.kind, anchor: [...j.anchor] as Vec3, axis, u, w, pitch: j.pitch ?? 0, base, ...by[j.kind]! };
}

/**
 * A check's sweep, resolved to the rebuild's bodies, or why it cannot be. `match` names the bodies a selector
 * names (the rebuild's ids); `attached` the bodies carried rigidly by another (a fastener stack's pieces with the part
 * they clamp: [piece, part]).
 */
export function resolveSweep(
  check: { id: string; sweep: JointSweep },
  joints: readonly DynamicsJoint[],
  match: (selector: string) => string[],
  attached: readonly (readonly [string, string])[],
  judge: SweepRequest["judge"],
  near: string[] | null,
): SweepRequest | string {
  const names = check.sweep.joints ?? [];
  if (!names.length) return "a sweep names the joints it moves: joints";
  if (new Set(names).size !== names.length) return `the sweep names a joint twice (${names.join(", ")})`;
  const swept = names.map((id) => joints.find((j) => j.id === id));
  const missing = names.filter((_, i) => !swept[i]);
  if (missing.length) return `the sweep names no joint ${missing.join(", ")} (the document's joints: ${joints.map((j) => j.id).join(", ") || "none"})`;
  const holds = heldPoses(names, check.sweep.with ?? {}, joints);
  if (typeof holds === "string") return holds;
  for (const j of swept as DynamicsJoint[]) {
    if (!["prismatic", "revolute", "screw", "cylindrical"].includes(j.kind)) return `${j.id} is a ${j.kind} joint: a sweep moves a prismatic, revolute, screw or cylindrical joint`;
    if (!j.limits) return `${j.id} has no limits to sweep`;
    if (j.kind === "cylindrical" && !j.travel) return `${j.id} has no travel to sweep (a cylindrical joint's slide)`;
    if (!match(j.a).length) return `${j.id} moves ${j.a}, and no body is called that`;
    if (j.b !== undefined && !match(j.b).length) return `${j.id} moves ${j.a} relative to ${j.b}, and no body is called ${j.b}`;
  }

  // The tree: each body's first joint (the swept ones first), then the rest of the joints close loops.
  const links: Link[] = [];
  const parent: SweepRequest["parent"] = {};
  const closures: SweepRequest["closures"] = [];
  const ancestors = (x: string | null): string[] => {
    const out: string[] = [];
    for (let at = x; at !== null && parent[at]; at = parent[at]!.of) {
      if (out.includes(at)) break;
      out.push(at);
    }
    return out;
  };
  // The swept joints first, then the held ones: each is the first joint of the bodies it moves.
  const heldJoints = [...holds.keys()].map((id) => joints.find((j) => j.id === id)!);
  const order = [...(swept as DynamicsJoint[]), ...heldJoints, ...joints.filter((j) => !names.includes(j.id) && !holds.has(j.id))];
  const pending: { j: DynamicsJoint; base: string | null; bodies: string[] }[] = [];
  for (const j of order) {
    const bodies = match(j.a);
    const base = j.b === undefined ? null : match(j.b)[0] ?? undefined;
    if (!bodies.length || base === undefined) continue;
    pending.push({ j, base, bodies });
  }
  const linkIndex = new Map<string, number>();
  const needLink = (j: DynamicsJoint, base: string | null): number | string => {
    const known = linkIndex.get(j.id);
    if (known !== undefined) return known;
    const l = linkOf(j, base);
    if (typeof l === "string") return l;
    linkIndex.set(j.id, links.length);
    links.push(l);
    return links.length - 1;
  };
  const closing: { j: DynamicsJoint; a: string; base: string | null }[] = [];
  for (const { j, base, bodies } of pending) {
    for (const x of bodies) {
      if (x === base) {
        if (names.includes(j.id)) return `${j.id} moves ${j.b} relative to itself`;
        continue;
      }
      if (parent[x] || (base !== null && ancestors(base).includes(x))) {
        if (names.includes(j.id)) return `${j.id} moves ${j.b} relative to itself: a joint carries it on ${j.a}`;
        if (j.kind !== "fixed" || parent[x]) closing.push({ j, a: x, base });
        continue;
      }
      const li = needLink(j, base);
      if (typeof li === "string") {
        // A joint the sweep cannot model matters only where the sweep moves it: it is held as drawn otherwise.
        parent[x] = { link: null, of: base };
        continue;
      }
      parent[x] = { link: li, of: base };
    }
  }
  for (const [piece, part] of attached) if (!parent[piece] && piece !== part) parent[piece] = { link: null, of: part };

  const chain = (x: string): number[] => ancestors(x).map((b) => parent[b]!.link).filter((l): l is number => l !== null);
  const held: SweepRequest["held"] = [];
  for (const [id, value] of holds) {
    const li = linkIndex.get(id);
    // A held joint moves its own bodies: one whose bodies another joint already carries closes a loop, and is not held.
    if (li === undefined || !Object.values(parent).some((p) => p.link === li)) return `the sweep cannot hold ${id}: it moves no body of its own (another joint carries its body, or no body is called ${joints.find((j) => j.id === id)!.a})`;
    held.push({ joint: id, link: li, dof: 0, value });
  }
  const heldLinks = new Set(held.map((h) => h.link));
  // A held joint keeps its value as a swept one does: a loop it moves is solved closed, and it is never solved.
  const sweptLinks = new Set([...names.map((n) => linkIndex.get(n)!), ...heldLinks]);
  // The loops the sweep moves: a closure whose path holds a swept joint, then any loop sharing a joint with one.
  const loops = closing.map((c) => {
    const ca = chain(c.a), cb = c.base === null ? [] : chain(c.base);
    return { c, path: [...ca.filter((l) => !cb.includes(l)), ...cb.filter((l) => !ca.includes(l))] };
  });
  const taken = new Set<number>();
  const free = new Set<number>(sweptLinks);
  for (let grew = true; grew; ) {
    grew = false;
    loops.forEach((loop, i) => {
      if (taken.has(i) || !loop.path.some((l) => free.has(l))) return;
      taken.add(i);
      grew = true;
      for (const l of loop.path) free.add(l);
    });
  }
  for (const i of taken) {
    const { c } = loops[i]!;
    if (["screw", "universal"].includes(c.j.kind)) return `${c.j.id} closes a loop the sweep moves, and a ${c.j.kind} joint cannot close one here`;
    const li = needLink(c.j, c.base);
    if (typeof li === "string") return li;
    closures.push({ link: li, a: c.a, b: c.base });
  }
  const passive: SweepRequest["passive"] = [];
  for (const i of taken) for (const l of loops[i]!.path) {
    if (sweptLinks.has(l) || passive.some((p) => p.link === l)) continue;
    for (let d = 0; d < links[l]!.home.length; d++) passive.push({ link: l, dof: d });
  }

  const axes: SweepAxis[] = [];
  for (const j of swept as DynamicsJoint[]) {
    const li = linkIndex.get(j.id)!, l = links[li]!;
    const dofs = j.kind === "cylindrical" ? [0, 1] : [0];
    for (const d of dofs) {
      const name = d === 1 ? `${j.id}:slide` : j.id;
      const [lo, hi] = l.limits[d]!;
      const { step, samples } = check.sweep;
      if (step !== undefined && !(step > 0)) return `${name}: a step is more than 0`;
      const n = step !== undefined ? Math.ceil((hi - lo) / step - 1e-9) + 1 : samples ?? SWEEP_SAMPLES;
      const values = sweepValues(lo, hi, n);
      if (typeof values === "string") return `${name}: ${values}`;
      axes.push({ name, link: li, dof: d, unit: l.units[d]!, values, resolution: SWEEP_RESOLUTION[l.units[d]!] });
    }
  }
  const poses = axes.reduce((n, a) => n * a.values.length, 1);
  if (poses > SWEEP_MAX_POSES) return `the grid of ${axes.map((a) => `${a.values.length} ${a.name}`).join(" × ")} holds ${poses} poses, more than ${SWEEP_MAX_POSES}: give fewer samples or a larger step`;
  const moved = new Set([...names.map((n) => linkIndex.get(n)!), ...passive.map((p) => p.link)]);
  const moving = Object.keys(parent).filter((x) => chain(x).some((l) => moved.has(l)));
  const posed = Object.keys(parent).filter((x) => !moving.includes(x) && chain(x).some((l) => heldLinks.has(l)));
  return { check: check.id, joints: names, axes, links, parent, closures, passive, moving, held, posed, judge, near, poses };
}

/** A joint value's range, as `requires` gives it. */
const rangeOf = (v: number | readonly [number, number]): [number, number] => (typeof v === "number" ? [v, v] : [Math.min(v[0], v[1]), Math.max(v[0], v[1])]);
const unitOf = (j: DynamicsJoint): "mm" | "rad" => (j.kind === "prismatic" ? "mm" : "rad");
const valueText = (j: DynamicsJoint, v: number) => jointValueText(unitOf(j), v, 3);
const rangeText = (j: DynamicsJoint, [lo, hi]: [number, number]) => (hi - lo < 1e-12 ? `at ${valueText(j, lo)}` : `from ${valueText(j, lo)} to ${valueText(j, hi)}`);
const limitsText = (j: DynamicsJoint, [lo, hi]: [number, number]) => `${valueText(j, lo)} to ${valueText(j, hi)}`;

/**
 * The joints a sweep holds and the value of each (IC1-22, PCBC-24): its `with`, then what each joint that moves
 * `requires` (a swept joint, and a held one away from its home), or why it cannot hold them. A value outside a joint's
 * limits is refused, and so is a requirement of a joint the sweep moves too.
 */
export function heldPoses(names: readonly string[], given: Readonly<Record<string, number>>, joints: readonly DynamicsJoint[]): Map<string, number> | string {
  const byId = (id: string) => joints.find((j) => j.id === id);
  const held = new Map<string, number>();
  const holdable = (j: DynamicsJoint, value: number, what: string): string | null => {
    if (!["prismatic", "revolute", "screw"].includes(j.kind)) return `${what}: ${j.id} is a ${j.kind} joint, and a sweep holds a prismatic, revolute or screw joint`;
    if (!Number.isFinite(value)) return `${what}: ${j.id}'s value is not a number`;
    const lim = j.limits && rangeOf(j.limits);
    if (lim && (value < lim[0] - LIMIT_SLACK || value > lim[1] + LIMIT_SLACK)) return `${what} holds ${j.id} at ${valueText(j, value)}, outside its limits (${limitsText(j, lim)})`;
    return null;
  };
  for (const [id, value] of Object.entries(given)) {
    const j = byId(id);
    if (!j) return `the sweep holds no joint ${id} (with): the document's joints are ${joints.map((x) => x.id).join(", ") || "none"}`;
    if (names.includes(id)) return `the sweep moves ${id} and holds it (with): name it in joints or in with, not both`;
    const bad = holdable(j, value, "with");
    if (bad) return bad;
    held.set(id, value);
  }
  // Each joint that moves says what it requires; a held joint moves when it is held away from its home.
  const queue = names.map(byId).filter((j): j is DynamicsJoint => !!j);
  for (const [id, v] of held) if (Math.abs(v - (byId(id)!.home ?? 0)) > LIMIT_SLACK) queue.push(byId(id)!);
  for (let i = 0; i < queue.length; i++) {
    const j = queue[i]!;
    for (const [id, want] of Object.entries(j.requires ?? {})) {
      const r = byId(id);
      if (!r) return `${j.id} requires ${id}, and the document has no joint ${id}`;
      if (r.id === j.id) return `${j.id} requires itself`;
      const range = rangeOf(want);
      if (!range.every(Number.isFinite)) return `${j.id} requires ${id} at a value that is not a number`;
      const lim = r.limits && rangeOf(r.limits);
      if (lim && (range[0] < lim[0] - LIMIT_SLACK || range[1] > lim[1] + LIMIT_SLACK)) return `${j.id} requires ${id} ${rangeText(r, range)}, outside its limits (${limitsText(r, lim)})`;
      if (names.includes(id)) return `${j.id} moves only with ${id} ${rangeText(r, range)}: a sweep of both cannot keep it there; hold it with with: { ${id}: … }`;
      const at = held.get(id);
      if (at !== undefined) {
        if (at < range[0] - LIMIT_SLACK || at > range[1] + LIMIT_SLACK) return `${j.id} moves only with ${id} ${rangeText(r, range)}, and the sweep holds it at ${valueText(r, at)}`;
        continue;
      }
      const home = r.home ?? 0;
      const value = Math.min(range[1], Math.max(range[0], home));
      const bad = holdable(r, value, `${j.id} requires ${id}, and the sweep`);
      if (bad) return bad;
      held.set(id, value);
      if (Math.abs(value - home) > LIMIT_SLACK) queue.push(r);
    }
  }
  return held;
}

// ── a pose ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A pose of the sweep: the axes' values, the solved loops' offsets, and how each moving body moves from as drawn. */
export interface Pose {
  values: number[];
  passive: number[];
  bodies: Map<string, Rigid>;
}

/** The offset of each link's degrees of freedom at a pose. */
function offsets(req: SweepRequest, values: readonly number[], passive: readonly number[]): number[][] {
  const d = req.links.map((l) => l.home.map(() => 0));
  for (const h of req.held) d[h.link]![h.dof] = h.value - req.links[h.link]!.home[h.dof]!;
  req.axes.forEach((a, i) => (d[a.link]![a.dof] = values[i]! - req.links[a.link]!.home[a.dof]!));
  req.passive.forEach((p, i) => (d[p.link]![p.dof] = passive[i]!));
  return d;
}

function bodyMotion(req: SweepRequest, d: number[][], x: string | null, memo: Map<string, Rigid>, depth = 0): Rigid {
  if (x === null) return IDENTITY;
  const seen = memo.get(x);
  if (seen) return seen;
  const p = req.parent[x];
  if (!p || depth > 256) return IDENTITY;
  const above = bodyMotion(req, d, p.of, memo, depth + 1);
  const m = p.link === null ? above : composeRigid(above, linkMotion(req.links[p.link]!, d[p.link]!));
  memo.set(x, m);
  return m;
}

/** How far each loop is from closed at offsets `d`: mm for points, the sine of the angle for directions. */
function closureResidual(req: SweepRequest, d: number[][]): number[] {
  const memo = new Map<string, Rigid>();
  const out: number[] = [];
  for (const c of req.closures) {
    const l = req.links[c.link]!;
    const ma = bodyMotion(req, d, c.a, memo), mb = bodyMotion(req, d, c.b, memo);
    const pa = applyRigid(ma, l.anchor), pb = applyRigid(mb, l.anchor);
    const dp: Vec3 = [pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]];
    const na = rotateBy(ma, l.axis), nb = rotateBy(mb, l.axis);
    const ua = rotateBy(ma, l.u), ub = rotateBy(mb, l.u);
    switch (l.kind) {
      case "spherical": out.push(...dp); break;
      case "revolute": out.push(...dp, ...cross(na, nb)); break;
      case "cylindrical": out.push(...cross(dp, nb), ...cross(na, nb)); break;
      case "prismatic": out.push(...cross(dp, nb), ...cross(na, nb), ...cross(ua, ub)); break;
      case "planar": out.push(dp[0] * nb[0] + dp[1] * nb[1] + dp[2] * nb[2], ...cross(na, nb)); break;
      case "fixed": out.push(...dp, ...cross(na, nb), ...cross(ua, ub)); break;
    }
  }
  return out;
}

/** Solves (A + λ diag A) x = b by elimination; A is n × n, row-major. */
function solveDamped(A: number[], b: number[], n: number, lambda: number): number[] | null {
  const M = A.map((v, i) => (Math.floor(i / n) === i % n ? v * (1 + lambda) + 1e-12 : v));
  const x = [...b];
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(M[i * n + k]!) > Math.abs(M[p * n + k]!)) p = i;
    if (Math.abs(M[p * n + k]!) < 1e-300) return null;
    if (p !== k) {
      for (let j = 0; j < n; j++) [M[k * n + j], M[p * n + j]] = [M[p * n + j]!, M[k * n + j]!];
      [x[k], x[p]] = [x[p]!, x[k]!];
    }
    for (let i = k + 1; i < n; i++) {
      const f = M[i * n + k]! / M[k * n + k]!;
      for (let j = k; j < n; j++) M[i * n + j] = M[i * n + j]! - f * M[k * n + j]!;
      x[i] = x[i]! - f * x[k]!;
    }
  }
  for (let k = n - 1; k >= 0; k--) {
    let s = x[k]!;
    for (let j = k + 1; j < n; j++) s -= M[k * n + j]! * x[j]!;
    x[k] = s / M[k * n + k]!;
  }
  return x;
}

const norm2 = (r: readonly number[]) => r.reduce((s, v) => s + v * v, 0);
const normInf = (r: readonly number[]) => r.reduce((s, v) => Math.max(s, Math.abs(v)), 0);

/** The passive offsets that close the loops at `values`, from `seed` (Levenberg–Marquardt), or why none do. */
function closeLoops(req: SweepRequest, values: readonly number[], seed: readonly number[]): number[] | string {
  const n = req.passive.length;
  let x = [...seed];
  let r = closureResidual(req, offsets(req, values, x));
  if (!n) return normInf(r) <= CLOSE_TOLERANCE * 10 ? x : "its loop has no joint free to move";
  let lambda = 1e-3;
  for (let it = 0; it < 80 && normInf(r) > CLOSE_TOLERANCE; it++) {
    const h = 1e-7;
    const J: number[][] = [];
    for (let k = 0; k < n; k++) {
      const xk = [...x];
      xk[k] = xk[k]! + h;
      const rk = closureResidual(req, offsets(req, values, xk));
      J.push(rk.map((v, i) => (v - r[i]!) / h));
    }
    const A = new Array<number>(n * n).fill(0), g = new Array<number>(n).fill(0);
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) A[a * n + b] = J[a]!.reduce((s, v, i) => s + v * J[b]![i]!, 0);
      g[a] = -J[a]!.reduce((s, v, i) => s + v * r[i]!, 0);
    }
    let stepped = false;
    for (let tries = 0; tries < 12 && !stepped; tries++) {
      const dx = solveDamped(A, g, n, lambda);
      if (!dx) break;
      const xn = x.map((v, i) => v + dx[i]!);
      const rn = closureResidual(req, offsets(req, values, xn));
      if (norm2(rn) < norm2(r)) {
        x = xn;
        r = rn;
        lambda = Math.max(lambda / 4, 1e-9);
        stepped = true;
      } else lambda *= 8;
    }
    if (!stepped) break;
  }
  if (normInf(r) > CLOSE_TOLERANCE * 10) return `its loop does not close (${normInf(r).toPrecision(3)} apart)`;
  for (let i = 0; i < n; i++) {
    const p = req.passive[i]!, l = req.links[p.link]!, lim = l.limits[p.dof];
    const v = l.home[p.dof]! + x[i]!;
    if (lim && (v < lim[0] - LIMIT_SLACK || v > lim[1] + LIMIT_SLACK)) return `it closes only with ${l.id}${l.kind === "cylindrical" && p.dof === 1 ? ":slide" : ""} at ${jointValueText(l.units[p.dof]!, v, 3)}, beyond its limits (${lim.map((x) => jointValueText(l.units[p.dof]!, x, 3)).join(" to ")})`;
  }
  return x;
}

/** A pose at `values`, its loops solved from `seed`; or why the linkage cannot take it. */
export function poseAt(req: SweepRequest, values: readonly number[], seed?: readonly number[]): Pose | string {
  const passive = closeLoops(req, values, seed ?? req.passive.map(() => 0));
  if (typeof passive === "string") return passive;
  const d = offsets(req, values, passive);
  const memo = new Map<string, Rigid>();
  const bodies = new Map([...req.moving, ...req.posed].map((x) => [x, bodyMotion(req, d, x, memo)] as const));
  return { values: [...values], passive, bodies };
}

/** The values of a pose the document draws: each axis at its home, or the nearest value the sweep judges. */
function homeIndex(req: SweepRequest, a: SweepAxis): number {
  const home = req.links[a.link]!.home[a.dof]!;
  let best = 0;
  a.values.forEach((v, i) => Math.abs(v - home) < Math.abs(a.values[best]! - home) && (best = i));
  return best;
}

// ── what the kernel measures, and the sweep over a pair ─────────────────────────────────────────────────────────

/** A pair at one pose of the sweep, when it is in the state the check looks for. */
export interface SweepSample {
  /** Each axis's value (`SweepRequest.axes`). */
  values: number[];
  /** clash: all the volume the two share, and the part outside threads. @unit mm³ */
  volume?: number;
  outsideThreads?: number;
  /** clash: the box of the shared volume, in model coordinates at that pose. */
  bounds?: Box;
  /** near: the distance and the nearest points, at that pose. @unit mm */
  distance?: number;
  points?: { a: Vec3; b: Vec3 };
  /** How each of the two bodies is moved from as drawn at that pose. */
  place: { a: Rigid; b: Rigid };
}

/** What the kernel says of a pair at a pose. */
export type PairState =
  | { kind: "in"; sample: Omit<SweepSample, "values" | "place"> }
  | { kind: "out"; distance?: number }
  | { kind: "unmeasured"; reason: string };

/** The kernel's half: a pair at a pose, and the distance between them there. */
export interface SweepKernel {
  /** The pair's state at the pose (`a` and `b` moved by `ma` and `mb`). */
  judge(a: string, b: string, ma: Rigid, mb: Rigid): PairState;
  /** The distance between the two at the pose; null when the kernel cannot compute it. @unit mm */
  distance(a: string, b: string, ma: Rigid, mb: Rigid): number | null;
}

/** A pair of bodies whose relative pose the sweep changes, in the state at one pose or more. */
export interface SweptPair extends BodyPair {
  /** The axes (indices of `SweepRequest.axes`) that change the pair's relative pose. */
  axes: number[];
  /** The pose it is worst at (the most shared volume, the least distance), and the first in the sweep's order. */
  worst: SweepSample;
  first: SweepSample;
  /** Along each of `axes`, through the worst pose: the intervals over which it is in the state, each end to the resolution. */
  ranges: [number, number][][];
}

/** What the kernel measured for one swept check. */
export interface SweepMeasure {
  check: string;
  joints: string[];
  axes: { name: string; unit: "mm" | "rad"; values: number[]; resolution: number }[];
  moving: string[];
  pairs: SweptPair[];
  /** Pairs whose state the kernel could not compute at a pose. */
  unmeasured: (BodyPair & { values: number[]; reason: string })[];
  /** Poses at which the linkage cannot close: the first in the sweep's order, why, and how many. */
  unreached: { values: number[]; reason: string; count: number } | null;
  /** The least distance measured between two bodies the sweep moves apart that were not in the state. @unit mm */
  least: (BodyPair & { distance: number; values: number[] }) | null;
  /** How many poses were judged (the grid's, and those that proving and bisection added). */
  judged: number;
  /** Between poses: the cells proved clear, the pairs in contact (not refined), and the cells left unproved. */
  proof: { proved: number; contact: BodyPair[]; unproved: (BodyPair & { lo: number[]; hi: number[]; count: number })[]; budget: number; poses: number };
}

/**
 * One swept check, run: each pair whose relative pose the sweep changes at each pose of its sub-grid, the cells
 * between poses proved clear or split, and where a pair's state changes along an axis, the value where it does.
 * `boxes`: each body's box as built; `names`: each body's name.
 */
export function runSweep(req: SweepRequest, boxes: ReadonlyMap<string, Box>, names: ReadonlyMap<string, string>, kernel: SweepKernel): SweepMeasure {
  const home = req.axes.map((a) => a.values[homeIndex(req, a)]!);
  const measure: SweepMeasure = {
    check: req.check, joints: req.joints, axes: req.axes.map((a) => ({ name: a.name, unit: a.unit, values: a.values, resolution: a.resolution })),
    moving: req.moving, pairs: [], unmeasured: [], unreached: null, least: null, judged: 0, proof: { proved: 0, contact: [], unproved: [], budget: SWEEP_PROOF_BUDGET, poses: SWEEP_PROOF_POSES },
  };
  // Poses, each solved once. A loop is solved by continuation: from the nearest pose solved before (first, the pose
  // the document draws, where it is closed as drawn), in steps of at most 5 mm or 5° along each axis, so the solver
  // follows the branch the document draws and never jumps to another.
  const poses = new Map<string, Pose | string>();
  const solved: Pose[] = [];
  // While a cell between poses is being proved, what it asks for comes out of the check's budgets.
  let proving = false;
  const span = req.axes.map((a) => Math.max(a.values.at(-1)! - a.values[0]!, 1e-9));
  const keyOf = (v: readonly number[]) => v.map((x) => x.toFixed(9)).join(",");
  const STEP = { mm: 5, rad: Math.PI / 36 } as const;
  if (req.passive.length) {
    const drawn = poseAt(req, req.axes.map((a) => req.links[a.link]!.home[a.dof]!));
    if (typeof drawn !== "string") solved.push(drawn);
  }
  const solve = (values: readonly number[]): Pose | string => {
    if (!req.passive.length) return poseAt(req, values);
    let from: Pose | undefined, best = Infinity;
    for (let i = solved.length - 1, seen = 0; i >= 0 && seen < 512; i--, seen++) {
      const s = solved[i]!;
      const dist = s.values.reduce((t, v, k) => t + Math.abs(v - values[k]!) / span[k]!, 0);
      if (dist < best) (best = dist), (from = s);
    }
    if (!from) return poseAt(req, values);
    const steps = Math.max(1, ...req.axes.map((a, k) => Math.ceil(Math.abs(values[k]! - from!.values[k]!) / STEP[a.unit])));
    let seed = from.passive, last: Pose | string = from;
    for (let i = 1; i <= steps; i++) {
      const at = values.map((v, k) => (i === steps ? v : from!.values[k]! + ((v - from!.values[k]!) * i) / steps));
      last = poseAt(req, at, seed);
      if (typeof last !== "string") seed = last.passive;
    }
    return last;
  };
  const pose = (values: readonly number[]): Pose | string => {
    const key = keyOf(values);
    let p = poses.get(key);
    if (p !== undefined) return p;
    if (proving) measure.proof.poses--;
    p = solve(values);
    poses.set(key, p);
    if (typeof p === "string") {
      if (!measure.unreached) measure.unreached = { values: [...values], reason: p, count: 0 };
      measure.unreached.count++;
    } else solved.push(p);
    return p;
  };
  const motion = (p: Pose, x: string) => p.bodies.get(x) ?? IDENTITY;

  // What moves each body: the axes of the swept joints in its chain; with a loop in it, every axis.
  const chainOf = (x: string): number[] => {
    const out: number[] = [];
    for (let at: string | null = x, n = 0; at !== null && req.parent[at] && n < 256; at = req.parent[at]!.of, n++) {
      const l = req.parent[at]!.link;
      if (l !== null) out.push(l);
    }
    return out;
  };
  const passiveLinks = new Set(req.passive.map((p) => p.link));
  const deps = new Map<string, { axes: Set<number>; looped: boolean; links: number[] }>();
  const depsOf = (x: string) => {
    let d = deps.get(x);
    if (d) return d;
    const links = req.moving.includes(x) || req.posed.includes(x) ? chainOf(x) : [];
    const looped = links.some((l) => passiveLinks.has(l));
    const axes = new Set<number>(looped ? req.axes.map((_, i) => i) : req.axes.flatMap((a, i) => (links.includes(a.link) ? [i] : [])));
    d = { axes, looped, links };
    deps.set(x, d);
    return d;
  };

  // The poses of a body's own sub-grid (its other axes at home), its box over them, and how fast its points move.
  const gridOver = (axes: number[], at: readonly number[]): number[][] => {
    let out: number[][] = [[...at]];
    for (const k of axes) out = out.flatMap((v) => req.axes[k]!.values.map((x) => v.map((y, i) => (i === k ? x : y))));
    return out;
  };
  const passiveSpan = req.passive.map(() => 0);
  const lever = new Map<string, Map<number, number[]>>(); // body → link → speed bound per dof (mm per unit)
  const swept = new Map<string, Box>();
  const prepare = (x: string) => {
    if (swept.has(x)) return;
    const box = boxes.get(x)!;
    const d = depsOf(x);
    const L = new Map<number, number[]>();
    let min: Vec3 = [...box.min] as Vec3, max: Vec3 = [...box.max] as Vec3;
    if (d.links.length) {
      const pMin = req.passive.map(() => Infinity), pMax = req.passive.map(() => -Infinity);
      for (const values of gridOver([...d.axes], home)) {
        const p = pose(values);
        if (typeof p === "string") continue;
        const b = boxMoved(box, motion(p, x));
        for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, b.min[k]!), (max[k] = Math.max(max[k]!, b.max[k]!)));
        p.passive.forEach((v, i) => ((pMin[i] = Math.min(pMin[i]!, v)), (pMax[i] = Math.max(pMax[i]!, v))));
        // A point turning about a joint moves at most its distance from the joint's anchor per radian.
        const memo = new Map<string, Rigid>();
        const off = offsets(req, values, p.passive);
        for (const li of d.links) {
          const l = req.links[li]!;
          const base = bodyMotion(req, off, l.base, memo);
          const anchor = applyRigid(base, l.anchor), along = rotateBy(base, l.axis);
          // A turn about the axis moves a point at its distance from the axis line; a ball joint's, from its centre.
          let r = 0;
          for (let i = 0; i < 8; i++) {
            const v = [0, 1, 2].map((k) => ((i >> k) & 1 ? b.max[k]! : b.min[k]!) - anchor[k]!) as Vec3;
            r = Math.max(r, l.kind === "spherical" ? Math.hypot(...v) : Math.hypot(...cross(v, along)));
          }
          const speeds = l.units.map((u, dof) => (u === "mm" ? 1 : r + (l.kind === "screw" && dof === 0 ? l.pitch / (2 * Math.PI) : 0)));
          const was = L.get(li);
          L.set(li, was ? was.map((s, i) => Math.max(s, speeds[i]!)) : speeds);
        }
      }
      pMin.forEach((v, i) => Number.isFinite(v) && (passiveSpan[i] = Math.max(passiveSpan[i]!, pMax[i]! - v)));
      // Between two poses of the grid a point moves at most this far: the box grows by it.
      let reach = 0;
      for (const li of d.links) {
        L.get(li)?.forEach((s, dof) => {
          const a = req.axes.findIndex((x) => x.link === li && x.dof === dof);
          const step = a >= 0 ? Math.max(...req.axes[a]!.values.slice(1).map((v, i) => v - req.axes[a]!.values[i]!)) : passiveSpan[req.passive.findIndex((p) => p.link === li && p.dof === dof)] ?? 0;
          reach += s * step;
        });
      }
      min = min.map((v) => v - reach) as Vec3;
      max = max.map((v) => v + reach) as Vec3;
    }
    lever.set(x, L);
    swept.set(x, { min, max });
  };

  const near = "near" in req.judge ? req.judge.near : null;
  const threshold = near ?? 0;
  const bodies = [...boxes.keys()];
  const moving = new Set(req.moving);
  for (const a of req.moving) {
    if (!boxes.has(a)) continue;
    for (const b of bodies) {
      if (a === b || (moving.has(b) && req.moving.indexOf(b) < req.moving.indexOf(a))) continue;
      if (req.near && !(req.near.includes(a) || req.near.includes(b))) continue;
      const da = depsOf(a), db = depsOf(b);
      const axes = da.looped || db.looped
        ? [...new Set([...da.axes, ...db.axes])]
        : [...new Set([...[...da.axes].filter((k) => !db.axes.has(k)), ...[...db.axes].filter((k) => !da.axes.has(k))])];
      axes.sort((x, y) => x - y);
      // A pair the sweep keeps in its pose (both or neither moves with it) is the static check's.
      if (!axes.length) continue;
      if (da.links.length === db.links.length && da.links.every((l, i) => l === db.links[i])) continue;
      prepare(a);
      prepare(b);
      if (boxGap(swept.get(a)!, swept.get(b)!) > threshold) continue;
      sweepPair(a, b, axes);
    }
  }
  return measure;

  function sweepPair(a: string, b: string, axes: number[]) {
    const pair = { a: { id: a, name: names.get(a) ?? a }, b: { id: b, name: names.get(b) ?? b } };
    const boxA = boxes.get(a)!, boxB = boxes.get(b)!;
    type Judged = { values: number[]; state: PairState | { kind: "unreached" }; gap: number; distance?: number | null; pose?: Pose };
    const judgedAt = new Map<string, Judged>();
    const judge = (values: number[]): Judged => {
      const key = keyOf(values);
      let j = judgedAt.get(key);
      if (j) return j;
      const p = pose(values);
      if (typeof p === "string") j = { values, state: { kind: "unreached" }, gap: Infinity };
      else {
        const ma = motion(p, a), mb = motion(p, b);
        const gap = boxGap(boxMoved(boxA, ma), boxMoved(boxB, mb));
        measure.judged++;
        if (gap > threshold) j = { values, state: { kind: "out" }, gap, pose: p };
        else {
          if (proving) measure.proof.budget--;
          const state = kernel.judge(a, b, ma, mb);
          j = { values, state, gap, pose: p, ...(state.kind === "out" && state.distance !== undefined ? { distance: state.distance } : {}) };
          if (state.kind === "unmeasured" && !measure.unmeasured.some((u) => u.a.id === a && u.b.id === b)) measure.unmeasured.push({ ...pair, values, reason: state.reason });
        }
      }
      judgedAt.set(key, j);
      return j;
    };
    const distanceOf = (j: Judged): number => {
      if (j.distance !== undefined) return j.distance ?? -Infinity;
      if (measure.proof.budget <= 0) return j.gap;
      measure.proof.budget--;
      const d = kernel.distance(a, b, motion(j.pose!, a), motion(j.pose!, b));
      j.distance = d;
      if (d !== null && d > CONTACT && (!measure.least || d < measure.least.distance)) measure.least = { ...pair, distance: d, values: j.values };
      return d ?? -Infinity;
    };
    const inState = (j: Judged) => j.state.kind === "in";
    const sampleOf = (j: Judged): SweepSample => ({ ...(j.state as Extract<PairState, { kind: "in" }>).sample, values: j.values, place: { a: motion(j.pose!, a), b: motion(j.pose!, b) } });

    // The pair's sub-grid, in the sweep's order (the last axis fastest).
    const grid = gridOver(axes, home).map(judge);
    for (const j of grid) if (j.distance !== undefined && j.distance !== null && j.distance > CONTACT && (!measure.least || j.distance < measure.least.distance)) measure.least = { ...pair, distance: j.distance, values: j.values };
    const hits: Judged[] = grid.filter(inState);

    // Between the grid's poses: each cell proved clear, split, or said. What the kernel is asked for here comes out of
    // the check's budget.
    proving = true;
    const speed = (k: number) => [a, b].reduce((s, x) => s + (lever.get(x)!.get(req.axes[k]!.link)?.[req.axes[k]!.dof] ?? 0), 0);
    const passiveSpeed = req.passive.map((p) => [a, b].reduce((s, x) => s + (lever.get(x)!.get(p.link)?.[p.dof] ?? 0), 0));
    let unproved: { lo: number[]; hi: number[]; count: number } | null = null;
    let contact = false;
    const cell = (lo: number[], hi: number[]): void => {
      let corners: number[][] = [[...lo]];
      for (const k of axes) corners = corners.flatMap((v) => (hi[k] === lo[k] ? [v] : [v, v.map((x, i) => (i === k ? hi[k]! : x))]));
      const js = corners.map(judge);
      const found = js.filter(inState);
      if (found.length) {
        for (const f of found) if (!hits.includes(f)) hits.push(f);
        return;
      }
      if (js.some((j) => j.state.kind !== "out")) return;
      let reach = axes.reduce((s, k) => s + (hi[k]! - lo[k]!) * speed(k), 0);
      req.passive.forEach((_, i) => {
        if (!passiveSpeed[i]) return;
        const vs = js.map((j) => j.pose!.passive[i]!);
        reach += (Math.max(...vs) - Math.min(...vs)) * passiveSpeed[i]!;
      });
      // From two opposite corners, every pose of the cell is `reach` away in all (weighted by each axis's speed): a
      // pose in the state lies within each corner's distance of it, so two opposite distances that add up to `reach`
      // or more leave no room for one.
      const clear = (d: number[]) => js.some((_, i) => d[i]! - threshold + d[js.length - 1 - i]! - threshold >= reach * (1 - 1e-9));
      if (clear(js.map((j) => j.gap))) return void measure.proof.proved++;
      const split = axes
        .filter((k) => hi[k]! - lo[k]! > req.axes[k]!.resolution)
        .sort((x, y) => (hi[y]! - lo[y]!) * speed(y) - (hi[x]! - lo[x]!) * speed(x))[0];
      // When every corner's bounding boxes are already strictly past the threshold and a few cheap box splits can
      // close the reach, subdivide before invoking exact B-rep distance on coarse cells.
      const boxSum = Math.max(...js.map((_, i) => js[i]!.gap - threshold + js[js.length - 1 - i]!.gap - threshold));
      if (split !== undefined && measure.proof.poses > 0 && js.every((j) => j.gap > threshold) && boxSum * 16 >= reach) {
        const mid = (lo[split]! + hi[split]!) / 2;
        cell(lo, hi.map((v, i) => (i === split ? mid : v)));
        cell(lo.map((v, i) => (i === split ? mid : v)), hi);
        return;
      }
      const ds = js.map(distanceOf);
      if (clear(ds)) return void measure.proof.proved++;
      if (near === null && ds.every((d) => d >= 0 && d < CONTACT)) return void (contact = true);
      if (split === undefined || measure.proof.budget <= 0 || measure.proof.poses <= 0) {
        if (!unproved) unproved = { lo, hi, count: 0 };
        unproved.count++;
        return;
      }
      const mid = (lo[split]! + hi[split]!) / 2;
      cell(lo, hi.map((v, i) => (i === split ? mid : v)));
      cell(lo.map((v, i) => (i === split ? mid : v)), hi);
    };
    if (!hits.length) {
      let starts: number[][] = [[...home]];
      for (const k of axes) starts = starts.flatMap((v) => req.axes[k]!.values.slice(0, -1).map((x) => v.map((y, i) => (i === k ? x : y))));
      for (const lo of starts) {
        const hi = lo.map((v, i) => (axes.includes(i) ? req.axes[i]!.values[req.axes[i]!.values.indexOf(v) + 1]! : v));
        cell(lo, hi);
        if (hits.length) break;
      }
    }
    proving = false;
    if (contact) measure.proof.contact.push(pair);
    if (unproved && !hits.length) measure.proof.unproved.push({ ...pair, ...(unproved as { lo: number[]; hi: number[]; count: number }) });
    if (!hits.length) return;

    // Where the state changes along an axis between two values: bisect to the value on the side in the state.
    const edge = (at: number[], k: number, inside: number, outside: number) => {
      while (Math.abs(inside - outside) > req.axes[k]!.resolution) {
        const mid = (inside + outside) / 2;
        if (inState(judge(at.map((v, i) => (i === k ? mid : v))))) inside = mid;
        else outside = mid;
      }
      return inside;
    };
    const worse = (x: Judged, y: Judged) => {
      const sx = (x.state as Extract<PairState, { kind: "in" }>).sample, sy = (y.state as Extract<PairState, { kind: "in" }>).sample;
      return near === null ? (sx.outsideThreads ?? 0) > (sy.outsideThreads ?? 0) : (sx.distance ?? Infinity) < (sy.distance ?? Infinity);
    };
    const onGrid = hits.filter((h) => grid.includes(h));
    const worst = (onGrid.length ? onGrid : hits).reduce((w, h) => (worse(h, w) ? h : w));
    const earlier = (x: Judged, y: Judged) => {
      for (const k of axes) if (x.values[k] !== y.values[k]) return x.values[k]! < y.values[k]!;
      return false;
    };
    const firstJ = hits.reduce((f, h) => (earlier(h, f) ? h : f));
    let first = sampleOf(firstJ);
    const fast = axes.at(-1)!, vs = req.axes[fast]!.values, at = vs.indexOf(firstJ.values[fast]!);
    if (at > 0) {
      const before = judge(firstJ.values.map((v, i) => (i === fast ? vs[at - 1]! : v)));
      if (!inState(before) && before.state.kind === "out") {
        const value = edge(firstJ.values, fast, firstJ.values[fast]!, vs[at - 1]!);
        const refined = judge(firstJ.values.map((v, i) => (i === fast ? value : v)));
        if (inState(refined)) first = sampleOf(refined);
      }
    }
    const ranges = axes.map((k) => {
      // The grid's values along the axis, and the worst pose's own when proving found it between them.
      const line = [...new Set([...req.axes[k]!.values, worst.values[k]!])].sort((x, y) => x - y);
      const states = line.map((x) => inState(judge(worst.values.map((v, i) => (i === k ? x : v)))));
      const out: [number, number][] = [];
      for (let i = 0; i < line.length; i++) {
        if (!states[i]) continue;
        if (i === 0 || !states[i - 1]) out.push([i === 0 ? line[0]! : edge(worst.values, k, line[i]!, line[i - 1]!), line[i]!]);
        out[out.length - 1]![1] = i === line.length - 1 || states[i + 1] ? line[i]! : edge(worst.values, k, line[i]!, line[i + 1]!);
      }
      return out;
    });
    measure.pairs.push({ ...pair, axes, worst: sampleOf(worst), first, ranges });
  }
}

/** A point of model space at a pose, as the moving body's own frame holds it: the body moved back first. */
export function movedBack(place: Rigid, world: readonly number[]): Vec3 {
  return applyRigid(invertRigid(place), world);
}
