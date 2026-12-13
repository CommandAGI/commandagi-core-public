import assert from "node:assert/strict";
import test from "node:test";

import type { Frame, Vec2, Vec3 } from "../../kernel/geom";
import { buildProjectedSnapIndex, closestOnSegment, ProjectedSnapIndex } from "./snap-index";

// The same box the pin tests use, and for the same reason: every expected value below is derived from
// these numbers by hand, so a resolver that merely agrees with itself cannot pass.
const BOX = { x: [0, 10], y: [0, 20], z: [0, 5] } as const;

function boxCorners(): Vec3[] {
  const out: Vec3[] = [];
  for (const x of BOX.x) for (const y of BOX.y) for (const z of BOX.z) out.push([x, y, z]);
  return out;
}

function boxEdges(): [Vec3, Vec3][] {
  const c = boxCorners();
  const pairs: [Vec3, Vec3][] = [];
  for (let i = 0; i < c.length; i++)
    for (let j = i + 1; j < c.length; j++)
      if ([0, 1, 2].filter((k) => c[i]![k] !== c[j]![k]).length === 1) pairs.push([c[i]!, c[j]!]);
  return pairs;
}

/**
 * One box plus one circular edge — a hole rim of radius 3 centred at (5, 10, 5), lying in the box's
 * top face. The circle is what makes the `modelCenter` snap testable: its centre is not a vertex of
 * anything and is reachable only by asking the edge for its geometry.
 */
const HOLE_CENTER: Vec3 = [5, 10, 5];
const HOLE_RADIUS = 3;

function kernel() {
  const verts = boxCorners();
  const edges = boxEdges();
  const CIRCLE = 9999;
  return {
    getVertices: () => verts.map((_, i) => 1000 + i),
    vertexPosition: (h: number) => verts[h - 1000]!,
    getEdges: () => [...edges.map((_, i) => 2000 + i), CIRCLE],
    getEdgeType: (h: number) => (h === CIRCLE ? "circle" : "line"),
    getEdgeGeometryData: (h: number) =>
      h === CIRCLE ? { center: HOLE_CENTER, radius: HOLE_RADIUS } : {},
    edgeMidpoint: (h: number) => {
      if (h === CIRCLE)
        return [HOLE_CENTER[0] + HOLE_RADIUS, HOLE_CENTER[1], HOLE_CENTER[2]] as Vec3;
      const [a, b] = edges[h - 2000]!;
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2] as Vec3;
    },
    discretizeEdge: (h: number, segments: number) => {
      if (h === CIRCLE) {
        const pts: Vec3[] = [];
        for (let i = 0; i <= segments; i++) {
          const a = (i / segments) * Math.PI * 2;
          pts.push([
            HOLE_CENTER[0] + Math.cos(a) * HOLE_RADIUS,
            HOLE_CENTER[1] + Math.sin(a) * HOLE_RADIUS,
            HOLE_CENTER[2],
          ]);
        }
        return pts;
      }
      const [a, b] = edges[h - 2000]!;
      return [a, b];
    },
  };
}

const XY: Frame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
const R = Math.SQRT1_2;
const XY45: Frame = { origin: [0, 0, 0], u: [R, R, 0], v: [-R, R, 0], n: [0, 0, 1] };

const indexOn = (frame: Frame) => buildProjectedSnapIndex(kernel(), [1], frame);

function close(actual: Vec2, expected: Vec2, msg: string) {
  assert.ok(
    Math.abs(actual[0] - expected[0]) < 1e-9 && Math.abs(actual[1] - expected[1]) < 1e-9,
    `${msg}: got [${actual}], want [${expected}]`,
  );
}

test("a corner of the solid is a snap target at its projected position", () => {
  const idx = indexOn(XY);
  // (10, 20) is the projection of the box's four corners at x=10, y=20 (z is projected away).
  const hit = idx.nearestPoint([9.6, 19.7], 1);
  assert.equal(hit?.kind, "modelVertex");
  close(hit!.uv, [10, 20], "the corner, not the cursor");

  // MUST-FAIL CONTROL: outside the radius there is no snap. A snapper that always returns its nearest
  // candidate has no tolerance and would drag every click onto the model.
  assert.equal(idx.nearestPoint([9.6, 19.7], 0.1), null, "nothing within a tight radius");
});

test("a hole's centre is a snap target, and it is not a vertex of anything", () => {
  const idx = indexOn(XY);
  const hit = idx.nearestPoint([5.2, 10.1], 1);
  assert.equal(hit?.kind, "modelCenter");
  close(hit!.uv, [5, 10], "the circle's centre");
  // The claim that makes this worth having: no vertex is there, so without the centre candidate the
  // point would be unreachable by snapping at all.
  const vertexOnly = idx.nearestPoint([5.2, 10.1], 1, (k) => k === "modelVertex");
  assert.equal(vertexOnly, null, "control: the hole centre is not reachable as a vertex");
});

test("an on-edge snap lands on the edge, not on the nearest tessellation sample", () => {
  const idx = indexOn(XY);
  // The box's bottom edge runs from (0,0) to (10,0) in the projection and is stored as ONE segment
  // (a straight edge needs no subdivision). A cursor at (7.3, 0.4) must land at (7.3, 0) — the foot
  // of the perpendicular — and NOT at an endpoint, which is what sampling-based snapping would give.
  const hit = idx.nearestOnEdge([7.3, 0.4], 1);
  assert.equal(hit?.kind, "modelEdge");
  close(hit!.uv, [7.3, 0], "the foot of the perpendicular");
});

test("the projection follows the sketch plane, not the world axes", () => {
  const idx = indexOn(XY45);
  // The box corner (10, 20, 5) projects onto the 45° frame at u = (10+20)/√2, v = (20−10)/√2. If the
  // builder were projecting onto world axes, this would come back as [10, 20] and the assertion is
  // far outside any tolerance.
  const target: Vec2 = [30 * R, 10 * R];
  const hit = idx.nearestPoint([target[0] - 0.2, target[1] + 0.2], 1);
  assert.equal(hit?.kind, "modelVertex");
  close(hit!.uv, target, "the corner on the rotated frame");
});

test("a query is bounded by its radius, whatever the grid does", () => {
  // Two points a long way apart, so they land in different cells; a query near one must not see the
  // other. This is the property a bucketed index can silently lose.
  const idx = new ProjectedSnapIndex(
    [
      { uv: [0, 0], kind: "modelVertex" },
      { uv: [1000, 1000], kind: "modelVertex" },
    ],
    [],
  );
  close(idx.nearestPoint([1, 1], 5)!.uv, [0, 0], "the near one");
  assert.equal(idx.nearestPoint([500, 500], 5), null, "neither, from halfway between");
  assert.equal(idx.size.points, 2);
});

test("closestOnSegment clamps to the segment rather than the infinite line", () => {
  // Past the end, the answer is the endpoint — a projected edge is a finite thing and a snap that
  // ran off the end of it would place a point in mid-air beside the model.
  close(closestOnSegment([20, 5], [0, 0], [10, 0]), [10, 0], "clamped past the far end");
  close(closestOnSegment([-7, 5], [0, 0], [10, 0]), [0, 0], "clamped before the near end");
  close(closestOnSegment([4, 5], [0, 0], [10, 0]), [4, 0], "perpendicular foot inside");
  // A degenerate segment has one answer and must not divide by zero.
  close(closestOnSegment([4, 5], [2, 2], [2, 2]), [2, 2], "degenerate segment");
});

test("a corner reported once per incident edge is one snap target, not three", () => {
  const idx = indexOn(XY);
  // The fake reports 8 distinct corners, but the box has only 4 DISTINCT projections on XY (z is
  // projected away, so each pair of stacked corners collapses). Deduping happens in projected space,
  // which is the space the snap lives in.
  const vertices = idx.points.filter((p) => p.kind === "modelVertex");
  assert.equal(vertices.length, 4, "four distinct projected corners");
});

test("a pierce point is where an edge CROSSES the plane, which no projection can give", () => {
  // A plane at z = 2.5 — halfway up the box, cutting its four vertical edges. Each vertical edge runs
  // (x, y, 0) → (x, y, 5), so it pierces at exactly (x, y, 2.5), which lands on the frame at (x, y).
  const mid: Frame = { origin: [0, 0, 2.5], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
  const idx = buildProjectedSnapIndex(kernel(), [1], mid);
  const pierces = idx.points.filter((p) => p.kind === "modelPierce");
  assert.equal(pierces.length, 4, "one per vertical edge, and none from the horizontal ones");
  const at = (uv: Vec2) => pierces.some((p) => Math.hypot(p.uv[0] - uv[0], p.uv[1] - uv[1]) < 1e-9);
  for (const corner of [
    [0, 0],
    [10, 0],
    [0, 20],
    [10, 20],
  ] as Vec2[]) {
    assert.ok(at(corner), `pierced at [${corner}]`);
  }
});

test("an edge lying IN the sketch plane pierces it nowhere", () => {
  // The box's bottom face is at z = 0. A sketch on that face has four edges lying in it and eight
  // more touching it at an endpoint — and NONE of them cross it. Scattering pierce points along a
  // coplanar edge is the failure this guards, and it is the most common sketch plane there is.
  const onFace: Frame = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
  const idx = buildProjectedSnapIndex(kernel(), [1], onFace);
  assert.equal(
    idx.points.filter((p) => p.kind === "modelPierce").length,
    0,
    "no crossings for a plane the model only touches",
  );
  // Control: the same model DOES pierce a plane that genuinely cuts it, so this is not "pierce points
  // never fire".
  const mid: Frame = { origin: [0, 0, 2.5], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] };
  assert.equal(
    buildProjectedSnapIndex(kernel(), [1], mid).points.filter((p) => p.kind === "modelPierce")
      .length,
    4,
  );
});
