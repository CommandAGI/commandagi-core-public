// A build in binary decodes to the answer it was made of, within the quantization the format states
// (./build-binary.ts): a position to half a step of its body's box, a normal to under 0.01°, a UV to half a step of its
// mesh's UV box; indices, faceGroups and everything else exactly.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerParts, decodeAnswer, decodeBuild, encodeAnswer, encodeBuild } from "./build-binary";

/** The largest error of a position, per axis, for a body whose points span `extent`: half a step of 65,535. */
const positionError = (extent: number) => extent / 65535 / 2;
import { decodeMesh, encodeMesh } from "./mesh-transfer";
import type { DocumentObservation } from "./observation";

/** A UV sphere of `n` × `n` quads at `center`, radius `r` (mm), with its normals, UVs and one face group per band. */
function sphere(n: number, r: number, center: [number, number, number]) {
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], indices: number[] = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++) {
      const th = (Math.PI * i) / n, ph = (2 * Math.PI * j) / n;
      const d = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      positions.push(center[0] + r * d[0]!, center[1] + r * d[1]!, center[2] + r * d[2]!);
      normals.push(d[0]!, d[1]!, d[2]!);
      uv.push(ph * r, th * r);
    }
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const a = i * (n + 1) + j, b = a + n + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  const faceGroups = Array.from({ length: n }, (_, i) => ({ start: i * n * 6, count: n * 6 }));
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), uv: new Float32Array(uv), indices: new Uint32Array(indices), faceGroups };
}

function observationOf(ids: string[], polylines: number[][]): DocumentObservation {
  return {
    documentId: "doc",
    digest: "d",
    rebuildMs: 12,
    errors: { "bolt": "linked part geometry not loaded yet" },
    status: "pending",
    bodies: ids.map((id, k) => ({
      id,
      featureIds: [id],
      name: `Body ${k}`,
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      mass: { volume: 1, surfaceArea: 2, centerOfMass: [0, 0, 0], inertia: null, noInertia: "a mesh" },
      faces: [{ index: 0, center: [0, 0, 0], normal: [0, 0, 1], area: 2, triStart: 0, triCount: 6, edges: [0] }],
      edges: polylines.map((polyline, index) => ({ index, midpoint: [0, 0, 0], length: 1, type: "circle", polyline, vertices: [0] })),
      vertices: [{ index: 0, position: [1, 2, 3] }],
    })),
  };
}

/** The angle between two normals in degrees (atan2 of the cross and the dot: acos near 1 reads float32's rounding as an angle). */
const angle = (a: ArrayLike<number>, b: ArrayLike<number>, i: number) => {
  const [ax, ay, az, bx, by, bz] = [a[i]!, a[i + 1]!, a[i + 2]!, b[i]!, b[i + 1]!, b[i + 2]!];
  const cross = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  return (Math.atan2(cross, ax * bx + ay * by + az * bz) * 180) / Math.PI;
};

test("a build decodes within its stated error: positions, normals, UVs; indices, face groups and the observation exactly", () => {
  // A 6.5 m container's span (Bunker's care unit) and a body past 65,536 vertices, whose indices are u32.
  const small = sphere(40, 3250, [3250, 1200, 1300]);
  const large = sphere(300, 25, [-40, 7, 900]);
  assert.ok(large.positions.length / 3 > 65536);
  const ring = Array.from({ length: 49 }, (_, k) => [3250 + 3250 * Math.cos(k / 7.8), 1200 + 3250 * Math.sin(k / 7.8), 1300]).flat();
  const observation = observationOf(["container", "pin"], [ring, [0, 0, 0, 1, 1, 1]]);
  observation.bodies[1]!.edges = [{ index: 0, midpoint: [0, 0, 0], length: 1, polyline: [-40, 7, 875, -40, 7, 925] }];
  const answer = { observation, meshes: [encodeMesh("container", small), encodeMesh("pin", large)], meshTris: (small.indices.length + large.indices.length) / 3 };
  const json = JSON.stringify(answer).length;
  const bytes = encodeBuild(answer);
  const back = decodeBuild(bytes);
  assert.ok(bytes.length < json / 4, `the build is ${bytes.length} bytes, the JSON ${json}`);

  for (const [k, given] of [small, large].entries()) {
    const got = back.meshes[k]!;
    const extent = [0, 1, 2].map((a) => {
      let lo = Infinity, hi = -Infinity;
      for (let i = a; i < given.positions.length; i += 3) (lo = Math.min(lo, given.positions[i]!)), (hi = Math.max(hi, given.positions[i]!));
      if (k === 0) for (let i = a; i < ring.length; i += 3) (lo = Math.min(lo, ring[i]!)), (hi = Math.max(hi, ring[i]!));
      return hi - lo;
    });
    let worst = 0;
    for (let i = 0; i < given.positions.length; i++) worst = Math.max(worst, Math.abs(got.positions[i]! - given.positions[i]!) - positionError(extent[i % 3]!));
    // Float32 holds a coordinate of about 6,500 mm to 0.0005 mm.
    assert.ok(worst < 1e-3, `a position is ${worst} mm past half a step`);
    let normal = 0;
    for (let i = 0; i < given.normals.length; i += 3) normal = Math.max(normal, angle(got.normals, given.normals, i));
    assert.ok(normal < 0.01, `a normal turned ${normal}°`);
    assert.deepEqual([...got.indices], [...given.indices]);
    assert.deepEqual(got.faceGroups, given.faceGroups);
    let u = 0;
    for (let i = 0; i < given.uv.length; i++) u = Math.max(u, Math.abs(got.uv![i]! - given.uv[i]!));
    assert.ok(u < (2 * Math.PI * (k ? 25 : 3250)) / 65535, `a UV moved ${u}`);
  }
  const ringBack = back.observation.bodies[0]!.edges[0]!.polyline;
  assert.equal(ringBack.length, ring.length);
  for (let i = 0; i < ring.length; i++) assert.ok(Math.abs(ringBack[i]! - ring[i]!) < positionError(6500) + 1e-3);
  // Everything but the edges' points comes back as it was.
  const strip = (o: DocumentObservation) => ({ ...o, bodies: o.bodies.map((b) => ({ ...b, edges: b.edges.map(({ polyline: _, ...e }) => e) })) });
  assert.deepEqual(strip(back.observation), strip(observation));
  assert.equal(back.meshTris, answer.meshTris);
  // A decoded mesh is what the store's decodeMesh hands a BufferGeometry, unchanged.
  assert.equal(decodeMesh(back.meshes[0]!).positions, back.meshes[0]!.positions);
  // Without its bodies (a placed part's draw): the same meshes, errors and status, and no body.
  const drawn = decodeBuild(bytes, { bodies: false });
  assert.deepEqual(drawn.observation, { ...observation, bodies: [] });
  assert.deepEqual(drawn.meshes, back.meshes);
});

test("a shared answer carries its manifest before the build, readable without decoding the build", () => {
  const box = sphere(4, 10, [0, 0, 0]);
  const build = encodeBuild({ observation: observationOf(["a"], []), meshes: [encodeMesh("a", box)], meshTris: box.indices.length / 3 });
  const parts = [{ path: "kit/a.3d.tsx", key: "a".repeat(64) }];
  const answer = encodeAnswer(parts, build);
  assert.deepEqual(answerParts(answer).parts, parts);
  assert.deepEqual([...answerParts(answer).build], [...build]);
  assert.equal(decodeAnswer(answer).meshes[0]!.indices.length, box.indices.length);
  assert.throws(() => decodeAnswer(build), /not a 3D build answer/);
});
