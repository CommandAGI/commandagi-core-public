/**
 * THE JOINT FRAME — the one derivation both the surface and the skeleton read.
 *
 * A joint position is **the centroid of its `joint-<name>` vertex group, taken on the MORPHED mesh,
 * BEFORE the slice to the body.** Joint positions are not parameters and there is no table of them
 * anywhere: MakeHuman's base mesh embeds 125 eight-vertex cubes, one per joint, and they morph with the
 * body exactly like skin does, so the rig follows the body for free.
 *
 * THE BUG THIS FIXES, stated plainly, because it is the whole reason this module is separate:
 * the joint cubes live at vertex indices **13,606 – 19,157**, entirely outside the body's 0 – 13,379.
 * `packages/applets/human-body/run.sh` strips helper and joint-cube geometry before export, and
 * `default.mhskel` references vertex 14,597 — so **every human GLB the platform has ever produced is
 * unriggable**, and the samples published on 2026-08-26 are among them. The fix is not new machinery, it
 * is an ORDERING CONSTRAINT: morph all 19,158 → take the centroids → *then* slice. Free in that order and
 * impossible in any other, which is why {@link jointFrames} refuses a mesh that has already been sliced
 * instead of quietly returning fewer joints.
 */

import type { BaseMesh } from "./format";

/** The face-group prefix that marks a joint cube in `base.obj`. */
export const JOINT_GROUP_PREFIX = "joint-";

/** A joint position in the mesh's own units (decimetres), in the same frame as the vertices it came from. */
export interface JointFrame {
  /** Joint name with the `joint-` prefix stripped, e.g. `l-shoulder`, `spine-2`, `ground`. */
  readonly name: string;
  /** Centroid of the joint's vertex group. */
  readonly position: readonly [number, number, number];
  /** How many vertices the centroid averaged — 8 for every real joint cube. */
  readonly vertexCount: number;
}

/**
 * THE derivation, on one named vertex set: the centroid, in the array's own units.
 *
 * Shared rather than inlined because the skeleton import performs exactly the same operation over a
 * DIFFERENT set of vertices — `default.mhskel` declares each bone end as a vertex list, of which 216 of
 * 326 are one of the `joint-` groups below verbatim, 14 are unions of them, and 84 are single body
 * vertices. Two copies of this loop would be two places for the full-mesh precondition to be forgotten.
 */
export function jointCentroid(
  positions: Float64Array,
  vertices: ArrayLike<number>,
  vertexCount: number,
): readonly [number, number, number] {
  if (vertices.length === 0) throw new Error("a joint centroid needs at least one vertex");
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]!;
    // A vertex past the array is the body-slice mistake arriving as an out-of-bounds read, which would
    // otherwise produce `NaN` and place the joint at the origin rather than saying what went wrong.
    if (v >= vertexCount) throw new Error(`joint names vertex ${v} of ${vertexCount}`);
    const o = v * 3;
    x += positions[o]!;
    y += positions[o + 1]!;
    z += positions[o + 2]!;
  }
  const n = vertices.length;
  return [x / n, y / n, z / n];
}

/**
 * Compute every joint centroid from a morphed FULL-mesh vertex array.
 *
 * Throws unless `positions` covers the whole base mesh. That guard is the regression test made
 * executable: a body-sliced array has exactly the right shape to look plausible and exactly the wrong
 * vertices to be right.
 */
export function jointFrames(base: BaseMesh, positions: Float64Array): JointFrame[] {
  if (positions.length !== base.vertexCount * 3)
    throw new Error(
      `jointFrames needs all ${base.vertexCount} vertices but was given ${positions.length / 3} — ` +
        `joint cubes live at indices ${base.bodyVertexCount}+ and are destroyed by the body slice, so ` +
        `centroids MUST be taken before slicing`,
    );

  const out: JointFrame[] = [];
  for (const group of base.groups) {
    if (!group.name.startsWith(JOINT_GROUP_PREFIX)) continue;
    const vertices = group.vertices;
    if (vertices.length === 0) throw new Error(`joint group ${group.name} has no vertices`);
    out.push({
      name: group.name.slice(JOINT_GROUP_PREFIX.length),
      position: jointCentroid(positions, vertices, base.vertexCount),
      vertexCount: vertices.length,
    });
  }
  if (out.length === 0) throw new Error("base mesh declares no joint groups");
  return out;
}

/** Index the joint frames by name, loudly rejecting a duplicate rather than letting one win. */
export function jointFrameMap(frames: readonly JointFrame[]): Map<string, JointFrame> {
  const map = new Map<string, JointFrame>();
  for (const frame of frames) {
    if (map.has(frame.name)) throw new Error(`duplicate joint group ${frame.name}`);
    map.set(frame.name, frame);
  }
  return map;
}

/** Look up one joint, loudly. Used by the skeleton import, which must never guess a bone head. */
export function jointPosition(
  frames: ReadonlyMap<string, JointFrame>,
  name: string,
): readonly [number, number, number] {
  const frame = frames.get(name);
  if (!frame)
    throw new Error(
      `no joint group ${JSON.stringify(name)} on the base mesh (have ${frames.size} joints)`,
    );
  return frame.position;
}
