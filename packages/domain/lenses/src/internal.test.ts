// The shared lens helpers. These are asserted against their DEFINITIONS — an arc is the set of points
// at radius r, a quadratic elevated to a cubic is the same curve, an anchored label puts the named
// feature of its own line box on the anchor — and not against what they currently emit.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { flattenSubPath } from "@commandagi/2d-core/2d/geometry";
import {
  anchorOrigin,
  arcSegments,
  clipChars,
  labelsOf,
  measureLabel,
  mixPaint,
  onCircle,
  paint,
  quadSegment,
  squareMatrix,
  token,
} from "./internal.js";
import { DEFAULT_LENS_PALETTE } from "./contract.js";

test("an arc's points are at the radius, all the way round, at any sweep", () => {
  for (const [a0, a1] of [
    [0, Math.PI / 6],
    [0, Math.PI / 2],
    [-Math.PI / 2, Math.PI],
    [1, 1 + Math.PI * 2],
    [0, -Math.PI], // a negative sweep is an arc drawn the other way, not an empty one
  ] as const) {
    const segs = arcSegments(10, 20, 7, a0, a1);
    assert.equal(segs.length, Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2))), `pieces ${a0}..${a1}`);
    // Flatten the cubics and check every sample really is on the circle. This is the property an arc
    // has; matching a stored control point would only prove the code did not change.
    const pts = flattenSubPath({ start: onCircle(10, 20, 7, a0), segments: segs }, 0.001);
    for (const p of pts) {
      assert.ok(Math.abs(Math.hypot(p.x - 10, p.y - 20) - 7) < 0.01, `off the circle: ${Math.hypot(p.x - 10, p.y - 20)}`);
    }
    const last = segs[segs.length - 1]!.to;
    const want = onCircle(10, 20, 7, a1);
    assert.ok(Math.abs(last.x - want.x) < 1e-9 && Math.abs(last.y - want.y) < 1e-9, "and it ends where asked");
  }
  // A zero sweep is not a segment; emitting one would put a degenerate cubic in every full-circle path.
  assert.deepEqual(arcSegments(0, 0, 5, 1, 1), []);
});

test("a quadratic elevated to a cubic is the SAME curve, not an approximation of it", () => {
  const from = { x: 0, y: 0 };
  const ctrl = { x: 10, y: 20 };
  const to = { x: 30, y: 0 };
  const seg = quadSegment(from, ctrl, to);
  const quadAt = (t: number) => ({
    x: (1 - t) ** 2 * from.x + 2 * (1 - t) * t * ctrl.x + t * t * to.x,
    y: (1 - t) ** 2 * from.y + 2 * (1 - t) * t * ctrl.y + t * t * to.y,
  });
  const cubicAt = (t: number) => {
    const u = 1 - t;
    return {
      x: u ** 3 * from.x + 3 * u * u * t * seg.c1!.x + 3 * u * t * t * seg.c2!.x + t ** 3 * to.x,
      y: u ** 3 * from.y + 3 * u * u * t * seg.c1!.y + 3 * u * t * t * seg.c2!.y + t ** 3 * to.y,
    };
  };
  for (let t = 0; t <= 1; t += 0.05) {
    const q = quadAt(t);
    const c = cubicAt(t);
    assert.ok(Math.abs(q.x - c.x) < 1e-12 && Math.abs(q.y - c.y) < 1e-12, `t=${t}`);
  }
});

test("a label is anchored by the feature its alignment NAMES", () => {
  const plan = measureLabel("Hxy", { sizePx: 10 });
  const first = plan.lines[0]!;
  const at = { x: 100, y: 50 };

  // Horizontal: the measured box starts, is centred on, or ends at the anchor.
  assert.equal(anchorOrigin(plan, at, "left", "top").x, 100);
  assert.ok(Math.abs(anchorOrigin(plan, at, "center", "top").x + plan.width / 2 - 100) < 1e-12);
  assert.ok(Math.abs(anchorOrigin(plan, at, "right", "top").x + plan.width - 100) < 1e-12);

  // Vertical, each stated as the thing it claims:
  assert.equal(anchorOrigin(plan, at, "left", "top").y, 50, "the block's top edge");
  assert.ok(Math.abs(anchorOrigin(plan, at, "left", "bottom").y + plan.height - 50) < 1e-12, "its bottom edge");
  const baseline = anchorOrigin(plan, at, "left", "baseline").y + first.baseline;
  assert.ok(Math.abs(baseline - 50) < 1e-12, "the first baseline");
  const mid = anchorOrigin(plan, at, "left", "middle").y;
  const inkTop = mid + first.baseline - first.ascent;
  const inkBottom = mid + first.baseline + first.descent;
  assert.ok(Math.abs((inkTop + inkBottom) / 2 - 50) < 1e-12, "the ink box's centre");
  assert.ok(inkTop < 50 && inkBottom > 50, "…which means it STRADDLES the anchor");
});

test("REGRESSION: middle and baseline used to sit most of a label height too low", () => {
  // The migrated `series` lens anchored with `origin.y = at.y + baseline - height/2` for middle and
  // `at.y - (height - baseline)` for bottom. With the builtin metrics at 10px (baseline 7.18, height
  // 10.45) that put a gridline label's centre ~7px BELOW its gridline and pushed the time axis's
  // baseline ~4px below the frame, clipping its descenders. The bug is invisible in a test that reads
  // the compiler's own output back, so it is stated here as arithmetic instead.
  const plan = measureLabel("123", { sizePx: 10 });
  const first = plan.lines[0]!;
  const at = { x: 0, y: 0 };
  const wrongMiddle = first.baseline - first.height / 2;
  const rightMiddle = anchorOrigin(plan, at, "left", "middle").y;
  assert.ok(wrongMiddle > 0 && rightMiddle < 0, `${wrongMiddle} vs ${rightMiddle}`);
  const leading = first.height - first.ascent - first.descent;
  assert.ok(
    Math.abs(wrongMiddle - rightMiddle - (first.baseline - leading / 2)) < 1e-9,
    "off by an ascent less half the leading — 6.58px at a 10px label, most of its own height",
  );
  assert.ok(wrongMiddle - rightMiddle > first.height * 0.6, "which is not a rounding difference");

  const wrongBottom = -(first.height - first.baseline);
  const rightBaseline = anchorOrigin(plan, at, "left", "baseline").y;
  assert.ok(wrongBottom + first.baseline > 0, "the old baseline landed BELOW the anchor");
  assert.ok(Math.abs(rightBaseline + first.baseline) < 1e-12, "the new one lands ON it");
});

test("the plan cache is observationally invisible", () => {
  const a = measureLabel("cached", { sizePx: 11 });
  const b = measureLabel("cached", { sizePx: 11 });
  assert.equal(a, b, "the same request is the same plan object");
  assert.equal(a.digest, measureLabel("cached", { sizePx: 11, weight: 400 }).digest, "…and the same layout");
  assert.notEqual(a.digest, measureLabel("cached", { sizePx: 12 }).digest, "a different size is a different plan");
  assert.notEqual(a.digest, measureLabel("cached", { sizePx: 11, weight: 700 }).digest);
});

test("a palette token is read, blended, or THROWN on — never substituted", () => {
  assert.deepEqual(token(DEFAULT_LENS_PALETTE, "bg"), [1, 1, 1, 1]);
  const half = paint(DEFAULT_LENS_PALETTE, "bg", 0.5);
  assert.deepEqual(half.kind === "solid" ? half.color : null, [1, 1, 1, 0.5]);

  // A blend is a real interpolation of the two tokens, channel by channel.
  const mid = mixPaint(DEFAULT_LENS_PALETTE, "bg", "accent", 0.5);
  const accent = token(DEFAULT_LENS_PALETTE, "accent");
  assert.ok(mid.kind === "solid" && Math.abs(mid.color[0] - (1 + accent[0]) / 2) < 1e-12);
  assert.ok(mid.kind === "solid" && mid.color[0] < 1 && mid.color[0] > accent[0], "strictly between the ends");

  // Unreadable is LOUD. A palette is a small closed set of design tokens from the caller, so an
  // unreadable one is a caller bug — a substituted colour would put a chart on screen in a shade
  // nobody chose, and no one would ever find out.
  assert.throws(() => token({ ...DEFAULT_LENS_PALETTE, accent: "var(--x)" }, "accent"), /accent/);
  assert.throws(() => mixPaint({ ...DEFAULT_LENS_PALETTE, panel: "" }, "panel", "accent", 0.5), /panel/);
});

test("shared parsing keeps every shape the renderers accepted", () => {
  assert.deepEqual(labelsOf(["a", "b"], 3), ["a", "b", "3"], "a missing name is its 1-based position");
  assert.deepEqual(labelsOf([{ label: "L" }], 1), ["L"]);
  assert.deepEqual(labelsOf(undefined, 2), ["1", "2"]);
  assert.deepEqual(labelsOf([42], 1), ["42"], "a non-string name is stringified, not dropped");

  // A square is sized by the ROW count, short rows are padded, and non-numbers become zero.
  assert.deepEqual(squareMatrix([[1], [2, 3]], false), [[1, 0], [2, 3]]);
  assert.deepEqual(squareMatrix([["x", -2]], false), [[0]]);
  assert.deepEqual(squareMatrix([[-2, 0], [0, 0]], true), [[0, 0], [0, 0]], "clamped where a flow cannot be negative");
  assert.deepEqual(squareMatrix([[-2, 0], [0, 0]], false), [[-2, 0], [0, 0]], "kept where a sign means something");
  assert.equal(squareMatrix([], false), null);
  assert.equal(squareMatrix("nope", false), null);
  assert.equal(squareMatrix([1, 2], false), null, "rows must be arrays");
});

test("a name is clipped by a CHARACTER budget, which is a content rule and not a width", () => {
  assert.equal(clipChars("abcdef", 20), "abcdef");
  assert.equal(clipChars("abcdef", 4), "abc…");
  assert.equal(clipChars("abcdef", 6), "abcdef", "exactly at the budget is not truncated");
  assert.equal(clipChars("abcdef", 1), "", "no budget worth spending on an ellipsis");
});
