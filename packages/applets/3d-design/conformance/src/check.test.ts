// The independent check's self-intersection test: a closed, oriented boundary that passes through itself is broken,
// and the ways two faces legitimately touch (a shared edge, a tessellation cut at different points, a tangent line)
// are not crossings (docs/geometry-conformance.md § the suite).
import assert from "node:assert/strict";
import test from "node:test";
import { checkMesh, selfIntersections } from "./check";

/** A cube of side 2 about the origin: 8 welded corners, 12 outward triangles, volume 8. */
function cube(moved?: { vertex: number; to: [number, number, number] }) {
  const corners: [number, number, number][] = [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ];
  if (moved) corners[moved.vertex] = moved.to;
  const positions = new Float32Array(corners.flat());
  const triangles = new Uint32Array([
    0, 3, 2, 0, 2, 1, // z = -1
    4, 5, 6, 4, 6, 7, // z = 1
    0, 1, 5, 0, 5, 4, // y = -1
    2, 3, 7, 2, 7, 6, // y = 1
    0, 4, 7, 0, 7, 3, // x = -1
    1, 2, 6, 1, 6, 5, // x = 1
  ]);
  return { positions, triangles };
}

const idsOf = (positions: ArrayLike<number>) => Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);

test("a cube's boundary is sound and crosses nothing", () => {
  const m = cube();
  const verdict = checkMesh(m);
  assert.deepEqual([verdict.valid, verdict.problems, verdict.selfIntersections], [true, [], 0]);
  assert.ok(Math.abs(verdict.meshVolume - 8) < 1e-9);
});

test("a closed, oriented boundary that passes through itself is not a solid", () => {
  // The corner above the z = 1 face is pulled down through the z = -1 face: still closed, still outward, still a
  // positive enclosed volume, and its top faces cut through its bottom ones.
  const m = cube({ vertex: 6, to: [1, 1, -1.5] });
  const verdict = checkMesh(m);
  assert.deepEqual([verdict.valid, verdict.boundaryEdges, verdict.misorientedEdges], [false, 0, 0]);
  assert.ok(verdict.meshVolume > 0, `the volume is still positive: ${verdict.meshVolume}`);
  assert.ok(verdict.selfIntersections > 0);
  assert.match(verdict.problems.join("; "), /passes through itself/);
});

test("two triangles that cross are one place where the boundary passes through itself", () => {
  const flat = [-1, -1, 0, 1, -1, 0, 0, 1, 0];
  const triangles = new Uint32Array([0, 1, 2, 3, 4, 5]);
  // A triangle below the plane whose only point on it is a corner inside the flat one: contact, not a crossing.
  const touch = new Float32Array([...flat, 0, 0, 0, 0, -1, -1, 0, 1, -1]);
  assert.equal(selfIntersections(touch, triangles, idsOf(touch), 1e-6), 0);
  // Standing through the flat one, two corners below its plane and one above: a crossing.
  const through = new Float32Array([...flat, 0, -1, -1, 0, 1, -1, 0, 0, 1]);
  assert.equal(selfIntersections(through, triangles, idsOf(through), 1e-6), 1);
});

test("faces that touch along a shared edge are not crossings, even when the two sides share no welded corner", () => {
  // Two faces meet along the segment (0, 0, 0)–(1, 0, 0), and neither names the other's corners.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const triangles = new Uint32Array([0, 1, 2, 3, 4, 5]);
  assert.equal(selfIntersections(positions, triangles, idsOf(positions), 1e-6), 0);
});

test("a crossing shallower than the tessellation's own error is the faceting, not the body", () => {
  // The standing triangle reaches 0.0196 into the flat one: a facet that cuts its neighbour by about the deflection.
  const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, 0, -1, -1, 0, 1, -1, 0, 0, 0.02]);
  const triangles = new Uint32Array([0, 1, 2, 3, 4, 5]);
  assert.equal(selfIntersections(positions, triangles, idsOf(positions), 1e-6, 0.001), 1, "deeper than the bar");
  assert.equal(selfIntersections(positions, triangles, idsOf(positions), 1e-6, 0.05), 0, "within the bar");
});

test("coplanar triangles cross when they lie over one another, and touch when they only abut", () => {
  const over = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 0.5, 0.5, 0, 1.5, 0.5, 0, 0.5, 1.5, 0]);
  const t = new Uint32Array([0, 1, 2, 3, 4, 5]);
  assert.equal(selfIntersections(over, t, idsOf(over), 1e-6), 1);
  const abut = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 0, 0, 3, 0, 0, 2, 2, 0]);
  assert.equal(selfIntersections(abut, t, idsOf(abut), 1e-6), 0);
});
