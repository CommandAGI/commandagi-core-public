import { test } from "node:test";
import assert from "node:assert/strict";
import { unwrapMesh } from "./meshUnwrap";

// A unit cube centered at origin: 8 shared corners, 6 faces × 2 triangles, consistent outward winding so
// each face's two triangles share a normal (and thus a chart).
function cube(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const positions = new Float32Array([
    -1,
    -1,
    -1,
    1,
    -1,
    -1,
    1,
    1,
    -1,
    -1,
    1,
    -1, // 0..3 (z = -1)
    -1,
    -1,
    1,
    1,
    -1,
    1,
    1,
    1,
    1,
    -1,
    1,
    1, //     4..7 (z = +1)
  ]);
  const indices = new Uint32Array([
    1,
    2,
    6,
    1,
    6,
    5, // +X
    0,
    4,
    7,
    0,
    7,
    3, // -X
    3,
    7,
    6,
    3,
    6,
    2, // +Y
    0,
    1,
    5,
    0,
    5,
    4, // -Y
    4,
    5,
    6,
    4,
    6,
    7, // +Z
    0,
    3,
    2,
    0,
    2,
    1, // -Z
  ]);
  return { positions, normals: new Float32Array(positions.length), indices };
}

test("unwrapMesh splits a cube into 6 face charts (seam-cut, no shared UVs across faces)", () => {
  const { positions, normals, indices } = cube();
  const uw = unwrapMesh(positions, normals, indices);
  // Each of the 6 faces becomes its own chart with its own 4 corners → 24 split vertices; 36 indices intact.
  assert.equal(uw.positions.length / 3, 24, "boundary vertices duplicated per chart");
  assert.equal(uw.indices.length, 36, "triangle count preserved");
  assert.equal(uw.uv.length, (uw.positions.length / 3) * 2, "one UV per split vertex");
  assert.equal(
    uw.sourceVertexIndices.length,
    24,
    "every split vertex retains its authored source vertex",
  );
  for (let i = 0; i < uw.sourceVertexIndices.length; i++) {
    const source = uw.sourceVertexIndices[i]!;
    assert.deepEqual(
      Array.from(uw.positions.slice(i * 3, i * 3 + 3)),
      Array.from(positions.slice(source * 3, source * 3 + 3)),
    );
  }
});

test("unwrapMesh produces in-range UVs that spread across the atlas (no collapse to one texel)", () => {
  const { positions, normals, indices } = cube();
  const uw = unwrapMesh(positions, normals, indices);
  let uMin = Infinity,
    uMax = -Infinity,
    vMin = Infinity,
    vMax = -Infinity;
  for (let i = 0; i < uw.uv.length; i += 2) {
    const u = uw.uv[i]!,
      v = uw.uv[i + 1]!;
    assert.ok(Number.isFinite(u) && Number.isFinite(v), "UVs are finite");
    assert.ok(u >= -1e-4 && u <= 1 + 1e-4 && v >= -1e-4 && v <= 1 + 1e-4, "UVs in [0,1]");
    uMin = Math.min(uMin, u);
    uMax = Math.max(uMax, u);
    vMin = Math.min(vMin, v);
    vMax = Math.max(vMax, v);
  }
  // Charts pack across the unit square — the whole thing must not collapse onto a point/line (the old bug).
  assert.ok(uMax - uMin > 0.5 && vMax - vMin > 0.5, "atlas is meaningfully spread, not degenerate");
});

test("unwrapMesh keeps each triangle's UVs local to its own chart", () => {
  const { positions, normals, indices } = cube();
  const uw = unwrapMesh(positions, normals, indices);
  // Every triangle's 3 UVs must be tight relative to the whole atlas — a single dab stays on one face.
  for (let t = 0; t < uw.indices.length / 3; t++) {
    const a = uw.indices[t * 3]!,
      b = uw.indices[t * 3 + 1]!,
      c = uw.indices[t * 3 + 2]!;
    const us = [uw.uv[a * 2]!, uw.uv[b * 2]!, uw.uv[c * 2]!];
    const vs = [uw.uv[a * 2 + 1]!, uw.uv[b * 2 + 1]!, uw.uv[c * 2 + 1]!];
    const span = Math.max(Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs));
    assert.ok(span < 0.6, `triangle ${t} UVs stay within its chart tile (span ${span.toFixed(3)})`);
  }
});

test("unwrapMesh is deterministic", () => {
  const a = unwrapMesh(...(Object.values(cube()) as [Float32Array, Float32Array, Uint32Array]));
  const b = unwrapMesh(...(Object.values(cube()) as [Float32Array, Float32Array, Uint32Array]));
  assert.deepEqual(Array.from(a.uv), Array.from(b.uv));
});
