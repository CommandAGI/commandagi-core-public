/**
 * ANATOMICAL LANDMARKS AND GIRTHS — the CAD fitting surface over a rigged body.
 *
 * A BONE IS ALREADY A NAMED FRAME, so a landmark is not a new mechanism: it is a bone end plus the
 * bone's own orientation. `posedBoneMatrices` gives every bone its 4×4 world frame under any pose, so
 * "where is the wrist, and which way is it facing" is one lookup, and it is correct in a pose as well
 * as at rest. What this module adds is the VOCABULARY — which bone end is the elbow, which the waist —
 * and the one measurement a frame does not give you.
 *
 * A GIRTH IS A CIRCUMFERENCE AT A BONE PLANE. Take the plane through a point on a bone, perpendicular
 * to that bone; intersect the body surface with it; the girth is the perimeter of the resulting
 * cross-section. Two decisions in that sentence are load-bearing:
 *
 *   • **The CONVEX HULL perimeter, not the raw outline.** A tape measure is a taut loop, so it bridges
 *     every concavity — the waist crease, the gap between an arm and the ribs. The raw section
 *     perimeter measures the surface, which is a different (larger) quantity and is not what any
 *     anthropometric table means by a girth. This is a modelling decision and it is why
 *     `landmarks.test.ts` checks the implementation against a CYLINDER, whose girth is 2πr — a value
 *     that comes from geometry rather than from this file.
 *
 *   • **The section is restricted to the SKIN THE SEGMENT DRIVES, then reduced to one connected loop.**
 *     Both halves were forced by measurement, not chosen. A plane through the chest also cuts both
 *     arms; perpendicular to a forearm it cuts the whole torso lengthways — a hull over all of that
 *     measured **1.76 m for a forearm**. Linking the crossings into loops through the mesh's own
 *     adjacency fixed the forearm and the calf, and still measured **1135 mm for an upper arm** and
 *     **926 mm for a thigh**, because in this posture the arm-and-torso section really is ONE loop
 *     through the armpit and the two thighs really are one loop through the crotch. Topology cannot
 *     separate them; anatomy can, and MakeHuman ships it. A site declares WHICH BONES' skin it
 *     measures, and a surface edge counts only where the majority of both endpoints' skin belongs to
 *     that set. So "the tape goes round the biceps" is the same sentence the weight file already
 *     writes, and there is no radius or distance threshold to tune.
 *
 *     Loop adjacency is keyed by the crossed edge's BASE-MESH vertex pair, not its surface pair.
 *     `BodySurface` is split at UV seams, so a seam is two coincident surface edges with different
 *     indices — keyed by those, every loop would break at every seam. `sourceVertex` names the base
 *     vertex each copy came from, and both copies of a seam name the same one.
 *
 * NOT ANSUR. These are measurements ON THIS MESH at named sites, not population statistics; a girth
 * here is the circumference of the body the sliders describe, and comparing it to a percentile table
 * is a separate exercise the platform does not currently do.
 */

import type { ArmaturePose, Mat4, SkinWeights } from "../rig";
import type { Placement } from "../types";
import { posedBoneMatrices } from "../rig";

import type { BodySurface } from "./surface";
import { houseBone, type MakeHumanRig } from "./skeleton";

type Vec3 = [number, number, number];

// ------------------------------------------------------------------------------------------------
// Landmarks
// ------------------------------------------------------------------------------------------------

/** Which end of a bone a landmark sits at. A bone's head is its joint; its tail is the next one. */
export type BoneEnd = "head" | "tail";

export interface LandmarkSite {
  readonly id: string;
  /** House bone name — see `skeleton.ts`'s vocabulary. */
  readonly bone: string;
  readonly end: BoneEnd;
  /** Why this bone end IS this landmark. Anatomy, so it is stated rather than implied by the id. */
  readonly because: string;
}

/**
 * The landmark vocabulary.
 *
 * Sided sites are declared once and mirrored, so a one-sided omission is not expressible. Every entry
 * is a bone END rather than a point along a bone, because a bone end is a joint the mesh itself
 * defines — a fraction along a bone would be a number we chose.
 */
export const LANDMARK_SITES: readonly LandmarkSite[] = (() => {
  const out: LandmarkSite[] = [];
  const centre = (id: string, bone: string, end: BoneEnd, because: string): void => {
    out.push({ id, bone, end, because });
  };
  const sided = (id: string, bone: string, end: BoneEnd, because: string): void => {
    for (const side of ["L", "R"] as const)
      out.push({ id: `${id}.${side}`, bone: `${bone}.${side}`, end, because });
  };

  sided("shoulder", "upper_arm", "head", "the glenohumeral joint — where the arm chain starts");
  sided("elbow", "forearm", "head", "the humeroulnar joint, shared with the upper arm's tail");
  sided("wrist", "hand", "head", "the radiocarpal joint, where the hand chain starts");
  sided("hand_centre", "hand", "tail", "the hand bone's tip, mid-palm rather than a fingertip");
  sided("hip", "thigh", "head", "the femoral head");
  sided("knee", "shin", "head", "the tibiofemoral joint");
  sided("ankle", "foot", "head", "the talocrural joint");
  sided("toe", "foot", "tail", "the ball of the foot, where the toe chains start");
  for (const digit of ["thumb", "index", "middle", "ring", "pinky"])
    sided(`${digit}_tip`, `${digit}.3`, "tail", "the distal phalanx tip");

  centre("pelvis", "spine", "head", "the base of the spine chain, at the sacrum");
  centre("waist", "spine.3", "head", "the lumbar joint between the pelvis and the ribcage");
  centre("chest", "spine.5", "head", "the top of the thoracic chain, at the sternal notch");
  centre("neck", "neck", "head", "the cervicothoracic junction");
  centre("head", "head", "head", "the atlanto-occipital joint — where the skull sits on the neck");
  centre("crown", "head", "tail", "the head bone's tip, the top of the skull");

  return out;
})();

/** A resolved landmark: a position and the full frame of the bone it belongs to. */
export interface Landmark {
  readonly id: string;
  readonly bone: string;
  /** Millimetres, in the same frame as `BodySurface.positions`. */
  readonly position: Vec3;
  /**
   * The bone's world frame at this landmark: +Y along the bone, +X on its declared rotation plane's
   * normal. Column-major 4×4, translated to {@link position}.
   */
  readonly frame: Mat4;
}

/**
 * Resolve every landmark for a rig, optionally under a pose.
 *
 * Posed rather than rest-only because a landmark's whole job downstream is CAD fitting, and a garment
 * or a brace is fitted to the body in a posture. With no pose this is the rest frame, which is where
 * the mesh's own vertices are.
 */
export function landmarks(
  rig: MakeHumanRig,
  pose: ArmaturePose = {},
  world?: Placement,
): Landmark[] {
  const posed = posedBoneMatrices(rig.armature, pose, world);
  return LANDMARK_SITES.map((site) => {
    const index = rig.boneIndex.get(site.bone);
    if (index === undefined)
      throw new Error(`landmark ${site.id} names bone ${site.bone}, which this armature lacks`);
    const bone = rig.armature.bones[index]!;
    const m = posed[index]!;
    // A bone's posed frame has its HEAD at the origin, so the head is the translation column and the
    // tail is that plus the bone's own length along local +Y. Reading the tail off the frame rather
    // than off `bone.tail` is what makes a posed landmark follow the pose.
    if (site.end === "head") return frameAt(site, bone.name, m, [m[12]!, m[13]!, m[14]!]);
    const length = Math.hypot(
      bone.tail[0] - bone.head[0],
      bone.tail[1] - bone.head[1],
      bone.tail[2] - bone.head[2],
    );
    return frameAt(site, bone.name, m, [
      m[12]! + m[4]! * length,
      m[13]! + m[5]! * length,
      m[14]! + m[6]! * length,
    ]);
  });
}

function frameAt(site: LandmarkSite, bone: string, m: Mat4, position: Vec3): Landmark {
  const frame = m.slice();
  frame[12] = position[0];
  frame[13] = position[1];
  frame[14] = position[2];
  return { id: site.id, bone, position, frame };
}

/** Index landmarks by id, loudly rejecting a duplicate rather than letting one win. */
export function landmarkMap(list: readonly Landmark[]): Map<string, Landmark> {
  const map = new Map<string, Landmark>();
  for (const mark of list) {
    if (map.has(mark.id)) throw new Error(`duplicate landmark ${mark.id}`);
    map.set(mark.id, mark);
  }
  return map;
}

// ------------------------------------------------------------------------------------------------
// Girths
// ------------------------------------------------------------------------------------------------

export interface GirthSite {
  readonly id: string;
  /** House bone name whose axis is the section's normal. */
  readonly bone: string;
  /** Fraction along the bone, head (0) to tail (1), where the plane sits. */
  readonly at: number;
  /**
   * The bones whose skin this girth measures — house names, INCLUDING {@link bone}.
   *
   * This is the anatomy, and it is why a site is a declaration rather than just a plane. A plane
   * perpendicular to the humerus also cuts the ribcage, and in this posture the two are one connected
   * section through the armpit; naming the segment's own bones is what separates them, using weights
   * MakeHuman shipped rather than a distance we invented.
   */
  readonly skin: readonly string[];
  readonly because: string;
}

/**
 * The girth vocabulary.
 *
 * `at` is a fraction along a bone rather than an absolute height, so a girth site tracks the body: the
 * chest girth of a tall body is taken higher off the floor, at the same place on the same bone. Sites
 * sit at a bone's MIDPOINT wherever the anatomy allows, because a plane through a joint cuts the
 * neighbouring segment at an angle and measures a smeared section of both.
 */
export const GIRTH_SITES: readonly GirthSite[] = (() => {
  const out: GirthSite[] = [];
  const centre = (
    id: string,
    bone: string,
    at: number,
    skin: readonly string[],
    because: string,
  ): void => {
    out.push({ id, bone, at, skin, because });
  };
  const sided = (
    id: string,
    bone: string,
    at: number,
    skin: readonly string[],
    because: string,
  ): void => {
    for (const side of ["L", "R"] as const)
      out.push({
        id: `${id}.${side}`,
        bone: `${bone}.${side}`,
        at,
        skin: skin.map((n) => `${n}.${side}`),
        because,
      });
  };

  centre(
    "chest",
    "spine.4",
    0.8,
    ["spine.3", "spine.4", "spine.5", "breast.L", "breast.R"],
    "the fullest thoracic section, BELOW the armpit — higher up, the plane leaves the thorax through " +
      "the shoulders and the section stops going round the body at all",
  );
  centre(
    "waist",
    "spine.3",
    0.5,
    ["spine.2", "spine.3"],
    "the lumbar segment between ribcage and pelvis",
  );
  centre(
    "hip",
    "spine",
    0.0,
    ["spine", "pelvis.L", "pelvis.R", "thigh.L", "thigh.R"],
    "at the sacrum, across the widest part of the pelvis — the buttock skin is the thighs' and the " +
      "pelvis bones', so a spine-only set leaves the section open at the back",
  );
  centre(
    "neck",
    "neck.2",
    0.5,
    ["neck", "neck.2", "neck.3"],
    "the mid-cervical segment, above the thyroid cartilage and clear of the trapezius — NOT the " +
      "anthropometric neck circumference, which is taken lower and reads larger",
  );
  centre("head", "head", 0.45, ["head"], "around the skull, above the brow and below the crown");
  sided(
    "upper_arm",
    "upper_arm",
    0.5,
    ["upper_arm", "upper_arm.2"],
    "the mid-humerus, the standard biceps girth site",
  );
  sided(
    "forearm",
    "forearm",
    0.25,
    ["forearm", "forearm.2"],
    "the proximal forearm, where its girth is greatest",
  );
  sided(
    "wrist",
    "hand",
    0.0,
    ["forearm.2", "hand"],
    "at the radiocarpal joint, the narrowest part of the arm",
  );
  sided(
    "thigh",
    "thigh",
    0.25,
    ["thigh", "thigh.2", "pelvis"],
    "the proximal femur, just below the gluteal fold — the inner and upper skin there is the pelvis " +
      "bone's, so a femur-only set leaves the section open",
  );
  sided("calf", "shin", 0.25, ["shin", "shin.2"], "the proximal tibia, at the belly of the calf");

  return out;
})();

export interface Girth {
  readonly id: string;
  /** Circumference in millimetres. */
  readonly circumferenceMm: number;
  /** Where the measuring plane sits, millimetres. */
  readonly origin: Vec3;
  /** The plane's unit normal — the bone's axis. */
  readonly normal: Vec3;
  /** How many surface edges the plane crossed within the kept loop. */
  readonly samples: number;
  /** Whether that loop actually wraps the bone. False makes {@link circumferenceMm} meaningless. */
  readonly encircles: boolean;
}

/**
 * The share of a vertex's skin that a girth site's bone set must hold for its edges to count.
 *
 * A MAJORITY, which is the only threshold with a meaning rather than a tuning: the vertex is more this
 * segment's than anything else's. Skin weights blend across a joint, so an exact rule ("weighted only
 * to these bones") would erase the band either side of every joint and a permissive one ("weighted at
 * all") would put the ribcage back into the biceps.
 */
const SEGMENT_SKIN_MAJORITY = 0.5;

/**
 * Every declared girth on a body's REST surface.
 *
 * Rest, not posed: `BodySurface.positions` are the bind-pose vertices, and measuring a posed body means
 * deforming the mesh first (`rig.ts`'s `deform`) and passing the result in as `positions`. That is a
 * deliberate split — this module measures a surface it is handed and never decides which surface.
 *
 * `skin` is the body's bound weights (`makeHumanSkinWeights`). Required, not optional: without it a
 * girth is the section of whatever else the plane happens to cut, which measured a 1.1 m upper arm.
 */
export function bodyGirths(rig: MakeHumanRig, surface: BodySurface, skin: SkinWeights): Girth[] {
  return GIRTH_SITES.map((site) => {
    const bone = houseBone(rig, site.bone);
    const axis = unit([
      bone.tail[0] - bone.head[0],
      bone.tail[1] - bone.head[1],
      bone.tail[2] - bone.head[2],
    ]);
    const origin: Vec3 = [
      bone.head[0] + (bone.tail[0] - bone.head[0]) * site.at,
      bone.head[1] + (bone.tail[1] - bone.head[1]) * site.at,
      bone.head[2] + (bone.tail[2] - bone.head[2]) * site.at,
    ];
    const measured = girthAt(surface, origin, axis, segmentSkin(rig, skin, site.skin));
    // Loud, both ways. Nothing crossed means the site names the wrong bone or fraction; an open arc
    // means the skin set does not wrap the segment. Either produces a number that reads as anatomy.
    if (measured.samples === 0)
      throw new Error(
        `girth ${site.id} measured nothing — the plane at ${site.at} along ${site.bone} crosses no ` +
          `edge whose skin belongs to ${site.skin.join(", ")}`,
      );
    if (!measured.encircles)
      throw new Error(
        `girth ${site.id} sectioned ${measured.samples} points that do not go round ${site.bone} — ` +
          `an open arc has no circumference, and its hull perimeter would read as one`,
      );
    return { id: site.id, ...measured, origin, normal: axis };
  });
}

/**
 * Which surface vertices belong to a segment: those whose skin is a {@link SEGMENT_SKIN_MAJORITY}
 * share on the named bones.
 */
export function segmentSkin(
  rig: MakeHumanRig,
  skin: SkinWeights,
  boneNames: readonly string[],
): Uint8Array {
  const wanted = new Set<number>();
  for (const name of boneNames) {
    const index = rig.boneIndex.get(name);
    // Loud: a girth site naming a bone the armature lacks is a site written against another skeleton,
    // and silently measuring the remaining bones would produce a plausible wrong number.
    if (index === undefined)
      throw new Error(`girth site names bone ${JSON.stringify(name)}, which this armature lacks`);
    wanted.add(index);
  }
  const count = skin.boneIndex.length / skin.influences;
  const out = new Uint8Array(count);
  for (let v = 0; v < count; v++) {
    let share = 0;
    for (let k = 0; k < skin.influences; k++)
      if (wanted.has(skin.boneIndex[v * skin.influences + k]!))
        share += skin.weight[v * skin.influences + k]!;
    out[v] = share >= SEGMENT_SKIN_MAJORITY ? 1 : 0;
  }
  return out;
}

/**
 * The circumference of the body's cross-section at a plane: hull perimeter of the section, restricted
 * to the component nearest the plane's origin.
 *
 * Returns `circumferenceMm: 0` for a plane that misses the surface entirely — which is a real answer
 * (nothing crosses it), not a swallowed failure, and is distinguishable by `samples === 0`.
 */
export function girthAt(
  surface: BodySurface,
  origin: Vec3,
  normal: Vec3,
  /**
   * Optional per-surface-vertex membership mask (see {@link segmentSkin}). An edge counts only where
   * BOTH endpoints are members — one-ended edges are exactly the ones leaving the segment. With no
   * mask every edge counts, which is what the cylinder in the tests measures.
   */
  member?: Uint8Array,
): { circumferenceMm: number; samples: number; encircles: boolean } {
  const n = unit(normal);
  const positions = surface.positions;
  const indices = surface.indices;
  const source = surface.sourceVertex;
  const signedDistance = (v: number): number =>
    (positions[v * 3]! - origin[0]) * n[0] +
    (positions[v * 3 + 1]! - origin[1]) * n[1] +
    (positions[v * 3 + 2]! - origin[2]) * n[2];

  // Two in-plane axes, so the section can be hulled as a 2D problem. Any pair orthogonal to `n` does;
  // a hull perimeter is rotation-invariant, so the choice never enters the answer.
  const seed: Vec3 = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(seed, n));
  const w = cross(n, u);

  const xs: number[] = [];
  const ys: number[] = [];
  const radius: number[] = [];
  /** Base-mesh edge key → index into the crossing arrays. Coincident seam edges collapse onto one. */
  const byEdge = new Map<number, number>();

  const crossing = (a: number, b: number): number => {
    if (member && !(member[a] && member[b])) return -1;
    const va = source[a]!;
    const vb = source[b]!;
    const key = va < vb ? va * 0x10000 + vb : vb * 0x10000 + va;
    const existing = byEdge.get(key);
    if (existing !== undefined) return existing;
    const da = signedDistance(a);
    const db = signedDistance(b);
    if (da === db || da > 0 === db > 0) return -1;
    const t = da / (da - db);
    const px = positions[a * 3]! + (positions[b * 3]! - positions[a * 3]!) * t - origin[0];
    const py =
      positions[a * 3 + 1]! + (positions[b * 3 + 1]! - positions[a * 3 + 1]!) * t - origin[1];
    const pz =
      positions[a * 3 + 2]! + (positions[b * 3 + 2]! - positions[a * 3 + 2]!) * t - origin[2];
    const x = px * u[0] + py * u[1] + pz * u[2];
    const y = px * w[0] + py * w[1] + pz * w[2];
    const id = xs.length;
    xs.push(x);
    ys.push(y);
    radius.push(Math.hypot(x, y));
    byEdge.set(key, id);
    return id;
  };

  // Union-find over crossings: two crossings on the same triangle are on the same loop.
  const parent: number[] = [];
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[i] !== root) {
      const next = parent[i]!;
      parent[i] = root;
      i = next;
    }
    return root;
  };
  const link = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    const hits: number[] = [];
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const id = crossing(p, q);
      if (id >= 0) {
        while (parent.length <= id) parent.push(parent.length);
        hits.push(id);
      }
    }
    // Two crossings is the ordinary case and the only one that states an adjacency. A triangle with a
    // vertex exactly on the plane can report one or three; its points still exist and are still hulled
    // if their loop is chosen, but it contributes no edge — inventing one would join separate loops.
    if (hits.length === 2) link(hits[0]!, hits[1]!);
  }
  if (xs.length === 0) return { circumferenceMm: 0, samples: 0, encircles: false };

  // The loop containing the crossing NEAREST the origin. The origin is on the bone, so that loop is
  // the one wrapped around it — the forearm rather than the torso the same plane also slices.
  let nearest = 0;
  for (let i = 1; i < radius.length; i++) if (radius[i]! < radius[nearest]!) nearest = i;
  const chosen = find(nearest);
  const keptX: number[] = [];
  const keptY: number[] = [];
  for (let i = 0; i < xs.length; i++)
    if (find(i) === chosen) {
      keptX.push(xs[i]!);
      keptY.push(ys[i]!);
    }

  // ENCIRCLEMENT. A hull perimeter is a CIRCUMFERENCE only if the loop actually goes round the bone.
  // Restricting the section (by skin, or by a plane that clips a limb obliquely) can leave an open ARC,
  // whose hull is a there-and-back sliver — a number of the right order that means nothing. So the
  // origin, which sits ON the bone, must lie inside the hull, and the answer is refused otherwise.
  const hull = convexHull(keptX, keptY);
  if (!enclosesOrigin(keptX, keptY, hull))
    return { circumferenceMm: 0, samples: keptX.length, encircles: false };
  return {
    circumferenceMm: hullPerimeter(keptX, keptY, hull),
    samples: keptX.length,
    encircles: true,
  };
}

/** Convex hull of a 2D point set as indices in CCW order — Andrew's monotone chain. */
function convexHull(xs: readonly number[], ys: readonly number[]): number[] {
  const order = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]! || ys[a]! - ys[b]!);
  const turn = (o: number, a: number, b: number): number =>
    (xs[a]! - xs[o]!) * (ys[b]! - ys[o]!) - (ys[a]! - ys[o]!) * (xs[b]! - xs[o]!);
  const build = (source: number[]): number[] => {
    const chain: number[] = [];
    for (const i of source) {
      while (chain.length >= 2 && turn(chain[chain.length - 2]!, chain[chain.length - 1]!, i) <= 0)
        chain.pop();
      chain.push(i);
    }
    chain.pop();
    return chain;
  };
  return [...build(order), ...build(order.slice().reverse())];
}

/** Perimeter of a hull given as point indices in order. */
function hullPerimeter(xs: readonly number[], ys: readonly number[], hull: readonly number[]): number {
  if (hull.length < 3) return 0;
  let perimeter = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    perimeter += Math.hypot(xs[b]! - xs[a]!, ys[b]! - ys[a]!);
  }
  return perimeter;
}

/** Whether (0, 0) — the point on the bone — lies strictly inside the hull. */
function enclosesOrigin(
  xs: readonly number[],
  ys: readonly number[],
  hull: readonly number[],
): boolean {
  if (hull.length < 3) return false;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    // The chain is built CCW, so the origin is inside exactly when it is left of every hull edge.
    if ((xs[b]! - xs[a]!) * (0 - ys[a]!) - (ys[b]! - ys[a]!) * (0 - xs[a]!) <= 0) return false;
  }
  return true;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function unit(a: Vec3): Vec3 {
  const length = Math.hypot(a[0], a[1], a[2]);
  // A zero-length axis has no plane, and inventing one puts a measurement somewhere arbitrary.
  if (!(length > 0)) throw new Error("a measuring plane needs a non-degenerate normal");
  return [a[0] / length, a[1] / length, a[2] / length];
}
