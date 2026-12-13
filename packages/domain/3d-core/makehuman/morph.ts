/**
 * THE MORPH — `v' = v₀ + Σ wᵢ·Δᵢ` over the FULL 19,158-vertex base mesh.
 *
 * Additive and order-independent: a `.target` is `(index, Δxyz)` and nothing else, and applying one never
 * re-tessellates. Two consequences the rest of the port depends on:
 *
 *   • Topology is FIXED under morphing, so skin weights are computed once and stay valid for every
 *     parameter change.
 *   • **The morph must run over all 19,158 vertices, not the 13,380 body ones.** The macro targets carry
 *     deltas out to index 19,149, i.e. across every helper and joint-cube vertex, and those joint cubes
 *     are what the skeleton's joint positions are centroids of. Morph the body slice alone and the joints
 *     silently stop following the body. See `joints.ts`.
 */

import { TARGET_DELTA_STEP_DM, type BaseMesh, type PackedTarget } from "./format";

/** A resolved target ready to be applied: its bytes, decoded, plus the weight the solver gave it. */
export interface AppliedTarget {
  /** Path relative to `targets/`, for error messages only. */
  readonly path: string;
  readonly weight: number;
  readonly target: PackedTarget;
}

/**
 * Apply a weighted target stack to the base mesh.
 *
 * Returns a fresh interleaved xyz array in decimetres over ALL of the base mesh's vertices. Float64
 * throughout: a worst-case stack is 84 targets, and accumulating that many weighted deltas in float32
 * would put quantisation noise back into a repack that was deliberately made lossless.
 */
export function morphBaseMesh(base: BaseMesh, applied: readonly AppliedTarget[]): Float64Array {
  const out = Float64Array.from(base.positions);
  const vertexCount = base.vertexCount;

  for (const { path, weight, target } of applied) {
    if (!Number.isFinite(weight))
      throw new Error(`target ${path} has a non-finite weight ${weight}`);
    if (weight === 0) continue;
    const scale = weight * TARGET_DELTA_STEP_DM;
    const { indices, dx, dy, dz } = target;
    for (let i = 0; i < indices.length; i++) {
      const v = indices[i]!;
      // A target addressing a vertex the mesh does not have means the blob and the base mesh are from
      // different corpus versions. That must stop the world: the alternative is a body assembled from
      // two incompatible meshes, which looks plausible and is wrong everywhere.
      if (v >= vertexCount)
        throw new Error(
          `target ${path} addresses vertex ${v} but the base mesh has ${vertexCount} vertices`,
        );
      const o = v * 3;
      out[o] = out[o]! + dx[i]! * scale;
      out[o + 1] = out[o + 1]! + dy[i]! * scale;
      out[o + 2] = out[o + 2]! + dz[i]! * scale;
    }
  }
  return out;
}

/**
 * Slice the morphed mesh down to the visible body.
 *
 * Body vertices are `[0, bodyVertexCount)` and contiguous, so this is a copy of a prefix rather than a
 * search. **Call this LAST.** Everything derived from the helper and joint-cube vertices — the joint
 * frame above all — has to be computed before the slice, because after it those vertices are simply gone.
 */
export function sliceBody(base: BaseMesh, morphed: Float64Array): Float64Array {
  if (morphed.length !== base.vertexCount * 3)
    throw new Error(
      `morphed mesh has ${morphed.length / 3} vertices, expected the full ${base.vertexCount}`,
    );
  return morphed.slice(0, base.bodyVertexCount * 3);
}

/**
 * Translate so the lowest body vertex sits at y = 0.
 *
 * MakeHuman's base mesh is centred on the hips, not the floor. Applied to the FULL vertex array before
 * slicing, so the joint frame and the surface share one origin — a joint frame computed in a different
 * translation from the mesh it drives is the same class of bug as computing it after the slice.
 */
export function feetOnGround(base: BaseMesh, morphed: Float64Array): Float64Array {
  if (morphed.length !== base.vertexCount * 3)
    throw new Error(`feetOnGround needs the full ${base.vertexCount}-vertex array`);
  let lowest = Number.POSITIVE_INFINITY;
  // The floor is defined by the BODY, not by the helpers: `helper-tights` and friends hang below the
  // feet in the base mesh, and letting them set the origin lifts the body off the ground.
  for (let v = 0; v < base.bodyVertexCount; v++) {
    const y = morphed[v * 3 + 1]!;
    if (y < lowest) lowest = y;
  }
  if (!Number.isFinite(lowest)) throw new Error("no finite body vertex to stand on");
  const out = Float64Array.from(morphed);
  for (let v = 0; v < out.length / 3; v++) out[v * 3 + 1] = out[v * 3 + 1]! - lowest;
  return out;
}
