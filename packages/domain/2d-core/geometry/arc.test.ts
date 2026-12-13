import { test } from "node:test";
import assert from "node:assert/strict";
import { arcThroughThreePoints, evaluateGeometry } from "./index.js";
import { builtinGeometryOperators, PORTABLE_ONLY } from "./builtin.js";
import { chainLength, chainVertices, points, segmentLength } from "./values.js";

// Independent oracle: points generated on a prescribed circle at known ordered angles.
// This does not infer center or angles from the result under test.
for (const [angles, expected] of [
  [[0, Math.PI / 4, Math.PI / 2], Math.PI / 2],
  [[0, Math.PI, (3 * Math.PI) / 2], (3 * Math.PI) / 2],
  [[0, (5 * Math.PI) / 4, (3 * Math.PI) / 2], (3 * Math.PI) / 2],
  [[Math.PI / 2, Math.PI / 4, 0], Math.PI / 2],
  [[(3 * Math.PI) / 2, Math.PI, 0], (3 * Math.PI) / 2],
] as const) {
  for (const scale of [1e-6, 1, 1e6])
    test(`circle oracle ${angles} scale ${scale}`, () => {
      const r = 5 * scale,
        center = { x: 13 * scale, y: -7 * scale };
      const ps = angles.map((t) => ({
        x: center.x + r * Math.cos(t),
        y: center.y + r * Math.sin(t),
      }));
      const result = evaluateGeometry(
        builtinGeometryOperators(),
        "arcThroughThreePoints",
        {},
        points(ps),
        { dim: "0D", vertexCount: 3 },
        PORTABLE_ONLY,
      );
      assert.equal(result.kind, "value");
      if (result.kind !== "value" || result.value.dim !== "1D") throw new Error("no chain");
      const chain = result.value.chain;
      assert.equal(chain.segments.length, 2);
      assert.deepEqual(chainVertices(chain), ps);
      assert.ok(Math.abs(chainLength(chain) - r * expected) < r * 1e-12);
      assert.ok(
        Math.abs(segmentLength(chain.segments[0]!) - r * Math.abs(angles[1] - angles[0])) <
          r * 1e-12,
      );
      for (const seg of chain.segments) {
        assert.equal(seg.kind, "arc");
        if (seg.kind !== "arc") throw new Error("chord");
        assert.ok(Math.hypot(seg.center.x - center.x, seg.center.y - center.y) < r * 1e-12);
      }
    });
}

test("refuses undefined circles instead of drawing chords", () => {
  for (const ps of [
    [],
    [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ],
    [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ],
    [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
    [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 0 },
    ],
    [
      { x: 0, y: 0 },
      { x: 1, y: NaN },
      { x: 2, y: 0 },
    ],
  ]) {
    const result = arcThroughThreePoints(ps);
    assert.ok("kind" in result && result.kind === "refuse");
  }
});
