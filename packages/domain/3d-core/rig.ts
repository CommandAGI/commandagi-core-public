// Skeletal animation — ARMATURE (bones) + linear-blend SKINNING. Pure, additive, kernel-free.
//
// This is REAL skeletal animation over the 3D document, sitting alongside the pervasive keyframe
// animation (model/animation.ts) and the dynamics layer (model/types.ts DynamicsSpec). An {@link Armature}
// is a hierarchy of {@link Bone}s with a bind pose (each bone a head→tail segment + roll). A
// {@link SkinBinding} attaches a mesh/subdiv/meshBody's vertices to those bones with linear-blend-skinning
// weights (auto-computed from bone-envelope distance by default, or stored explicitly). Given a per-bone
// POSE (rotations/translations over time — keyframed by the Timeline, or driven by the ragdoll dynamics
// seam), {@link skinMatrices} produces per-bone skinning matrices and {@link deform} applies linear blend
// skinning to the vertices — exactly the vertex-deform contract the viewport's sim-deformable path uses,
// so skinned meshes render through the same `position.needsUpdate` mechanism.
//
// NAMING: the doc already has a `SkeletonFeature` — that is SWC neuronal/vascular morphology, a DIFFERENT
// thing. This module is the animation ARMATURE / RIG. We never touch SkeletonFeature.
//
// Additive: `ThreeDDocument.armatures?` + `ThreeDDocument.skins?` are optional; every document loads +
// behaves unchanged (a document with no armatures skins nothing).
//
// MATH (linear blend skinning, the industry-standard fast skin):
//   Bind absolute matrix   B_i  = world frame of bone i in the BIND pose (Y axis along head→tail + roll).
//   Local bind matrix      L_i  = B_parent(i)^-1 · B_i.
//   Posed absolute matrix  P_i  = P_parent(i) · L_i · Δ_i     (Δ_i = the bone's local pose delta)
//   Skinning matrix        M_i  = P_i · B_i^-1
//   Deformed vertex        v'   = Σ_j  w_ij · (M_j · v)
// With every Δ_i = identity, P_i telescopes to B_i, so M_i = I and the mesh deforms to itself (rest).

import type { Vec3 } from "./kernel/geom";
import type { ThreeDDocument, Placement } from "./types";
import { newId, type Id } from "./ids";

// ============================================================================
// Types
// ============================================================================

/** One bone of an armature: a head→tail segment in armature space (mm), with a roll about its axis. */
export interface Bone {
  id: Id;
  name: string;
  /** Parent bone id (absent ⇒ a root bone). */
  parent?: Id;
  /** Bone origin (the joint), armature space, mm. The bone's local frame origin. */
  head: Vec3;
  /** Bone tip, armature space, mm. The bone's +Y (length) axis points head→tail. */
  tail: Vec3;
  /** Roll about the bone axis (radians) — orients the local X/Z frame. Default 0. */
  roll?: number;
}

/** A bone hierarchy with a bind pose. Placed in object space by `transform` (default identity). */
export interface Armature {
  id: Id;
  name: string;
  bones: Bone[];
  /** Where the whole armature sits in the document's object space. Default identity. */
  transform?: Placement;
}

/** A per-bone pose delta (LOCAL, about the bone head). Absent channels default to no motion. */
export interface BonePose {
  /** Local rotation about the head, Euler XYZ DEGREES (intuitive for a timeline). */
  rot?: [number, number, number];
  /** Local translation of the head (mm). */
  pos?: [number, number, number];
}

/** A whole-armature pose = per-bone-id delta. Bones absent from the map stay at bind. */
export type ArmaturePose = Record<Id, BonePose>;

/**
 * Linear-blend-skinning weights for one bound mesh: a fixed number of bone influences per vertex, stored
 * flat. `boneIndex[v*influences + k]` indexes into the armature's `bones` array (-1 = unused slot);
 * `weight[...]` is the matching blend weight (the used slots sum to 1 per vertex).
 */
export interface SkinWeights {
  /** Influence slots per vertex (typically 4). */
  influences: number;
  /** vCount·influences bone indices (-1 = unused). */
  boneIndex: number[];
  /** vCount·influences blend weights. */
  weight: number[];
}

/**
 * Binds a mesh-ish feature's vertices to an armature for linear-blend skinning. `weights` may be stored
 * explicitly (authored / baked) or omitted — omitted ⇒ recompute auto envelope weights against the
 * feature's vertices at bind time.
 *
 * THERE IS NO `space` FIELD, and its removal is the point rather than an omission. It carried
 * `"mesh" | "cage"` — which vertex set the weights index — and was DECLARED AND READ BY NOTHING: the
 * viewport captured its rest positions from whatever geometry it had just rendered and never looked, so a
 * document could claim either value and no code would disagree. It also could not have been made true by
 * being read, because the resolution a weight set lives at is a property of the MESH DATA, not a choice a
 * document gets to record — honouring `"mesh"` on a body whose weights are cage-indexed would have bound
 * 14,517 weights to 218,586 vertices. The fact now travels with the arrays it describes, as
 * `MeshBodyData.refinement.cageRest` (`ui/model/rebuild.ts`), where it cannot be set to something false.
 */
export interface SkinBinding {
  id: Id;
  armatureId: Id;
  /** The bound feature (meshBody / subdivBody / any vertex-bearing feature). */
  targetFeature: Id;
  weights?: SkinWeights;
}

// ============================================================================
// Construction / editing (pure)
// ============================================================================

export function newArmature(name = "Armature"): Armature {
  return { id: newId("arm"), name, bones: [] };
}

/** Append a bone (defaulting head/tail to a short unit bone stacked on the last bone's tip). */
export function addBone(arm: Armature, patch?: Partial<Bone>): { arm: Armature; boneId: Id } {
  const last = arm.bones[arm.bones.length - 1];
  const head: Vec3 = patch?.head ?? (last ? [...last.tail] : [0, 0, 0]);
  const tail: Vec3 = patch?.tail ?? [head[0], head[1] + 10, head[2]];
  const bone: Bone = {
    id: patch?.id ?? newId("bone"),
    name: patch?.name ?? `Bone ${arm.bones.length + 1}`,
    parent: patch?.parent ?? (last ? last.id : undefined),
    head,
    tail,
    roll: patch?.roll,
  };
  return { arm: { ...arm, bones: [...arm.bones, bone] }, boneId: bone.id };
}

/** Reparent a bone (guards against cycles — a bone can't become its own ancestor). */
export function reparentBone(arm: Armature, boneId: Id, parent: Id | undefined): Armature {
  if (boneId === parent) return arm;
  if (parent && isAncestor(arm, boneId, parent)) return arm; // would create a cycle
  return { ...arm, bones: arm.bones.map((b) => (b.id === boneId ? { ...b, parent } : b)) };
}

/** True if `maybeAncestor` is an ancestor of `boneId` in the bone tree. */
export function isAncestor(arm: Armature, maybeAncestor: Id, boneId: Id): boolean {
  const byId = new Map(arm.bones.map((b) => [b.id, b]));
  let cur = byId.get(boneId);
  let guard = 0;
  while (cur?.parent && guard++ < 1024) {
    if (cur.parent === maybeAncestor) return true;
    cur = byId.get(cur.parent);
  }
  return false;
}

export function updateBone(arm: Armature, boneId: Id, patch: Partial<Bone>): Armature {
  return {
    ...arm,
    bones: arm.bones.map((b) => (b.id === boneId ? { ...b, ...patch, id: b.id } : b)),
  };
}

export function removeBone(arm: Armature, boneId: Id): Armature {
  // Re-parent orphans to the removed bone's parent (keep the tree connected).
  const removed = arm.bones.find((b) => b.id === boneId);
  const newParent = removed?.parent;
  return {
    ...arm,
    bones: arm.bones
      .filter((b) => b.id !== boneId)
      .map((b) => (b.parent === boneId ? { ...b, parent: newParent } : b)),
  };
}

/** Parent-before-child bone order (a stable topological sort of the hierarchy). */
export function boneOrder(arm: Armature): number[] {
  const idx = new Map(arm.bones.map((b, i) => [b.id, i]));
  const depth = (i: number): number => {
    let d = 0;
    let cur = arm.bones[i];
    let guard = 0;
    while (cur?.parent != null && guard++ < 1024) {
      d++;
      const p = idx.get(cur.parent);
      if (p == null) break;
      cur = arm.bones[p];
    }
    return d;
  };
  return arm.bones.map((_, i) => i).sort((a, b) => depth(a) - depth(b) || a - b);
}

// ============================================================================
// 4×4 matrix math — column-major (m[col*4 + row]), three.js / glMatrix convention.
// ============================================================================

export type Mat4 = number[]; // length 16, column-major

export function mat4Identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** a · b (apply b first, then a, to a column vector). */
export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        a[0 * 4 + r]! * b[c * 4 + 0]! +
        a[1 * 4 + r]! * b[c * 4 + 1]! +
        a[2 * 4 + r]! * b[c * 4 + 2]! +
        a[3 * 4 + r]! * b[c * 4 + 3]!;
    }
  }
  return o;
}

/** Compose translation + a 3×3 column-basis into a 4×4. Columns x,y,z are the basis vectors. */
function mat4FromBasis(x: Vec3, y: Vec3, z: Vec3, t: Vec3): Mat4 {
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, t[0], t[1], t[2], 1];
}

export function mat4TransformPoint(m: Mat4, v: Vec3): Vec3 {
  const [x, y, z] = v;
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/** General 4×4 inverse (cofactor method). Returns identity if singular. */
export function mat4Invert(m: Mat4): Mat4 {
  const a00 = m[0]!,
    a01 = m[1]!,
    a02 = m[2]!,
    a03 = m[3]!;
  const a10 = m[4]!,
    a11 = m[5]!,
    a12 = m[6]!,
    a13 = m[7]!;
  const a20 = m[8]!,
    a21 = m[9]!,
    a22 = m[10]!,
    a23 = m[11]!;
  const a30 = m[12]!,
    a31 = m[13]!,
    a32 = m[14]!,
    a33 = m[15]!;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) return mat4Identity();
  det = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * det,
    (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det,
    (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det,
    (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det,
    (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det,
    (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det,
    (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det,
    (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det,
    (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ];
}

const DEG2RAD = Math.PI / 180;

/** Euler XYZ (radians) → 4×4 rotation, translation `t`. Intrinsic XYZ (matches animation.ts). */
function mat4FromEulerPos(rx: number, ry: number, rz: number, t: Vec3): Mat4 {
  const cx = Math.cos(rx),
    sx = Math.sin(rx);
  const cy = Math.cos(ry),
    sy = Math.sin(ry);
  const cz = Math.cos(rz),
    sz = Math.sin(rz);
  // R = Rx · Ry · Rz (column-major basis columns).
  const x: Vec3 = [cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz];
  const y: Vec3 = [-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz];
  const z: Vec3 = [sy, -sx * cy, cx * cy];
  return mat4FromBasis(x, y, z, t);
}

function placementMatrix(p?: Placement): Mat4 {
  if (!p) return mat4Identity();
  const [qx, qy, qz, qw] = p.quaternion;
  const s = p.scale ?? 1;
  const x2 = qx + qx,
    y2 = qy + qy,
    z2 = qz + qz;
  const xx = qx * x2,
    xy = qx * y2,
    xz = qx * z2;
  const yy = qy * y2,
    yz = qy * z2,
    zz = qz * z2;
  const wx = qw * x2,
    wy = qw * y2,
    wz = qw * z2;
  return [
    (1 - (yy + zz)) * s,
    (xy + wz) * s,
    (xz - wy) * s,
    0,
    (xy - wz) * s,
    (1 - (xx + zz)) * s,
    (yz + wx) * s,
    0,
    (xz + wy) * s,
    (yz - wx) * s,
    (1 - (xx + yy)) * s,
    0,
    p.position[0],
    p.position[1],
    p.position[2],
    1,
  ];
}

// ============================================================================
// Bind / pose matrices, skinning matrices (pure)
// ============================================================================

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** The bind-pose absolute (armature-space) frame of a bone: +Y along head→tail, +roll about it. */
export function boneBindLocalFrame(bone: Bone): Mat4 {
  const y = norm(sub(bone.tail, bone.head));
  // Pick a stable reference to seed X, avoiding degeneracy when the bone is near-vertical.
  const ref: Vec3 = Math.abs(y[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  let x = norm(cross(ref, y));
  if (!isFinite(x[0])) x = [1, 0, 0];
  let z = norm(cross(x, y));
  // Apply roll: rotate x/z about y.
  const roll = bone.roll ?? 0;
  if (roll) {
    const c = Math.cos(roll),
      s = Math.sin(roll);
    const xr: Vec3 = [x[0] * c + z[0] * s, x[1] * c + z[1] * s, x[2] * c + z[2] * s];
    const zr: Vec3 = [z[0] * c - x[0] * s, z[1] * c - x[1] * s, z[2] * c - x[2] * s];
    x = xr;
    z = zr;
  }
  return mat4FromBasis(x, y, z, bone.head);
}

/** Absolute bind matrices B_i (armature space, no armature.transform applied), index-aligned to bones. */
export function boneBindMatrices(arm: Armature): Mat4[] {
  return arm.bones.map((b) => boneBindLocalFrame(b));
}

/** Local bind matrices L_i = B_parent^-1 · B_i (or B_i for a root), index-aligned to `arm.bones`. */
export function boneLocalMatrices(arm: Armature): Mat4[] {
  const bind = boneBindMatrices(arm);
  const bindInv = bind.map((m) => mat4Invert(m));
  const idxById = new Map(arm.bones.map((b, i) => [b.id, i]));
  return arm.bones.map((b, i) => {
    const pIdx = b.parent != null ? idxById.get(b.parent) : undefined;
    return pIdx != null ? mat4Mul(bindInv[pIdx]!, bind[i]!) : bind[i]!;
  });
}

/**
 * The POSED absolute (world) frames P_i for every bone under `pose`, index-aligned to `arm.bones`. P_i is
 * the world frame the bone occupies after posing — its origin is the posed bone head, its orientation the
 * posed bone frame. Used by the editor to place the pose gizmo and draw the deformed skeleton.
 */
export function posedBoneMatrices(
  arm: Armature,
  pose: ArmaturePose = {},
  world?: Placement,
): Mat4[] {
  const bind = boneBindMatrices(arm);
  const local = boneLocalMatrices(arm);
  const idxById = new Map(arm.bones.map((b, i) => [b.id, i]));
  const worldM = placementMatrix(world ?? arm.transform);
  const posedAbs: Mat4[] = new Array(arm.bones.length);
  for (const i of boneOrder(arm)) {
    const bone = arm.bones[i]!;
    const pIdx = bone.parent != null ? idxById.get(bone.parent) : undefined;
    const bp = pose[bone.id];
    const rot = bp?.rot ?? [0, 0, 0];
    const pos = bp?.pos ?? [0, 0, 0];
    const delta = mat4FromEulerPos(rot[0] * DEG2RAD, rot[1] * DEG2RAD, rot[2] * DEG2RAD, pos);
    const posedLocal = mat4Mul(local[i]!, delta);
    const parentAbs = pIdx != null ? posedAbs[pIdx]! : worldM;
    posedAbs[i] = mat4Mul(parentAbs, posedLocal);
  }
  void bind;
  return posedAbs;
}

/**
 * Skinning matrices M_i = (P_i · (world · B_i)^-1) for every bone, index-aligned to `arm.bones`. `pose`
 * maps bone id → local delta (rotation about the head + translation); absent bones stay at bind. `world`
 * is the armature placement (defaults to `arm.transform`). Multiply a bind-space vertex by M_i (blended by
 * weight) to skin it — with an all-identity pose every M_i is identity (mesh deforms to itself).
 */
export function skinMatrices(arm: Armature, pose: ArmaturePose = {}, world?: Placement): Mat4[] {
  const bind = boneBindMatrices(arm);
  const worldM = placementMatrix(world ?? arm.transform);
  const posedAbs = posedBoneMatrices(arm, pose, world);
  return arm.bones.map((_, i) => {
    const bindWorld = mat4Mul(worldM, bind[i]!);
    return mat4Mul(posedAbs[i]!, mat4Invert(bindWorld));
  });
}

/**
 * The frame each bone's LOCAL pose delta rotates within: F_i = P_parent(posed) · L_i (for a root,
 * world · L_i). The editor uses F_i to convert a gizmo's world-space rotation back into the bone's local
 * pose delta: delta_i = F_i^-1 · (gizmo world frame).
 */
export function boneDeltaFrames(arm: Armature, pose: ArmaturePose = {}, world?: Placement): Mat4[] {
  const local = boneLocalMatrices(arm);
  const posed = posedBoneMatrices(arm, pose, world);
  const worldM = placementMatrix(world ?? arm.transform);
  const idxById = new Map(arm.bones.map((b, i) => [b.id, i]));
  return arm.bones.map((b, i) => {
    const pIdx = b.parent != null ? idxById.get(b.parent) : undefined;
    const parentAbs = pIdx != null ? posed[pIdx]! : worldM;
    return mat4Mul(parentAbs, local[i]!);
  });
}

// ============================================================================
// Auto weights (bone-envelope distance) + linear blend skinning deform (pure)
// ============================================================================

/** Squared distance from point p to the segment head→tail. */
function distSqToBone(p: Vec3, head: Vec3, tail: Vec3): number {
  const ab = sub(tail, head);
  const ap = sub(p, head);
  const abLen2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1e-9;
  let t = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / abLen2;
  t = Math.max(0, Math.min(1, t));
  const cx = head[0] + ab[0] * t - p[0];
  const cy = head[1] + ab[1] * t - p[1];
  const cz = head[2] + ab[2] * t - p[2];
  return cx * cx + cy * cy + cz * cz;
}

export interface AutoWeightOpts {
  /** Influence slots per vertex (top-K nearest bones). Default 4. */
  influences?: number;
  /** Envelope falloff exponent — higher = tighter (closer bones dominate). Default 4. */
  falloff?: number;
}

/**
 * Compute linear-blend-skinning weights by BONE-ENVELOPE DISTANCE: each vertex is weighted toward the
 * nearest bones by an inverse-distance falloff, keeping the top-K influences and normalizing. `positions`
 * is interleaved xyz (mm), armature space. This is the default auto-bind — honest and robust, not a
 * heat-diffusion/geodesic solve (which would respect mesh topology across gaps; upgrade path).
 */
export function computeAutoWeights(
  positions: ArrayLike<number>,
  arm: Armature,
  opts: AutoWeightOpts = {},
): SkinWeights {
  const influences = Math.max(1, opts.influences ?? 4);
  const falloff = opts.falloff ?? 4;
  const nBones = arm.bones.length;
  const vCount = Math.floor(positions.length / 3);
  const boneIndex = new Array<number>(vCount * influences).fill(-1);
  const weight = new Array<number>(vCount * influences).fill(0);
  if (nBones === 0) return { influences, boneIndex, weight };

  const scored: { i: number; w: number }[] = [];
  for (let v = 0; v < vCount; v++) {
    const p: Vec3 = [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
    scored.length = 0;
    for (let b = 0; b < nBones; b++) {
      const bone = arm.bones[b]!;
      const d2 = distSqToBone(p, bone.head, bone.tail);
      // Inverse-distance falloff. d2^(falloff/2) in the denominator; +eps avoids blowups on the bone.
      const w = 1 / (Math.pow(d2, falloff / 2) + 1e-6);
      scored.push({ i: b, w });
    }
    scored.sort((a, c) => c.w - a.w);
    let sum = 0;
    const k = Math.min(influences, scored.length);
    for (let s = 0; s < k; s++) sum += scored[s]!.w;
    if (sum <= 0) sum = 1;
    for (let s = 0; s < k; s++) {
      boneIndex[v * influences + s] = scored[s]!.i;
      weight[v * influences + s] = scored[s]!.w / sum;
    }
  }
  return { influences, boneIndex, weight };
}

/**
 * LINEAR BLEND SKINNING: deform `positions` (interleaved xyz) by the per-bone `matrices` (from
 * {@link skinMatrices}) and `weights` (from {@link computeAutoWeights} or stored). Returns a fresh
 * Float32Array of the deformed positions — the viewport writes this straight into the geometry's position
 * attribute (needsUpdate) each frame, identical to the sim-deformable path. Vertices with no weight pass
 * through unchanged.
 */
export function deform(
  positions: ArrayLike<number>,
  weights: SkinWeights,
  matrices: Mat4[],
): Float32Array {
  const vCount = Math.floor(positions.length / 3);
  const inf = weights.influences;
  const out = new Float32Array(vCount * 3);
  for (let v = 0; v < vCount; v++) {
    const px = positions[v * 3]!,
      py = positions[v * 3 + 1]!,
      pz = positions[v * 3 + 2]!;
    let ox = 0,
      oy = 0,
      oz = 0,
      wTot = 0;
    for (let k = 0; k < inf; k++) {
      const bi = weights.boneIndex[v * inf + k]!;
      const w = weights.weight[v * inf + k]!;
      if (bi < 0 || w === 0) continue;
      const m = matrices[bi];
      if (!m) continue;
      ox += w * (m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!);
      oy += w * (m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!);
      oz += w * (m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!);
      wTot += w;
    }
    if (wTot > 1e-6) {
      out[v * 3] = ox / wTot;
      out[v * 3 + 1] = oy / wTot;
      out[v * 3 + 2] = oz / wTot;
    } else {
      out[v * 3] = px;
      out[v * 3 + 1] = py;
      out[v * 3 + 2] = pz;
    }
  }
  return out;
}

/**
 * One bone as a refinement sees it: its REST segment in OBJECT space, and the skinning matrix that
 * carried it to where it is now.
 *
 * The rest segment is `world · head` rather than `bone.head`, because `bone.head` is armature space and
 * the skinning matrices are `P_i · (world · B_i)^-1` — they consume object-space points. An armature with
 * a non-identity `transform` would otherwise hand a refinement a chain sitting somewhere the body is not.
 */
export interface PosedBone {
  /** The bone's name — how a channel that knows anatomy finds the bones it rides. */
  readonly name: string;
  readonly head: Vec3;
  readonly tail: Vec3;
  readonly matrix: Mat4;
}

/**
 * The bones of a posed armature in the form {@link PosedBone} describes, index-aligned to `arm.bones`.
 *
 * `matrices` must be the array that skinned the mesh. That is the invariant worth having a function for:
 * a detail channel bound to some OTHER evaluation of the same pose would drift from the skin it rides,
 * and drift here reads as relief sliding under the surface rather than as a small numerical error.
 */
export function posedBones(arm: Armature, matrices: Mat4[], world?: Placement): PosedBone[] {
  const worldM = placementMatrix(world ?? arm.transform);
  return arm.bones.map((bone, i) => {
    const matrix = matrices[i];
    if (!matrix) throw new Error(`no skinning matrix for bone ${i} (${bone.name})`);
    return {
      name: bone.name,
      head: mat4TransformPoint(worldM, bone.head),
      tail: mat4TransformPoint(worldM, bone.tail),
      matrix,
    };
  });
}

/**
 * THE POSED RENDER POSITIONS of a skinned body: skin the vertex set the weights index, then — if the
 * render surface is a REFINEMENT of that set — refine.
 *
 * One function rather than two calls at the viewport's call site, because the ORDER is the contract and a
 * contract spelled out at one call site is a contract that the second call site gets wrong. Refining first
 * and skinning after low-passes the pose along with the shape (a bent elbow loses its crease) and skins
 * 218,586 vertices where 14,517 would do; there is no signature here that expresses it.
 *
 * `armature` is here for the SAME reason: a refinement that carries a detail channel anchored to the
 * skeleton (the thorax rib cage) has to be told how the skeleton moved, and the only transform it may be
 * told about is the one that just skinned the cage two lines above. Passing the armature rather than a
 * pre-built chain is what makes `matrices` the single source of that fact.
 *
 * `refine` absent ⇒ the body renders the very array its weights index, and this is just {@link deform}.
 */
export function posedSkinPositions(
  rest: ArrayLike<number>,
  weights: SkinWeights,
  matrices: Mat4[],
  refine?: (cagePositions: ArrayLike<number>, bones?: readonly PosedBone[]) => Float32Array,
  armature?: Armature,
): Float32Array {
  const posed = deform(rest, weights, matrices);
  return refine ? refine(posed, armature && posedBones(armature, matrices)) : posed;
}

// ============================================================================
// Document helpers
// ============================================================================

export function docArmatures(doc: ThreeDDocument): Armature[] {
  return doc.armatures ?? [];
}

export function findArmature(doc: ThreeDDocument, id: Id): Armature | undefined {
  return doc.armatures?.find((a) => a.id === id);
}

export function findBone(arm: Armature, boneId: Id): Bone | undefined {
  return arm.bones.find((b) => b.id === boneId);
}

/** The skin binding for a target feature (if any). */
export function skinForFeature(doc: ThreeDDocument, featureId: Id): SkinBinding | undefined {
  return doc.skins?.find((s) => s.targetFeature === featureId);
}

/** Whether the document carries any armature. */
export function hasArmature(doc: ThreeDDocument): boolean {
  return (doc.armatures?.length ?? 0) > 0;
}
