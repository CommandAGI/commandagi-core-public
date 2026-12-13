// The planar triangulation's own contract, on boundaries the hole-field plate does not have: straight edges with
// points in line (a neighbour's mesh has them, so they must stay), a tilted plane, and edges in any direction.
import assert from "node:assert/strict";
import { test } from "node:test";
import { triangulatePlanarFace } from "./planar-mesh";

/** A polyline in the plane through `o` spanned by `x` and `y`, from 2D points. */
const on = (o: number[], x: number[], y: number[]) => (pts: number[][]) =>
  new Float32Array(pts.flatMap(([s, t]) => [0, 1, 2].map((k) => o[k]! + s! * x[k]! + t! * y[k]!)));

const s = Math.SQRT1_2;
// x, y and their normal x × y: a plane of the axes (points in line stay exactly in line) and a tilted one.
const PLANES: [string, number[], number[], [number, number, number]][] = [
  ["z = 5, seen from below", [0, 1, 0], [1, 0, 0], [0, 0, -1]],
  ["tilted", [s, 0, -s], [0, 1, 0], [s, 0, s]],
];
for (const [name, x, y, normal] of PLANES)
  test(`every boundary point is a vertex of the triangles, and they cover the face once, facing out (${name})`, () => {
    const plane = on([5, 5, 5], x, y);
    // A 100 x 60 rectangle, each side its own edge, with points in line along the long sides; two edges reversed.
    const bottom = plane([0, 25, 50, 75, 100].map((u) => [u, 0]));
    const right = plane([
      [100, 0],
      [100, 60],
    ]);
    const top = plane([100, 80, 60, 40, 20, 0].map((u) => [u, 60]).reverse());
    const left = plane([
      [0, 0],
      [0, 60],
    ]);
    // Twelve holes of 16 points each, each a closed edge, alternating direction.
    const holes = Array.from({ length: 12 }, (_, i) => {
      const cx = 12 + (i % 6) * 15,
        cy = 18 + Math.floor(i / 6) * 24;
      const ring = Array.from({ length: 17 }, (_, k) => [
        cx + 4 * Math.cos(((k % 16) * Math.PI) / 8),
        cy + 4 * Math.sin(((k % 16) * Math.PI) / 8),
      ]);
      return plane(i % 2 ? ring.reverse() : ring);
    });
    const { positions, indices } = triangulatePlanarFace(
      [bottom, right, top, left, ...holes],
      normal,
    );

    const boundary = 4 + 3 + 4 + 12 * 16;
    assert.equal(positions.length / 3, boundary, "one vertex per boundary point, none added");
    assert.equal(
      indices.length / 3,
      boundary + 2 * 12 - 2,
      "V + 2H - 2 triangles: no point left out",
    );
    const used = new Set(indices);
    assert.equal(used.size, boundary, "every boundary point is a corner of a triangle");

    let area = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const p = [0, 1, 2].map((k) => [0, 1, 2].map((c) => positions[indices[t + k]! * 3 + c]!));
      const u = p[1]!.map((v, c) => v - p[0]![c]!),
        w = p[2]!.map((v, c) => v - p[0]![c]!);
      const n = [
        u[1]! * w[2]! - u[2]! * w[1]!,
        u[2]! * w[0]! - u[0]! * w[2]!,
        u[0]! * w[1]! - u[1]! * w[0]!,
      ];
      const facing = n[0]! * normal[0] + n[1]! * normal[1] + n[2]! * normal[2];
      assert.ok(facing > 0, `triangle ${t / 3} faces the normal`);
      area += facing / 2;
    }
    // Delaunay: no triangle's circumcircle holds the far corner of the triangle across an inner edge.
    const flat = (i: number) => [0, 1, 2].reduce((a, c) => a + positions[i * 3 + c]! * x[c]!, 0);
    const up = (i: number) => [0, 1, 2].reduce((a, c) => a + positions[i * 3 + c]! * y[c]!, 0);
    const across = new Map<string, number>();
    for (let t = 0; t < indices.length; t += 3)
      for (let k = 0; k < 3; k++) across.set(`${indices[t + k]},${indices[t + ((k + 1) % 3)]}`, indices[t + ((k + 2) % 3)]!);
    let illegal = 0;
    for (const [edge, c] of across) {
      const [a, b] = edge.split(",").map(Number) as [number, number];
      const d = across.get(`${b},${a}`);
      if (d === undefined) continue;
      const [ax, ay, bx, by, cx, cy] = [flat(a) - flat(d), up(a) - up(d), flat(b) - flat(d), up(b) - up(d), flat(c) - flat(d), up(c) - up(d)];
      const det = (ax * ax + ay * ay) * (bx * cy - cx * by) + (bx * bx + by * by) * (cx * ay - ax * cy) + (cx * cx + cy * cy) * (ax * by - bx * ay);
      if (det > 1e-3) illegal++;
    }
    assert.equal(illegal, 0, "no inner edge faces a point inside its circumcircle");

    const polygon = 100 * 60 - 12 * 16 * 0.5 * 16 * Math.sin(Math.PI / 8); // a 16-gon of radius 4: 8 r² sin(π/8)
    assert.ok(Math.abs(area - polygon) < 1e-3 * polygon, `area ${area}, expected ${polygon}`);
  });

test("edges that do not close are refused", () => {
  const plane = on([0, 0, 0], [1, 0, 0], [0, 1, 0]);
  assert.throws(
    () =>
      triangulatePlanarFace(
        [
          plane([
            [0, 0],
            [10, 0],
          ]),
          plane([
            [10, 0],
            [10, 10],
          ]),
        ],
        [0, 0, 1],
      ),
    /do not close/,
  );
});
