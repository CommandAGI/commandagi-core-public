// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// The one number that ties this port to what the platform already ships: splitting the body's quads at
// their UV seams yields 14,517 unique (vertex, uv) pairs, and `scratch/HUMAN_BODY_GENERATOR_SAMPLES.md:20`
// records the GLBs the Blender pipeline produces as having exactly 14,517 positions. Two independent
// derivations of the same mesh. If this number ever disagrees, the port re-topologised the body.

import { test } from "node:test";
import assert from "node:assert/strict";

import { buildBodySurface } from "./surface";
import { baseMesh } from "./test-support";

test("the body surface is 14,517 split vertices over 13,378 quads", () => {
  const base = baseMesh();
  const surface = buildBodySurface(base, Float64Array.from(base.positions));

  assert.equal(surface.positions.length / 3, 14517);
  assert.equal(surface.uvs.length / 2, 14517);
  assert.equal(surface.sourceVertex.length, 14517);
  // Two triangles per quad.
  assert.equal(surface.indices.length, 13378 * 6);
});

test("every split vertex comes from the contiguous body block", () => {
  const base = baseMesh();
  const surface = buildBodySurface(base, Float64Array.from(base.positions));
  const seen = new Set<number>();
  for (const v of surface.sourceVertex) {
    assert.ok(v < base.bodyVertexCount, `split vertex sourced from ${v}, outside the body`);
    seen.add(v);
  }
  // Every body vertex is used, and the split adds 1,137 duplicates for the UV seams.
  assert.equal(seen.size, 13380);
  assert.equal(surface.sourceVertex.length - seen.size, 14517 - 13380);
});

test("split vertices that share a source vertex share its position exactly", () => {
  const base = baseMesh();
  const surface = buildBodySurface(base, Float64Array.from(base.positions));
  const first = new Map<number, number>();
  for (let i = 0; i < surface.sourceVertex.length; i++) {
    const src = surface.sourceVertex[i];
    const seen = first.get(src);
    if (seen === undefined) {
      first.set(src, i);
      continue;
    }
    for (let axis = 0; axis < 3; axis++)
      assert.equal(
        surface.positions[i * 3 + axis],
        surface.positions[seen * 3 + axis],
        `seam duplicates of vertex ${src} disagree on axis ${axis}`,
      );
    // …but their UVs differ, which is the entire reason they were split.
    assert.ok(
      surface.uvs[i * 2] !== surface.uvs[seen * 2] ||
        surface.uvs[i * 2 + 1] !== surface.uvs[seen * 2 + 1],
      `vertex ${src} was split but its duplicates carry the same uv`,
    );
  }
});

test("positions are millimetres, not decimetres", () => {
  const base = baseMesh();
  const surface = buildBodySurface(base, Float64Array.from(base.positions));
  // `MeshBodyFeature.positions` is documented as millimetres; the base mesh is decimetres. A missing
  // conversion produces a 17 mm tall human, which renders fine and is wrong by a factor of 100.
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let i = 1; i < surface.positions.length; i += 3) {
    low = Math.min(low, surface.positions[i]);
    high = Math.max(high, surface.positions[i]);
  }
  assert.ok(high - low > 1600 && high - low < 1720, `body spans ${high - low} mm`);
});

test("every triangle index is in range and no triangle is degenerate", () => {
  const base = baseMesh();
  const surface = buildBodySurface(base, Float64Array.from(base.positions));
  const vertices = surface.positions.length / 3;
  for (let t = 0; t < surface.indices.length; t += 3) {
    const [a, b, c] = [surface.indices[t], surface.indices[t + 1], surface.indices[t + 2]];
    assert.ok(
      a < vertices && b < vertices && c < vertices,
      `triangle ${t / 3} indexes past the end`,
    );
    assert.ok(a !== b && b !== c && a !== c, `triangle ${t / 3} is degenerate`);
  }
});
