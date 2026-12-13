import test from "node:test";
import assert from "node:assert/strict";
import { insideTrim, trimIntersections } from "./surface-trim";
import type { PlanarTrimSegment } from "@commandagi/3d-core/unwrap/trim";
const circle = (radius: number): PlanarTrimSegment => ({
  kind: "arc",
  center: [0, 0],
  radius,
  startAngle: 0,
  sweep: 2 * Math.PI,
});
test("analytic circular trims admit a disk and preserve an annular hole", () => {
  const disk = [[circle(10)]],
    annulus = [...disk, [circle(2)]];
  assert.equal(insideTrim([0, 0], disk), true);
  assert.equal(insideTrim([11, 0], disk), false);
  assert.equal(insideTrim([0, 0], annulus), false);
  assert.equal(insideTrim([5, 0], annulus), true);
  assert.deepEqual(trimIntersections([-20, 0], [20, 0], disk), [0.25, 0.75]);
  const cuts = trimIntersections([-20, 0], [20, 0], annulus).sort((a, b) => a - b);
  assert.deepEqual(cuts, [0.25, 0.45, 0.55, 0.75]);
  for (let angle = 0; angle < 2 * Math.PI; angle += 0.07) {
    assert.equal(insideTrim([5 * Math.cos(angle), 5 * Math.sin(angle)], annulus), true);
    assert.equal(insideTrim([1.9 * Math.cos(angle), 1.9 * Math.sin(angle)], annulus), false);
  }
});
test("a major circular arc keeps the larger domain and a fillet retains its exact radius", () => {
  const major: PlanarTrimSegment[] = [
    { kind: "arc", center: [0, 0], radius: 10, startAngle: 0, sweep: 1.5 * Math.PI },
    { kind: "line", from: [0, -10], to: [10, 0] },
  ];
  assert.equal(insideTrim([0, 0], [major]), true);
  assert.equal(insideTrim([8, -8], [major]), false);
  assert.equal(insideTrim([-8, 0], [major]), true);
  const fillet: PlanarTrimSegment[] = [
    { kind: "line", from: [0, 0], to: [8, 0] },
    { kind: "arc", center: [8, 2], radius: 2, startAngle: -Math.PI / 2, sweep: Math.PI / 2 },
    { kind: "line", from: [10, 2], to: [10, 10] },
    { kind: "line", from: [10, 10], to: [0, 10] },
    { kind: "line", from: [0, 10], to: [0, 0] },
  ];
  assert.equal(insideTrim([9.9, 0.1], [fillet]), false);
  assert.equal(insideTrim([9, 1], [fillet]), true);
  const hits = trimIntersections([0, 1], [12, 1], [fillet]);
  assert.ok(hits.some((t) => Math.abs(t - (8 + Math.sqrt(3)) / 12) < 1e-12));
});

test("circle classification does not depend on edge direction or arbitrary parameter origin", () => {
  for (const startAngle of [0, 0.4, Math.PI, 7])
    for (const sweep of [2 * Math.PI, -2 * Math.PI]) {
      const loops = [
        [
          {
            kind: "arc" as const,
            center: [3, -4] as [number, number],
            radius: 7,
            startAngle,
            sweep,
          },
        ],
      ];
      for (let angle = 0; angle < 2 * Math.PI; angle += 0.19) {
        assert.equal(
          insideTrim([3 + 6 * Math.cos(angle), -4 + 6 * Math.sin(angle)], loops),
          true,
          JSON.stringify({ startAngle, sweep, angle }),
        );
        assert.equal(insideTrim([3 + 8 * Math.cos(angle), -4 + 8 * Math.sin(angle)], loops), false);
      }
    }
});
