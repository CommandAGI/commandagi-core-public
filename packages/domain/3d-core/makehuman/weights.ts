/**
 * THE SHIPPED SKIN WEIGHTS — imported, normalised, and expanded onto the split body surface.
 *
 * MakeHuman ships `data/rigs/default_weights.mhw` (CC0, in-file `"license": "CC0"`): 139 weight groups,
 * 57,107 `(vertex, weight)` pairs, covering **all 19,158 base-mesh vertices** including all 13,380 body
 * ones. This module imports them. It **REPLACES** `computeAutoWeights` for a MakeHuman body; it does not
 * supplement it, and the reasons are not stylistic:
 *
 *   • `computeAutoWeights` is top-K by INVERSE DISTANCE and knows nothing about surface connectivity, so
 *     on a closed basemesh it bleeds between adjacent fingers and between arm and ribcage. The proxy it
 *     was written for hid that: its limbs hang clear of the torso and it has no fingers at all.
 *   • `rig.ts` has no `Bone.deform` concept, so every bone in an armature competes for skin — and
 *     `default.mhskel` declares **163 bones of which 24 are non-deforming** facial controls
 *     (`levator02–04.{L,R}`, `oculi02.{L,R}`, `oris02/04/06…`, `risorius02.{L,R}`, `temporalis01–02.{L,R}`,
 *     `special01/03/06…`). There is no `deform` field anywhere in the skeleton file.
 *     **MEMBERSHIP IN THE WEIGHT FILE IS THE DEFORM FLAG** — those 24 bones simply have no group here, so
 *     importing sidesteps the problem instead of mitigating it. {@link bindSkinWeights} therefore gives
 *     them exactly zero, structurally, without needing to know which bones they are.
 *
 * NORMALISATION IS MANDATORY, NOT COSMETIC. The shipped weights are **unnormalised**: per-vertex sums run
 * 0.321 → 1.673 across the whole mesh (0.954 → 1.063 over the body alone, mean 0.936). MakeHuman
 * normalises at bind time. Skip it and linear blend skinning scales every vertex by its own sum, so the
 * mesh shrinks and swells in patches — a defect that looks like a bad morph, not like a weighting bug.
 *
 * WEIGHTS ARE COMPUTED ONCE AND STAY VALID. A `.target` is `(index, Δxyz)` and the morph is `coord += Δ`;
 * nothing in the macro pipeline re-tessellates, so **topology is fixed under morphing** and a weight
 * bound at one parameter setting is still correct at every other. This is the exact OPPOSITE of the
 * parametric proxy, whose `detail` parameter changed the vertex COUNT — which is why weights were
 * deliberately omitted there, and why that decision must not be inherited here.
 *
 * Derived from CC0 DATA only: the weight file itself declares the groups and the pairs, and the skeleton
 * file declares the bone names. No line here comes from MakeHuman's AGPL Python. See `provenance.ts`.
 */

import type { SkinWeights } from "../rig";
import type { PackedSkinWeights } from "./format";

/**
 * The shipped weights after per-vertex normalisation, in a flat layout.
 *
 * `groupIndex`/`weight` are `vertexCount × influences`, `-1` marking an unused slot. Indices address
 * {@link NormalizedSkinWeights.groups}, NOT an armature — the armature only enters at
 * {@link bindSkinWeights}, because the corpus has one weight file and the platform may carry several
 * skeletons over it.
 */
export interface NormalizedSkinWeights {
  readonly vertexCount: number;
  /** Bone/group names, in weight-file order. These 139 names ARE the deforming set. */
  readonly groups: readonly string[];
  /** Slots per vertex: the largest influence count in the file, so nothing is truncated. */
  readonly influences: number;
  /** `vertexCount · influences` group indices; `-1` = unused slot. */
  readonly groupIndex: Int32Array;
  /** `vertexCount · influences` weights; every vertex's used slots sum to 1. */
  readonly weight: Float64Array;
}

/**
 * Normalise the shipped weights per VERTEX.
 *
 * NOTHING IS TRUNCATED. `influences` is the file's own maximum (9 over the body, 12 over the whole mesh)
 * rather than the usual GPU budget of 4, because `rig.ts`'s `deform()` is CPU linear-blend skinning where
 * an extra slot costs a multiply-add. Truncating would introduce a SECOND approximation on top of the one
 * this module exists to remove, and — worse — truncate-then-normalise and normalise-then-truncate give
 * different answers, so the cheap correct thing is to keep every influence the file states.
 */
export function normalizeSkinWeights(packed: PackedSkinWeights): NormalizedSkinWeights {
  const { vertexCount } = packed;
  const groups = packed.groups.map((g) => g.name);
  const seen = new Set<string>();
  for (const name of groups) {
    if (seen.has(name)) throw new Error(`duplicate weight group ${JSON.stringify(name)}`);
    seen.add(name);
  }

  // The per-vertex sum is accumulated in QUANTISATION STEPS — integers — and not in floating point.
  // Not a micro-optimisation: float addition is not associative, and a vertex and its mirror partner
  // receive their influences in a different group order (`X.L` before `X.R` for one, after it for the
  // other). Summing floats therefore makes two bit-identical bodies differ by one ulp, which destroys
  // the exact left/right symmetry that is this port's sharpest anchor. Integers sum the same in any
  // order, so the single division below is the only rounding anywhere in the normalisation.
  const counts = new Int32Array(vertexCount);
  const stepSums = new Int32Array(vertexCount);
  for (const group of packed.groups)
    for (let i = 0; i < group.indices.length; i++) {
      const v = group.indices[i]!;
      if (v >= vertexCount)
        throw new Error(`weight group ${group.name} addresses vertex ${v} of ${vertexCount}`);
      counts[v] = counts[v]! + 1;
      stepSums[v] = stepSums[v]! + group.weights[i]!;
    }

  let influences = 0;
  for (let v = 0; v < vertexCount; v++) influences = Math.max(influences, counts[v]!);
  if (influences === 0) throw new Error("the weight file influences no vertex at all");

  const groupIndex = new Int32Array(vertexCount * influences).fill(-1);
  const weight = new Float64Array(vertexCount * influences);
  const filled = new Int32Array(vertexCount);
  for (let g = 0; g < packed.groups.length; g++) {
    const group = packed.groups[g]!;
    for (let i = 0; i < group.indices.length; i++) {
      const v = group.indices[i]!;
      const sum = stepSums[v]!;
      // Every stored weight is >= 1 step, so a vertex with an influence always has a positive sum. A
      // non-positive one means the blob is not the file we think it is, and dividing would produce NaN
      // skin weights that render as a body collapsed to the origin.
      if (sum <= 0) throw new Error(`vertex ${v} has influences summing to ${sum} steps`);
      const slot = v * influences + filled[v]!;
      groupIndex[slot] = g;
      // Steps over steps: the scale cancels, so `SKIN_WEIGHT_STEP` never enters and cannot introduce a
      // rounding of its own.
      weight[slot] = group.weights[i]! / sum;
      filled[v] = filled[v]! + 1;
    }
  }

  return { vertexCount, groups, influences, groupIndex, weight };
}

/** The bones the weight file actually deforms — its group names. A bone absent from this set gets no skin. */
export function deformingBoneNames(weights: NormalizedSkinWeights): ReadonlySet<string> {
  return new Set(weights.groups);
}

/** How many influences a base-mesh vertex has. `0` means the file weights it to nothing. */
export function influenceCount(weights: NormalizedSkinWeights, vertex: number): number {
  if (!Number.isInteger(vertex) || vertex < 0 || vertex >= weights.vertexCount)
    throw new Error(`vertex ${vertex} is outside [0, ${weights.vertexCount})`);
  let n = 0;
  for (let k = 0; k < weights.influences; k++)
    if (weights.groupIndex[vertex * weights.influences + k]! >= 0) n++;
  return n;
}

/**
 * Bind the normalised weights to an armature and expand them onto the split body surface.
 *
 * `sourceVertex` is `BodySurface.sourceVertex` — the base-mesh vertex each split surface vertex came
 * from. That join key is the whole reason per-vertex data defined on the 13,380-vertex body survives the
 * UV-seam split to 14,517 GPU vertices without being re-derived: a seam duplicates a vertex's position
 * and its influences alike.
 *
 * `boneNames` is the armature's bone names in `Armature.bones` order, because that is what
 * `SkinWeights.boneIndex` indexes. Bones the weight file never names — the 24 non-deforming controls
 * above all — appear in no slot and therefore receive zero skin.
 *
 * Every failure here is loud. A weight group naming a bone the armature lacks is a mismatched skeleton,
 * and a bound vertex with no influence is a hole in the skin: both would render as a body that is subtly
 * and permanently wrong, which is exactly the class of defect a silent skip produces.
 */
export function bindSkinWeights(options: {
  weights: NormalizedSkinWeights;
  sourceVertex: Uint32Array;
  boneNames: readonly string[];
}): SkinWeights {
  const { weights, sourceVertex, boneNames } = options;
  const boneByName = new Map<string, number>();
  for (let i = 0; i < boneNames.length; i++) {
    const name = boneNames[i]!;
    if (boneByName.has(name))
      throw new Error(`armature has two bones named ${JSON.stringify(name)}`);
    boneByName.set(name, i);
  }

  const groupToBone = weights.groups.map((name) => {
    const bone = boneByName.get(name);
    if (bone === undefined)
      throw new Error(
        `weight group ${JSON.stringify(name)} names no bone in this armature ` +
          `(${boneNames.length} bones) — the weights and the skeleton are from different rigs`,
      );
    return bone;
  });

  const inf = weights.influences;
  const boneIndex = new Array<number>(sourceVertex.length * inf).fill(-1);
  const weight = new Array<number>(sourceVertex.length * inf).fill(0);
  for (let s = 0; s < sourceVertex.length; s++) {
    const v = sourceVertex[s]!;
    if (v >= weights.vertexCount)
      throw new Error(
        `surface vertex ${s} sources base vertex ${v}, but the weight file covers ` +
          `${weights.vertexCount} vertices — the mesh and the weights are from different corpora`,
      );
    let used = 0;
    for (let k = 0; k < inf; k++) {
      const g = weights.groupIndex[v * inf + k]!;
      if (g < 0) continue;
      boneIndex[s * inf + used] = groupToBone[g]!;
      weight[s * inf + used] = weights.weight[v * inf + k]!;
      used++;
    }
    if (used === 0)
      throw new Error(
        `base vertex ${v} (surface vertex ${s}) has no skin weight in the weight file`,
      );
  }

  return { influences: inf, boneIndex, weight };
}
