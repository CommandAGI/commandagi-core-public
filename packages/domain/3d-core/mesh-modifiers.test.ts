import assert from "node:assert/strict";
import { test } from "node:test";
import { modifyMesh } from "./mesh-modifiers";
const triangle = { positions: [0, 0, 0, 2, 0, 0, 0, 2, 0], indices: [0, 1, 2] };
test("nearest-surface projection clamps to a target edge and vertex, with declared normal offset", () => {
  const out = modifyMesh(
    { positions: [2, 2, 3, -2, -2, 3, 0.5, 0.3, 3], indices: [0, 1, 2] },
    { kind: "shrinkwrap", offset: 0.25 },
    triangle,
  );
  assert.deepEqual(Array.from(out.positions), [
    1,
    1,
    0.25,
    0,
    0,
    0.25,
    0.5,
    Math.fround(0.3),
    0.25,
  ]);
});
test("solidify and subdivision reject disconnected face fans sharing a vertex", () => {
  const bowtie = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0],
    indices: [0, 1, 2, 0, 3, 4],
  };
  for (const modifier of [
    { kind: "solidify", thickness: 1 },
    { kind: "subdivide", levels: 1 },
  ] as const)
    assert.throws(() => modifyMesh(bowtie, modifier), /manifold/);
});
test("smoothing retains isolated vertices and declares its boundary policy", () => {
  const mesh = { ...triangle, positions: [...triangle.positions, 9, 9, 9] };
  const out = modifyMesh(mesh, { kind: "smooth", iterations: 4, factor: 1 });
  assert.deepEqual(Array.from(out.positions), mesh.positions);
  assert.throws(
    () =>
      modifyMesh(mesh, {
        kind: "smooth",
        iterations: 1,
        factor: 1,
        preserveBoundary: "false",
      } as never),
    /boundary/,
  );
});
test("subdivision and projection refuse pathological output or work before producing partial geometry", () => {
  const many = {
    positions: Array.from({ length: 40000 }, (_, i) => [i % 200, Math.floor(i / 200), 1]).flat(),
    indices: [0, 1, 200],
  };
  const target = {
    positions: triangle.positions,
    indices: Array.from({ length: 1000 }, () => triangle.indices).flat(),
  };
  assert.throws(() => modifyMesh(many, { kind: "shrinkwrap", offset: 0 }, target), /work/);
  const faces = {
    positions: triangle.positions,
    indices: Array.from({ length: 10000 }, () => triangle.indices).flat(),
  };
  assert.throws(() => modifyMesh(faces, { kind: "subdivide", levels: 4 }), /limit|manifold/);
  assert.throws(
    () =>
      modifyMesh(
        { positions: [...triangle.positions.slice(0, 8), Infinity], indices: triangle.indices },
        { kind: "displace", distance: 1 },
      ),
    /nonfinite/,
  );
});

test("finite coordinates whose Float32 normals overflow are refused", () => {
  assert.throws(
    () =>
      modifyMesh(
        { positions: [0, 0, 0, 1e30, 0, 0, 0, 1e30, 0], indices: [0, 1, 2] },
        { kind: "subdivide", levels: 0 },
      ),
    /finite|normal/,
  );
});

test("polygon subdivision preserves the control cage rather than subdividing its display diagonals", () => {
  const positions = [
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
  ];
  const polygons = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const indices = polygons.flatMap((face) => [
    face[0]!,
    face[1]!,
    face[2]!,
    face[0]!,
    face[2]!,
    face[3]!,
  ]);
  const result = modifyMesh({ positions, indices, polygons } as never, {
    kind: "subdivide",
    levels: 1,
  });
  assert.equal(
    result.positions.length / 3,
    26,
    "cube cage has8corners+12edges+6faces after one refinement",
  );
  assert.equal(result.indices.length / 3, 48, "six authored quads produce24 refined quads");
  const limited = modifyMesh(
    { positions, indices, polygons } as never,
    { kind: "subdivide", levels: 1, limitSurface: true } as never,
  );
  assert.deepEqual(Array.from(limited.positions.slice(0, 3)), [-0.5, -0.5, -0.5]);
});

test("polygon metadata must describe the same display triangles", () => {
  assert.throws(
    () =>
      modifyMesh({ ...triangle, polygons: [[0, 2, 1]] } as never, { kind: "subdivide", levels: 1 }),
    /polygon|topology/,
  );
});

test("a polygon projection target includes the second half of its displayed quad", () => {
  const target = {
    positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0],
    indices: [0, 1, 2, 0, 2, 3],
    polygons: [[0, 1, 2, 3]],
  };
  const input = { positions: [0.1, 1.8, 3, 0.2, 1.8, 3, 0.1, 1.9, 3], indices: [0, 1, 2] };
  const result = modifyMesh(input, { kind: "shrinkwrap", offset: 0 }, target);
  assert.ok(Math.abs(result.positions[0]! - 0.1) < 1e-6);
  assert.ok(Math.abs(result.positions[1]! - 1.8) < 1e-6);
  assert.equal(result.positions[2], 0);
});

test("angle normals use the original irregular polygon rather than a fan diagonal", () => {
  // Two perpendicular faces meet at a90-degree corner. Their areas differ8:1, but the two
  // authored corner angles are equal, so an angle-weighted displacement bisects their normals.
  const positions = [0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0, 0, 0, 1, 1, 0, 1, 1, 0, 0];
  const polygons = [
    [0, 1, 2, 3],
    [0, 4, 5, 6],
  ];
  const indices = polygons.flatMap((p) => p.slice(1, -1).flatMap((v, i) => [p[0]!, v, p[i + 2]!]));
  const result = modifyMesh(
    { positions, indices, polygons },
    { kind: "displace", distance: Math.SQRT2, normalWeighting: "angle" },
  );
  assert.ok(Math.abs(result.positions[0]!) < 1e-6);
  assert.ok(Math.abs(result.positions[1]! - 1) < 1e-6);
  assert.ok(Math.abs(result.positions[2]! - 1) < 1e-6);
  const rotated = polygons.map((p) => [...p.slice(1), p[0]!]);
  const rotatedIndices = rotated.flatMap((p) =>
    p.slice(1, -1).flatMap((v, i) => [p[0]!, v, p[i + 2]!]),
  );
  const same = modifyMesh(
    { positions, indices: rotatedIndices, polygons: rotated },
    { kind: "displace", distance: Math.SQRT2, normalWeighting: "angle" },
  );
  assert.deepEqual(
    same.positions,
    result.positions,
    "choosing another fan origin must not change authored displacement",
  );
  assert.notDeepEqual(
    modifyMesh({ positions, indices, polygons }, { kind: "displace", distance: Math.SQRT2 })
      .positions,
    result.positions,
    "existing default area policy remains distinct",
  );
});
