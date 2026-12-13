// `fit` — the mapping from a source's intrinsic box into a node's placement rect.
//
// The reference is CSS `object-fit`, which is where the four words come from and what every authoring
// app that sets them already means. So the fixtures below are worked out FROM THAT SPEC by hand
// (uniform scale = min/max of the two axis ratios; the result centred in the box; `none` at intrinsic
// size), not read off this implementation's output — a test written from current output would lock in
// whatever this file happens to do.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { fitRect, type SceneFit } from "./scene.js";

const near = (a: number, b: number, why: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${why}: ${a} ≠ ${b}`);

const rectNear = (
  got: { x: number; y: number; width: number; height: number },
  want: [number, number, number, number],
  why: string,
) => {
  near(got.x, want[0], `${why} x`);
  near(got.y, want[1], `${why} y`);
  near(got.width, want[2], `${why} width`);
  near(got.height, want[3], `${why} height`);
};

const UNIT = { x: 0, y: 0, width: 100, height: 100 };

test("fill stretches to the rect exactly and needs no clip", () => {
  const p = fitRect({ width: 200, height: 100 }, UNIT, "fill");
  rectNear(p.rect, [0, 0, 100, 100], "fill");
  assert.equal(p.clipToDest, false);
  // …and it is the DEFAULT, which is what makes every existing scene that omits `fit` unchanged.
  assert.deepEqual(fitRect({ width: 200, height: 100 }, UNIT), p);
});

test("contain letterboxes a wide source and stays inside the rect", () => {
  // 200×100 into 100×100: min(100/200, 100/100) = 0.5 → 100×50, centred vertically.
  const p = fitRect({ width: 200, height: 100 }, UNIT, "contain");
  rectNear(p.rect, [0, 25, 100, 50], "contain wide");
  assert.equal(p.clipToDest, false);
});

test("cover fills the rect and overflows, so it declares the clip", () => {
  // 200×100 into 100×100: max(0.5, 1) = 1 → 200×100, centred horizontally → x = -50.
  const p = fitRect({ width: 200, height: 100 }, UNIT, "cover");
  rectNear(p.rect, [-50, 0, 200, 100], "cover wide");
  assert.equal(p.clipToDest, true);
});

test("none draws at intrinsic size, centred, clipping only when it is too big", () => {
  const big = fitRect({ width: 200, height: 100 }, UNIT, "none");
  rectNear(big.rect, [-50, 0, 200, 100], "none oversize");
  assert.equal(big.clipToDest, true);

  const small = fitRect({ width: 50, height: 50 }, { x: 10, y: 20, width: 100, height: 100 }, "none");
  rectNear(small.rect, [35, 45, 50, 50], "none undersize");
  assert.equal(small.clipToDest, false);
});

test("a non-square rect scales on the constraining axis", () => {
  const dest = { x: 0, y: 0, width: 200, height: 100 };
  rectNear(fitRect({ width: 100, height: 100 }, dest, "contain").rect, [50, 0, 100, 100], "contain");
  rectNear(fitRect({ width: 100, height: 100 }, dest, "cover").rect, [0, -50, 200, 200], "cover");
});

test("a source with no extent degenerates to fill instead of dividing by zero", () => {
  for (const fit of ["fill", "contain", "cover", "none"] as SceneFit[]) {
    for (const src of [
      { width: 0, height: 100 },
      { width: 100, height: 0 },
      { width: 0, height: 0 },
      { width: Number.NaN, height: 10 },
    ]) {
      const p = fitRect(src, UNIT, fit);
      rectNear(p.rect, [0, 0, 100, 100], `${fit} of ${src.width}×${src.height}`);
      assert.equal(p.clipToDest, false);
    }
  }
});

test("the invariants hold across a sweep, not just at the fixtures", () => {
  const sizes = [1, 3, 17, 100, 640, 1920];
  const dests = [
    { x: 0, y: 0, width: 100, height: 100 },
    { x: -30, y: 12, width: 640, height: 360 },
    { x: 5, y: 5, width: 7, height: 900 },
  ];
  for (const w of sizes)
    for (const h of sizes)
      for (const dest of dests) {
        const aspect = w / h;

        const contain = fitRect({ width: w, height: h }, dest, "contain").rect;
        near(contain.width / contain.height, aspect, "contain preserves aspect");
        assert.ok(
          contain.width <= dest.width + 1e-9 && contain.height <= dest.height + 1e-9,
          "contain never leaves the rect",
        );
        // …and it TOUCHES it on at least one axis, or it is not the largest such box.
        assert.ok(
          Math.abs(contain.width - dest.width) < 1e-9 ||
            Math.abs(contain.height - dest.height) < 1e-9,
          "contain is maximal",
        );

        const cover = fitRect({ width: w, height: h }, dest, "cover").rect;
        near(cover.width / cover.height, aspect, "cover preserves aspect");
        assert.ok(
          cover.width >= dest.width - 1e-9 && cover.height >= dest.height - 1e-9,
          "cover always covers the rect",
        );
        assert.ok(
          Math.abs(cover.width - dest.width) < 1e-9 || Math.abs(cover.height - dest.height) < 1e-9,
          "cover is minimal",
        );

        for (const r of [contain, cover]) {
          near(r.x + r.width / 2, dest.x + dest.width / 2, "centred in x");
          near(r.y + r.height / 2, dest.y + dest.height / 2, "centred in y");
        }
      }
});

test("clipToDest is exactly 'the result leaves the rect'", () => {
  const dest = { x: 0, y: 0, width: 100, height: 100 };
  for (const fit of ["fill", "contain", "cover", "none"] as SceneFit[])
    for (const w of [1, 50, 100, 101, 400])
      for (const h of [1, 50, 100, 101, 400]) {
        const p = fitRect({ width: w, height: h }, dest, fit);
        const leaves = p.rect.width > dest.width + 1e-3 || p.rect.height > dest.height + 1e-3;
        assert.equal(p.clipToDest, leaves, `${fit} ${w}×${h}`);
      }
});
