import assert from "node:assert/strict";
import test from "node:test";

import {
  arcPreview,
  circlePreview,
  circumcenter,
  formatDim,
  shortestSweep,
  sketchMeasure,
  slotPreview,
  type Projector,
} from "./sketchPreview";
import type { Vec2 } from "../kernel/geom";

/** The identity plane: sketch (u,v) lands at world (u,v,0), so world assertions are plane assertions. */
const flat: Projector = (uv) => ({ x: uv[0], y: uv[1], z: 0 });

/** Every (x,y,z) triple in a positions buffer, as points. */
function vertices(positions: number[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < positions.length; i += 3) out.push([positions[i]!, positions[i + 1]!]);
  return out;
}

/** The polyline's summed segment length — its perimeter, up to the chord error of `n` segments. */
function polylineLength(positions: number[]): number {
  let total = 0;
  for (let i = 0; i + 5 < positions.length; i += 6) {
    total += Math.hypot(positions[i + 3]! - positions[i]!, positions[i + 4]! - positions[i + 1]!);
  }
  return total;
}

test("shortestSweep always takes the short way, including across the seam", () => {
  // The claim is a closed one: the result is in (-pi, pi] and is congruent to the input mod 2pi.
  for (const [a0, a1] of [
    [0, Math.PI / 2],
    [0, -Math.PI / 2],
    [3.0, -3.0], // across +pi: the short way is +0.28, not -6.0
    [-3.0, 3.0],
    [0, Math.PI],
    [1, 1],
    [0, 7 * Math.PI], // many turns
  ] as const) {
    const d = shortestSweep(a0, a1);
    assert.ok(d > -Math.PI - 1e-12 && d <= Math.PI + 1e-12, `${a0}->${a1} gave ${d}`);
    const congruent = Math.abs(((a1 - a0 - d) / (Math.PI * 2)) % 1);
    assert.ok(
      congruent < 1e-9 || Math.abs(congruent - 1) < 1e-9,
      "differs from the input by whole turns",
    );
  }
  // The seam case named explicitly: 3.0 -> -3.0 is a short positive hop, not a long negative one.
  assert.ok(shortestSweep(3.0, -3.0) > 0, "crossing +pi sweeps forward");
  assert.ok(Math.abs(shortestSweep(3.0, -3.0)) < 0.6, "and by the small angle, not 6 radians");
});

test("circlePreview traces the circle it is asked for", () => {
  const r = 12.5;
  const positions = circlePreview(flat, [4, -3], r, 64);
  // Every vertex is on the circle — closed form, not a captured buffer.
  for (const [x, y] of vertices(positions)) {
    assert.ok(Math.abs(Math.hypot(x - 4, y + 3) - r) < 1e-9, `vertex off the circle: ${x},${y}`);
  }
  // Perimeter converges on 2*pi*r from below (a chord is shorter than its arc).
  const circumference = 2 * Math.PI * r;
  const length = polylineLength(positions);
  assert.ok(length < circumference, "inscribed chords are shorter than the arc");
  assert.ok(
    circumference - length < circumference * 1e-3,
    `64 chords should be within 0.1%: ${length}`,
  );
});

test("arcPreview sweeps from start to end the short way, and only that far", () => {
  const c: Vec2 = [0, 0];
  const r = 10;
  // A quarter turn: 0 -> pi/2. Length must be r*pi/2, and every vertex must be in that quadrant.
  const quarter = arcPreview(flat, c, r, 0, Math.PI / 2, 128);
  assert.ok(Math.abs(polylineLength(quarter) - (r * Math.PI) / 2) < 0.01);
  for (const [x, y] of vertices(quarter)) {
    assert.ok(x >= -1e-9 && y >= -1e-9, `vertex outside the swept quadrant: ${x},${y}`);
    assert.ok(Math.abs(Math.hypot(x, y) - r) < 1e-9);
  }
  // The endpoints ARE the start and end angles, not something near them.
  const pts = vertices(quarter);
  assert.ok(Math.abs(pts[0]![0] - r) < 1e-9 && Math.abs(pts[0]![1]) < 1e-9, "starts at a0");
  const last = pts[pts.length - 1]!;
  assert.ok(Math.abs(last[0]) < 1e-9 && Math.abs(last[1] - r) < 1e-9, "ends at a1");

  // The seam: dragging from 3.0 rad to -3.0 rad is a short hop across +pi, NOT the long way round.
  // A full-circle preview would be 2*pi*r = 62.8; the long way would be ~28.3. The short way is ~2.8.
  const seam = arcPreview(flat, c, r, 3.0, -3.0, 128);
  assert.ok(polylineLength(seam) < 3.5, `crossing +pi must stay short: ${polylineLength(seam)}`);
});

test("slotPreview closes a convex outline of the right area", () => {
  const a: Vec2 = [-20, 5];
  const b: Vec2 = [20, 5];
  const r = 6;
  const positions = slotPreview(flat, a, b, r, 64);
  const pts = vertices(positions);

  // A slot is a stadium: every boundary point is exactly `r` from the centreline SEGMENT.
  for (const [x, y] of pts) {
    const t = Math.max(0, Math.min(1, (x - a[0]) / (b[0] - a[0])));
    const cx = a[0] + (b[0] - a[0]) * t;
    const d = Math.hypot(x - cx, y - a[1]);
    assert.ok(
      Math.abs(d - r) < 1e-9,
      `boundary point ${x},${y} is ${d} from the centreline, want ${r}`,
    );
  }
  // Extent: length + 2r along the centreline, 2r across it. Both are the numbers a machinist reads.
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - (40 + 2 * r)) < 1e-9);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 2 * r) < 1e-9);
  // The caps round the ENDS, not the middle: a bowtie would put boundary points beyond the far cap.
  assert.ok(Math.max(...xs) <= b[0] + r + 1e-9 && Math.min(...xs) >= a[0] - r - 1e-9);
});

test("slotPreview holds for a diagonal centreline too", () => {
  const a: Vec2 = [0, 0];
  const b: Vec2 = [30, 40]; // a 3-4-5 centreline of length 50
  const r = 7;
  for (const [x, y] of vertices(slotPreview(flat, a, b, r, 48))) {
    // Distance from the point to the segment ab.
    const t = Math.max(0, Math.min(1, ((x - a[0]) * 30 + (y - a[1]) * 40) / (50 * 50)));
    const d = Math.hypot(x - (a[0] + 30 * t), y - (a[1] + 40 * t));
    assert.ok(Math.abs(d - r) < 1e-9, `${x},${y} is ${d} from the centreline`);
  }
});

test("circumcenter is equidistant, and collinear points have none", () => {
  const cc = circumcenter([0, 0], [10, 0], [0, 10]);
  assert.ok(cc);
  assert.deepEqual(cc, [5, 5]);
  for (const p of [
    [0, 0],
    [10, 0],
    [0, 10],
  ] as Vec2[]) {
    assert.ok(Math.abs(Math.hypot(p[0] - cc![0], p[1] - cc![1]) - Math.hypot(5, 5)) < 1e-9);
  }
  assert.equal(circumcenter([0, 0], [5, 5], [10, 10]), null, "collinear points define no circle");
});

test("formatDim trims to what a drawing shows", () => {
  assert.equal(formatDim(40), "40");
  assert.equal(formatDim(40.5), "40.5");
  assert.equal(formatDim(40.499), "40.5");
  assert.equal(formatDim(-0.004), "0");
});

test("the readout reports the dimension the click would commit", () => {
  // Each expectation is the number the corresponding click handler computes, stated independently.
  // rectClick spans corner to corner; a 40x25 drag must read 40 x 25 whichever way it is dragged.
  assert.equal(sketchMeasure({ tool: "rectangle", from: [10, 10], hover: [50, 35] }), "40 × 25");
  assert.equal(
    sketchMeasure({ tool: "rectangle", from: [50, 35], hover: [10, 10] }),
    "40 × 25",
    "the size is the same dragged backwards",
  );

  // circleClick's radius is the centre-to-cursor distance: a 3-4-5 triangle gives exactly 5.
  assert.equal(sketchMeasure({ tool: "circle", from: [0, 0], hover: [3, 4] }), "R5 ⌀10");

  // lineClick commits a segment from the chain's last point: 3-4-5 again, at a known angle.
  assert.equal(sketchMeasure({ tool: "line", from: [0, 0], hover: [3, 4] }), "5 ∠ 53.13°");
  assert.equal(sketchMeasure({ tool: "line", from: [0, 0], hover: [10, 0] }), "10 ∠ 0°");

  // arcClick: centre, start, end. With only a centre the radius is live; with a start the SWEEP is.
  assert.equal(sketchMeasure({ tool: "arc", arcPts: [[0, 0]], hover: [0, 12] }), "R12");
  assert.equal(
    sketchMeasure({
      tool: "arc",
      arcPts: [
        [0, 0],
        [10, 0],
      ],
      hover: [0, 10],
    }),
    "R10 ∠ 90°",
  );

  // slotClick's radius is the PERPENDICULAR distance from the centreline to the third click, so a
  // point 8 above a horizontal centreline reads R8 however far along it sits.
  assert.equal(
    sketchMeasure({
      tool: "slot",
      slotPts: [
        [0, 0],
        [40, 0],
      ],
      hover: [17, 8],
    }),
    "R8 ⌀16",
  );
  assert.equal(
    sketchMeasure({
      tool: "slot",
      slotPts: [
        [0, 0],
        [40, 0],
      ],
      hover: [1000, 8],
    }),
    "R8 ⌀16",
    "distance ALONG the centreline does not change the radius",
  );

  // polygonClick uses the circumradius and the side count from the toolbar.
  assert.equal(
    sketchMeasure({ tool: "polygon", from: [0, 0], hover: [0, 20], polygonSides: 8 }),
    "R20 ×8",
  );
});

test("a gesture that has not started reports nothing, and no tool invents a measure", () => {
  const hover: Vec2 = [5, 5];
  for (const tool of ["line", "rectangle", "circle", "polygon", "arc", "arc3", "slot", "spline"]) {
    assert.equal(sketchMeasure({ tool, hover }), null, `${tool} with no anchor must be silent`);
  }
  // The tools that consume existing geometry never have a driving dimension of their own.
  for (const tool of ["select", "trim", "extend", "split", "fillet", "chamfer", "dimension"]) {
    assert.equal(sketchMeasure({ tool, hover, from: [0, 0] }), null);
  }
});

test("the readout carries no letters that a catalog would have to translate", () => {
  // The reason this control needs no message keys. R / ⌀ / ∠ / × / ° are drawing notation, not prose;
  // anything alphabetic here would be an untranslated English string shipped to every locale.
  const samples = [
    sketchMeasure({ tool: "rectangle", from: [0, 0], hover: [4, 5] }),
    sketchMeasure({ tool: "circle", from: [0, 0], hover: [3, 4] }),
    sketchMeasure({ tool: "line", from: [0, 0], hover: [3, 4] }),
    sketchMeasure({
      tool: "arc",
      arcPts: [
        [0, 0],
        [10, 0],
      ],
      hover: [0, 10],
    }),
    sketchMeasure({
      tool: "slot",
      slotPts: [
        [0, 0],
        [40, 0],
      ],
      hover: [17, 8],
    }),
    sketchMeasure({ tool: "polygon", from: [0, 0], hover: [0, 20], polygonSides: 6 }),
  ];
  for (const s of samples) {
    assert.ok(s);
    // `R` before a number is a radius callout, the one letter drawing notation uses. Strip exactly
    // that, and nothing alphabetic may remain — a word would survive this where a hand-written
    // character class would have let it through.
    assert.equal(
      /[A-Za-z]/.test(s!.replace(/R(?=[\d.])/g, "")),
      false,
      `unexpected prose in "${s}"`,
    );
  }
});
