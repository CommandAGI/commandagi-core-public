/**
 * THE ARMATURE — `default.mhskel`'s 163 bones, stood up on a morphed body.
 *
 * A BONE'S HEAD AND TAIL ARE NOT PARAMETERS, exactly as a joint centroid is not. `default.mhskel`
 * declares each end as a NAMED SET OF BASE-MESH VERTEX INDICES, and the end's position is that set's
 * centroid taken on the current morphed mesh. So the rig follows the body for free — a taller body
 * simply has a longer femur, with nothing to recompute and no table of lengths anywhere. It is the same
 * derivation `joints.ts` performs for the 125 `joint-<name>` groups, over a different set of vertices:
 * 216 of the skeleton's 326 joint entries ARE one of those groups exactly, 14 more are unions of them,
 * and the remaining 84 name single body vertices (the facial bones, and the breast tail, which is a
 * nipple vertex). One rule, three shapes of input — which is why {@link buildMakeHumanRig} reuses
 * `jointCentroid` rather than re-deriving it.
 *
 * AND SO THE SAME ORDERING CONSTRAINT APPLIES, for the same reason and with the same teeth. The joint
 * cubes live at base-mesh indices 13,606–19,157, outside the body's 0–13,379, so a body-sliced array
 * has exactly the right shape to look plausible and exactly the wrong vertices to be right. This module
 * refuses one rather than returning a smaller rig.
 *
 * ROLL COMES FROM THE DECLARED ROTATION PLANE, and the convention below is OURS. `default.mhskel` gives
 * every bone a `rotation_plane` naming three joints; three points fix a plane, and the bone's axis lies
 * in it. We orient the bone's local **X axis along that plane's normal**, so a rotation about local X is
 * flexion WITHIN the declared plane — which is what a rotation plane is for. The elbow makes it
 * concrete: `lowerarm01.L`'s plane is (its own tail, its own head, `upperarm02.L`'s head), i.e. the
 * plane of the arm, and elbow flexion happens in that plane. The upstream Python is AGPL and is not the
 * source of this or any other line here (see `provenance.ts`); the DECLARATION is CC0 data and this is
 * a self-consistent reading of it, checked by the mirror anchor rather than against MakeHuman's output.
 *
 * BONE IDS ARE DERIVED FROM THE NAME, not minted. `ArmaturePose` is keyed by `Bone.id`, and the
 * armature is rebuilt on every parameter change — a random id would silently discard a pose the moment
 * a slider moved.
 */

import type { Armature, Bone } from "../rig";
import type { Id } from "../ids";
import { boneBindLocalFrame } from "../rig";

import { DM_TO_MM, type BaseMesh } from "./format";
import { jointCentroid } from "./joints";

// ------------------------------------------------------------------------------------------------
// The declaration
// ------------------------------------------------------------------------------------------------

/** One bone as `default.mhskel` declares it: a parent and three keys into the joint/plane tables. */
export interface SkeletonBoneDecl {
  readonly name: string;
  /** Parent bone name, or `null` for the single root. */
  readonly parent: string | null;
  /** Key into {@link MakeHumanSkeleton.joints}. */
  readonly head: string;
  readonly tail: string;
  /** Key into {@link MakeHumanSkeleton.planes}. */
  readonly plane: string;
}

/** `default.mhskel`, decoded. Pure declaration: no positions, because positions are not in the file. */
export interface MakeHumanSkeleton {
  readonly name: string;
  /** Bones in file order — which is also the order `rig-bone-names.json` records. */
  readonly bones: readonly SkeletonBoneDecl[];
  /** Joint key → the base-mesh vertices whose centroid is that joint. */
  readonly joints: ReadonlyMap<string, Uint32Array>;
  /** Plane key → the three joint keys whose positions span it. */
  readonly planes: ReadonlyMap<string, readonly [string, string, string]>;
}

/** The JSON shape `tools/stage-corpus.ts` writes and {@link decodeSkeleton} reads. */
export interface SkeletonJson {
  name: string;
  bones: { name: string; parent: string | null; head: string; tail: string; plane: string }[];
  joints: Record<string, number[]>;
  planes: Record<string, string[]>;
}

/**
 * Decode the staged skeleton declaration, validating every cross-reference.
 *
 * Every failure here is loud. A bone naming a joint the table lacks, or a plane naming a joint that
 * does not exist, is a skeleton and a mirror built from different upstream commits — which would
 * otherwise surface as a rig that is subtly wrong in one limb and correct everywhere else.
 */
export function decodeSkeleton(json: SkeletonJson): MakeHumanSkeleton {
  const joints = new Map<string, Uint32Array>();
  for (const [key, vertices] of Object.entries(json.joints)) {
    if (!Array.isArray(vertices) || vertices.length === 0)
      throw new Error(`skeleton joint ${key} names no vertices`);
    for (const v of vertices)
      if (!Number.isInteger(v) || v < 0) throw new Error(`skeleton joint ${key} names vertex ${v}`);
    joints.set(key, Uint32Array.from(vertices));
  }

  const planes = new Map<string, readonly [string, string, string]>();
  for (const [key, refs] of Object.entries(json.planes)) {
    if (!Array.isArray(refs) || refs.length !== 3)
      throw new Error(`skeleton plane ${key} names ${refs?.length} joints, not 3`);
    for (const ref of refs)
      if (!joints.has(ref)) throw new Error(`skeleton plane ${key} names unknown joint ${ref}`);
    planes.set(key, [refs[0]!, refs[1]!, refs[2]!]);
  }

  const byName = new Set<string>();
  for (const bone of json.bones) {
    if (byName.has(bone.name)) throw new Error(`skeleton declares two bones named ${bone.name}`);
    byName.add(bone.name);
    if (!joints.has(bone.head)) throw new Error(`bone ${bone.name} names unknown head ${bone.head}`);
    if (!joints.has(bone.tail)) throw new Error(`bone ${bone.name} names unknown tail ${bone.tail}`);
    if (!planes.has(bone.plane))
      throw new Error(`bone ${bone.name} names unknown plane ${bone.plane}`);
  }
  let roots = 0;
  for (const bone of json.bones) {
    if (bone.parent === null) {
      roots++;
      continue;
    }
    if (!byName.has(bone.parent))
      throw new Error(`bone ${bone.name} names unknown parent ${bone.parent}`);
  }
  if (roots !== 1) throw new Error(`skeleton has ${roots} root bones, expected exactly 1`);

  return { name: json.name, bones: json.bones.map((b) => ({ ...b })), joints, planes };
}

// ------------------------------------------------------------------------------------------------
// The house vocabulary
// ------------------------------------------------------------------------------------------------

/**
 * MakeHuman's bone name → the platform's.
 *
 * WHY RENAME AT ALL. A pose is `Record<boneId, delta>` and a bone id is derived from its name, so the
 * NAME is what makes a pose portable. MakeHuman ships several skeletons and the platform will acquire
 * others; normalising at import is what lets a pose authored on one apply to another, and it is the
 * only reason to touch a name that upstream already chose.
 *
 * THE RULE, stated once so the table below is mechanical: the PROXIMAL bone of an anatomical chain
 * takes the house stem, and each continuation takes the same stem with an index. So MakeHuman's
 * `upperarm01/02` become `upper_arm` / `upper_arm.2`, and its spine — numbered `spine05` at the pelvis
 * DOWN to `spine01` at the neck — is renumbered proximal-first, which is a real correction rather than
 * a rename: every other chain in the file already runs proximal-first, and the spine reads backwards.
 *
 * ONE OFF-BY-ONE IS FIXED HERE, and it is the clearest thing the vocabulary buys. `finger1` is the
 * THUMB — structurally, not by assumption: it is the only finger whose parent is `wrist` directly,
 * while fingers 2–5 hang off `metacarpal1–4`. So `metacarpal1` carries the INDEX finger, not the thumb,
 * and its upstream number is one less than the digit it serves. `skeleton.test.ts` asserts both the
 * parent structure and the naming, so the claim is checked and not merely written down.
 *
 * A BONE WITH NO HOUSE NAME KEEPS MakeHuman's. The facial control bones (`levator*`, `oculi*`,
 * `orbicularis*`, `oris*`, `risorius*`, `temporalis*`, `special*`), the tongue and the eyes have no
 * cross-skeleton equivalent to normalise TO — inventing one would be a claim about a correspondence
 * that does not exist. `HOUSE_BONE_NAMES` is therefore a partial map on purpose.
 */
export const HOUSE_BONE_NAMES: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const put = (from: string, to: string): void => {
    if (map.has(from)) throw new Error(`house vocabulary maps ${from} twice`);
    map.set(from, to);
  };
  /** Add a left/right pair, so a one-sided typo cannot survive. */
  const pair = (from: string, to: string): void => {
    put(`${from}.L`, `${to}.L`);
    put(`${from}.R`, `${to}.R`);
  };

  // Trunk. MakeHuman's spine is numbered distal-to-proximal; the house names run proximal-first like
  // every other chain, so `spine05` (the pelvic end, and the root's child) is `spine`.
  put("root", "root");
  pair("pelvis", "pelvis");
  put("spine05", "spine");
  put("spine04", "spine.2");
  put("spine03", "spine.3");
  put("spine02", "spine.4");
  put("spine01", "spine.5");
  put("neck01", "neck");
  put("neck02", "neck.2");
  put("neck03", "neck.3");
  put("head", "head");
  put("jaw", "jaw");
  pair("breast", "breast");
  pair("eye", "eye");

  // Arm. `01`/`02` are the proximal and distal halves of one segment (they are collinear and the
  // second's parent is the first), so they share a stem rather than getting invented anatomy names.
  pair("clavicle", "clavicle");
  pair("shoulder01", "shoulder");
  pair("upperarm01", "upper_arm");
  pair("upperarm02", "upper_arm.2");
  pair("lowerarm01", "forearm");
  pair("lowerarm02", "forearm.2");
  pair("wrist", "hand");

  // Leg.
  pair("upperleg01", "thigh");
  pair("upperleg02", "thigh.2");
  pair("lowerleg01", "shin");
  pair("lowerleg02", "shin.2");
  pair("foot", "foot");

  // Hand. See the off-by-one note above: metacarpal N carries digit N+1.
  const DIGITS = ["thumb", "index", "middle", "ring", "pinky"] as const;
  for (let d = 0; d < DIGITS.length; d++) {
    if (d > 0) pair(`metacarpal${d}`, `${DIGITS[d]}_metacarpal`);
    for (let phalanx = 1; phalanx <= 3; phalanx++)
      pair(`finger${d + 1}-${phalanx}`, `${DIGITS[d]}.${phalanx}`);
  }

  // Foot. The toes carry no house names beyond their number — "hallux" and friends would be a
  // vocabulary nobody else here speaks, and unlike the metacarpals there is nothing to correct.
  for (let toe = 1; toe <= 5; toe++)
    for (let phalanx = 1; phalanx <= 3; phalanx++) {
      // Toe 1 has two phalanges in this skeleton, the rest have three.
      if (toe === 1 && phalanx === 3) continue;
      pair(`toe${toe}-${phalanx}`, `toe.${toe}.${phalanx}`);
    }

  return map;
})();

/** The house name for a MakeHuman bone, or its own name where the vocabulary has no equivalent. */
export function houseBoneName(makeHumanName: string): string {
  return HOUSE_BONE_NAMES.get(makeHumanName) ?? makeHumanName;
}

/**
 * A bone's stable id.
 *
 * Derived from the HOUSE name, so a pose survives both a rebuild (the armature is regenerated on every
 * parameter change) and a change of source skeleton — which is the entire point of normalising.
 */
export function boneId(houseName: string): Id {
  return `bone_${houseName}`;
}

// ------------------------------------------------------------------------------------------------
// Building the armature
// ------------------------------------------------------------------------------------------------

/** An armature over a morphed body, plus the provenance the weight file is keyed by. */
export interface MakeHumanRig {
  readonly armature: Armature;
  /**
   * MakeHuman's own bone name at each `armature.bones` index.
   *
   * The weight file's groups are keyed by MakeHuman's names while the armature is keyed by the house
   * names, and `SkinWeights.boneIndex` indexes the bones array — so this parallel array is what ties
   * the two together. Kept here rather than as a field on `Bone`, because "what MakeHuman called this"
   * is a fact about the import and not about what a bone IS.
   */
  readonly sourceNames: readonly string[];
  /** House name → index into `armature.bones`. */
  readonly boneIndex: ReadonlyMap<string, number>;
}

type Vec3 = [number, number, number];

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function normalized(a: Vec3): Vec3 | null {
  const length = Math.hypot(a[0], a[1], a[2]);
  if (!(length > 0)) return null;
  return [a[0] / length, a[1] / length, a[2] / length];
}

/**
 * The roll that puts the bone's local X on the declared plane's normal.
 *
 * Returns `0` where the plane is degenerate for THIS body (three collinear joints) or where its normal
 * happens to be parallel to the bone axis, leaving no X direction to point at. That is not a silent
 * failure and not a fallback: a roll of 0 is the frame `boneBindLocalFrame` builds anyway, so the bone
 * keeps a well-defined orthonormal frame and simply carries no plane-derived orientation — which is
 * exactly what "this body's plane does not determine one" means. {@link buildMakeHumanRig} reports the
 * count so a skeleton where this happens OFTEN cannot pass unnoticed.
 */
function rollFromPlane(head: Vec3, tail: Vec3, plane: readonly [Vec3, Vec3, Vec3]): number | null {
  const y = normalized(sub(tail, head));
  if (!y) return null;
  const normal = normalized(cross(sub(plane[1], plane[0]), sub(plane[2], plane[0])));
  if (!normal) return null;
  // Project the normal onto the plane perpendicular to the bone axis: that is where local X must lie.
  const wanted = normalized([
    normal[0] - y[0] * dot(normal, y),
    normal[1] - y[1] * dot(normal, y),
    normal[2] - y[2] * dot(normal, y),
  ]);
  if (!wanted) return null;

  // The unrolled frame, read back off the same function that will consume the roll — so the angle is
  // measured against the exact basis `rig.ts` builds, rather than against a second copy of its rule.
  const frame = boneBindLocalFrame({ id: "probe", name: "probe", head, tail });
  const x0: Vec3 = [frame[0]!, frame[1]!, frame[2]!];
  const z0: Vec3 = [frame[8]!, frame[9]!, frame[10]!];
  // `rig.ts` rolls by x' = x·cos + z·sin, so the angle from x0 to `wanted` in the (x0, z0) basis is it.
  return Math.atan2(dot(wanted, z0), dot(wanted, x0));
}

/**
 * The highest base-mesh vertex the skeleton references.
 *
 * Read off the declaration rather than written down, because the whole point of the guard it feeds is
 * that this index is PAST the body slice — a number typed into an error message would be a second copy
 * of a fact the data already states, and the copy is the one that goes stale.
 */
export function maxJointVertex(skeleton: MakeHumanSkeleton): number {
  let max = -1;
  for (const vertices of skeleton.joints.values())
    for (const v of vertices) if (v > max) max = v;
  if (max < 0) throw new Error("skeleton declares no joint vertices at all");
  return max;
}

export interface MakeHumanRigReport {
  /** Bones whose declared plane did not determine a roll on this body. */
  readonly bonesWithoutPlaneRoll: readonly string[];
}

/**
 * Build the armature for a morphed body.
 *
 * `morphed` is the FULL 19,158-vertex array in MakeHuman decimetres, exactly as `buildHuman` produces
 * it before the body slice; the armature comes out in millimetres, the frame `MeshBodyFeature.positions`
 * and `rig.ts` both use.
 */
export function buildMakeHumanRig(
  base: BaseMesh,
  morphed: Float64Array,
  skeleton: MakeHumanSkeleton,
  report?: { out?: MakeHumanRigReport },
): MakeHumanRig {
  if (morphed.length !== base.vertexCount * 3)
    throw new Error(
      `buildMakeHumanRig needs all ${base.vertexCount} vertices but was given ${morphed.length / 3} — ` +
        `the skeleton references vertices up to ${maxJointVertex(skeleton)}, past the body's ` +
        `${base.bodyVertexCount}, and the body slice destroys them`,
    );

  const positionOf = (key: string): Vec3 => {
    const vertices = skeleton.joints.get(key);
    if (!vertices) throw new Error(`skeleton names joint ${key}, which the declaration lacks`);
    const c = jointCentroid(morphed, vertices, base.vertexCount);
    return [c[0] * DM_TO_MM, c[1] * DM_TO_MM, c[2] * DM_TO_MM];
  };

  const bones: Bone[] = [];
  const sourceNames: string[] = [];
  const boneIndex = new Map<string, number>();
  const withoutPlaneRoll: string[] = [];

  for (const decl of skeleton.bones) {
    const house = houseBoneName(decl.name);
    if (boneIndex.has(house))
      throw new Error(
        `house vocabulary maps ${decl.name} onto ${house}, which is already taken — a house name must ` +
          `identify exactly one bone or a pose applies to two`,
      );
    const head = positionOf(decl.head);
    const tail = positionOf(decl.tail);
    const refs = skeleton.planes.get(decl.plane)!;
    const roll = rollFromPlane(head, tail, [
      positionOf(refs[0]),
      positionOf(refs[1]),
      positionOf(refs[2]),
    ]);
    if (roll === null) withoutPlaneRoll.push(house);
    boneIndex.set(house, bones.length);
    sourceNames.push(decl.name);
    bones.push({
      id: boneId(house),
      name: house,
      parent: decl.parent === null ? undefined : boneId(houseBoneName(decl.parent)),
      head,
      tail,
      roll: roll ?? 0,
    });
  }

  if (report) report.out = { bonesWithoutPlaneRoll: withoutPlaneRoll };
  return {
    armature: { id: `arm_${skeleton.name.replace(/\W+/g, "-")}`, name: skeleton.name, bones },
    sourceNames,
    boneIndex,
  };
}

/** Look up a bone by house name, loudly. Used by the landmark frames, which must never guess. */
export function houseBone(rig: MakeHumanRig, houseName: string): Bone {
  const index = rig.boneIndex.get(houseName);
  if (index === undefined)
    throw new Error(
      `no bone ${JSON.stringify(houseName)} in this armature (${rig.armature.bones.length} bones)`,
    );
  return rig.armature.bones[index]!;
}
