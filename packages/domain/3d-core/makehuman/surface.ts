/**
 * THE VISIBLE SURFACE — the body's quads, triangulated and split at UV seams.
 *
 * The base mesh stores 13,380 body vertices and 21,334 texture coordinates, indexed independently per
 * face corner. A GPU vertex is a `(position, uv)` pair, so a vertex that carries two different UVs on
 * either side of a seam has to become two vertices. Doing that split over the body's 13,378 quads yields
 * **14,517** unique `(v, vt)` pairs — which is exactly the vertex count recorded for the GLBs the current
 * Blender pipeline produces (`scratch/HUMAN_BODY_GENERATOR_SAMPLES.md:20`). Same mesh, arrived at two
 * ways; `surface.test.ts` asserts the number, so a change to this file that silently re-topologises the
 * body cannot pass.
 *
 * WHERE THIS IS HEADED: `Viewport.tsx:5395` resolves skin weights by `meshBodyFeatureId` and explicitly
 * refuses B-rep bodies, so a MakeHuman body has to land as a `meshBody` feature to be skinnable at all.
 * `MeshBodyFeature.positions` is interleaved xyz in **millimetres** with triangle `indices`, which is
 * precisely what {@link buildBodySurface} returns.
 */

import { DM_TO_MM, type BaseMesh } from "./format";

/** The body surface as a `MeshBodyFeature` wants it. */
export interface BodySurface {
  /** Interleaved xyz, millimetres, one entry per unique `(vertex, uv)` pair. */
  readonly positions: Float64Array;
  /** Interleaved uv, parallel to {@link positions}. */
  readonly uvs: Float64Array;
  /** Triangle indices into `positions`/3. */
  readonly indices: Uint32Array;
  /**
   * For each surface vertex, the base-mesh vertex index it was split from. This is the join key that
   * lets per-vertex data defined on the base mesh — MakeHuman's shipped skin weights, above all — be
   * expanded onto the split surface without re-deriving anything.
   */
  readonly sourceVertex: Uint32Array;
}

/** The face group that holds the visible body. */
const BODY_GROUP = "body";

/**
 * Build the body surface from a morphed FULL-mesh vertex array.
 *
 * Takes the full array rather than a pre-sliced one on purpose: the caller should slice exactly once,
 * here, at the end, after the joint frame has been taken. Feeding this a sliced array is rejected by the
 * length check for the same reason `jointFrames` rejects one.
 */
export function buildBodySurface(base: BaseMesh, positions: Float64Array): BodySurface {
  if (positions.length !== base.vertexCount * 3)
    throw new Error(
      `buildBodySurface needs all ${base.vertexCount} vertices, got ${positions.length / 3}`,
    );
  const body = base.groups.find((g) => g.name === BODY_GROUP);
  if (!body) throw new Error(`base mesh has no ${JSON.stringify(BODY_GROUP)} face group`);

  const pairIndex = new Map<number, number>();
  const outPositions: number[] = [];
  const outUvs: number[] = [];
  const outSource: number[] = [];
  const indices: number[] = [];

  const corner = (v: number, t: number): number => {
    if (v >= base.bodyVertexCount)
      throw new Error(
        `body face references vertex ${v}, which is outside the body range [0, ${base.bodyVertexCount})`,
      );
    // One integer key per (vertex, uv) pair. uvCount is 21,334, comfortably inside the 2^21 multiplier,
    // and both operands are asserted in range above/below — so this stays an exact integer.
    if (t >= base.uvCount) throw new Error(`body face references uv ${t} of ${base.uvCount}`);
    const key = v * 0x200000 + t;
    const existing = pairIndex.get(key);
    if (existing !== undefined) return existing;
    const id = outSource.length;
    pairIndex.set(key, id);
    outPositions.push(
      positions[v * 3]! * DM_TO_MM,
      positions[v * 3 + 1]! * DM_TO_MM,
      positions[v * 3 + 2]! * DM_TO_MM,
    );
    outUvs.push(base.uvs[t * 2]!, base.uvs[t * 2 + 1]!);
    outSource.push(v);
    return id;
  };

  for (const face of body.faces) {
    const o = face * 4;
    // Every face in this mesh is a quad; a fan split is exact for one and wrong for anything else, so
    // the assumption is checked at stage time (`stage-corpus.mjs`) rather than assumed here.
    const a = corner(base.faceVertices[o]!, base.faceUvs[o]!);
    const b = corner(base.faceVertices[o + 1]!, base.faceUvs[o + 1]!);
    const c = corner(base.faceVertices[o + 2]!, base.faceUvs[o + 2]!);
    const d = corner(base.faceVertices[o + 3]!, base.faceUvs[o + 3]!);
    indices.push(a, b, c, a, c, d);
  }

  return {
    positions: Float64Array.from(outPositions),
    uvs: Float64Array.from(outUvs),
    indices: Uint32Array.from(indices),
    sourceVertex: Uint32Array.from(outSource),
  };
}
